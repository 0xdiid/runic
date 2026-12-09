//! Idle NPC movement: roaming on the 15..30 tick timer, recovery
//! back into the roam area, stuck resets, occupancy, then the movement frame. Aggression
//! plugs in through [`NpcTurn`]; despawn and respawn keep the footprint in step.
//! Combat, deaths and scripts are not here.

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::vec::Vec;

use kit_core::rng::Mulberry32;

use crate::collision::{CollisionScope, CollisionWorld};
use crate::movement::{Actor, Speeds, StepRecord};
use crate::path::{can_actor_step, npc_step};

const ROAM_DELAY_MIN: u32 = 15;
const ROAM_DELAY_MAX: u32 = 30;
const STUCK_RESET_TICKS: u32 = 100;
enum CollisionReader<'a> {
    Shared(&'a CollisionWorld),
    Scoped(&'a mut CollisionWorld, &'a BTreeMap<u32, CollisionScope>),
}

impl CollisionReader<'_> {
    fn select(&mut self, id: u32) -> &CollisionWorld {
        match self {
            Self::Shared(world) => world,
            Self::Scoped(world, scopes) => {
                world.set_scope(scopes.get(&id).copied().unwrap_or_default());
                world
            }
        }
    }
}

/// Ticks a recovering NPC with no step home waits before it resets to its spawn: the RS2
/// engine teleports a wandering NPC home after 500 ticks without moving (2004Scape `Npc.ts`).
const BLOCKED_RECOVERY_RESET_TICKS: u32 = 500;
const ROAMS_PER_TICK: u32 = 24;
/// `DEFAULT_NPC_CHASE_LEASH_RADIUS`: how far from home an NPC in combat may chase.
const COMBAT_LEASH: i32 = 7;

/// `floor(random() * n)` from the shared stream, done in integers (exact, since
/// `random()` is `u32 / 2^32`).
fn draw(rng: &mut Mulberry32, n: u32) -> u32 {
    ((u64::from(rng.next_u32()) * u64::from(n)) >> 32) as u32
}

#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Npc {
    pub actor: Actor,
    pub spawn_x: i32,
    pub spawn_y: i32,
    pub spawn_level: i32,
    pub wander_radius: i32,
    /// Walk and idle sequences are the same.
    pub stationary: bool,
    /// Content owns idle motion; autonomous roaming/home recovery is disabled.
    /// Combat leash recovery still runs, and explicit scripted steps still move.
    #[cfg_attr(feature = "serde", serde(default, skip_serializing_if = "is_false"))]
    pub scripted_idle: bool,
    /// Has a player combat target: it chases instead of roaming, on the combat leash.
    pub in_combat: bool,
    /// Between the death animation and the despawn: it neither roams nor recovers.
    pub dead: bool,
    next_roam_tick: u32,
    stuck_ticks: u32,
    returning: bool,
}

impl Npc {
    /// `rot` is the spawn facing; `turn_speed` the type's rotation speed.
    pub fn new(
        x: i32,
        y: i32,
        level: i32,
        size: i32,
        wander_radius: i32,
        turn_speed: i32,
        rot: i32,
    ) -> Self {
        let mut actor = Actor::new(x, y, level, size);
        actor.turn_speed = turn_speed.max(1);
        actor.rot = rot & 2047;
        actor.orientation = actor.rot;
        Self {
            actor,
            spawn_x: x,
            spawn_y: y,
            spawn_level: level,
            wander_radius: wander_radius.max(0),
            stationary: false,
            scripted_idle: false,
            in_combat: false,
            dead: false,
            next_roam_tick: 0,
            stuck_ticks: 0,
            returning: false,
        }
    }

    /// Move a mobile NPC’s recovery anchor without retaining an old return route.
    pub fn reanchor(&mut self, x: i32, y: i32, level: i32) {
        self.spawn_x = x;
        self.spawn_y = y;
        self.spawn_level = level;
        self.returning = false;
        self.stuck_ticks = 0;
    }

    fn outside_roam_area(&self) -> bool {
        let (dx, dy) = (
            self.actor.tile_x - self.spawn_x,
            self.actor.tile_y - self.spawn_y,
        );
        dx.abs().max(dy.abs()) > self.wander_radius
    }

    fn at_spawn(&self) -> bool {
        (self.actor.tile_x, self.actor.tile_y) == (self.spawn_x, self.spawn_y)
    }

    fn reset_to_spawn(&mut self) {
        self.actor
            .teleport(self.spawn_x, self.spawn_y, Some(self.spawn_level));
        self.actor.rot = 0;
        self.actor.orientation = 0;
        self.stuck_ticks = 0;
        self.returning = false;
    }

    fn should_recover(&mut self) -> bool {
        let a = &self.actor;
        if self.returning {
            if a.level == self.spawn_level && self.at_spawn() && !a.has_path() {
                self.returning = false;
                return false;
            }
            return a.level != self.spawn_level || !self.at_spawn() || a.has_path();
        }
        if self.in_combat {
            let (dx, dy) = (a.tile_x - self.spawn_x, a.tile_y - self.spawn_y);
            return a.level != self.spawn_level || dx.abs().max(dy.abs()) > COMBAT_LEASH;
        }
        !self.scripted_idle && (a.level != self.spawn_level || self.outside_roam_area())
    }

    /// Up to eight dumb steps, keeping at most `max_queued`.
    fn queue_path_toward(&mut self, world: &CollisionWorld, tx: i32, ty: i32, max_queued: usize) {
        if self.actor.has_path() {
            return;
        }
        let a = &self.actor;
        let (mut x, mut y) = (a.tile_x, a.tile_y);
        let mut steps = Vec::new();
        for _ in 0..8 {
            if steps.len() >= max_queued || (x, y) == (tx, ty) {
                break;
            }
            match npc_step(world, x, y, tx, ty, a.level, a.size) {
                Some(next) if next != (x, y) => {
                    steps.push(next);
                    (x, y) = next;
                }
                _ => break,
            }
        }
        if !steps.is_empty() {
            self.actor.set_path(&steps, false);
        }
    }

    /// Keep the queued prefix that is still walkable.
    fn prune_path(&mut self, world: &CollisionWorld) {
        let a = &self.actor;
        let queued: Vec<_> = a.queue.waypoints().collect();
        let (mut x, mut y) = (a.tile_x, a.tile_y);
        let valid = queued
            .iter()
            .take_while(|&&(sx, sy)| {
                let ok = can_actor_step(world, x, y, sx, sy, a.level, a.size);
                (x, y) = (sx, sy);
                ok
            })
            .count();
        if valid == 0 && !queued.is_empty() {
            self.actor.clear_path();
        } else if valid < queued.len() {
            let running = self.actor.running();
            self.actor.set_path(&queued[..valid], running);
        }
    }
}

/// The host's step in each NPC's turn, between the recovery check and the movement
/// decision (aggression, and disengaging an NPC that retreats).
pub trait NpcTurn {
    /// `recovering` NPCs head home; set `npc.in_combat` when a target is taken or dropped.
    fn before_move(&mut self, id: u32, npc: &mut Npc, recovering: bool, rng: &mut Mulberry32);
}

/// No aggression: NPCs only roam and recover.
pub struct Idle;

impl NpcTurn for Idle {
    fn before_move(&mut self, _: u32, _: &mut Npc, _: bool, _: &mut Mulberry32) {}
}

/// The result of one NPC's tick, read after the movement frame.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NpcFrame {
    pub id: u32,
    pub steps: Vec<StepRecord>,
    pub moved: bool,
    pub turned: bool,
    pub teleported: bool,
}

#[derive(Debug, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct NpcWorld {
    pub npcs: BTreeMap<u32, Npc>,
    #[cfg_attr(feature = "serde", serde(with = "kit_core::pairs"))]
    occupancy: BTreeMap<(i32, i32, i32), BTreeSet<u32>>,
}

impl NpcWorld {
    /// NPC ids per occupied tile.
    pub fn occupancy(&self) -> &BTreeMap<(i32, i32, i32), BTreeSet<u32>> {
        &self.occupancy
    }

    pub fn spawn(&mut self, id: u32, npc: Npc) {
        let a = &npc.actor;
        Self::footprint(
            &mut self.occupancy,
            id,
            a.tile_x,
            a.tile_y,
            a.level,
            a.size,
            true,
        );
        self.npcs.insert(id, npc);
    }

    /// Out of the world (and its footprint) until [`Self::respawn`].
    pub fn despawn(&mut self, id: u32) -> Option<Npc> {
        let n = self.npcs.remove(&id)?;
        let a = &n.actor;
        Self::footprint(
            &mut self.occupancy,
            id,
            a.tile_x,
            a.tile_y,
            a.level,
            a.size,
            false,
        );
        Some(n)
    }

    /// Back at the spawn tile, roaming no sooner than the next timer.
    pub fn respawn(&mut self, id: u32, mut npc: Npc, tick: u32, rng: &mut Mulberry32) {
        npc.reset_to_spawn();
        npc.dead = false;
        npc.in_combat = false;
        npc.next_roam_tick = tick + ROAM_DELAY_MIN + draw(rng, ROAM_DELAY_MAX - ROAM_DELAY_MIN + 1);
        self.spawn(id, npc);
    }

    /// Teleport within the overworld.
    pub fn teleport(&mut self, id: u32, x: i32, y: i32, level: i32) -> bool {
        let Some(n) = self.npcs.get_mut(&id) else {
            return false;
        };
        let a = &mut n.actor;
        Self::footprint(
            &mut self.occupancy,
            id,
            a.tile_x,
            a.tile_y,
            a.level,
            a.size,
            false,
        );
        a.teleport(x, y, Some(level));
        Self::footprint(&mut self.occupancy, id, x, y, level, a.size, true);
        true
    }

    fn footprint(
        occ: &mut BTreeMap<(i32, i32, i32), BTreeSet<u32>>,
        id: u32,
        x: i32,
        y: i32,
        level: i32,
        size: i32,
        add: bool,
    ) {
        for ox in 0..size.max(1) {
            for oy in 0..size.max(1) {
                let key = (x + ox, y + oy, level & 3);
                if add {
                    occ.entry(key).or_default().insert(id);
                } else if let Some(set) = occ.get_mut(&key) {
                    set.remove(&id);
                    if set.is_empty() {
                        occ.remove(&key);
                    }
                }
            }
        }
    }

    fn occupied_by_other(
        &self,
        id: u32,
        x: i32,
        y: i32,
        level: i32,
        size: i32,
        scopes: Option<&BTreeMap<u32, CollisionScope>>,
    ) -> bool {
        let visible = |other| {
            let Some(scopes) = scopes else { return true };
            let own = scopes.get(&id).copied().unwrap_or_default();
            let other = scopes.get(&other).copied().unwrap_or_default();
            own.world_view.unwrap_or(-1) == other.world_view.unwrap_or(-1)
                && own.view == other.view
                && other.owner.is_none_or(|owner| own.owner == Some(owner))
        };
        (0..size.max(1)).any(|ox| {
            (0..size.max(1)).any(|oy| {
                self.occupancy
                    .get(&(x + ox, y + oy, level & 3))
                    .is_some_and(|s| s.iter().any(|&o| o != id && visible(o)))
            })
        })
    }

    /// Moves the footprint from where it stood.
    fn reset_npc(&mut self, id: u32) {
        let n = self.npcs.get_mut(&id).unwrap();
        let a = &n.actor;
        let (x, y, level, size) = (a.tile_x, a.tile_y, a.level, a.size);
        n.reset_to_spawn();
        let a = &n.actor;
        let (sx, sy, sl) = (a.tile_x, a.tile_y, a.level);
        Self::footprint(&mut self.occupancy, id, x, y, level, size, false);
        Self::footprint(&mut self.occupancy, id, sx, sy, sl, size, true);
    }

    /// Move the footprint from the last stepped-from tile.
    fn update_occupancy(&mut self, id: u32) {
        let a = &self.npcs[&id].actor;
        let (lx, ly, x, y, level, size) = (
            a.last_tile_x,
            a.last_tile_y,
            a.tile_x,
            a.tile_y,
            a.level,
            a.size,
        );
        if (lx, ly) != (x, y) {
            Self::footprint(&mut self.occupancy, id, lx, ly, level, size, false);
            Self::footprint(&mut self.occupancy, id, x, y, level, size, true);
        }
    }

    fn pick_roam_target(
        &self,
        id: u32,
        rng: &mut Mulberry32,
        scopes: Option<&BTreeMap<u32, CollisionScope>>,
    ) -> Option<(i32, i32)> {
        let n = &self.npcs[&id];
        let r = n.wander_radius;
        if r <= 0 {
            return None;
        }
        for _ in 0..8 {
            let dx = draw(rng, (r * 2 + 1) as u32) as i32 - r;
            let dy = draw(rng, (r * 2 + 1) as u32) as i32 - r;
            let (tx, ty) = (n.spawn_x + dx, n.spawn_y + dy);
            if (tx, ty) == (n.actor.tile_x, n.actor.tile_y)
                || self.occupied_by_other(id, tx, ty, n.actor.level, n.actor.size, scopes)
            {
                continue;
            }
            return Some((tx, ty));
        }
        None
    }

    /// One tick for every NPC in id order; frames for those that moved or turned.
    pub fn tick(
        &mut self,
        world: &CollisionWorld,
        rng: &mut Mulberry32,
        tick: u32,
        speeds: Speeds,
    ) -> Vec<NpcFrame> {
        let ids: Vec<u32> = self.npcs.keys().copied().collect();
        self.tick_ids(world, rng, tick, &ids, &mut Idle, speeds)
    }

    /// One tick for the NPCs in `ids` (ascending), the ones near players; unknown ids are
    /// skipped.
    pub fn tick_ids(
        &mut self,
        world: &CollisionWorld,
        rng: &mut Mulberry32,
        tick: u32,
        ids: &[u32],
        turn: &mut dyn NpcTurn,
        speeds: Speeds,
    ) -> Vec<NpcFrame> {
        self.tick_readers(CollisionReader::Shared(world), rng, tick, ids, turn, speeds)
    }

    /// A single ordered tick with per-NPC collision scopes. The roam budget and
    /// random stream remain shared across the whole batch; the caller's scope is restored.
    /// `scopes` must include inactive occupants too, since their footprints still block roaming.
    #[allow(clippy::too_many_arguments)]
    pub fn tick_ids_scoped(
        &mut self,
        world: &mut CollisionWorld,
        scopes: &BTreeMap<u32, CollisionScope>,
        rng: &mut Mulberry32,
        tick: u32,
        ids: &[u32],
        turn: &mut dyn NpcTurn,
        speeds: Speeds,
    ) -> Vec<NpcFrame> {
        let previous = world.scope();
        let frames = self.tick_readers(
            CollisionReader::Scoped(world, scopes),
            rng,
            tick,
            ids,
            turn,
            speeds,
        );
        world.set_scope(previous);
        frames
    }

    fn tick_readers(
        &mut self,
        mut reader: CollisionReader<'_>,
        rng: &mut Mulberry32,
        tick: u32,
        ids: &[u32],
        turn: &mut dyn NpcTurn,
        speeds: Speeds,
    ) -> Vec<NpcFrame> {
        let scopes = match &reader {
            CollisionReader::Scoped(_, scopes) => Some(*scopes),
            CollisionReader::Shared(_) => None,
        };
        let mut roams = ROAMS_PER_TICK;
        let mut frames = Vec::new();
        for &id in ids {
            let world = reader.select(id);
            let Some(n) = self.npcs.get_mut(&id) else {
                continue;
            };
            let recover = !n.dead && n.should_recover();
            if !n.dead {
                turn.before_move(id, n, recover, rng);
            }
            let n = &self.npcs[&id];
            let (dead, in_combat) = (n.dead, n.in_combat);
            if dead {
                // Movement is locked until the despawn.
            } else if recover {
                let n = self.npcs.get_mut(&id).unwrap();
                n.returning = true;
                if n.actor.level != n.spawn_level {
                    self.reset_npc(id);
                } else if n.at_spawn() {
                    n.returning = false;
                } else {
                    let (sx, sy) = (n.spawn_x, n.spawn_y);
                    n.queue_path_toward(world, sx, sy, 2);
                }
            } else if !in_combat {
                let n = &self.npcs[&id];
                let can_roam = tick >= n.next_roam_tick
                    && !n.actor.has_path()
                    && !n.stationary
                    && !n.scripted_idle
                    && n.wander_radius > 0;
                if can_roam {
                    self.npcs.get_mut(&id).unwrap().next_roam_tick =
                        tick + ROAM_DELAY_MIN + draw(rng, ROAM_DELAY_MAX - ROAM_DELAY_MIN + 1);
                    if let Some((tx, ty)) = self.pick_roam_target(id, rng, scopes)
                        && roams > 0
                    {
                        roams -= 1;
                        self.npcs
                            .get_mut(&id)
                            .unwrap()
                            .queue_path_toward(world, tx, ty, 8);
                    }
                }
            }

            let n = self.npcs.get_mut(&id).unwrap();
            n.prune_path(world);
            n.actor.process_movement(world, tick, speeds);
            let steps = n.actor.drain_steps();
            let (moved, turned, teleported) = (
                n.actor.did_move(),
                n.actor.did_turn(),
                n.actor.queue.teleported,
            );
            if moved || teleported {
                n.stuck_ticks = 0;
                self.update_occupancy(id);
            } else if n.actor.has_path() || (recover && !n.at_spawn()) {
                n.stuck_ticks += 1;
            }
            let n = self.npcs.get_mut(&id).unwrap();
            let limit = if n.actor.has_path() {
                STUCK_RESET_TICKS
            } else {
                BLOCKED_RECOVERY_RESET_TICKS
            };
            if n.stuck_ticks >= limit {
                self.reset_npc(id);
                continue;
            }
            if moved || turned {
                n.actor.queue.teleported = false;
                frames.push(NpcFrame {
                    id,
                    steps,
                    moved: moved || teleported,
                    turned,
                    teleported,
                });
            }
        }
        frames
    }
}

#[cfg(feature = "serde")]
fn is_false(value: &bool) -> bool {
    !*value
}
