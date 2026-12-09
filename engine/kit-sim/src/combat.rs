//! Combat: the attack click (`NpcCombatInteractionHandler.startNpcAttack`) and the combat
//! phase (`runCombatPhase`) around kit-combat's `CombatWorld::tick`, with routing over the
//! world's collision and the hit side effects the broadcast needs.

use std::cell::RefCell;
use std::collections::BTreeMap;

use kit_combat::{
    Attack, AttackCtx, CombatHooks, CombatSkill, CombatWorld, Fighter, PendingHit, PlayerCombat,
    PrayerBonus, Reach, RollCtx, Stats, Status, Traits, reach_walk_clear,
};
use kit_core::{AttackType, EntityRef, Lethal};
use kit_core::{Mulberry32, TickContext};
use kit_protocol::actor::{HitsplatEvent, SpotAnimEvent};
use kit_world::{
    CollisionWorld, PathRequest, PathService, RouteStrategy, flag, npc_step, projectile_clear,
};
use serde_json::{Value as Json, json};

use crate::content::{Content, NpcTargetReason};
use crate::npcs::npc_sequence;
use crate::phases::Frame;
use crate::world::{PLAYER_INDEX_OFFSET, World};

/// A special may borrow an authored built-in spell without changing its physical
/// weapon or the weapon's ordinary attack mode. Missing aliases fail closed.
fn powered_spell_profile(
    world: &World,
    weapon: i32,
    special: bool,
) -> Option<&crate::PoweredStaff> {
    let source = if special {
        world
            .rules
            .specials
            .get(&weapon)
            .map(|s| &s.raw["roll"]["poweredSpellWeaponId"])
            .filter(|v| !v.is_null())
    } else {
        None
    };
    let source = match source {
        Some(v) => i32::try_from(v.as_i64()?).ok()?,
        None => weapon,
    };
    world.rules.powered_staves.get(&source)
}

use crate::phases::MAX_PATH_STEPS;
use kit_core::bonus::RANGED_STRENGTH;

/// `CombatRouteState`: where a pursuit last routed, so an unchanged target keeps the path.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct RouteState {
    /// Older snapshots lack a scope and must plan again before reusing a path.
    #[serde(default)]
    scope: Option<kit_world::CollisionScope>,
    target: EntityRef,
    x: i32,
    y: i32,
    level: i32,
    range: i32,
    kind: u8,
}

fn kind_id(k: AttackType) -> u8 {
    match k {
        AttackType::Melee => 0,
        AttackType::Ranged => 1,
        AttackType::Magic => 2,
    }
}

fn cardinal_adjacent(x: i32, y: i32, size: i32) -> RouteStrategy {
    RouteStrategy::RectAdjacent {
        x,
        y,
        width: size,
        height: size,
        allow_overlap: false,
        allow_large_diagonal: false,
        block_access: 0,
    }
}

/// A path over `strategy` whose end really arrives (`extractValidatedStrategyPathSteps`).
fn strategy_path(
    paths: &mut PathService,
    world: &CollisionWorld,
    from: (i32, i32, i32),
    to: (i32, i32),
    size: i32,
    strategy: RouteStrategy,
) -> Option<Vec<(i32, i32)>> {
    let req = PathRequest {
        from_x: from.0,
        from_y: from.1,
        plane: from.2,
        to_x: to.0,
        to_y: to.1,
        size,
    };
    let res = paths
        .find_path_steps(world, &req, MAX_PATH_STEPS, Some(strategy))
        .ok()?;
    let end = res.steps.last().map_or((from.0, from.1), |_| {
        res.end.unwrap_or(*res.steps.last().unwrap())
    });
    strategy
        .has_arrived(end.0, end.1, size, world, from.2)
        .then_some(res.steps)
}

/// `isWithinAttackReach` for melee reach 1: cardinally adjacent with no wall between.
fn within_melee_reach(
    world: &CollisionWorld,
    p: (i32, i32, i32),
    npc: (i32, i32, i32, i32),
) -> bool {
    let (px, py, level) = p;
    let (nx, ny, nlevel, size) = npc;
    if level != nlevel {
        return false;
    }
    let (max_x, max_y) = (nx + size - 1, ny + size - 1);
    let (cx, cy) = (px.clamp(nx, max_x), py.clamp(ny, max_y));
    let distance = (cx - px).abs().max((cy - py).abs());
    if distance != 1 {
        return false;
    }
    let on_x = (nx..=max_x).contains(&px);
    let on_y = (ny..=max_y).contains(&py);
    if !on_x && !on_y {
        return false;
    }
    cardinal_adjacent(nx, ny, size).has_arrived(px, py, 1, world, level)
}

/// Chebyshev distance from a tile to the nearest tile of a square footprint.
fn distance_to_rect(p: (i32, i32), rect: (i32, i32, i32)) -> i32 {
    let (nx, ny, size) = rect;
    let (cx, cy) = (p.0.clamp(nx, nx + size - 1), p.1.clamp(ny, ny + size - 1));
    (cx - p.0).abs().max((cy - p.1).abs())
}

/// `hasProjectileLineOfSightToNpc`: any tile of the footprint is in sight.
pub(crate) fn sees_rect(
    world: &CollisionWorld,
    from: (i32, i32),
    level: i32,
    rect: (i32, i32, i32),
) -> bool {
    let (nx, ny, size) = rect;
    (nx..nx + size).any(|x| (ny..ny + size).any(|y| projectile_clear(world, from, (x, y), level)))
}

/// `isWithinAttackReach`: melee needs an open cardinal edge, ranged and magic a line of sight.
fn within_attack_reach(
    world: &CollisionWorld,
    p: (i32, i32, i32),
    npc: (i32, i32, i32, i32),
    traits: &Traits,
) -> bool {
    let reach = traits.range.max(1);
    if traits.kind == AttackType::Melee && reach <= 1 {
        return within_melee_reach(world, p, npc);
    }
    let (px, py, level) = p;
    let rect = (npc.0, npc.1, npc.3);
    let d = distance_to_rect((px, py), rect);
    if level != npc.2 || d == 0 || d > reach {
        return false;
    }
    if traits.kind == AttackType::Melee {
        let to = (
            px.clamp(npc.0, npc.0 + npc.3 - 1),
            py.clamp(npc.1, npc.1 + npc.3 - 1),
        );
        return reach_walk_clear((px, py), to, |a, b| !edge_blocked(world, a, b, level));
    }
    sees_rect(world, (px, py), level, rect)
}

/// `findPlayerPathToTile`: an exact route, or `None` when the tile cannot be reached.
fn path_to_tile(
    paths: &mut PathService,
    world: &CollisionWorld,
    from: (i32, i32, i32),
    to: (i32, i32),
) -> Option<Vec<(i32, i32)>> {
    let req = PathRequest {
        from_x: from.0,
        from_y: from.1,
        plane: from.2,
        to_x: to.0,
        to_y: to.1,
        size: 1,
    };
    let route = RouteStrategy::Exact { x: to.0, y: to.1 };
    let res = paths
        .find_path_steps(world, &req, MAX_PATH_STEPS, Some(route))
        .ok()?;
    (!res.steps.is_empty() || (from.0, from.1) == to).then_some(res.steps)
}

/// `tryRouteToLineOfSight`: of every walkable tile in reach with a line of sight (melee: a
/// clear walk), the one with the shortest route (then nearest the player, then nearest the
/// NPC).
fn route_to_line_of_sight(
    world: &mut World,
    from: (i32, i32, i32),
    npc: (i32, i32, i32, i32),
    traits: &Traits,
) -> Option<Vec<(i32, i32)>> {
    let reach = traits.range.max(1);
    let (px, py, level) = from;
    let rect = (npc.0, npc.1, npc.3);
    let d = distance_to_rect((px, py), rect);
    if reach <= 1 || d == 0 || d > reach {
        return None;
    }
    let (min_x, min_y, max_x, max_y) = (npc.0, npc.1, npc.0 + npc.3 - 1, npc.1 + npc.3 - 1);
    let radius = reach
        + [px - min_x, px - max_x, py - min_y, py - max_y]
            .iter()
            .map(|v| v.abs())
            .max()
            .unwrap()
        + 1;
    // Ranked by (route length, distance from the player, distance to the NPC).
    let mut best: Option<((usize, i32, i32), Path)> = None;
    for ring in 0..=radius {
        for dx in -ring..=ring {
            let dy_abs = ring - dx.abs();
            let dys: &[i32] = if dy_abs == 0 {
                &[0]
            } else {
                &[-dy_abs, dy_abs]
            };
            for &dy in dys {
                let t = (px + dx, py + dy);
                let to_npc = distance_to_rect(t, rect);
                if to_npc == 0 || to_npc > reach {
                    continue;
                }
                let walkable = world
                    .collision
                    .flag_at(t.0, t.1, level)
                    .is_some_and(|f| f & (flag::OBJECT | flag::FLOOR_BLOCKED) == 0);
                if !walkable
                    || !within_attack_reach(&world.collision, (t.0, t.1, level), npc, traits)
                {
                    continue;
                }
                let Some(steps) = path_to_tile(&mut world.paths, &world.collision, from, t) else {
                    continue;
                };
                let key = (steps.len(), dx.abs() + dy.abs(), to_npc);
                if best.as_ref().is_none_or(|b| key < b.0) {
                    best = Some((key, steps));
                }
            }
        }
    }
    best.map(|b| b.1)
}

/// `startNpcAttack`: target the NPC and walk into reach. False when no route exists.
pub(crate) fn start_npc_attack(world: &mut World, id: u32, npc: u32, run: bool) -> bool {
    let Some(n) = world.npc_world.npcs.get(&npc) else {
        return false;
    };
    if world.npc_hp(npc) <= 0 || n.dead || !world.combat.npcs.contains_key(&npc) {
        return false;
    }
    let p = world.players.get_mut(&id).expect("live player");
    // replaceInteractionState: resetInteractions, then the new combat intent.
    p.clear_interaction_target();
    if p.npc_combat.is_none() {
        p.clear_interaction();
    }
    p.npc_combat = Some(npc);
    start_attack(world, id, EntityRef::Npc(npc), run)
}

/// Target an NPC or a player and walk into reach. False when no route exists.
pub(crate) fn start_attack(world: &mut World, id: u32, target_ref: EntityRef, run: bool) -> bool {
    with_combat_scope(world, EntityRef::Player(id), |world| {
        start_attack_in_scope(world, id, target_ref, run)
    })
}

fn start_attack_in_scope(world: &mut World, id: u32, target_ref: EntityRef, run: bool) -> bool {
    let target = match target_ref {
        EntityRef::Npc(npc) => {
            let Some(n) = world.npc_world.npcs.get(&npc) else {
                return false;
            };
            let a = &n.actor;
            (a.tile_x, a.tile_y, a.level, a.size.max(1))
        }
        EntityRef::Player(other) => {
            let Some(t) = world.players.get(&other) else {
                return false;
            };
            let a = &t.actor;
            (a.tile_x, a.tile_y, a.level, 1)
        }
    };
    crate::equip::refresh(world, id);
    let p = world.players.get_mut(&id).expect("live player");
    if let EntityRef::Player(other) = target_ref {
        p.clear_interaction();
        p.npc_combat = None;
        p.pending_walk = None;
        p.walk_destination = None;
        p.set_interaction(PLAYER_INDEX_OFFSET + i64::from(other));
    }
    let mut traits = p.combat_rules.traits.traits();
    // Initial routing precedes fighter synchronization and must see the same special.
    ready_special_traits(world, id, &mut traits);
    let p = world.players.get_mut(&id).expect("live player");
    // A manual spell walks into spell range.
    if world
        .combat
        .players
        .get(&id)
        .is_some_and(|f| f.manual_spell.is_some())
    {
        traits.kind = AttackType::Magic;
        traits.range = traits.range.max(world.rules.constants.combat.spell_range);
    }
    world.combat_routes.remove(&EntityRef::Player(id));
    if let Some(f) = world.combat.players.get_mut(&id) {
        f.target = Some(target_ref);
    }
    let a = &p.actor;
    let from = (a.tile_x, a.tile_y, a.level);
    if within_attack_reach(&world.collision, from, target, &traits) {
        p.actor.clear_path();
        return true;
    }
    if let Some(steps) = route_to_line_of_sight(world, from, target, &traits) {
        let p = world.players.get_mut(&id).unwrap();
        match steps.is_empty() {
            true => p.actor.clear_path(),
            false => p.actor.set_path(&steps, run),
        }
        return true;
    }
    let strategy = player_strategy(target.0, target.1, target.3, &traits);
    let steps = strategy_path(
        &mut world.paths,
        &world.collision,
        from,
        (target.0, target.1),
        1,
        strategy,
    );
    let p = world.players.get_mut(&id).unwrap();
    match steps {
        Some(steps) if steps.is_empty() => {
            p.actor.clear_path();
            true
        }
        Some(steps) => {
            p.actor.set_path(&steps, run);
            true
        }
        // No route into reach (behind a fence): walk toward the target's tile instead.
        None => {
            let to = (target.0, target.1);
            match path_to_tile(&mut world.paths, &world.collision, from, to) {
                Some(steps) if !steps.is_empty() => {
                    world
                        .players
                        .get_mut(&id)
                        .unwrap()
                        .actor
                        .set_path(&steps, run);
                    true
                }
                _ => false,
            }
        }
    }
}

/// The route strategy a player pursues a target with (`routePlayer`).
fn player_strategy(x: i32, y: i32, size: i32, traits: &Traits) -> RouteStrategy {
    let range = traits.range.max(1);
    match traits.kind {
        AttackType::Melee if range <= 1 => cardinal_adjacent(x, y, size),
        AttackType::Melee => RouteStrategy::RectWithinRange {
            x,
            y,
            width: size,
            height: size,
            range,
        },
        _ => RouteStrategy::RectLineOfSight {
            x,
            y,
            width: size,
            height: size,
            range,
        },
    }
}

type Path = Vec<(i32, i32)>;

/// Paths planned during the combat tick; `None` is a cleared path.
type Planned = BTreeMap<EntityRef, Option<(Vec<(i32, i32)>, bool)>>;

/// The world, tick and content during the combat tick, shared by routing and the script
/// hooks. `world.combat` is empty while kit-combat runs; a script hook lends it back.
struct Lent<'w> {
    world: &'w mut World,
    ctx: &'w mut TickContext,
    content: &'w mut dyn Content,
}

/// Routing and reach for kit-combat over the world's collision. Paths it plans are applied
/// to the actors after the tick, in interaction order.
struct SimReach<'a, 'w> {
    lent: &'a RefCell<Lent<'w>>,
    /// Run toggle per player (`isRunActive`).
    run: BTreeMap<u32, bool>,
    /// Planned paths, `None` for a cleared one.
    planned: Planned,
}

fn with_combat_scope<T>(world: &mut World, who: EntityRef, f: impl FnOnce(&mut World) -> T) -> T {
    let previous = world.collision.scope();
    match who {
        EntityRef::Player(id) => crate::entities::read_view(world, Some(id)),
        EntityRef::Npc(id) => {
            let scope = crate::entities::npc_collision_scope(world, id);
            world.collision.set_scope(scope);
        }
    }
    let result = f(world);
    world.collision.set_scope(previous);
    result
}

impl SimReach<'_, '_> {
    /// Keep a moving pursuit only while its queued unit steps remain traversable.
    /// Unrelated edits and newly opened shortcuts do not disturb a valid route.
    fn cached_path_clear(&self, who: EntityRef) -> bool {
        with_combat_scope(self.lent.borrow_mut().world, who, |world| {
            let actor = match who {
                EntityRef::Player(id) => world.players.get(&id).map(|p| &p.actor),
                EntityRef::Npc(id) => world.npc_world.npcs.get(&id).map(|n| &n.actor),
            };
            let Some(actor) = actor.filter(|a| a.has_path()) else {
                return false;
            };
            let (mut x, mut y) = (actor.tile_x, actor.tile_y);
            for (tx, ty) in actor.queue.waypoints() {
                if (tx, ty) == (x, y) {
                    continue;
                }
                if (i64::from(tx) - i64::from(x)).abs() > 1
                    || (i64::from(ty) - i64::from(y)).abs() > 1
                    || !kit_world::can_actor_step(
                        &world.collision,
                        x,
                        y,
                        tx,
                        ty,
                        actor.level,
                        actor.size,
                    )
                {
                    return false;
                }
                (x, y) = (tx, ty);
            }
            true
        })
    }

    fn route_player(&mut self, who: EntityRef, a: &Fighter, t: &Fighter, traits: &Traits) -> bool {
        let EntityRef::Player(id) = who else {
            return false;
        };
        let strategy = player_strategy(t.x, t.y, t.size.max(1), traits);
        let mut lent = self.lent.borrow_mut();
        let w = &mut *lent.world;
        with_combat_scope(w, who, |w| {
            // Range ignores walls; a halberd needs a clear walk to the target.
            if traits.kind == AttackType::Melee && traits.range > 1 {
                let target = (t.x, t.y, t.level, t.size.max(1));
                if let Some(steps) = route_to_line_of_sight(w, (a.x, a.y, a.level), target, traits)
                    .filter(|s| !s.is_empty())
                {
                    let run = self.run.get(&id).copied().unwrap_or(false);
                    self.planned.insert(who, Some((steps, run)));
                    return true;
                }
            }
            match strategy_path(
                &mut w.paths,
                &w.collision,
                (a.x, a.y, a.level),
                (t.x, t.y),
                a.size.max(1),
                strategy,
            ) {
                Some(steps) if !steps.is_empty() => {
                    let run = self.run.get(&id).copied().unwrap_or(false);
                    self.planned.insert(who, Some((steps, run)));
                    true
                }
                _ => false,
            }
        })
    }

    fn route_npc(&mut self, who: EntityRef, a: &Fighter, t: &Fighter, traits: &Traits) -> bool {
        // An NPC under a player who is busy fighting does not compete for the tile.
        let overlapping =
            a.x < t.x + t.size && t.x < a.x + a.size && a.y < t.y + t.size && t.y < a.y + a.size;
        if t.is_player() && t.target.is_some() && overlapping {
            self.planned.insert(who, None);
            return false;
        }
        let dest = if traits.kind == AttackType::Melee && traits.range <= 1 {
            nearest_cardinal_approach(a, t)
        } else {
            (t.x + t.size.max(1) / 2, t.y + t.size.max(1) / 2)
        };
        let step = with_combat_scope(self.lent.borrow_mut().world, who, |world| {
            npc_step(
                &world.collision,
                a.x,
                a.y,
                dest.0,
                dest.1,
                a.level,
                a.size.max(1),
            )
        });
        match step {
            Some(step) => {
                self.planned.insert(who, Some((vec![step], false)));
                true
            }
            None => false,
        }
    }
}

/// `nearestCardinalApproachTile`: the closest tile beside the target, west/east columns first.
fn nearest_cardinal_approach(a: &Fighter, t: &Fighter) -> (i32, i32) {
    let (asz, tsz) = (a.size.max(1), t.size.max(1));
    let mut candidates = Vec::new();
    for y in t.y - asz + 1..t.y + tsz {
        candidates.push((t.x - asz, y));
        candidates.push((t.x + tsz, y));
    }
    for x in t.x - asz + 1..t.x + tsz {
        candidates.push((x, t.y - asz));
        candidates.push((x, t.y + tsz));
    }
    let mut best = candidates.first().copied().unwrap_or((t.x, t.y));
    let mut best_d = i32::MAX;
    for c in candidates {
        let d = (c.0 - a.x).abs().max((c.1 - a.y).abs());
        if d < best_d {
            (best, best_d) = (c, d);
        }
    }
    best
}

impl Reach for SimReach<'_, '_> {
    fn edge_blocked(&self, who: EntityRef, from: (i32, i32), to: (i32, i32), level: i32) -> bool {
        with_combat_scope(self.lent.borrow_mut().world, who, |world| {
            edge_blocked(&world.collision, from, to, level)
        })
    }

    fn projectile_clear(
        &self,
        who: EntityRef,
        from: (i32, i32),
        to: (i32, i32),
        level: i32,
    ) -> bool {
        with_combat_scope(self.lent.borrow_mut().world, who, |world| {
            projectile_clear(&world.collision, from, to, level)
        })
    }

    fn route(&mut self, who: EntityRef, a: &Fighter, t: &Fighter, traits: &Traits) -> bool {
        let Some(target) = a.target else {
            return false;
        };
        let scope = with_combat_scope(self.lent.borrow_mut().world, who, |world| {
            world.collision.scope()
        });
        let state = RouteState {
            scope: Some(scope),
            target,
            x: t.x,
            y: t.y,
            level: t.level,
            range: traits.range.max(1),
            kind: kind_id(traits.kind),
        };
        let cached = self.lent.borrow().world.combat_routes.get(&who).copied();
        let invalid_path = cached == Some(state) && a.moving && !self.cached_path_clear(who);
        if cached == Some(state) && a.moving && !invalid_path {
            return true;
        }
        let scope_changed = cached.is_some_and(|old| old.scope != state.scope);
        let routed = if a.is_player() {
            self.route_player(who, a, t, traits)
        } else {
            self.route_npc(who, a, t, traits)
        };
        let routes = &mut self.lent.borrow_mut().world.combat_routes;
        if routed {
            routes.insert(who, state);
        } else {
            routes.remove(&who);
            if scope_changed || invalid_path {
                self.planned.insert(who, None);
            }
        }
        routed
    }
}

/// The worn ammunition, for specials that read it.
fn ammo_item(p: &crate::world::Player, slot: usize) -> Option<i32> {
    p.record
        .equipment
        .items
        .get(slot)
        .copied()
        .filter(|&a| a > 0)
}

/// `edgeHasWallBetween` for two adjacent tiles.
fn edge_blocked(collision: &CollisionWorld, from: (i32, i32), to: (i32, i32), level: i32) -> bool {
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    if dx.abs() + dy.abs() != 1 {
        return false;
    }
    let a = collision.flag_at(from.0, from.1, level).unwrap_or(-1);
    let b = collision.flag_at(to.0, to.1, level).unwrap_or(-1);
    let (wa, wb) = match (dx, dy) {
        (1, 0) => (flag::WALL_EAST, flag::WALL_WEST),
        (-1, 0) => (flag::WALL_WEST, flag::WALL_EAST),
        (0, 1) => (flag::WALL_NORTH, flag::WALL_SOUTH),
        _ => (flag::WALL_SOUTH, flag::WALL_NORTH),
    };
    a & wa != 0 || b & wb != 0
}

/// Resolve every chance trial before selecting a single attack-delay change.
fn roll_delay_proc(chance: f64, rolls: u32, delta: i32, rng: &mut Mulberry32) -> i32 {
    if !chance.is_finite()
        || !(0.0..=1.0).contains(&chance)
        || chance == 0.0
        || rolls == 0
        || rolls > 32
        || delta == 0
    {
        return 0;
    }
    let mut active = false;
    for _ in 0..rolls {
        active |= rng.random() < chance;
    }
    if active { delta } else { 0 }
}

fn combat_actor_facts(world: &World, who: EntityRef, fighter: &Fighter) -> Option<Json> {
    // The combat engine owns the live fighter maps while rolling. World NPC
    // health lookups would see spawn defaults during that borrow, not live HP.
    let health = json!({"current":fighter.hp,"max":fighter.hp_max});
    let mut facts = match who {
        EntityRef::Player(id) => world.players.get(&id).map(|p| {
            json!({
                "kind":"player","id":id,
                "health":health,
                "runEnergy":{"current":p.actor.run_energy,"max":kit_world::RUN_ENERGY_MAX},
                "inventory":p.record.inventory.slots.iter()
                    .filter(|s| s.item > 0 && s.qty > 0)
                    .map(|s| json!({"itemId":s.item,"quantity":s.qty})).collect::<Vec<_>>(),
                "equipment":p.record.equipment.items.iter().enumerate()
                    .filter(|(slot,item)| **item > 0 && p.record.equipment.qty[*slot] > 0)
                    .map(|(slot,item)| {
                        let state=p.record.equipment.states.get(slot).copied().flatten();
                        let mut facts=json!({"slot":slot,"itemId":item,"quantity":p.record.equipment.qty[slot],
                            "charges":state.map_or_else(|| p.record.equipment.charges(*item), |state| state.charges)});
                        if let Some(state)=crate::dispatch::state_json(&state) { facts["state"]=state; }
                        facts
                    })
                    .collect::<Vec<_>>()
            })
        }),
        EntityRef::Npc(id) => world
            .npcs
            .get(&id)
            .map(|n| json!({"kind":"npc","id":id,"typeId":n.spawn.type_id,"species":target_traits(world,who).0,
                "health":health})),
    }?;
    let (levels, bonuses) = match &fighter.stats {
        Stats::Player(p) => (
            [p.attack, p.strength, p.defence, p.ranged, p.magic],
            [
                p.bonuses[0],
                p.bonuses[1],
                p.bonuses[2],
                p.bonuses[3],
                p.bonuses[4],
            ],
        ),
        Stats::Npc(n) => (
            [
                n.attack_level,
                n.strength_level,
                n.defence_level,
                n.ranged_level,
                n.magic_level,
            ],
            [
                n.attack_bonus,
                n.attack_bonus,
                n.attack_bonus,
                n.magic_bonus,
                n.ranged_bonus,
            ],
        ),
    };
    facts["combatLevels"] = json!({"attack":levels[0],"strength":levels[1],"defence":levels[2],"ranged":levels[3],"magic":levels[4]});
    facts["offensiveBonuses"] = json!({"stab":bonuses[0],"slash":bonuses[1],"crush":bonuses[2],"magic":bonuses[3],"ranged":bonuses[4]});
    if let Some(kind) = fighter.overhead {
        facts["protection"] = json!(match kind {
            AttackType::Melee => "melee",
            AttackType::Ranged => "ranged",
            AttackType::Magic => "magic",
        });
    }
    Some(facts)
}

#[derive(Default, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
enum AreaCenter {
    #[default]
    Target,
    Attacker,
}

/// Explicit square area selection authored by a game; absent metadata stays single-target.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct AreaTargets {
    radius: i32,
    #[serde(default)]
    center: AreaCenter,
    max_targets: usize,
    #[serde(default)]
    max_player_targets: Option<usize>,
    #[serde(default)]
    requires_multi_combat: bool,
    #[serde(default)]
    same_kind: bool,
    #[serde(default)]
    target_footprint: bool,
}

/// Line selection shares the square selector's eligibility and cap rules.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct SweepTargets {
    width: i32,
    max_targets: usize,
    #[serde(default)]
    max_player_targets: Option<usize>,
    #[serde(default)]
    requires_multi_combat: bool,
    #[serde(default = "selection_same_kind")]
    same_kind: bool,
}
fn selection_same_kind() -> bool {
    true
}

/// Intersect an integer line segment with a candidate's rectangular footprint
/// without allocating a tile for every offset or overflowing actor coordinates.
fn line_intersects(
    anchor: (i64, i64),
    step: (i64, i64),
    half: i64,
    origin: (i64, i64),
    size: i64,
) -> bool {
    let (mut low, mut high) = (-half, half);
    for (anchor, step, min) in [(anchor.0, step.0, origin.0), (anchor.1, step.1, origin.1)] {
        let max = min + size - 1;
        match step {
            0 if anchor < min || anchor > max => return false,
            1 => {
                low = low.max(min - anchor);
                high = high.min(max - anchor);
            }
            -1 => {
                low = low.max(anchor - max);
                high = high.min(anchor - min);
            }
            _ => {}
        }
    }
    low <= high
}

struct ScriptHooks<'a, 'w> {
    applied: Vec<(kit_combat::AppliedHit, Json)>,
    lent: &'a RefCell<Lent<'w>>,
    /// Player ids by combat pid, to find the caster of a roll.
    by_pid: BTreeMap<u32, u32>,
    launch_attacker: Option<Json>,
    /// Charge eligibility belongs to the paid attack, including post-payment area rolls.
    launch_area_charged: bool,
}

impl ScriptHooks<'_, '_> {
    fn applied_hit_facts(
        &self,
        combat: &CombatWorld,
        hit: &kit_combat::AppliedHit,
    ) -> Option<Json> {
        let attack = &hit.pending.attack;
        if !self.allow_hit(&hit.pending) || combat.get(attack.attacker).is_none_or(|f| f.hp <= 0) {
            return None;
        }
        let Ok(attacker) = serde_json::from_slice::<Json>(&attack.launch_data) else {
            return None;
        };
        let (kind, id) = match attack.attacker {
            EntityRef::Player(id) => ("player", id),
            EntityRef::Npc(id) => ("npc", id),
        };
        if attacker["kind"] != kind || attacker["id"] != id {
            return None;
        }
        let lent = self.lent.borrow();
        let world = &*lent.world;
        let target = combat
            .get(attack.target)
            .and_then(|f| combat_actor_facts(world, attack.target, f))?;
        let mut facts = json!({"attacker":attacker,"target":target,"tick":attack.clock,"appliedTick":hit.clock,
            "attackType":match attack.traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "damageType":match hit.pending.attack_type {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "landed":hit.pending.landed,"damage":hit.amount,"rolledDamage":hit.pending.damage,"maxHit":hit.pending.max_hit});
        if let Some(spell) = attack.traits.spell {
            facts["spellId"] = json!(spell);
        }
        if let Some(weapon) = attack.traits.weapon {
            facts["weaponId"] = json!(weapon);
        }
        Some(facts)
    }

    fn life_leech(
        &self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        hit: &kit_combat::AppliedHit,
    ) {
        if hit.amount <= 0 {
            return;
        }
        let Some(facts) = self.applied_hit_facts(combat, hit) else {
            return;
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        let Some((chance, fraction)) = content.combat_life_leech(world, ctx, facts) else {
            return;
        };
        if chance <= 0.0 || fraction <= 0.0 || rng.random() >= chance {
            return;
        }
        if let Some(f) = combat
            .get_mut(hit.pending.attack.attacker)
            .filter(|f| f.hp > 0)
        {
            let amount = (hit.amount as f64 * fraction).floor() as i64;
            f.hp += amount.min(i64::from(f.hp_max).saturating_sub(i64::from(f.hp)).max(0)) as i32;
        }
    }

    /// Apply a bounded, content-selected skill drain against a living player.
    fn target_skill_drain(
        &self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        hit: &kit_combat::AppliedHit,
    ) {
        let EntityRef::Player(id) = hit.pending.attack.target else {
            return;
        };
        let Some(fighter) = combat.players.get(&id).filter(|f| f.hp > 0) else {
            return;
        };
        let Stats::Player(stats) = &fighter.stats else {
            return;
        };
        let Some(mut facts) = self.applied_hit_facts(combat, hit) else {
            return;
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        let ids = &world.rules.ids.skills;
        let roles = [
            (ids.attack, stats.attack),
            (ids.strength, stats.strength),
            (ids.defence, stats.defence),
            (ids.ranged, stats.ranged),
            (ids.magic, stats.magic),
        ];
        let Some(player) = world.players.get(&id) else {
            return;
        };
        let levels: Vec<_> = player
            .record
            .skills
            .skills
            .iter()
            .enumerate()
            .map(|(id, skill)| {
                let current = if id == ids.hitpoints {
                    i64::from(fighter.hp)
                } else {
                    roles.iter().find(|(index, _)| *index == id).map_or_else(
                        || {
                            player
                                .record
                                .skills
                                .current_level(&world.rules.items.skills, id)
                        },
                        |(_, level)| i64::from(*level),
                    )
                };
                json!({"id":id,"current":current.max(0),"base":skill.base})
            })
            .collect();
        facts["targetSkills"] = json!(levels);
        let Some((chance, skill, amount)) = content.combat_target_skill_drain(world, ctx, facts)
        else {
            return;
        };
        if chance <= 0.0 || amount <= 0 || rng.random() >= chance {
            return;
        }
        let Some(current) = levels.get(skill).and_then(|s| s["current"].as_i64()) else {
            return;
        };
        let minimum = world.rules.items.skills.min_level[skill];
        let after = current.saturating_sub(amount).max(minimum.min(current));
        if after == current {
            return;
        }
        let Some(player) = world.players.get_mut(&id) else {
            return;
        };
        player
            .record
            .skills
            .set_boost(&world.rules.items.skills, skill, after);
        if let Some(Stats::Player(stats)) = combat.players.get_mut(&id).map(|f| &mut f.stats) {
            let ids = &world.rules.ids.skills;
            if skill == ids.attack {
                stats.attack = after as i32;
            }
            if skill == ids.strength {
                stats.strength = after as i32;
            }
            if skill == ids.defence {
                stats.defence = after as i32;
            }
            if skill == ids.ranged {
                stats.ranged = after as i32;
            }
            if skill == ids.magic {
                stats.magic = after as i32;
            }
        }
        world.skill_changed(id, skill);
    }

    fn target_run_energy_drain(
        &self,
        combat: &CombatWorld,
        rng: &mut Mulberry32,
        hit: &kit_combat::AppliedHit,
    ) {
        let EntityRef::Player(id) = hit.pending.attack.target else {
            return;
        };
        if combat.players.get(&id).is_none_or(|f| f.hp <= 0) {
            return;
        }
        let Some(facts) = self.applied_hit_facts(combat, hit) else {
            return;
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        let Some((chance, amount)) = content.combat_target_run_energy_drain(world, ctx, facts)
        else {
            return;
        };
        if chance <= 0.0 || amount <= 0 || rng.random() >= chance {
            return;
        }
        if let Some(player) = world.players.get_mut(&id) {
            let after = i64::from(player.actor.run_energy)
                .saturating_sub(amount)
                .max(0) as i32;
            if after != player.actor.run_energy {
                player.actor.run_energy = after;
                player.energy_dirty = true;
            }
        }
    }

    /// Runs `f` with the live combat world and random stream back in the world.
    fn lend<R>(
        &self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        f: impl FnOnce(&mut dyn Content, &mut World, &mut TickContext) -> R,
    ) -> R {
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        std::mem::swap(&mut world.combat, combat);
        std::mem::swap(&mut ctx.rng, rng);
        let r = f(&mut **content, world, ctx);
        std::mem::swap(&mut world.combat, combat);
        std::mem::swap(&mut ctx.rng, rng);
        r
    }
}

fn entity_json(e: EntityRef) -> Json {
    match e {
        EntityRef::Player(id) => json!({ "type": "player", "id": id }),
        EntityRef::Npc(id) => json!({ "type": "npc", "id": id }),
    }
}

/// `CombatAttack` as data.
fn attack_json(a: &Attack) -> Json {
    let t = &a.traits;
    let kind = match t.kind {
        AttackType::Melee => "melee",
        AttackType::Ranged => "ranged",
        AttackType::Magic => "magic",
    };
    json!({
        "attacker": entity_json(a.attacker),
        "target": entity_json(a.target),
        "attackClock": a.clock,
        "traits": {
            "type": kind,
            "style": t.style.map(|s| format!("{s:?}").to_lowercase()),
            "rangeTiles": t.range,
            "speedTicks": t.speed,
            "weaponId": t.weapon,
            "spellId": t.spell,
            "specialAttack": t.special,
            "autocast": t.autocast,
        },
    })
}

/// A spell roll as the ruleset reads it.
struct Roll<'h, 'a, 'w> {
    hooks: &'h ScriptHooks<'a, 'w>,
    attacker: Option<u32>,
    target: EntityRef,
}

impl crate::SpellRoll for Roll<'_, '_, '_> {
    fn world(&self) -> std::cell::Ref<'_, World> {
        std::cell::Ref::map(self.hooks.lent.borrow(), |l| &*l.world)
    }

    fn provider(&self, provider: crate::providers::Provider, args: &[Json]) -> Option<Json> {
        self.hooks.provider(provider, args)
    }

    fn attacker(&self) -> Option<u32> {
        self.attacker
    }

    fn npc_target(&self) -> Option<u32> {
        match (self.attacker, self.target) {
            (Some(_), EntityRef::Npc(id)) => Some(id),
            _ => None,
        }
    }
}

impl ScriptHooks<'_, '_> {
    fn player_npc_attack_permitted(&mut self, combat: &mut CombatWorld, attack: &Attack) -> bool {
        let (EntityRef::Player(player), EntityRef::Npc(npc)) = (attack.attacker, attack.target)
        else {
            return true;
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        std::mem::swap(&mut world.combat, combat);
        let failure = content.player_npc_attack_failure(
            world,
            ctx,
            player,
            npc,
            attack.traits.kind,
            attack.traits.spell,
        );
        if let Some(text) = &failure {
            // Only the attempted interaction belongs to this refusal. Policies
            // cannot write, but native implementations may replace/retarget actors.
            let lifetimes = [attack.attacker, attack.target]
                .map(|who| *world.content.combat_lifetimes.get(&who).unwrap_or(&0));
            if attack.lifetimes == Some(lifetimes)
                && !lifetimes.contains(&u64::MAX)
                && world.combat.players.get(&player).is_some_and(|f| {
                    f.target == Some(attack.target)
                        || (f.target.is_none()
                            && attack.traits.spell.is_some()
                            && !attack.traits.autocast)
                })
            {
                let f = world.combat.players.get_mut(&player).unwrap();
                f.target = None;
                f.manual_spell = None;
                if let Some(p) = world.players.get_mut(&player) {
                    p.npc_combat = None;
                    p.clear_interaction_target();
                    p.actor.clear_path();
                }
                world.combat_routes.remove(&attack.attacker);
                if !text.is_empty() {
                    crate::messages::chat(world, player, text);
                }
            }
        }
        std::mem::swap(&mut world.combat, combat);
        failure.is_none()
    }

    fn player_of(&self, f: &Fighter) -> Option<u32> {
        matches!(f.stats, Stats::Player(_))
            .then(|| self.by_pid.get(&f.pid).copied())
            .flatten()
    }
}

impl ScriptHooks<'_, '_> {
    /// A pack provider member, called mid-roll.
    fn provider(&self, provider: crate::providers::Provider, args: &[Json]) -> Option<Json> {
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        content.provider_call(world, ctx, provider, args)
    }

    /// `matchingElementalWeakness`: the severity when the spell's element is the NPC's weakness.
    fn weakness(&self, ctx: &RollCtx) -> i64 {
        let lent = self.lent.borrow();
        let w = &lent.world;
        let element = ctx
            .traits
            .spell
            .and_then(|s| w.rules.spells.get(&s)?.element.as_deref());
        let (EntityRef::Npc(npc), Some(element)) = (ctx.target_ref, element) else {
            return 0;
        };
        let t = w
            .npcs
            .get(&npc)
            .and_then(|n| w.rules.npc_types.get(&n.spawn.type_id));
        let weak = t.map(|t| &t.combat["elementalWeakness"]);
        match weak {
            Some(v) if v["element"].as_str() == Some(element) => {
                v["severity"].as_i64().unwrap_or(0).max(0)
            }
            _ => 0,
        }
    }

    /// The declared weapon bonus for this target, using pre-payment charge eligibility.
    fn area_bonus(&self, ctx: &RollCtx) -> i64 {
        let (EntityRef::Npc(npc), Some(weapon)) = (ctx.target_ref, ctx.traits.weapon) else {
            return 0;
        };
        if !self.launch_area_charged || self.player_of(ctx.attacker).is_none() {
            return 0;
        }

        {
            let lent = self.lent.borrow();
            let w = &lent.world;
            let a = w.npc_world.npcs.get(&npc).map(|n| &n.actor);
            let at = a.map(|a| (i64::from(a.tile_x), i64::from(a.tile_y), i64::from(a.level)));
            let bonus = w.rules.area_weapon_bonuses.get(&weapon);
            match (bonus, at) {
                (Some(b), Some(at)) if b.covers(w, at) => b.percent,
                _ => 0,
            }
        }
    }
}

impl CombatHooks for ScriptHooks<'_, '_> {
    fn can_prepare_attack(&mut self, combat: &mut CombatWorld, attack: &Attack) -> bool {
        self.player_npc_attack_permitted(combat, attack)
    }
    fn can_launch_attack(&mut self, combat: &mut CombatWorld, attack: &Attack) -> bool {
        self.player_npc_attack_permitted(combat, attack)
    }
    fn actor_combat_level(&self, who: EntityRef) -> Option<i64> {
        let lent = self.lent.borrow();
        let world = &*lent.world;
        let level = match who {
            EntityRef::Player(id) => world.players.get(&id).map(|p| world.combat_level(p)),
            EntityRef::Npc(id) => world
                .npcs
                .get(&id)
                .and_then(|n| world.rules.npc_types.get(&n.spawn.type_id))
                .map(|n| i64::from(n.combat_level)),
        };
        level.filter(|level| *level > 0)
    }
    fn actor_type(&self, who: EntityRef) -> Option<i64> {
        let EntityRef::Npc(id) = who else { return None };
        self.lent
            .borrow()
            .world
            .npcs
            .get(&id)
            .map(|n| n.spawn.type_id)
    }
    fn can_npc_retaliate(&mut self, combat: &mut CombatWorld, npc: u32, player: u32) -> bool {
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        // The policy cannot consume random numbers; lend only the actual combat
        // state so read-only NPC queries see the live target, HP and status.
        std::mem::swap(&mut world.combat, combat);
        let allowed =
            content.npc_target_allowed(world, ctx, npc, player, NpcTargetReason::Retaliation);
        std::mem::swap(&mut world.combat, combat);
        allowed
    }
    fn attack_attempt(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        attack: &Attack,
        manual: bool,
    ) {
        self.lend(combat, rng, |c, w, ctx| {
            c.on_combat_attempt(w, ctx, attack, manual);
            if let (EntityRef::Npc(npc), EntityRef::Player(player)) =
                (attack.attacker, attack.target)
            {
                let lifetimes = [attack.attacker, attack.target]
                    .map(|who| *w.content.combat_lifetimes.get(&who).unwrap_or(&0));
                if attack.lifetimes == Some(lifetimes)
                    && !lifetimes.contains(&u64::MAX)
                    && !c.npc_target_allowed(w, ctx, npc, player, NpcTargetReason::Attack)
                    && w.combat
                        .npcs
                        .get(&npc)
                        .is_some_and(|f| f.target == Some(attack.target))
                {
                    w.combat.npcs.get_mut(&npc).unwrap().target = None;
                    if let Some(n) = w.npc_world.npcs.get_mut(&npc) {
                        n.actor.clear_path();
                        n.in_combat = false;
                    }
                    if let Some(n) = w.npcs.get_mut(&npc) {
                        n.interaction = -1;
                    }
                    w.combat_routes.remove(&EntityRef::Npc(npc));
                }
            }
            if !combat_scene_visible(w, attack.attacker, attack.target)
                && let Some(f) = match attack.attacker {
                    EntityRef::Player(id) => w.combat.players.get_mut(&id),
                    EntityRef::Npc(id) => w.combat.npcs.get_mut(&id),
                }
            {
                f.target = None;
            }
            // Host relocation changes actor geometry immediately; make the
            // post-listener reach check observe it before any attack is paid.
            for who in [attack.attacker, attack.target] {
                let (actor, fighter) = match who {
                    EntityRef::Player(id) => (
                        w.players.get(&id).map(|p| &p.actor),
                        w.combat.players.get_mut(&id),
                    ),
                    EntityRef::Npc(id) => (
                        w.npc_world.npcs.get(&id).map(|n| &n.actor),
                        w.combat.npcs.get_mut(&id),
                    ),
                };
                if let (Some(a), Some(f)) = (actor, fighter) {
                    (f.x, f.y, f.level) = (a.tile_x, a.tile_y, a.level);
                }
            }
        });
    }

    fn minimum_hitpoints(&mut self, player: u32) -> i32 {
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        content.minimum_combat_hitpoints(world, ctx, player)
    }
    fn attack_origin(&self, attacker: EntityRef) -> Option<u64> {
        combat_scene(self.lent.borrow().world, attacker).map(|(view, _)| view as u64)
    }

    fn attack_lifetimes(&self, attacker: EntityRef, target: EntityRef) -> Option<[u64; 2]> {
        let lent = self.lent.borrow();
        let epochs = &lent.world.content.combat_lifetimes;
        let values = [
            *epochs.get(&attacker).unwrap_or(&0),
            *epochs.get(&target).unwrap_or(&0),
        ];
        values.iter().all(|&v| v != u64::MAX).then_some(values)
    }

    fn allow_hit(&self, hit: &kit_combat::PendingHit) -> bool {
        let lent = self.lent.borrow();
        let world = &*lent.world;
        hit.attack.lifetimes.is_some()
            && hit.attack.lifetimes == self.attack_lifetimes(hit.attack.attacker, hit.attack.target)
            && hit.attack.origin.is_some()
            && hit.attack.origin
                == combat_scene(world, hit.attack.attacker).map(|(view, _)| view as u64)
            && combat_scene_visible(world, hit.attack.attacker, hit.attack.target)
    }

    fn capture_launch_data(&mut self, _ctx: &AttackCtx) -> Vec<u8> {
        self.launch_attacker
            .as_ref()
            .and_then(|facts| serde_json::to_vec(facts).ok())
            .unwrap_or_default()
    }

    fn on_attack(&mut self, ctx: &AttackCtx) {
        // Area hits roll after payment. Query the game's charge policy once before
        // payment rather than inspecting the depleted weapon for each secondary.
        self.launch_area_charged = match (ctx.attack.attacker, ctx.attack.traits.weapon) {
            (EntityRef::Player(id), Some(weapon))
                if self
                    .lent
                    .borrow()
                    .world
                    .rules
                    .area_weapon_bonuses
                    .contains_key(&weapon) =>
            {
                self.provider(
                    crate::providers::RUNES_POWERED_CHARGES,
                    &[json!({ "$player": id }), json!(weapon)],
                )
                .and_then(|v| v.as_i64())
                .unwrap_or(1)
                    > 0
            }
            _ => false,
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        self.launch_attacker = combat_actor_facts(world, ctx.attack.attacker, ctx.attacker);
        if let (Some(attacker), Some(target)) = (
            &mut self.launch_attacker,
            combat_actor_facts(world, ctx.attack.target, ctx.target),
        ) {
            let traits = &ctx.attack.traits;
            let mut facts = json!({"attacker":attacker,"target":target,
                "attackType": match traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
                "spellId":traits.spell,"weaponId":traits.weapon,"tick":ctx.attack.clock});
            if traits.spell.is_none() {
                facts.as_object_mut().unwrap().remove("spellId");
            }
            if traits.weapon.is_none() {
                facts.as_object_mut().unwrap().remove("weaponId");
            }
            if let Some(context) = content.combat_launch_context(world, tick, facts) {
                attacker["context"] = context;
            }
        }
    }

    /// The special in the attacker's hands: its energy is spent and the bar turns off.
    fn special_attack(&mut self, ctx: &AttackCtx) -> Option<kit_combat::RollPlan> {
        let EntityRef::Player(id) = ctx.attack.attacker else {
            return None;
        };
        let mut lent = self.lent.borrow_mut();
        let w = &mut *lent.world;
        let s = w.rules.specials.get(&ctx.attack.traits.weapon?)?.clone();
        if w.players.get(&id)?.special_energy < s.cost {
            return None;
        }
        if let Some(text) = crate::special::equipment_refusal(&s, w, id)
            .or_else(|| crate::special::refusal(&s, ctx.target, ctx.attack.clock))
        {
            if !text.is_empty() {
                crate::messages::chat(w, id, &text);
            }
            crate::special::deactivate(w, id);
            return None;
        }
        let p = w.players.get(&id)?;
        let ammo = ammo_item(p, w.rules.items.ammo_slot);
        crate::special::deactivate(w, id);
        let mut plan = s.plan(ammo);
        if plan.physical_damage_stat.is_none() {
            plan.physical_damage_stat = ctx
                .attack
                .traits
                .weapon
                .and_then(|weapon| w.rules.weapon_profiles.get(&weapon))
                .and_then(|p| p.damage_stat());
        }
        crate::special::situational(&s, &mut plan, w, id, ammo, ctx.target);
        Some(plan)
    }

    fn on_attack_committed(&mut self, attack: &Attack) {
        let (EntityRef::Player(id), true, Some(weapon)) =
            (attack.attacker, attack.traits.special, attack.traits.weapon)
        else {
            return;
        };
        let mut lent = self.lent.borrow_mut();
        let world = &mut *lent.world;
        let Some(cost) = world.rules.specials.get(&weapon).map(|s| s.cost) else {
            return;
        };
        if let Some(player) = world.players.get_mut(&id) {
            player.special_energy -= cost;
            crate::services::send_combat_state(world, id);
        }
    }

    fn attack_delay_adjustment(
        &mut self,
        attack: &AttackCtx,
        hits: &[kit_combat::HitEvaluation],
        rng: &mut Mulberry32,
    ) -> i32 {
        if attack.attacker.hp <= 0 {
            return 0;
        }
        let Some(attacker) = serde_json::from_slice::<Json>(&attack.attack.launch_data)
            .ok()
            .filter(|f| {
                let (kind, id) = match attack.attack.attacker {
                    EntityRef::Player(id) => ("player", id),
                    EntityRef::Npc(id) => ("npc", id),
                };
                f["kind"] == kind && f["id"].as_u64() == Some(u64::from(id))
            })
        else {
            return 0;
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        let Some(target) = combat_actor_facts(world, attack.attack.target, attack.target) else {
            return 0;
        };
        let mut facts = json!({"attacker":attacker,"target":target,"tick":attack.attack.clock,
            "attackType":match attack.attack.traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "special":attack.attack.traits.special,"baseDelayTicks":attack.attack.traits.speed,
            "hits":hits.iter().map(|h| json!({"landed":h.landed,"damage":h.damage,"maxHit":h.max_hit})).collect::<Vec<_>>()});
        if let Some(weapon) = attack.attack.traits.weapon {
            facts["weaponId"] = json!(weapon);
        }
        if let Some(spell) = attack.attack.traits.spell {
            facts["spellId"] = json!(spell);
        }
        let Some((chance, rolls, delta)) = content.combat_attack_delay_proc(world, ctx, facts)
        else {
            return 0;
        };
        roll_delay_proc(chance, rolls, delta, rng)
    }

    /// Data-authored NPC attacks and weapon passives on ordinary attacks.
    fn normal_attack(&mut self, ctx: &AttackCtx) -> Option<kit_combat::RollPlan> {
        if let EntityRef::Npc(id) = ctx.attack.attacker {
            let lent = self.lent.borrow();
            let w = &*lent.world;
            let ty = w.npcs.get(&id)?.spawn.type_id;
            return crate::special::normal_roll(
                &w.rules.npc_types.get(&ty)?.combat["normalRoll"],
                0,
            );
        }
        let EntityRef::Player(id) = ctx.attack.attacker else {
            return None;
        };
        // A held weapon's ordinary attack passive does not modify spell casts.
        if ctx.attack.traits.spell.is_some() || ctx.attack.traits.kind == AttackType::Magic {
            return None;
        }
        let lent = self.lent.borrow();
        let w = &*lent.world;
        let slot = crate::special::style_slot(w, id);
        let weapon = ctx.attack.traits.weapon?;
        let mut plan = w
            .rules
            .specials
            .get(&weapon)
            .and_then(|s| s.normal_plan(slot))
            .or_else(|| w.rules.weapon_profiles.get(&weapon)?.normal_plan(slot));
        let roll = w
            .rules
            .specials
            .get(&weapon)
            .map(|s| &s.raw["normalRoll"])
            .filter(|r| r.is_object())
            .or_else(|| {
                w.rules
                    .weapon_profiles
                    .get(&weapon)
                    .map(|p| &p.normal_roll)
                    .filter(|r| r.is_object())
            });
        if let (Some(plan), Some(roll)) = (plan.as_mut(), roll) {
            let ammo = w
                .players
                .get(&id)
                .and_then(|p| ammo_item(p, w.rules.items.ammo_slot));
            crate::special::situational_roll(roll, plan, w, id, ammo, ctx.target);
        }
        if let Some(stat) = w
            .rules
            .weapon_profiles
            .get(&weapon)
            .and_then(|p| p.damage_stat())
        {
            plan.get_or_insert_with(Default::default)
                .physical_damage_stat
                .get_or_insert(stat);
        }
        plan
    }

    fn additional_targets(&mut self, ctx: &AttackCtx, combat: &CombatWorld) -> Vec<EntityRef> {
        let EntityRef::Player(source) = ctx.attack.attacker else {
            return Vec::new();
        };
        let (spec, line) = {
            let lent = self.lent.borrow();
            let w = &*lent.world;
            let area = (ctx.attack.traits.kind == AttackType::Magic)
                .then_some(ctx.attack.traits.spell)
                .flatten()
                .and_then(|spell| w.rules.spells.get(&spell))
                .and_then(|s| s.raw.get("areaTargets"))
                .and_then(|s| serde_json::from_value::<AreaTargets>(s.clone()).ok())
                .or_else(|| {
                    ctx.attack
                        .traits
                        .weapon
                        .filter(|_| ctx.attack.traits.special)
                        .and_then(|weapon| w.rules.specials.get(&weapon))
                        .and_then(|s| {
                            serde_json::from_value::<AreaTargets>(
                                s.raw["roll"]["areaTargets"].clone(),
                            )
                            .ok()
                        })
                });
            if let Some(spec) = area {
                (spec, None)
            } else {
                let Some(s) = ctx
                    .attack
                    .traits
                    .weapon
                    .filter(|_| ctx.attack.traits.special)
                    .and_then(|weapon| w.rules.specials.get(&weapon))
                else {
                    return Vec::new();
                };
                // A large-target extra hit replaces the line sweep.
                if s.raw["roll"]["largeTargetExtraHit"]["minimumSize"]
                    .as_i64()
                    .is_some_and(|min| i64::from(ctx.target.size) >= min)
                {
                    return Vec::new();
                }
                let Ok(sweep) =
                    serde_json::from_value::<SweepTargets>(s.raw["roll"]["sweep"].clone())
                else {
                    return Vec::new();
                };
                if sweep.width <= 0 {
                    return Vec::new();
                }
                let dx = (i64::from(ctx.target.x) - i64::from(ctx.attacker.x)).signum();
                let dy = (i64::from(ctx.target.y) - i64::from(ctx.attacker.y)).signum();
                if (dx, dy) == (0, 0) {
                    return Vec::new();
                }
                (
                    AreaTargets {
                        radius: 0,
                        center: AreaCenter::Target,
                        max_targets: sweep.max_targets,
                        max_player_targets: sweep.max_player_targets,
                        requires_multi_combat: sweep.requires_multi_combat,
                        same_kind: sweep.same_kind,
                        target_footprint: true,
                    },
                    Some(((-dy, dx), i64::from(sweep.width) / 2)),
                )
            }
        };
        if spec.radius < 0 || spec.max_targets <= 1 {
            return Vec::new();
        }
        let candidates = {
            let lent = self.lent.borrow();
            let w = &*lent.world;
            let multi = |f: &Fighter| {
                w.rules
                    .areas
                    .is_multi(f.x.into(), f.y.into(), f.level.into())
            };
            if spec.requires_multi_combat && (!multi(ctx.attacker) || !multi(ctx.target)) {
                return Vec::new();
            }
            let mut candidates = Vec::new();
            for target in combat
                .players
                .keys()
                .copied()
                .map(EntityRef::Player)
                .chain(combat.npcs.keys().copied().map(EntityRef::Npc))
            {
                let Some(f) = combat.get(target) else {
                    continue;
                };
                if target == ctx.attack.attacker
                    || target == ctx.attack.target
                    || f.hp <= 0
                    || f.level != ctx.target.level
                    || (spec.same_kind
                        && std::mem::discriminant(&target)
                            != std::mem::discriminant(&ctx.attack.target))
                {
                    continue;
                }
                // The declared source or primary anchor is its root tile.
                // Candidates can intersect by root tile or full footprint.
                let size = if spec.target_footprint {
                    i64::from(f.size.max(1))
                } else {
                    1
                };
                let radius = i64::from(spec.radius);
                let center = match spec.center {
                    AreaCenter::Target => ctx.target,
                    AreaCenter::Attacker => ctx.attacker,
                };
                let (x, y, tx, ty) = (
                    i64::from(f.x),
                    i64::from(f.y),
                    i64::from(center.x),
                    i64::from(center.y),
                );
                let intersects = if let Some((step, half)) = line {
                    line_intersects((tx, ty), step, half, (x, y), size)
                } else {
                    x <= tx + radius
                        && x + size > tx - radius
                        && y <= ty + radius
                        && y + size > ty - radius
                };
                if !intersects {
                    continue;
                }
                if !combat_scene_visible(w, ctx.attack.attacker, target)
                    || (spec.requires_multi_combat && !multi(f))
                {
                    continue;
                }
                if let EntityRef::Npc(id) = target {
                    let attackable = w
                        .npcs
                        .get(&id)
                        .and_then(|n| w.rules.npc_types.get(&n.spawn.type_id))
                        .is_some_and(|n| {
                            n.options
                                .iter()
                                .flatten()
                                .any(|o| crate::ids::has_op(&w.rules.ids.attack_ops, o))
                        });
                    if !attackable {
                        continue;
                    }
                }
                candidates.push(target);
            }
            candidates
        };
        let mut selected = Vec::new();
        let mut players = usize::from(matches!(ctx.attack.target, EntityRef::Player(_)));
        for target in candidates {
            if let EntityRef::Player(id) = target {
                if spec.max_player_targets.is_some_and(|max| players >= max) {
                    continue;
                }
                let mut lent = self.lent.borrow_mut();
                let Lent {
                    world,
                    ctx: tick,
                    content,
                } = &mut *lent;
                if crate::pvp::refusal(world, tick, &mut **content, source, id, true).is_some() {
                    continue;
                }
            }
            players += usize::from(matches!(target, EntityRef::Player(_)));
            selected.push(target);
            if selected.len() >= spec.max_targets.saturating_sub(1) {
                break;
            }
        }
        selected
    }

    /// An enchanted bolt's roll: on a proc the shot takes the bolt's plan changes.
    fn attack_effect(
        &mut self,
        ctx: &AttackCtx,
        plan: Option<kit_combat::RollPlan>,
        rng: &mut Mulberry32,
    ) -> Option<kit_combat::RollPlan> {
        let plan = match ctx.attack.attacker {
            EntityRef::Player(id) => crate::special::next_attack_buff(
                self.lent.borrow_mut().world,
                id,
                ctx.attack.traits.kind,
                ctx.attack.target,
                plan,
            ),
            EntityRef::Npc(_) => plan,
        };
        let (EntityRef::Player(id), AttackType::Ranged, Some((ammo, _))) = (
            ctx.attack.attacker,
            ctx.attack.traits.kind,
            ctx.attacker.ammo,
        ) else {
            return plan;
        };
        let lent = self.lent.borrow();
        let w = &lent.world;
        let Some(e) = w.rules.ammo_effects.get(&ammo) else {
            return plan;
        };
        let special = (ctx.attack.traits.special)
            .then(|| {
                ctx.attack
                    .traits
                    .weapon
                    .and_then(|s| w.rules.specials.get(&s))
            })
            .flatten();
        let roll = special.map(|s| &s.raw["roll"]);
        let sure = roll.is_some_and(|r| r["guaranteedAmmoEffect"] == true);
        let times = roll.and_then(|r| r["ammoEffectChanceMultiplier"].as_f64());
        let (species, worn) = target_traits(w, ctx.attack.target);
        if (e.immune_species.iter()).any(|s| species.contains(s))
            || e.immune_worn.iter().any(|i| worn.contains(i))
        {
            return plan;
        }
        let chance = match ctx.attack.target {
            EntityRef::Player(_) => e.pvp_chance.unwrap_or(e.chance),
            EntityRef::Npc(_) => e.chance,
        };
        let boost = (w.rules.ammo_chance_boost)
            .filter(|&(varbit, _)| {
                let p = w.players.get(&id);
                p.is_some_and(|p| p.record.vars.varbit(&w.rules.items, varbit) != 0)
            })
            .map_or(1.0, |(_, m)| m);
        if !sure && rng.random() >= (chance * boost * times.unwrap_or(1.0)).min(1.0) {
            return plan;
        }
        let mut p = plan.unwrap_or_default();
        p.effect = Some(ammo);
        p.guaranteed_hit |= e.guaranteed_hit;
        if e.damage_multiplier != 1.0 {
            if p.damage_stages.is_empty() {
                p.damage_multiplier *= e.damage_multiplier;
            } else {
                p.damage_stages.push((e.damage_multiplier, false));
            }
        }
        let ranged = w.players.get(&id).map_or(0, |p| {
            let skills = &w.rules.items.skills;
            p.record
                .skills
                .current_level(skills, w.rules.ids.skills.ranged)
        });
        let share = match &e.species_bonus {
            Some((on, share)) if on.iter().any(|s| species.contains(s)) => *share,
            _ => e.ranged_level_bonus,
        };
        let bonus = (ranged as f64 * share).floor() as i64;
        (p.min_damage_bonus, p.max_damage_bonus) =
            (p.min_damage_bonus + bonus, p.max_damage_bonus + bonus);
        if let Some((share, cap)) = e.target_hitpoints {
            p.max_hit_override = Some(((f64::from(ctx.target.hp) * share).floor() as i64).min(cap));
            (p.min_damage_multiplier, p.max_damage_multiplier) = (1.0, 1.0);
            p.damage_multiplier = 1.0;
            p.damage_stages.clear();
        }
        Some(p)
    }

    fn incoming_damage(&mut self, hit: &kit_combat::PendingHit, _: &Fighter, damage: i64) -> i64 {
        match (hit.attack.target, hit.attack_type) {
            (EntityRef::Player(id), AttackType::Melee) => {
                let lent = self.lent.borrow();
                crate::special::incoming_melee(lent.world, id, hit.reveal.max(0) as u64, damage)
            }
            (EntityRef::Npc(id), kind) => {
                let lent = self.lent.borrow();
                let w = &lent.world;
                (w.npcs.get(&id))
                    .and_then(|n| w.rules.npc_types.get(&n.spawn.type_id))
                    .map_or(damage, |t| t.damage_taken(kind, damage))
            }
            _ => damage,
        }
    }

    fn accuracy_proc(&mut self, ctx: &RollCtx, rng: &mut Mulberry32) -> kit_combat::Proc {
        let Some(attacker) = &self.launch_attacker else {
            return Default::default();
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        let Some(target) = combat_actor_facts(world, ctx.target_ref, ctx.target) else {
            return Default::default();
        };
        let mut facts = json!({"attacker":attacker,"target":target,
            "attackType":match ctx.traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "tick":ctx.attack_clock});
        if let Some(spell) = ctx.traits.spell {
            facts["spellId"] = json!(spell);
        }
        if let Some(weapon) = ctx.traits.weapon {
            facts["weaponId"] = json!(weapon);
        }
        match content.combat_accuracy_proc(world, tick, facts) {
            Some((chance, proc)) if chance > 0.0 && rng.random() < chance => proc,
            _ => Default::default(),
        }
    }

    fn damage_range(&mut self, ctx: &RollCtx, base_max: i64, min: i64, max: i64) -> (i64, i64) {
        let Some(attacker) = &self.launch_attacker else {
            return (min, max);
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        let Some(target) = combat_actor_facts(world, ctx.target_ref, ctx.target) else {
            return (min, max);
        };
        let mut facts = json!({"attacker":attacker,"target":target,
            "attackType":match ctx.traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "tick":ctx.attack_clock,"baseMaxHit":base_max,"minHit":min,"maxHit":max});
        if let Some(spell) = ctx.traits.spell {
            facts["spellId"] = json!(spell);
        }
        if let Some(weapon) = ctx.traits.weapon {
            facts["weaponId"] = json!(weapon);
        }
        content.combat_damage_range(world, tick, facts, min, max)
    }

    fn transform_roll(
        &mut self,
        ctx: &RollCtx,
        landed: bool,
        damage: &mut i64,
        max_hit: &mut i64,
        _rng: &mut Mulberry32,
    ) {
        let Some(attacker) = &self.launch_attacker else {
            return;
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        let Some(target) = combat_actor_facts(world, ctx.target_ref, ctx.target) else {
            return;
        };
        let mut facts = json!({"attacker":attacker,"target":target,
            "attackType":match ctx.traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "tick":ctx.attack_clock,"landed":landed,"damage":*damage,"maxHit":*max_hit});
        if let Some(spell) = ctx.traits.spell {
            facts["spellId"] = json!(spell);
        }
        if let Some(weapon) = ctx.traits.weapon {
            facts["weaponId"] = json!(weapon);
        }
        content.adjust_combat_damage_roll(world, tick, facts, damage, max_hit);
    }

    fn transform_hits(
        &mut self,
        ctx: &AttackCtx,
        hits: &mut [kit_combat::HitEvaluation],
        rng: &mut Mulberry32,
    ) {
        let mut lent = self.lent.borrow_mut();
        let world = &mut *lent.world;
        let t = &ctx.attack.traits;
        if let EntityRef::Player(id) = ctx.attack.attacker {
            if !t.special {
                crate::special::next_hit_minimum(world, id, t.weapon, t.kind, ctx.target, hits);
            } else if let Some(weapon) = t.weapon
                && let (Some(s), Some(p)) =
                    (world.rules.specials.get(&weapon), world.players.get(&id))
            {
                crate::combat_rules(&*world.ruleset).shape_special_hits(
                    s,
                    ammo_item(p, world.rules.items.ammo_slot),
                    hits,
                    rng,
                );
            }
        }
    }

    fn finalize_hits(&mut self, ctx: &AttackCtx, hits: &mut [kit_combat::HitEvaluation]) {
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        let t = &ctx.attack.traits;
        let (Some(attacker), Some(target)) = (
            self.launch_attacker.as_ref(),
            combat_actor_facts(world, ctx.attack.target, ctx.target),
        ) else {
            return;
        };
        for hit in hits.iter_mut() {
            hit.max_hit = hit.max_hit.max(0);
            hit.damage = if hit.landed {
                hit.damage.clamp(0, hit.max_hit)
            } else {
                0
            };
            let mut facts = json!({"attacker":attacker,"target":target,
                "attackType":match hit.damage_type.unwrap_or(t.kind) { AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic" },
                "tick":ctx.attack.clock,"landed":hit.landed,"damage":hit.damage,"maxHit":hit.max_hit});
            if let Some(spell) = t.spell {
                facts["spellId"] = json!(spell);
            }
            if let Some(weapon) = t.weapon {
                facts["weaponId"] = json!(weapon);
            }
            content.adjust_combat_hit(world, tick, facts, hit);
        }
        if let (EntityRef::Player(player), EntityRef::Npc(npc)) =
            (ctx.attack.attacker, ctx.attack.target)
            && content.npc_attack_evaded(
                world,
                tick,
                player,
                npc,
                t.kind,
                ctx.distance,
                t.weapon.unwrap_or(-1),
            )
        {
            for hit in hits {
                hit.landed = false;
                hit.damage = 0;
                hit.pre_protection = 0;
                hit.max_hit = 0;
                hit.successful_rolls = 0;
                hit.hit_chance = 0;
                hit.burn = 0;
            }
        }
    }

    fn ammo_preservation(&mut self, ctx: &AttackCtx) -> f64 {
        let Some(id) = self.player_of(ctx.attacker) else {
            return 0.0;
        };
        let lent = self.lent.borrow();
        let Some(player) = lent.world.players.get(&id) else {
            return 0.0;
        };
        let Some(weapon) = player.combat_rules.weapon.as_ref() else {
            return 0.0;
        };
        let e = &player.record.equipment;
        let slot = lent.world.rules.ids.slots.weapon;
        if ctx.attack.traits.weapon != Some(weapon.id)
            || e.worn(slot) != weapon.id
            || e.qty.get(slot) != Some(&1)
        {
            return 0.0;
        }
        let Some(preserve) = weapon.ammo.as_ref().and_then(|a| a.preserve.as_ref()) else {
            return 0.0;
        };
        let Some(slot) = preserve.slot else {
            return 0.0;
        };
        if e.worn(slot) <= 0
            || e.qty.get(slot) != Some(&1)
            || !preserve.items.contains(&e.worn(slot))
        {
            return 0.0;
        }
        preserve.chance
    }

    fn hit_effects(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        hit: &kit_combat::AppliedHit,
        out: &mut kit_combat::TickOutput,
    ) {
        // Bind the bill and saving equipment to the applied hit, before other
        // effects can replace gear or mutate the store. No rules means no work/RNG.
        let charged_equipment = if hit.amount > 0 {
            let mut lent = self.lent.borrow_mut();
            match hit.pending.attack.target {
                EntityRef::Player(id) if !lent.world.rules.damage_charge_drains.is_empty() => {
                    let world = &mut lent.world;
                    let weapon = world.rules.ids.slots.weapon;
                    let shares_instance = world.players.get(&id).is_some_and(|p| {
                        world
                            .rules
                            .damage_charge_drains
                            .get(&p.record.equipment.worn(weapon))
                            .is_some_and(|rule| {
                                rule.slot == Some(weapon)
                                    && rule.charge_source == crate::ChargeDrainSource::Instance
                            })
                    });
                    let depleted = shares_instance
                        && world.players.get_mut(&id).is_some_and(|p| {
                            combat
                                .players
                                .get(&id)
                                .is_some_and(|f| project_charged_ammo(p, f, weapon))
                        });
                    if depleted {
                        crate::equip::refresh(world, id);
                        let stats = player_combat(world, id);
                        if let Some(f) = combat.players.get_mut(&id) {
                            f.stats = Stats::Player(stats);
                        }
                    }
                    lent.world.players.get(&id).map(|p| {
                        (
                            id,
                            *lent
                                .world
                                .content
                                .combat_lifetimes
                                .get(&EntityRef::Player(id))
                                .unwrap_or(&0),
                            p.record.equipment.clone(),
                        )
                    })
                }
                _ => None,
            }
        } else {
            None
        };
        self.life_leech(combat, rng, hit);
        self.target_skill_drain(combat, rng, hit);
        self.target_run_energy_drain(combat, rng, hit);
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx,
            content,
        } = &mut *lent;
        let ruleset = world.ruleset.clone();
        crate::combat_rules(&*ruleset).hit_effects(
            (world, &mut **content, ctx),
            combat,
            rng,
            hit,
            out,
        );
        if let Some((id, epoch, before)) = charged_equipment {
            let same_lifetime = world
                .content
                .combat_lifetimes
                .get(&EntityRef::Player(id))
                .copied()
                .unwrap_or(0)
                == epoch;
            let changed = same_lifetime
                && world.players.get_mut(&id).is_some_and(|player| {
                    let weapon = world.rules.ids.slots.weapon;
                    let shared = player.combat_rules.weapon.as_ref().and_then(|w| {
                        let resource = w.ammo.as_ref()?.charged?;
                        let rule = world.rules.damage_charge_drains.get(&w.id)?;
                        (rule.slot == Some(weapon)
                            && rule.charge_source == crate::ChargeDrainSource::Instance
                            && player.record.equipment.worn(weapon) == w.id)
                            .then_some((w.id, resource, player.record.equipment.states[weapon]))
                    });
                    let changed = crate::damage_charges::apply(
                        &world.rules.damage_charge_drains,
                        &before,
                        &mut player.record.equipment,
                        hit.pending.attack.attacker,
                        rng,
                    );
                    if let Some((item, resource, prior)) = shared {
                        let e = &player.record.equipment;
                        if (e.worn(weapon), e.states[weapon]) != (item, prior)
                            && let Some(fighter) = combat.players.get_mut(&id)
                        {
                            // Only the damage bill's actual write updates the lent balance;
                            // callbacks which replace/edit the bound store invalidate the bill.
                            fighter.ammo = (e.worn(weapon) == item)
                                .then(|| {
                                    (resource, e.states[weapon].map_or(0, |s| s.charges) as i32)
                                })
                                .filter(|(_, charges)| *charges > 0);
                        }
                    }
                    player.appearance_changed |= changed;
                    changed
                });
            if changed {
                crate::equip::refresh(world, id);
                // Keep the lent fighter's HP, queue and timers; only recompute
                // gear-dependent roll stats for subsequent effects this phase.
                let stats = player_combat(world, id);
                if let Some(fighter) = combat.players.get_mut(&id) {
                    fighter.stats = Stats::Player(stats);
                }
            }
        }
    }

    /// Native area/weakness accuracy, then the pack's read-only roll policy.
    fn attack_roll(&mut self, ctx: &RollCtx, roll: i64) -> i64 {
        let environment = if matches!(ctx.attacker.stats, Stats::Player(_)) {
            self.area_bonus(ctx)
        } else {
            0
        };
        let base = if matches!(ctx.attacker.stats, Stats::Player(_)) {
            let wild = roll * (100 + environment) / 100;
            if ctx.traits.kind == AttackType::Magic {
                wild + roll * self.weakness(ctx) / 100
            } else {
                wild
            }
        } else {
            roll
        };
        let Some(attacker) = self.launch_attacker.as_ref() else {
            return base;
        };
        let target = combat_actor_facts(self.lent.borrow().world, ctx.target_ref, ctx.target);
        let mut facts = json!({"attacker":attacker,
            "target":target,
            "targetStatus":{"hitpoints":ctx.target.hp,"freezeUntil":ctx.target.freeze_until,"stunUntil":ctx.target.stun_until},
            "targetKind":if matches!(ctx.target.stats, Stats::Player(_)) {"player"} else {"npc"},
            "attackType":match ctx.traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "tick":ctx.attack_clock,"attackRoll":base});
        if ctx.traits.kind != AttackType::Magic {
            facts["baseAttackRoll"] = json!(roll);
            facts["environmentBonusPercent"] = json!(environment);
        }
        if let Some(spell) = ctx.traits.spell {
            facts["spellId"] = json!(spell);
        }
        if let Some(weapon) = ctx.traits.weapon {
            facts["weaponId"] = json!(weapon);
        }
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        content.adjust_combat_attack_roll(world, tick, facts, base)
    }

    fn defence_level(&mut self, ctx: &RollCtx, level: i32) -> i32 {
        let Some(attacker) = self.launch_attacker.as_ref() else {
            return level;
        };
        let target = combat_actor_facts(self.lent.borrow().world, ctx.target_ref, ctx.target);
        let Some(target) = target else {
            return level;
        };
        let mut facts = json!({"attacker":attacker,"target":target,
            "attackerPosition":{"x":ctx.attacker.x,"y":ctx.attacker.y,"level":ctx.attacker.level},
            "targetPosition":{"x":ctx.target.x,"y":ctx.target.y,"level":ctx.target.level},
            "attackType":match ctx.traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "tick":ctx.attack_clock,"defenceLevel":level});
        if let Some(spell) = ctx.traits.spell {
            facts["spellId"] = json!(spell);
        }
        if let Some(weapon) = ctx.traits.weapon {
            facts["weaponId"] = json!(weapon);
        }
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        content.adjust_combat_defence_level(world, tick, facts, level)
    }

    /// The weapon's area damage, for melee and ranged (magic's is in `magic_max_hit`).
    fn max_hit(&mut self, ctx: &RollCtx, max_hit: i64) -> i64 {
        let environment = if matches!(ctx.attacker.stats, Stats::Player(_))
            && ctx.traits.kind != AttackType::Magic
        {
            self.area_bonus(ctx)
        } else {
            0
        };
        let base = if environment == 0 {
            max_hit
        } else {
            max_hit * (100 + environment) / 100
        };
        let Some(attacker) = &self.launch_attacker else {
            return base;
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        let Some(target) = combat_actor_facts(world, ctx.target_ref, ctx.target) else {
            return base;
        };
        let mut facts = json!({"attacker":attacker,"target":target,
            "attackType":match ctx.traits.kind {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "spellId":ctx.traits.spell,"weaponId":ctx.traits.weapon,"tick":ctx.attack_clock,"maxHit":base});
        if ctx.traits.kind != AttackType::Magic {
            facts["baseMaxHit"] = json!(max_hit);
            facts["environmentBonusPercent"] = json!(environment);
        }
        if ctx.traits.spell.is_none() {
            facts.as_object_mut().unwrap().remove("spellId");
        }
        if ctx.traits.weapon.is_none() {
            facts.as_object_mut().unwrap().remove("weaponId");
        }
        content.adjust_combat_max_hit(world, tick, facts, base)
    }

    fn magic_damage_bonus_percent(&mut self, ctx: &RollCtx, base: i64) -> f64 {
        let Some(attacker) = &self.launch_attacker else {
            return 0.0;
        };
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        let Some(target) = combat_actor_facts(world, ctx.target_ref, ctx.target) else {
            return 0.0;
        };
        let mut facts = json!({"attacker":attacker,"target":target,"attackType":"magic",
            "spellId":ctx.traits.spell,"weaponId":ctx.traits.weapon,"tick":ctx.attack_clock,"baseMaxHit":base});
        if ctx.traits.spell.is_none() {
            facts.as_object_mut().unwrap().remove("spellId");
        }
        if ctx.traits.weapon.is_none() {
            facts.as_object_mut().unwrap().remove("weaponId");
        }
        content.combat_damage_bonus_percent(world, tick, facts)
    }

    /// The weapon's area damage and the weakness share of the spell base.
    fn magic_max_hit(&mut self, ctx: &RollCtx, base: i64, geared: i64) -> i64 {
        if !matches!(ctx.attacker.stats, Stats::Player(_)) {
            return geared;
        }
        let wild = geared * (100 + self.area_bonus(ctx)) / 100;
        wild + base * self.weakness(ctx) / 100
    }

    /// The ruleset's spell formula over the spell's base.
    fn spell_base_max_hit(&mut self, ctx: &RollCtx, def: &kit_combat::SpellDef) -> i64 {
        let (Stats::Player(p), Some(spell)) = (&ctx.attacker.stats, ctx.traits.spell) else {
            return def.base_max_hit;
        };
        let roll = Roll {
            hooks: self,
            attacker: self.player_of(ctx.attacker),
            target: ctx.target_ref,
        };
        let ruleset = self.lent.borrow().world.ruleset.clone();
        crate::combat_rules(&*ruleset).spell_max_hit(
            &roll,
            spell,
            i64::from(p.magic),
            def.base_max_hit,
        )
    }

    fn powered_max_hit(&mut self, ctx: &RollCtx) -> Option<i64> {
        let Stats::Player(p) = &ctx.attacker.stats else {
            return None;
        };
        let lent = self.lent.borrow();
        let staff = powered_spell_profile(lent.world, ctx.traits.weapon?, ctx.traits.special)?;
        Some(
            crate::combat_rules(&*lent.world.ruleset)
                .builtin_spell_max_hit(staff, i64::from(p.magic)),
        )
    }

    /// A spell with a fixed flight (Grasp, Demonbane) hits on its tick.
    fn travel_delay(&mut self, ctx: &AttackCtx) -> Option<i64> {
        if ctx.attack.traits.special {
            let lent = self.lent.borrow();
            if let Some(delay) = ctx
                .attack
                .traits
                .weapon
                .and_then(|weapon| lent.world.rules.specials.get(&weapon))
                .and_then(|s| s.raw["roll"]["travelDelayTicks"].as_i64())
                .filter(|delay| *delay >= 0)
            {
                return Some(delay);
            }
        }
        let spell = ctx.attack.traits.spell?;
        let lent = self.lent.borrow();
        let travel = lent.world.rules.spells.get(&spell)?.flight.travel?;
        Some(travel as i64)
    }

    fn cast_spell(&mut self, ctx: &AttackCtx, spell: i32, rng: &mut Mulberry32) -> Result<(), u32> {
        let EntityRef::Player(id) = ctx.attack.attacker else {
            return Ok(());
        };
        let on = match ctx.attack.target {
            EntityRef::Npc(id) => crate::magic::On::Npc(id),
            EntityRef::Player(id) => crate::magic::On::Player(id),
        };
        let origin = crate::magic::CastOrigin::capture_target(self.lent.borrow().world, id, on)
            .ok_or(crate::magic::Refusal::Target.code())?;
        // An authored profile reference must resolve before any payment.
        if spell == 0 {
            let weapon = ctx.attack.traits.weapon.unwrap_or(-1);
            {
                let lent = self.lent.borrow();
                let declared = ctx.attack.traits.special
                    && lent
                        .world
                        .rules
                        .specials
                        .get(&weapon)
                        .is_some_and(|s| !s.raw["roll"]["poweredSpellWeaponId"].is_null());
                if declared && powered_spell_profile(lent.world, weapon, true).is_none() {
                    return Err(crate::magic::Refusal::Target.code());
                }
            }
        }
        let standalone_payment = ctx.attack.traits.special
            && ctx
                .attack
                .traits
                .weapon
                .and_then(|weapon| {
                    self.lent
                        .borrow()
                        .world
                        .rules
                        .specials
                        .get(&weapon)
                        .map(|s| s.raw["roll"]["spellPayment"] == "none")
                })
                .unwrap_or(false);
        if standalone_payment {
            return if origin.valid_at(self.lent.borrow_mut().world, None) {
                Ok(())
            } else {
                Err(crate::magic::Refusal::Target.code())
            };
        }
        if spell == 0 {
            let weapon = ctx.attack.traits.weapon.unwrap_or(-1);
            // `isPoweredStaffPvpBlocked`.
            if let EntityRef::Player(t) = ctx.attack.target {
                let mut lent = self.lent.borrow_mut();
                let Lent {
                    world,
                    ctx: tick,
                    content,
                } = &mut *lent;
                let open = powered_spell_profile(world, weapon, ctx.attack.traits.special)
                    .is_none_or(|s| s.pvp)
                    || content.gamemode_call(
                        world,
                        tick,
                        "allowsBuiltInSpellPvp",
                        &[json!({ "$player": id }), json!({ "$player": t })],
                    ) == Some(json!(true));
                if !open {
                    let text =
                        "You cannot use this weapon's built-in spell against other players here.";
                    crate::messages::chat(world, id, text);
                    return Err(crate::magic::NO_CHARGES + 1);
                }
            }
            if !origin.valid_at(self.lent.borrow_mut().world, None) {
                return Err(crate::magic::Refusal::Target.code());
            }
            // A powered staff's built-in spell spends one of its charges.
            let declared = {
                let mut lent = self.lent.borrow_mut();
                let Lent {
                    world,
                    ctx: tick,
                    content,
                } = &mut *lent;
                content.pay_powered(world, tick, id, weapon, &mut |world| {
                    origin.valid_at(world, None)
                })
            };
            if !origin.valid_at(self.lent.borrow_mut().world, None) {
                return Err(crate::magic::Refusal::Target.code());
            }
            if declared != Some(true) {
                let mut lent = self.lent.borrow_mut();
                crate::messages::chat(lent.world, id, "Your weapon does not have enough charges.");
                return Err(crate::magic::NO_CHARGES);
            }
            return Ok(());
        }
        let mut lent = self.lent.borrow_mut();
        let Lent {
            world,
            ctx: tick,
            content,
        } = &mut *lent;
        // The cast draws (rune save) from the combat roll's stream.
        std::mem::swap(&mut tick.rng, rng);
        let launch_context = self
            .launch_attacker
            .as_ref()
            .and_then(|actor| actor.get("context"));
        let r = crate::magic::pay_for_attack(
            world,
            tick,
            &mut **content,
            id,
            spell,
            on,
            launch_context,
        );
        std::mem::swap(&mut tick.rng, rng);
        r
    }

    fn npc_lethal(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        hit: &PendingHit,
        npc: u32,
        hp: i32,
        damage: i64,
    ) -> Lethal {
        let killer = match hit.attack.attacker {
            EntityRef::Player(id) => Some(id),
            EntityRef::Npc(_) => None,
        };
        let style = combat.rules.hitsplats.damage;
        let hit = json!({
            "proposedDamage": damage,
            "style": style,
            "maxHit": hit.max_hit,
            "hitpointsBefore": hp,
            "hitpointsAfter": (i64::from(hp) - damage).max(0),
            "cause": "combat",
        });
        self.lend(combat, rng, |c, w, ctx| {
            c.on_npc_pre_death(w, ctx, npc, killer, hit)
        })
    }

    fn npc_attack(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        attack: &Attack,
    ) -> bool {
        let (EntityRef::Npc(npc), EntityRef::Player(target)) = (attack.attacker, attack.target)
        else {
            return false;
        };
        let data = attack_json(attack);
        self.lend(combat, rng, |c, w, ctx| {
            c.on_npc_attack(w, ctx, npc, target, data)
        })
    }

    fn on_hit_applied(&mut self, hit: &kit_combat::AppliedHit, _queue: &mut kit_combat::HitQueue) {
        // Freeze impact equipment before deferred content notifications can mutate it.
        let equipment = match hit.pending.attack.target {
            EntityRef::Player(id) => self.lent.borrow().world.players.get(&id).map(|p| {
                p.record.equipment.items.iter().enumerate()
                    .filter(|(slot, item)| **item > 0 && p.record.equipment.qty[*slot] > 0)
                    .map(|(slot, item)| json!({"slot":slot,"itemId":item,"quantity":p.record.equipment.qty[slot]}))
                    .collect::<Vec<_>>()
            }).unwrap_or_default(),
            _ => Vec::new(),
        };
        self.applied.push((hit.clone(), json!(equipment)));
        let (EntityRef::Player(player), EntityRef::Npc(npc), Some(epochs)) = (
            hit.pending.attack.attacker,
            hit.pending.attack.target,
            hit.pending.attack.lifetimes,
        ) else {
            return;
        };
        if hit.amount <= 0 {
            return;
        }
        let mut lent = self.lent.borrow_mut();
        let world = &mut *lent.world;
        let current = |who| *world.content.combat_lifetimes.get(&who).unwrap_or(&0);
        if current(EntityRef::Npc(npc)) != epochs[1] {
            return;
        }
        if current(EntityRef::Player(player)) != epochs[0] {
            world.npc_deaths.record_damage(npc, player, hit.amount);
            return;
        }
        if let Some(source) = world.players.get(&player) {
            world.npc_deaths.record_combat_damage(
                npc,
                player,
                epochs[0],
                source.account.clone(),
                hit.amount,
                hit.pending.attack.traits.kind,
            );
        } else {
            world.npc_deaths.record_damage(npc, player, hit.amount);
        }
    }

    fn npc_magic_hit(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        hit: &PendingHit,
        npc: u32,
        damage: i64,
    ) {
        let (EntityRef::Player(player), Some(spell)) =
            (hit.attack.attacker, hit.attack.traits.spell)
        else {
            return;
        };
        self.lend(combat, rng, |c, w, ctx| {
            c.on_npc_magic_hit(w, ctx, player, npc, spell, damage)
        });
    }
}

/// A prayer's combat multipliers and the protection it gives (the pack's `prayers.getAll`).
#[derive(Clone, Debug, Default)]
pub struct Prayer {
    pub bonus: Option<PrayerBonus>,
    /// The attack type it protects from.
    pub protects: Option<AttackType>,
    /// Its overhead icon.
    pub icon: Option<i64>,
    /// Added to the drain counter each tick it is on.
    pub drain: i64,
    /// Turning it on turns off the active prayers in a group it conflicts with, or that
    /// conflict with its group.
    pub group: Option<String>,
    pub conflicts: Vec<String>,
    /// (skill, base level, refusal).
    pub requirements: Vec<(usize, i64, String)>,
    /// (varbit, minimum value, refusal).
    pub unlocks: Vec<(u32, i64, String)>,
    pub sound: Option<i64>,
    pub off_sound: Option<i64>,
}

impl Prayer {
    pub fn from_json(e: &Json) -> Self {
        let b = &e["bonuses"];
        let f = |k: &str| b[k].as_f64().unwrap_or(0.0);
        let o = &e["overhead"];
        let protects = match o["style"].as_str() {
            Some("melee") => Some(AttackType::Melee),
            Some("ranged") => Some(AttackType::Ranged),
            Some("magic") => Some(AttackType::Magic),
            _ => None,
        };
        let list = |k: &str| e[k].as_array().cloned().unwrap_or_default();
        let text = |r: &Json| r["message"].as_str().unwrap_or_default().to_string();
        Self {
            bonus: b.is_object().then(|| PrayerBonus {
                attack: f("attack"),
                strength: f("strength"),
                defence: f("defence"),
                ranged: f("ranged"),
                ranged_strength: f("rangedStrength"),
                magic: f("magic"),
                magic_damage: f("magicDamage"),
            }),
            protects,
            icon: o["icon"].as_i64(),
            drain: e["drain"].as_i64().unwrap_or(0),
            group: e["group"].as_str().map(String::from),
            conflicts: (list("conflicts").iter())
                .filter_map(|g| Some(g.as_str()?.to_string()))
                .collect(),
            requirements: (list("requirements").iter())
                .filter_map(|r| {
                    Some((r["skill"].as_u64()? as usize, r["level"].as_i64()?, text(r)))
                })
                .collect(),
            unlocks: (list("unlocks").iter())
                .filter_map(|r| Some((r["varbit"].as_u64()? as u32, r["min"].as_i64()?, text(r))))
                .collect(),
            sound: e["sound"].as_i64(),
            off_sound: e["offSound"].as_i64(),
        }
    }

    /// Either side's conflicts hold the other's group.
    pub fn conflicts_with(&self, other: &Prayer) -> bool {
        let hits =
            |a: &Prayer, b: &Prayer| b.group.as_ref().is_some_and(|g| a.conflicts.contains(g));
        hits(self, other) || hits(other, self)
    }
}

/// Account saves use remaining status deadlines. A departed actor's live fighter
/// is never retained as the next account's runtime state.
fn status_deadlines(status: &mut kit_combat::StatusEffects, clock: i64, restore: bool) {
    // Account sessions do not retain the activity that held the clock. World
    // checkpoints retain the cursor directly, along with the rest of the world.
    status.immunity_hold_tick = None;
    let shift = |value: i64| {
        if restore {
            clock.saturating_add(value.max(0))
        } else {
            value.saturating_sub(clock).max(0)
        }
    };
    status.application_blocks.retain(|_, until| {
        *until = shift(*until);
        *until > 0
    });
    if let Some(poison) = status.poison.as_mut() {
        poison.next_tick = shift(poison.next_tick);
    }
    if let Some(venom) = status.venom.as_mut() {
        venom.next_tick = shift(venom.next_tick);
    }
    if let Some(burn) = status.burn.as_mut() {
        burn.next_tick = shift(burn.next_tick);
        if let Some(ticks) = burn.stack_next_ticks.as_mut() {
            for tick in ticks {
                *tick = shift(*tick);
            }
        }
    }
    status.immunity_until = if restore && status.immunity_until <= 0 {
        0
    } else {
        shift(status.immunity_until)
    };
    status.venom_immunity_until = if restore && status.venom_immunity_until <= 0 {
        0
    } else {
        shift(status.venom_immunity_until)
    };
}

pub(crate) fn saved_player_status(world: &World, id: u32) -> Option<Json> {
    let mut status = world.combat.players.get(&id)?.status.clone();
    status_deadlines(&mut status, world.tick as i64, false);
    (status != Default::default()).then(|| json!({"version":1,"status":status}))
}

pub(crate) fn restore_player_status(world: &mut World, id: u32, save: Option<&Json>) {
    let mut status = save
        .and_then(|save| save.get("combatStatus"))
        .filter(|value| value["version"] == 1)
        .and_then(|value| {
            serde_json::from_value::<kit_combat::StatusEffects>(value["status"].clone()).ok()
        })
        .unwrap_or_default();
    status_deadlines(&mut status, world.tick as i64, true);
    crate::equip::refresh(world, id);
    let p = &world.players[&id];
    let mut fighter = Fighter::new(
        Stats::Player(player_combat(world, id)),
        p.actor.tile_x,
        p.actor.tile_y,
        p.actor.level,
        p.record.skills.hitpoints as i32,
    );
    fighter.hp_max = p.record.skills.hp_max(&world.rules.items.skills) as i32;
    fighter.status = status;
    fighter.auto_retaliate = p.combat_rules.auto_retaliate;
    world.combat.players.insert(id, fighter);
}

fn protection(rules: &crate::rules::SimRules, prayers: &[String]) -> Option<AttackType> {
    (prayers.iter()).find_map(|p| rules.prayers.get(p)?.protects)
}

fn head_icon(rules: &crate::rules::SimRules, prayers: &[String]) -> Option<i64> {
    (prayers.iter()).find_map(|p| rules.prayers.get(p)?.icon)
}

fn player_combat(world: &World, id: u32) -> PlayerCombat {
    let p = &world.players[&id];
    let prayers = world
        .content
        .players
        .get(&id)
        .map(|c| {
            (c.prayers.iter())
                .filter_map(|n| world.rules.prayers.get(n)?.bonus)
                .collect()
        })
        .unwrap_or_default();
    let rules = &world.rules.items.skills;
    let level = |s: usize| p.record.skills.current_level(rules, s) as i32;
    let skill = &world.rules.ids.skills;
    let c = &p.combat_rules;
    let traits = c.traits.traits();
    let mut bonuses: [i32; kit_core::bonus::COUNT] =
        std::array::from_fn(|i| c.bonuses.get(i).copied().unwrap_or(0));
    let mut bonus_milli: [i32; kit_core::bonus::COUNT] =
        std::array::from_fn(|i| c.bonus_milli.get(i).copied().unwrap_or(0));
    // Quiver ranged strength counts only for a weapon that fires from the ammo slot.
    if !world.rules.ammo_weapons.is_empty() {
        let ammo = c.weapon.as_ref().and_then(|w| w.ammo.as_ref());
        let fires = ammo.is_some_and(|a| !a.thrown && a.store.is_none() && a.charged.is_none());
        let quiver = p.record.equipment.worn(world.rules.items.ammo_slot);
        if let (false, Some(w)) = (fires, world.rules.worn.get(&quiver)) {
            bonuses[RANGED_STRENGTH] -= w.bonuses[RANGED_STRENGTH];
            bonus_milli[RANGED_STRENGTH] -= w.bonus_milli[RANGED_STRENGTH];
        }
        // A weapon holding its own ammo counts that ammo's strength.
        if let Some(store) = ammo.and_then(|a| a.store.as_ref()) {
            let (item, _, _) = store.read(world.content.players.get(&id).map(|c| &c.props));
            if let Some(w) = world.rules.worn.get(&item) {
                bonuses[RANGED_STRENGTH] += w.bonuses[RANGED_STRENGTH];
                bonus_milli[RANGED_STRENGTH] += w.bonus_milli[RANGED_STRENGTH];
            }
        }
    }
    PlayerCombat {
        attack: level(skill.attack),
        strength: level(skill.strength),
        defence: level(skill.defence),
        ranged: level(skill.ranged),
        magic: level(skill.magic),
        prayers,
        bonuses,
        bonus_milli,
        melee_bonus_index: c.melee_bonus_index,
        defence_style: traits.style,
        defence_attack_type: Some(traits.kind),
    }
}

/// An NPC target's species, or what a player target wears.
fn target_traits(w: &World, target: EntityRef) -> (Vec<String>, Vec<i32>) {
    match target {
        EntityRef::Npc(n) => {
            let t = (w.npcs.get(&n)).and_then(|n| w.rules.npc_types.get(&n.spawn.type_id));
            let species = t.map(|t| match &t.combat["species"] {
                Json::String(s) => vec![s.clone()],
                Json::Array(a) => a
                    .iter()
                    .filter_map(|s| s.as_str().map(str::to_string))
                    .collect(),
                _ => vec![],
            });
            (species.unwrap_or_default(), vec![])
        }
        EntityRef::Player(p) => {
            let worn = w.players.get(&p).map(|p| p.record.equipment.items.clone());
            (vec![], worn.unwrap_or_default())
        }
    }
}

/// Where a weapon's ammunition is worn: the weapon itself when thrown.
fn ammo_slot(rules: &crate::rules::SimRules, def: &kit_combat::WeaponDef) -> usize {
    match &def.ammo {
        Some(a) if a.thrown => rules.ids.slots.weapon,
        _ => rules.items.ammo_slot,
    }
}

/// Worn weapons with an in-combat charge drain (the toxic staff's scales): `charges` on
/// entering combat, then again every `every_ticks` still in it. In combat is an attack made
/// or taken within the active-combat window.
fn drain_combat_charges(world: &mut World, clock: i64) {
    if world.rules.combat_charge_drains.is_empty() {
        return;
    }
    let slot = world.rules.ids.slots.weapon;
    let window = world.rules.timers.active_combat.max(1);
    for (&id, p) in world.players.iter_mut() {
        let weapon = p.record.equipment.worn(slot);
        let Some(&drain) = world
            .rules
            .combat_charge_drains
            .get(&weapon)
            .filter(|drain| {
                drain.slot.is_none() && drain.charge_source == crate::ChargeDrainSource::Instance
            })
        else {
            p.charge_drain_at = 0;
            continue;
        };
        let last = world
            .combat
            .players
            .get(&id)
            .map_or(-1, |f| f.last_combat_clock);
        if last < 0 || clock - last >= window {
            p.charge_drain_at = 0;
            continue;
        }
        if p.charge_drain_at != 0 && clock < p.charge_drain_at {
            continue;
        }
        p.charge_drain_at = clock + drain.every_ticks.max(1);
        let e = &mut p.record.equipment;
        let Some(state) = e.states[slot].as_mut() else {
            continue;
        };
        state.charges = (state.charges - drain.charges).max(0);
        if let (0, Some(empty)) = (state.charges, drain.empty) {
            e.items[slot] = empty;
            e.states[slot] = None;
            p.appearance_changed = true;
        }
    }
}

/// Explicit-slot drains, with independent item-bound clocks and either charge store.
fn drain_equipment_combat_charges(world: &mut World, clock: i64) {
    let weapon_slot = world.rules.ids.slots.weapon;
    let window = world.rules.timers.active_combat.max(1);
    for (&id, player) in &mut world.players {
        let active = world.combat.players.get(&id).is_some_and(|fighter| {
            fighter.last_combat_clock >= 0 && clock - fighter.last_combat_clock < window
        });
        let equipment = &mut player.record.equipment;
        player.equipment_charge_drains.retain(|&slot, bound| {
            let item = bound.0;
            active
                && equipment.items.get(slot) == Some(&item)
                && equipment.qty.get(slot) == Some(&1)
                && world
                    .rules
                    .combat_charge_drains
                    .get(&item)
                    .is_some_and(|rule| {
                        (rule.slot.is_some()
                            || rule.charge_source != crate::ChargeDrainSource::Instance)
                            && rule.slot.unwrap_or(weapon_slot) == slot
                    })
        });
        if !active {
            continue;
        }
        for slot in 0..equipment.items.len() {
            let item = equipment.items[slot];
            let Some(&rule) = world.rules.combat_charge_drains.get(&item) else {
                continue;
            };
            if (rule.slot.is_none() && rule.charge_source == crate::ChargeDrainSource::Instance)
                || rule.slot.unwrap_or(weapon_slot) != slot
                || equipment.qty.get(slot) != Some(&1)
                || rule.charges <= 0
            {
                continue;
            }
            if player
                .equipment_charge_drains
                .get(&slot)
                .is_some_and(|&(bound, due)| bound == item && clock < due)
            {
                continue;
            }
            let remaining = match rule.charge_source {
                crate::ChargeDrainSource::Instance => {
                    let Some(state) = equipment.states.get_mut(slot).and_then(Option::as_mut)
                    else {
                        continue;
                    };
                    if state.charges <= 0 {
                        continue;
                    }
                    state.charges = state.charges.saturating_sub(rule.charges).max(0);
                    state.charges
                }
                crate::ChargeDrainSource::ItemType => {
                    let current = equipment.charges(item);
                    if current <= 0 {
                        continue;
                    }
                    let remaining = current.saturating_sub(rule.charges).max(0);
                    equipment.set_charges(item, remaining);
                    remaining
                }
            };
            player
                .equipment_charge_drains
                .insert(slot, (item, clock.saturating_add(rule.every_ticks.max(1))));
            if remaining == 0
                && let Some(empty) = rule.empty
            {
                equipment.items[slot] = empty;
                equipment.states[slot] = None;
                player.equipment_charge_drains.remove(&slot);
                player.appearance_changed = true;
            }
        }
    }
}

/// Publish already-paid launch costs before any other consumer of this instance.
/// Returns whether ammunition depletion changed the worn identity.
fn project_charged_ammo(
    player: &mut crate::world::Player,
    fighter: &Fighter,
    weapon: usize,
) -> bool {
    let charged = player.combat_rules.weapon.as_ref().and_then(|w| {
        let ammo = w.ammo.as_ref()?;
        ammo.charged
            .map(|_| (w.id, ammo.depleted_item_id, ammo.track_charge_consumption))
    });
    let Some((bound_weapon, depleted, track)) = charged else {
        return false;
    };
    let e = &mut player.record.equipment;
    // A replaced item does not own the old launch's resource store.
    if e.worn(weapon) != bound_weapon {
        return false;
    }
    let Some(state) = e.states.get_mut(weapon).and_then(Option::as_mut) else {
        return false;
    };
    let before = state.charges;
    state.charges = fighter.ammo.map_or(0, |a| i64::from(a.1));
    let spent = before.saturating_sub(state.charges).max(0);
    if track && spent > 0 {
        state.consumed_charges = Some(
            state
                .consumed_charges
                .unwrap_or(0)
                .saturating_add(spent)
                .min(kit_items::MAX_STACK),
        );
    }
    if before > 0
        && state.charges == 0
        && let Some(empty) = depleted.filter(|id| *id > 0)
    {
        e.items[weapon] = empty;
        if !track {
            e.states[weapon] = None;
        }
        crate::equip::sync_appearance(player);
        return true;
    }
    false
}

/// `consumeStandardRangedShot`'s side effects: the worn stack shrinks and dropped
/// ammunition lands under the target, owned by the shooter.
fn apply_ammo(world: &mut World, drops: &[kit_combat::AmmoDrop], clock: i64) {
    for (&id, f) in &world.combat.players {
        let Some(p) = world.players.get_mut(&id) else {
            continue;
        };
        let Some(def) = p.combat_rules.weapon.as_ref().map(|w| w.def()) else {
            continue;
        };
        let store = p
            .combat_rules
            .weapon
            .as_ref()
            .and_then(|w| w.ammo.as_ref()?.store.clone());
        let charged = p
            .combat_rules
            .weapon
            .as_ref()
            .and_then(|w| w.ammo.as_ref()?.charged)
            .is_some();
        if charged {
            project_charged_ammo(p, f, world.rules.ids.slots.weapon);
            continue;
        }
        if let Some(store) = store {
            let c = world.content.player(id);
            let (item, held, charges) = store.read(Some(&c.props));
            let count = f.ammo.map_or(0, |a| a.1);
            if (count, f.charges.unwrap_or(0)) == (held, charges) {
                continue;
            }
            let held = c
                .props
                .entry(store.prop.clone())
                .or_insert_with(|| json!({}));
            held[store.item_key.as_str()] = json!(item);
            held[store.count_key.as_str()] = json!(count);
            held[store.charge_key.as_str()] = json!(f.charges.unwrap_or(0));
            continue;
        }
        let slot = ammo_slot(&world.rules, &def);
        let e = &mut p.record.equipment;
        if slot >= e.items.len() {
            continue;
        }
        let before = (e.items[slot], e.qty[slot]);
        match f.ammo {
            Some((item, qty)) if item == e.items[slot] => e.qty[slot] = i64::from(qty),
            None if e.items[slot] > 0 && def.ammo.is_some() => {
                e.items[slot] = -1;
                e.qty[slot] = 0;
            }
            _ => {}
        }
        // markEquipmentDirty: the next frame carries the appearance.
        if (e.items[slot], e.qty[slot]) != before {
            p.appearance_changed = true;
        }
        // The appearance shows the worn stack.
        let a = &mut p.appearance;
        let (equip, qty) = (a.equip.as_mut(), a.equip_qty.as_mut());
        if let (Some(i), Some(q)) = (
            equip.and_then(|v| v.get_mut(slot)),
            qty.and_then(|v| v.get_mut(slot)),
        ) {
            (*i, *q) = (i64::from(e.items[slot]), e.qty[slot]);
        }
    }
    for d in drops {
        // Darts a weapon holds itself are lost, not dropped.
        if world.players.get(&d.owner).is_some_and(stored) {
            continue;
        }
        let opts = kit_ground::SpawnOpts {
            owner: Some(i64::from(d.owner)),
            reward_owner: world.players.get(&d.owner).map(|p| p.account.clone()),
            ..kit_ground::SpawnOpts::default()
        };
        let tile = kit_ground::Tile {
            x: d.x,
            y: d.y,
            level: d.level,
        };
        world
            .ground
            .spawn(d.item, i64::from(d.quantity), tile, clock, &opts, -1);
    }
}

/// Use the same declared special reach for the initial click and the combat phase.
fn ready_special_traits(world: &World, id: u32, traits: &mut Traits) -> (bool, bool) {
    let mut instant = false;
    let mut replace_autocast = false;
    if let Some(s) = crate::special::ready(world, id, traits.weapon) {
        let standalone = s.raw["roll"]["replacesAutocast"] == true;
        let manual = world
            .combat
            .players
            .get(&id)
            .is_some_and(|f| f.manual_spell.is_some());
        // Explicit spell input keeps its own payment and leaves the special armed.
        if !(standalone && manual) {
            traits.special = true;
            if standalone {
                replace_autocast = true;
                traits.kind = s.kind.unwrap_or(traits.kind);
                traits.style = None;
                traits.spell = None;
                traits.autocast = false;
            }
            if standalone
                && powered_spell_profile(world, traits.weapon.unwrap_or(-1), true).is_some()
            {
                traits.range = traits
                    .range
                    .max(world.rules.constants.attack.powered_staff_range);
            }
            traits.range += s.effects.range_boost;
            if let Some(range) = s.raw["roll"]["attackRangeTiles"]
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .filter(|n| *n > 0)
            {
                traits.range = range;
            }
            instant = s.instant;
        }
    }
    (instant, replace_autocast)
}

/// Copies what combat reads from the actors into the fighters.
fn sync_fighters(world: &mut World) {
    let mut order: Vec<u32> = world.players.keys().copied().collect();
    order.sort_by(|a, b| world.players[a].pid.total_cmp(&world.players[b].pid));
    for (rank, id) in order.into_iter().enumerate() {
        crate::equip::refresh(world, id);
        let stats = Stats::Player(player_combat(world, id));
        let p = &world.players[&id];
        let mut traits = p.combat_rules.traits.traits();
        // A powered staff attacks with its own spell.
        let weapon = p
            .record
            .equipment
            .items
            .get(world.rules.ids.slots.weapon)
            .copied()
            .unwrap_or(-1);
        let slot = world.rules.ids.slots.weapon;
        let state = p.record.equipment.states.get(slot).copied().flatten();
        traits.charged =
            p.record.equipment.charges(weapon) > 0 || state.is_some_and(|s| s.charges > 0);
        if let Some(staff) = world.rules.powered_staves.get(&weapon) {
            traits.kind = AttackType::Magic;
            traits.weapon = Some(weapon);
            traits.spell = None;
            let staff_range = world.rules.constants.attack.powered_staff_range;
            if world.rules.weapon_profiles.is_empty() {
                traits.range = staff_range;
                let speed = world.rules.constants.attack.default_speed;
                traits.speed = staff.speed.unwrap_or(speed);
            } else {
                traits.range = traits.range.max(staff_range);
            }
        }
        let (instant, replace_autocast) = ready_special_traits(world, id, &mut traits);
        let queued = crate::special::prune_instant(world, id, traits.weapon);
        let p = &world.players[&id];
        let hp_max = p.record.skills.hp_max(&world.rules.items.skills) as i32;
        let f = world.combat.players.entry(id).or_insert_with(|| {
            let mut f = Fighter::new(stats.clone(), 0, 0, 0, p.record.skills.hitpoints as i32);
            f.auto_retaliate = p.combat_rules.auto_retaliate;
            f
        });
        f.stats = stats;
        (f.x, f.y, f.level) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
        f.moving = p.actor.has_path();
        f.pid = rank as u32;
        f.hp = p.record.skills.hitpoints as i32;
        f.hp_max = hp_max;
        f.traits = Some(traits);
        let selected = world
            .content
            .players
            .get(&id)
            .and_then(|c| c.autocast)
            .map(|(spell, defensive)| (spell as i32, defensive));
        f.autocast = if replace_autocast { None } else { selected };
        f.autocast_speed = world
            .rules
            .weapon_profiles
            .get(&weapon)
            .and_then(|p| p.autocast_speed);
        let prayers = world.content.players.get(&id).map(|c| c.prayers.as_slice());
        f.overhead = protection(&world.rules, prayers.unwrap_or_default());
        (f.ammo, f.charges) = (None, None);
        if let Some(w) = &p.combat_rules.weapon {
            let def = w.def();
            let slot = ammo_slot(&world.rules, &def);
            let e = &p.record.equipment;
            let item = e.worn(slot);
            f.ammo = (item > 0).then(|| (item, e.qty[slot] as i32));
            if let Some(item) = w.ammo.as_ref().and_then(|a| a.charged) {
                let weapon = world.rules.ids.slots.weapon;
                let charges = e.states[weapon].map_or(0, |s| s.charges) as i32;
                f.ammo = (charges > 0).then_some((item, charges));
            }
            if let Some(store) = w.ammo.as_ref().and_then(|a| a.store.as_ref()) {
                let props = world.content.players.get(&id).map(|c| &c.props);
                let (item, count, charges) = store.read(props);
                f.ammo = (item > 0 && count > 0).then_some((item, count));
                f.charges = Some(charges);
            }
            world.combat.rules.weapons.entry(w.id).or_insert(def);
        }
        f.ammo_recovery = (p.record.equipment.items.iter())
            .find_map(|i| world.rules.ammo_devices.get(i).copied())
            .unwrap_or(world.rules.ammo_unequipped);
        (f.instant_specials, f.instant_armed) = (queued, instant);
    }
    for (id, p) in world.players.iter_mut() {
        let prayers = world.content.players.get(id).map(|c| c.prayers.as_slice());
        let icon = head_icon(&world.rules, prayers.unwrap_or_default()).unwrap_or(-1);
        let shown = p.appearance.head_icons.as_ref().and_then(|i| i.prayer);
        if shown.unwrap_or(-1) != icon {
            let icons = p.appearance.head_icons.get_or_insert_with(Default::default);
            icons.prayer = Some(icon);
            p.appearance_changed = true;
        }
    }
    let rules = &world.rules;
    for (id, f) in world.combat.npcs.iter_mut() {
        let n = &world.npc_world.npcs[id];
        (f.x, f.y, f.level) = (n.actor.tile_x, n.actor.tile_y, n.actor.level);
        f.moving = n.actor.has_path();
        let t = &rules.npc_types[&world.npcs[id].spawn.type_id];
        let kind = t.attack_type();
        let range = t.attack_range();
        let choices = t.attack_choices();
        if f.attack_choices != choices {
            f.attack_choice_uses.clear();
        }
        f.attack_choices = choices;
        f.traits = Some(Traits::new(kind, None, range, t.attack_speed.max(1)));
    }
}

fn skill_id(ids: &crate::ids::SkillIds, s: CombatSkill) -> usize {
    match s {
        CombatSkill::Attack => ids.attack,
        CombatSkill::Strength => ids.strength,
        CombatSkill::Defence => ids.defence,
        CombatSkill::Hitpoints => ids.hitpoints,
        CombatSkill::Ranged => ids.ranged,
        CombatSkill::Magic => ids.magic,
    }
}

fn combat_scene(world: &World, who: EntityRef) -> Option<(i64, Option<u32>)> {
    match who {
        EntityRef::Player(id) => world
            .players
            .get(&id)
            .map(|_| (world.content.world_view(id), None)),
        EntityRef::Npc(id) => world.npc_world.npcs.get(&id).map(|_| {
            world
                .content
                .npcs
                .get(&id)
                .map_or((-1, None), |n| (n.world_view, n.owner))
        }),
    }
}

fn combat_scene_visible(world: &World, who: EntityRef, target: EntityRef) -> bool {
    let visible = |owner: Option<u32>, other: EntityRef, other_owner: Option<u32>| {
        owner.is_none_or(|owner| match other {
            EntityRef::Player(id) => id == owner,
            EntityRef::Npc(_) => other_owner == Some(owner),
        })
    };
    combat_scene(world, who)
        .zip(combat_scene(world, target))
        .is_some_and(|((view, owner), (other_view, other_owner))| {
            view == other_view
                && visible(owner, target, other_owner)
                && visible(other_owner, who, owner)
        })
}

/// Active fights cannot follow actors into another scene or a private NPC's
/// owner-only scope. Coordinates alone do not identify a shared combat space.
fn validate_scene_targets(world: &mut World) {
    let invalid: Vec<_> = world
        .combat
        .players
        .iter()
        .map(|(&id, f)| (EntityRef::Player(id), f))
        .chain(
            world
                .combat
                .npcs
                .iter()
                .map(|(&id, f)| (EntityRef::Npc(id), f)),
        )
        .filter_map(|(who, f)| {
            let target = f.target?;
            let valid = combat_scene_visible(world, who, target);
            (!valid).then_some(who)
        })
        .collect();
    for who in invalid {
        let fighter = match who {
            EntityRef::Player(id) => world.combat.players.get_mut(&id),
            EntityRef::Npc(id) => world.combat.npcs.get_mut(&id),
        };
        if let Some(f) = fighter {
            f.target = None;
            f.manual_spell = None;
        }
        apply_interaction(world, who, Status::Ended, &mut BTreeMap::new());
    }
}

/// `runCombatPhase`: interactions, attacks and due hits, then their side effects in order.
pub(crate) fn combat(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    content: &mut dyn Content,
) {
    let clock = ctx.tick as i64;
    sync_fighters(world);
    validate_scene_targets(world);
    npc_status_effects(world, frame, clock);
    crate::pvp::validate(world, ctx, content);
    // Bind awards to the phase's source account, preserving earned XP across a
    // same-account death while refusing transfer to a replacement numeric ID.
    let xp_sources: BTreeMap<_, _> = world
        .players
        .iter()
        .map(|(&id, p)| {
            (
                id,
                (
                    *world
                        .content
                        .combat_lifetimes
                        .get(&EntityRef::Player(id))
                        .unwrap_or(&0),
                    p.account.clone(),
                ),
            )
        })
        .collect();
    let manual: Vec<u32> = (world.combat.players.iter())
        .filter(|(_, f)| f.manual_spell.is_some())
        .map(|(&id, _)| id)
        .collect();
    let run = world
        .players
        .iter()
        .map(|(&id, p)| (id, p.resolve_run(p.wants_to_run())))
        .collect();
    let by_pid = (world.combat.players.iter())
        .map(|(&id, f)| (f.pid, id))
        .collect();
    let mut combat = std::mem::take(&mut world.combat);
    let mut rng = ctx.rng.clone();
    let lent = RefCell::new(Lent {
        world: &mut *world,
        ctx: &mut *ctx,
        content: &mut *content,
    });
    let mut reach = SimReach {
        lent: &lent,
        run,
        planned: BTreeMap::new(),
    };
    let mut hooks = ScriptHooks {
        applied: Vec::new(),
        lent: &lent,
        by_pid,
        launch_attacker: None,
        launch_area_charged: false,
    };
    let out = combat.tick(clock, &mut rng, &mut hooks, &mut reach);
    let applied = std::mem::take(&mut hooks.applied);
    drop(hooks);
    let mut planned = reach.planned;
    world.combat = combat;
    ctx.rng = rng;

    for &(who, status) in &out.interactions {
        apply_interaction(world, who, status, &mut planned);
    }
    // A manual cast is one attack: the caster stops once it is launched.
    for id in manual {
        if world
            .combat
            .players
            .get(&id)
            .is_some_and(|f| f.manual_spell.is_none())
            && let Some(p) = world.players.get_mut(&id)
        {
            p.clear_interaction_target();
            p.npc_combat = None;
            world.combat_routes.remove(&EntityRef::Player(id));
        }
    }
    crate::pvp::launched(world, &out.launched, ctx.tick);
    // Match each prepared primary against one paid launch. One refusal must
    // neither animate itself nor hide another accepted attack by the same actor.
    let mut launches: Vec<_> = out.launched.iter().collect();
    for attack in &out.prepared {
        if let Some(index) = launches.iter().position(|a| {
            a.attacker == attack.attacker
                && a.target == attack.target
                && a.clock == attack.clock
                && a.traits.kind == attack.traits.kind
                && a.traits.weapon == attack.traits.weapon
                && a.traits.spell == attack.traits.spell
                && a.traits.special == attack.traits.special
        }) {
            launches.swap_remove(index);
            attack_visuals(world, frame, attack);
        }
    }
    for h in &out.hitsplats {
        record_hit(world, h);
        let caster_weapon = h.weapon.unwrap_or(-1);
        let powered = (h.kind == AttackType::Magic && h.spell.is_none())
            .then(|| powered_spell_profile(world, caster_weapon, h.special))
            .flatten();
        let graphic = match (h.spell, powered) {
            (Some((s, landed)), _) => world.rules.spells.get(&s).and_then(|s| {
                if landed {
                    s.visuals(caster_weapon).1
                } else {
                    s.splash_spot
                }
            }),
            (None, Some(p)) => {
                if h.landed {
                    p.impact_spot
                } else {
                    p.splash_spot
                }
            }
            _ => None,
        };
        if let Some(g) = graphic {
            frame.spot_animations.push(spot_on(h.target, g));
        }
        // A ranged or magic hit plays the block animation as it lands.
        if h.kind != AttackType::Melee && h.hp > 0 {
            block_animation(world, frame, h.target);
        }
        let (target_type, target_id) = match h.target {
            EntityRef::Player(id) => ("player", id),
            EntityRef::Npc(id) => ("npc", id),
        };
        let (source_type, source_player_id) = match h.source {
            EntityRef::Player(id) => ("player", Some(i64::from(id))),
            EntityRef::Npc(_) => ("npc", None),
        };
        frame.hitsplats.push(HitsplatEvent {
            target_id: i64::from(target_id),
            target_type: target_type.into(),
            style: Some(i64::from(h.style)),
            damage: h.damage,
            source_type: Some(source_type.into()),
            source_player_id,
            tick: Some(clock),
            ..HitsplatEvent::default()
        });
    }
    for (&id, f) in &world.combat.players {
        if let Some(p) = world.players.get_mut(&id)
            && p.record.skills.hitpoints != i64::from(f.hp)
        {
            let skills = &world.rules.items.skills;
            let hp = i64::from(f.hp);
            if hp > p.record.skills.hp_max(skills) {
                // Combat effects can raise health above its previous maximum.
                // Keep the skill boost consistent for saves and later skill operations.
                let amount = hp - p.record.skills.hitpoints;
                p.record.skills.overheal(skills, amount, hp);
            } else {
                p.record.skills.set_hp(skills, hp);
            }
            world
                .content
                .out(id)
                .skills
                .insert(world.rules.ids.skills.hitpoints);
        }
    }
    crate::pvp::spell_effects(world, &out.hitsplats);
    // A PvP hit closes the target's interfaces (`closeInterruptibleInterfaces`).
    let mut struck: Vec<u32> = (out.hitsplats.iter())
        .filter_map(|h| match (h.source, h.target) {
            (EntityRef::Player(a), EntityRef::Player(t)) if a != t => Some(t),
            _ => None,
        })
        .collect();
    struck.sort_unstable();
    struck.dedup();
    for id in struck {
        content.close_interruptible(world, ctx, id);
    }
    apply_ammo(world, &out.ammo_drops, clock);
    drain_combat_charges(world, clock);
    drain_equipment_combat_charges(world, clock);
    let fired: Vec<u32> = (world.combat.players.iter())
        .filter(|(_, f)| f.instant_specials == 0)
        .map(|(&id, _)| id)
        .collect();
    for id in fired {
        crate::special::fired_instant(world, id);
    }
    for &(who, why) in &out.rejections {
        let ammo = match who {
            EntityRef::Player(id) => world
                .players
                .get(&id)
                .and_then(|p| p.combat_rules.weapon.as_ref()?.ammo.clone()),
            EntityRef::Npc(_) => None,
        };
        let store = ammo.as_ref().and_then(|a| a.store.as_ref());
        let text = match (why, store) {
            (kit_combat::Rejection::NoAmmo, Some(s)) => s.no_ammo.as_str(),
            (kit_combat::Rejection::NoCharges, Some(s)) => s.no_charges.as_str(),
            (kit_combat::Rejection::NoAmmo, None) => ammo
                .as_ref()
                .and_then(|a| a.no_ammo.as_deref())
                .unwrap_or(""),
            _ => "",
        };
        if let (false, EntityRef::Player(id)) = (text.is_empty(), who) {
            let text = text.to_string();
            crate::messages::chat(world, id, &text);
            continue;
        }
        let text = match why {
            kit_combat::Rejection::NoAmmo => "There is no ammo left in your quiver.",
            kit_combat::Rejection::IncompatibleAmmo => {
                "You can't use that ammunition with your weapon."
            }
            _ => continue,
        };
        if let EntityRef::Player(id) = who {
            crate::messages::chat(world, id, text);
        }
    }
    for x in &out.xp {
        let skill = skill_id(&world.rules.ids.skills, x.skill);
        let Some((life, account)) = xp_sources.get(&x.player) else {
            continue;
        };
        if x.context
            .lifetimes
            .is_none_or(|l| l[0] != *life || l[0] == u64::MAX)
            || world
                .players
                .get(&x.player)
                .is_none_or(|p| &p.account != account)
        {
            continue;
        }
        let mut target = match x.context.target {
            EntityRef::Player(id) => json!({"kind":"player","id":id}),
            EntityRef::Npc(id) => json!({"kind":"npc","id":id,"typeId":x.context.target_type}),
        };
        target["combatLevel"] = json!(x.context.target_combat_level);
        let facts = json!({"source":"combat","combat":{
            "phase":match x.context.phase {kit_combat::XpPhase::Cast=>"cast",kit_combat::XpPhase::Damage=>"damage"},
            "target":target,"tick":x.context.tick,"launchTick":x.context.launch_tick,
            "attackType":match x.context.attack_type {AttackType::Melee=>"melee",AttackType::Ranged=>"ranged",AttackType::Magic=>"magic"},
            "spellId":x.context.spell,
        }});
        let awarded = content.combat_xp_award(world, ctx, x.player, skill, x.xp, facts);
        // Use the same mutation and event path as content/cast XP. Awards retain
        // their combat-specific truncation to tenths before entering that path.
        let tenths = (awarded * 10.0 + 1e-8).floor() as i64;
        let _ = crate::skills::award_xp(world, ctx.tick, x.player, skill, tenths, "combat");
    }
    for d in &out.deaths {
        let killer = d.killer.and_then(|k| match k {
            EntityRef::Player(id) => Some(id),
            EntityRef::Npc(_) => None,
        });
        match d.target {
            // scheduleDeathProcessing: the death runs on the tick after the fatal hit.
            EntityRef::Npc(npc) => {
                if let Some(k) = killer {
                    let fatal = out.hitsplats.iter().rev().find(|h| {
                        h.target == d.target
                            && h.source == EntityRef::Player(k)
                            && h.hp == 0
                            && h.damage > 0
                    });
                    if let Some(hit) = fatal {
                        world
                            .npc_deaths
                            .schedule_combat(npc, k, d.at as u64, hit.kind);
                    } else {
                        world.npc_deaths.schedule(npc, k, d.at as u64);
                    }
                }
            }
            EntityRef::Player(id) => {
                crate::death::start(world, id, killer, ctx.tick);
            }
        }
    }
    // Notify only accepted launches, after XP/damage/death bookkeeping commits.
    // Prepared attacks include refusals and cannot establish a successful cast.
    for attack in &out.launched {
        content.on_combat_attack(world, ctx, attack);
    }
    for (hit, equipment) in applied {
        content.on_combat_hit(world, ctx, &hit, equipment);
    }
}

/// Poison, venom and burn on NPCs (smoke spells, special attacks), as status hitsplats; a kill
/// goes to the NPC's top damage dealer. Burn of a damage type meets the NPC's reductions.
fn npc_status_effects(world: &mut World, frame: &mut Frame, clock: i64) {
    let ids = world.rules.combat.hitsplats.ids();
    let burn_type = world.rules.constants.combat.burn.damage_type;
    for (&id, f) in world.combat.npcs.iter_mut() {
        if !f.status.active() {
            continue;
        }
        let npc_type =
            (world.npcs.get(&id)).and_then(|n| world.rules.npc_types.get(&n.spawn.type_id));
        let taken = |d| match (burn_type, npc_type) {
            (Some(b), Some(t)) => t.damage_taken(b, d),
            _ => d,
        };
        let mut hp = f.hp;
        let hits = f.status.tick(clock, &mut hp, taken);
        let actor = world.npc_world.npcs.get(&id).map(|n| &n.actor);
        let channels = f.status.tick_damage_channels(
            clock,
            &mut hp,
            actor.is_some_and(|a| a.walk_direction.is_some()),
            actor.is_some_and(|a| a.run_direction.is_some()),
            false,
        );
        for h in hits.into_iter().flatten().chain(channels) {
            let taken = i64::from(f.hp - h.hp.max(0));
            f.hp = h.hp.max(0);
            frame.hitsplats.push(HitsplatEvent {
                target_id: i64::from(id),
                target_type: "npc".into(),
                style: Some(i64::from(ids.status(h.kind))),
                damage: taken,
                tick: Some(clock),
                ..HitsplatEvent::default()
            });
            if f.hp == 0
                && let Some(k) = world.npc_deaths.primary_looter(id)
            {
                world.npc_deaths.schedule(id, k, clock as u64 + 1);
            }
        }
    }
}

/// Post-phase player logout/weak-script bookkeeping. NPC contribution facts are
/// captured in the applied-hit hook before later hit callbacks can retire actors.
fn record_hit(world: &mut World, h: &kit_combat::Hitsplat) {
    if let (_, EntityRef::Player(p)) = (h.source, h.target) {
        let ticks = world.rules.timers.active_combat.max(1);
        if let Some(pl) = world.players.get_mut(&p) {
            pl.combat_timer = ticks;
            // Being hit interrupts weak scripts (a home teleport).
            world.content.player(p).queue.terminate_weak_tasks();
        }
    }
}

/// The path and facing side effects of one evaluated interaction.
fn apply_interaction(world: &mut World, who: EntityRef, status: Status, planned: &mut Planned) {
    let target = match who {
        EntityRef::Player(id) => world.combat.players.get(&id).and_then(|f| f.target),
        EntityRef::Npc(id) => world.combat.npcs.get(&id).and_then(|f| f.target),
    };
    let index = |t: EntityRef| match t {
        EntityRef::Player(id) => PLAYER_INDEX_OFFSET + i64::from(id),
        EntityRef::Npc(id) => i64::from(id),
    };
    match who {
        EntityRef::Player(id) => {
            let Some(p) = world.players.get_mut(&id) else {
                return;
            };
            match status {
                Status::Ready => p.actor.clear_path(),
                Status::Ended => {
                    p.clear_interaction_target();
                    p.npc_combat = None;
                    p.actor.clear_path();
                    world.combat_routes.remove(&who);
                }
                Status::Moving => {
                    if let Some(Some((steps, run))) = planned.remove(&who) {
                        p.actor.set_path(&steps, run);
                    }
                }
                Status::Unreachable if planned.remove(&who) == Some(None) => p.actor.clear_path(),
                _ => {}
            }
            if let (Some(t), Status::Ready | Status::Moving | Status::Unreachable) =
                (target, status)
            {
                p.set_interaction(index(t));
            }
        }
        EntityRef::Npc(id) => {
            let (Some(n), Some(meta)) =
                (world.npc_world.npcs.get_mut(&id), world.npcs.get_mut(&id))
            else {
                return;
            };
            match status {
                Status::Ready => n.actor.clear_path(),
                Status::Ended => {
                    meta.interaction = -1;
                    n.actor.clear_path();
                    world.combat_routes.remove(&who);
                }
                Status::Moving | Status::Unreachable => match planned.remove(&who) {
                    Some(Some((steps, run))) => n.actor.set_path(&steps, run),
                    Some(None) => n.actor.clear_path(),
                    None => {}
                },
                _ => {}
            }
            if let (Some(t), Status::Ready | Status::Moving | Status::Unreachable) =
                (target, status)
            {
                meta.interaction = index(t);
            }
        }
    }
}

fn spot_on(target: EntityRef, (spot_id, height): (i64, i64)) -> SpotAnimEvent {
    let (player_id, npc_id) = match target {
        EntityRef::Player(id) => (Some(i64::from(id)), None),
        EntityRef::Npc(id) => (None, Some(i64::from(id))),
    };
    SpotAnimEvent {
        player_id,
        npc_id,
        spot_id,
        height: Some(height),
        delay: Some(0),
        ..SpotAnimEvent::default()
    }
}

/// `playAttackVisuals` + `playBlockAnimation` for one prepared attack.
fn attack_visuals(world: &mut World, frame: &mut Frame, attack: &Attack) {
    let (attacker, target, kind) = (attack.attacker, attack.target, attack.traits.kind);
    let spell = attack
        .traits
        .spell
        .filter(|_| kind == AttackType::Magic)
        .and_then(|s| world.rules.spells.get(&s))
        .cloned();
    if let (EntityRef::Player(id), Some(s)) = (attacker, &spell) {
        let staff = crate::equip::magic_weapon(world, id);
        if let Some(attack_anim) = world.players.get(&id).map(|p| p.combat_rules.attack_anim) {
            let autocast = attack.traits.autocast.then_some(attack_anim);
            let anim =
                crate::combat_rules(&*world.ruleset).cast_anim(&world.rules, s, staff, autocast);
            (world.players.get_mut(&id).expect("live player")).queue_seq(anim, 0, false);
        }
        if let Some(g) = s.cast_spot {
            frame.spot_animations.push(spot_on(attacker, g));
        }
        let weapon = attack.traits.weapon.unwrap_or(-1);
        if let Some(projectile) = s.visuals(weapon).0 {
            crate::magic::launch(world, id, target, projectile, &s.flight);
        }
        return;
    }
    if let (EntityRef::Player(id), AttackType::Magic) = (attacker, kind)
        && let Some(staff) = attack
            .traits
            .weapon
            .and_then(|weapon| powered_spell_profile(world, weapon, attack.traits.special))
            .cloned()
    {
        // A powered staff, or a special borrowing its profile, casts its own spell.
        let profiled = !world.rules.weapon_profiles.is_empty();
        // The trident cast, for a pack with no weapon profiles; otherwise each staff's own.
        let fallback = world.rules.ids.anims.powered_staff;
        let special_anim = attack
            .traits
            .special
            .then(|| {
                attack
                    .traits
                    .weapon
                    .and_then(|weapon| world.rules.specials.get(&weapon))
                    .and_then(|s| s.anim)
            })
            .flatten();
        if let Some(p) = world.players.get_mut(&id) {
            let own = special_anim.unwrap_or(p.combat_rules.attack_anim);
            p.queue_seq(if profiled && own > 0 { own } else { fallback }, 0, false);
        }
        if let Some(g) = staff.cast_spot {
            frame.spot_animations.push(spot_on(attacker, g));
        }
        if let Some(projectile) = staff.projectile {
            let flight = crate::magic::Flight::default();
            crate::magic::launch(world, id, target, projectile, &flight);
        }
        return;
    }
    let special = match (attacker, attack.traits.special, attack.traits.weapon) {
        (EntityRef::Player(_), true, Some(w)) => world.rules.specials.get(&w).cloned(),
        _ => None,
    };
    if let (EntityRef::Player(id), Some(s)) = (attacker, &special) {
        if let Some(p) = world.players.get_mut(&id) {
            let anim = s.anim.unwrap_or(p.combat_rules.attack_anim);
            if anim > 0 {
                p.queue_seq(anim, 0, false);
            }
        }
        if kind == AttackType::Ranged && s.raw["ammoVisuals"] != false {
            ranged_shot(world, frame, id, target, s.graphic.is_none());
        }
        if let Some(g) = s.graphic {
            frame.spot_animations.push(spot_on(attacker, (g, 0)));
        }
        if let Some(g) = s.target_graphic {
            frame.spot_animations.push(spot_on(target, (g, 0)));
        }
        if kind == AttackType::Melee {
            block_animation(world, frame, target);
        }
        return;
    }
    match attacker {
        EntityRef::Player(id) => {
            if let Some(p) = world.players.get_mut(&id) {
                let anim = p.combat_rules.attack_anim;
                if anim > 0 {
                    p.queue_seq(anim, 0, false);
                }
                if let Some(g) = p.combat_rules.cast_graphic.filter(|g| g.id >= 0) {
                    frame.spot_animations.push(SpotAnimEvent {
                        player_id: Some(i64::from(id)),
                        spot_id: g.id,
                        height: g.height,
                        delay: Some(0),
                        ..SpotAnimEvent::default()
                    });
                }
            }
            if kind == AttackType::Ranged {
                ranged_shot(world, frame, id, target, true);
            }
        }
        EntityRef::Npc(id) => {
            let anim = world.rules.npc_types[&world.npcs[&id].spawn.type_id]
                .animations
                .attack;
            if let Some(a) = anim.filter(|&a| a > 0) {
                npc_sequence(world, frame, id, a, false);
            }
        }
    }
    if kind == AttackType::Melee {
        block_animation(world, frame, target);
    }
}

/// The worn weapon holds its own ammo.
fn stored(p: &crate::world::Player) -> bool {
    (p.combat_rules.weapon.as_ref().and_then(|w| w.ammo.as_ref()))
        .is_some_and(|a| a.store.is_some())
}

/// The projectile of the ammo a ranged shot fires (the thrown weapon itself, else the
/// quiver), with its launch graphic unless the special plays its own.
fn ranged_shot(world: &mut World, frame: &mut Frame, id: u32, target: EntityRef, launch: bool) {
    let Some(p) = world.players.get(&id) else {
        return;
    };
    let e = &p.record.equipment;
    let thrown =
        (p.combat_rules.weapon.as_ref().and_then(|w| w.ammo.as_ref())).is_some_and(|a| a.thrown);
    let slot = if thrown {
        world.rules.ids.slots.weapon
    } else {
        world.rules.items.ammo_slot
    };
    let item = match world.combat.players.get(&id).and_then(|f| f.ammo) {
        Some((item, _)) if stored(p) => item,
        _ => e.worn(slot),
    };
    let Some(v) = world.rules.ammo_projectiles.get(&item).cloned() else {
        return;
    };
    if launch && v.launch >= 0 {
        frame
            .spot_animations
            .push(spot_on(EntityRef::Player(id), (v.launch, 100)));
    }
    crate::magic::launch(world, id, target, v.projectile, &v.flight);
}

/// `playBlockAnimation`: an NPC's yields to any sequence this tick; a player's only plays
/// with nothing else queued.
fn block_animation(world: &mut World, frame: &mut Frame, target: EntityRef) {
    match target {
        EntityRef::Npc(id) => {
            let anim = world.rules.npc_types[&world.npcs[&id].spawn.type_id]
                .animations
                .defence;
            if let Some(a) = anim.filter(|&a| a > 0) {
                npc_sequence(world, frame, id, a, true);
            }
        }
        EntityRef::Player(id) => {
            if let Some(p) = world.players.get_mut(&id) {
                let anim = p.combat_rules.block_anim;
                if p.pending_seqs.is_empty() && anim > 0 {
                    p.queue_seq(anim, 0, true);
                }
            }
        }
    }
}

#[cfg(test)]
mod delay_proc_tests {
    use super::*;

    #[test]
    fn delay_proc_draws_every_trial_and_changes_the_delay_only_once() {
        let mut both = false;
        for chance in [0.0, 0.33, 1.0] {
            for rolls in [0, 1, 2, 32] {
                for delta in [-1, 0, 2] {
                    for seed in 0..128 {
                        let mut rng = Mulberry32::new(seed);
                        let mut oracle = Mulberry32::new(seed);
                        let mut successes = 0;
                        if chance > 0.0 && delta != 0 {
                            for _ in 0..rolls {
                                successes += usize::from(oracle.random() < chance);
                            }
                        }
                        let result = roll_delay_proc(chance, rolls, delta, &mut rng);
                        assert_eq!(result, if successes > 0 { delta } else { 0 });
                        assert_eq!(
                            rng.random(),
                            oracle.random(),
                            "all trials consume RNG even after an earlier success"
                        );
                        both |= rolls == 2 && successes == 2;
                    }
                }
            }
        }
        assert!(both);
        for (chance, rolls) in [
            (f64::NAN, 1),
            (f64::INFINITY, 1),
            (-1.0, 1),
            (2.0, 1),
            (1.0, 33),
        ] {
            let mut rng = Mulberry32::new(1);
            assert_eq!(roll_delay_proc(chance, rolls, -1, &mut rng), 0);
            assert_eq!(rng.random(), Mulberry32::new(1).random());
        }
    }
}

#[cfg(test)]
mod route_scope_tests {
    use super::*;

    #[test]
    fn moving_pursuit_replans_on_scene_owner_and_legacy_scope_changes() {
        let mut world = World::new(
            "route-test".into(),
            0,
            [0; 32],
            0,
            Default::default(),
            CollisionWorld::new(),
            Vec::new(),
            crate::ruleset::default_rules(),
        );
        let mut view = kit_world::ViewCollision::default();
        for x in 3200..3208 {
            view.tiles.insert((0, x, 3201), 0);
        }
        world.collision.instances.insert(10, view);
        world.collision.instances.insert(11, Default::default());
        world.content.npcs.entry(1).or_default().world_view = 10;
        let mut npc = kit_world::Npc::new(3201, 3201, 0, 1, 4, 32, 0);
        npc.actor.set_path(&[(3202, 3201)], false);
        world.npc_world.spawn(1, npc);
        let who = EntityRef::Npc(1);
        let mut attacker = Fighter::new(Stats::Npc(Default::default()), 3201, 3201, 0, 100);
        attacker.target = Some(EntityRef::Npc(2));
        attacker.moving = true;
        let target = Fighter::new(Stats::Npc(Default::default()), 3205, 3201, 0, 100);
        let traits = Traits::new(AttackType::Melee, None, 1, 4);
        let mut ctx = TickContext::new(0, 1, &[0; 32], &[0; 32]);
        let mut content = crate::NoContent;
        let lent = RefCell::new(Lent {
            world: &mut world,
            ctx: &mut ctx,
            content: &mut content,
        });
        let mut reach = SimReach {
            lent: &lent,
            run: BTreeMap::new(),
            planned: BTreeMap::new(),
        };
        assert!(reach.route(who, &attacker, &target, &traits));
        assert_eq!(reach.planned[&who], Some((vec![(3202, 3201)], false)));
        let original = lent.borrow().world.combat_routes[&who];
        reach.planned.clear();
        assert!(reach.route(who, &attacker, &target, &traits));
        assert!(
            reach.planned.is_empty(),
            "unchanged scoped pursuit keeps its current path"
        );

        // An unrelated geometry edit retains a still-valid cached pursuit.
        lent.borrow_mut()
            .world
            .collision
            .instances
            .get_mut(&10)
            .unwrap()
            .tiles
            .insert((0, 3207, 3201), -1);
        assert!(reach.route(who, &attacker, &target, &traits));
        assert!(reach.planned.is_empty());

        // A future queued edge matters too: replan before reaching the new obstacle.
        {
            let mut lent = lent.borrow_mut();
            lent.world
                .npc_world
                .npcs
                .get_mut(&1)
                .unwrap()
                .actor
                .set_path(&[(3202, 3201), (3203, 3201)], false);
            lent.world
                .collision
                .instances
                .get_mut(&10)
                .unwrap()
                .tiles
                .insert((0, 3203, 3201), -1);
        }
        assert!(reach.route(who, &attacker, &target, &traits));
        assert_eq!(reach.planned[&who], Some((vec![(3202, 3201)], false)));
        {
            let mut lent = lent.borrow_mut();
            lent.world
                .npc_world
                .npcs
                .get_mut(&1)
                .unwrap()
                .actor
                .set_path(&[(3202, 3201)], false);
            lent.world
                .collision
                .instances
                .get_mut(&10)
                .unwrap()
                .tiles
                .insert((0, 3203, 3201), 0);
        }
        reach.planned.clear();

        for change in ["scene", "owner", "legacy", "shared", "private", "geometry"] {
            {
                let mut lent = lent.borrow_mut();
                let world = &mut *lent.world;
                let npc = world.content.npcs.get_mut(&1).unwrap();
                npc.world_view = if change == "scene" { 11 } else { 10 };
                npc.owner = matches!(change, "owner" | "private").then_some(7);
                world.collision.scoped.clear();
                world
                    .collision
                    .instances
                    .get_mut(&10)
                    .unwrap()
                    .tiles
                    .insert((0, 3202, 3201), if change == "geometry" { -1 } else { 0 });
                if change != "scene" && change != "geometry" {
                    world
                        .collision
                        .scoped
                        .entry((
                            10,
                            if matches!(change, "owner" | "private") {
                                7
                            } else {
                                -1
                            },
                        ))
                        .or_default()
                        .add_flags(3202, 3201, 0, -1);
                }
                let mut saved = serde_json::to_value(original).unwrap();
                if change == "private" {
                    saved["scope"]["owner"] = json!(7);
                }
                if change == "legacy" {
                    saved.as_object_mut().unwrap().remove("scope");
                }
                world
                    .combat_routes
                    .insert(who, serde_json::from_value(saved).unwrap());
            }
            reach.planned.clear();
            assert!(
                !reach.route(who, &attacker, &target, &traits),
                "{change} must replan against blocked collision"
            );
            assert_eq!(
                reach.planned[&who], None,
                "failed replan clears the stale pursuit path"
            );
            assert!(!lent.borrow().world.combat_routes.contains_key(&who));
            assert_eq!(lent.borrow().world.collision.scope(), Default::default());
        }
    }
}

#[cfg(test)]
mod account_status_tests {
    use super::status_deadlines;
    use kit_combat::{Burn, Poison, StatusEffects, Venom};
    #[test]
    fn account_status_deadlines_rebase_every_cursor_without_aging_offline() {
        for poison in [true, false] {
            let mut status = StatusEffects {
                poison: poison.then_some(Poison {
                    potency: 6,
                    hits_since_decrease: 3,
                    next_tick: 110,
                    interval: 30,
                }),
                venom: (!poison).then_some(Venom {
                    stage: 2,
                    last_damage: Some(1),
                    next_tick: 120,
                    interval: 30,
                    ramp: 2,
                    cap: 20,
                }),
                burn: Some(Burn {
                    next_tick: 130,
                    interval: 4,
                    damage: 1,
                    stacks: vec![3, 2],
                    stack_next_ticks: Some(vec![130, 134]),
                }),
                immunity_until: 0,
                ..Default::default()
            };
            status_deadlines(&mut status, 100, false);
            assert_eq!(
                status.burn.as_ref().unwrap().stack_next_ticks,
                Some(vec![30, 34])
            );
            status_deadlines(&mut status, 1000, true);
            assert_eq!(
                status.immunity_until, 0,
                "no immunity is invented for a legacy/empty deadline"
            );
            if poison {
                assert_eq!(status.poison.unwrap().next_tick, 1010);
                assert_eq!(status.poison.unwrap().hits_since_decrease, 3);
            } else {
                assert_eq!(status.venom.unwrap().next_tick, 1020);
                assert_eq!(status.venom.unwrap().stage, 2);
                assert_eq!(status.venom.unwrap().last_damage, Some(1));
            }
            let burn = status.burn.unwrap();
            assert_eq!(burn.next_tick, 1030);
            assert_eq!(burn.stack_next_ticks, Some(vec![1030, 1034]));
            assert_eq!(burn.stacks, [3, 2]);
        }
        let mut immunity = StatusEffects {
            immunity_until: 150,
            venom_immunity_until: 120,
            immunity_hold_tick: Some(100),
            ..Default::default()
        };
        immunity.prevent_applications(&[kit_combat::StatusKind::Poison], 100, 12);
        status_deadlines(&mut immunity, 100, false);
        assert_eq!(immunity.immunity_hold_tick, None);
        status_deadlines(&mut immunity, 1000, true);
        assert_eq!(immunity.immunity_until, 1050);
        assert_eq!(immunity.venom_immunity_until, 1020);
        assert_eq!(
            immunity.application_blocks[&kit_combat::StatusKind::Poison],
            1012
        );
        let mut expired = StatusEffects {
            venom_immunity_until: 99,
            ..Default::default()
        };
        status_deadlines(&mut expired, 100, false);
        status_deadlines(&mut expired, 1000, true);
        assert_eq!(expired.venom_immunity_until, 0);
        let mut due = StatusEffects {
            poison: Some(Poison {
                potency: 6,
                hits_since_decrease: 0,
                next_tick: 80,
                interval: 30,
            }),
            ..Default::default()
        };
        status_deadlines(&mut due, 100, false);
        status_deadlines(&mut due, 1000, true);
        assert_eq!(due.poison.unwrap().next_tick, 1000);
    }
}

#[cfg(test)]
mod line_selection_tests {
    use super::line_intersects;
    #[test]
    fn line_segments_intersect_whole_footprints_in_all_orientations() {
        for step in [
            (1, 0),
            (-1, 0),
            (0, 1),
            (0, -1),
            (1, 1),
            (-1, -1),
            (1, -1),
            (-1, 1),
        ] {
            assert!(line_intersects(
                (10, 10),
                step,
                1,
                (10 + step.0, 10 + step.1),
                1
            ));
            assert!(line_intersects(
                (10, 10),
                step,
                1,
                (10 - step.0, 10 - step.1),
                1
            ));
            assert!(!line_intersects(
                (10, 10),
                step,
                1,
                (10 + 2 * step.0, 10 + 2 * step.1),
                1
            ));
        }
        assert!(line_intersects((10, 10), (1, 0), 1, (8, 9), 2));
        assert!(!line_intersects((10, 10), (1, 0), 1, (8, 11), 2));
        assert!(line_intersects((10, 10), (-1, 1), 1, (7, 10), 3));
        assert!(!line_intersects((10, 10), (-1, 1), 1, (11, 11), 1));
        assert!(!line_intersects(
            (i64::from(i32::MAX), 0),
            (1, 0),
            i64::from(i32::MAX) / 2,
            (i64::from(i32::MIN), 0),
            1
        ));
    }
}

#[cfg(test)]
mod npc_evasion_tests {
    use super::*;
    struct Policy {
        evaded: bool,
        calls: usize,
    }
    impl Content for Policy {
        fn adjust_combat_hit(
            &mut self,
            _: &mut World,
            _: &mut TickContext,
            _: Json,
            hit: &mut kit_combat::HitEvaluation,
        ) {
            hit.damage = 11;
            hit.max_hit = 11;
        }
        fn npc_attack_evaded(
            &mut self,
            _: &mut World,
            _: &mut TickContext,
            player: u32,
            npc: u32,
            kind: AttackType,
            distance: i32,
            weapon: i32,
        ) -> bool {
            assert_eq!(
                (player, npc, kind, distance, weapon),
                (1, 2, AttackType::Melee, 2, -1)
            );
            self.calls += 1;
            self.evaded
        }
    }
    #[test]
    fn evasion_overrides_adjustments_clears_all_hits_and_survives_queue_serialization() {
        for evaded in [false, true] {
            let mut world = World::new(
                "test".into(),
                0,
                [0; 32],
                0,
                Default::default(),
                CollisionWorld::new(),
                Vec::new(),
                crate::ruleset::default_rules(),
            );
            world.npcs.insert(
                2,
                crate::world::Npc {
                    spawn: crate::rules::NpcSpawn {
                        type_id: 77,
                        ..Default::default()
                    },
                    interaction: -1,
                    next_aggression_check: 0,
                },
            );
            let mut tick = TickContext::new(0, 1, &[0; 32], &[0; 32]);
            let mut policy = Policy { evaded, calls: 0 };
            let source = Fighter::new(Stats::Npc(Default::default()), 3200, 3200, 0, 20);
            let target = Fighter::new(Stats::Npc(Default::default()), 3202, 3200, 0, 20);
            let attack = Attack {
                launch_data: vec![],
                origin: Some(0),
                lifetimes: Some([1, 1]),
                attacker: EntityRef::Player(1),
                target: EntityRef::Npc(2),
                clock: 1,
                traits: Traits::new(AttackType::Melee, None, 2, 4),
            };
            let context = AttackCtx {
                attack: &attack,
                attacker: &source,
                target: &target,
                distance: 2,
            };
            let hit = kit_combat::HitEvaluation {
                damage_type: Some(AttackType::Magic),
                attack_roll: 10,
                defence_roll: 1,
                hit_chance: 1_000_000,
                max_hit: 10,
                landed: true,
                successful_rolls: 2,
                pre_protection: 10,
                damage: 10,
                burn: 2,
            };
            let mut hits = vec![hit, hit];
            {
                let lent = RefCell::new(Lent {
                    world: &mut world,
                    ctx: &mut tick,
                    content: &mut policy,
                });
                let mut hooks = ScriptHooks {
                    applied: Vec::new(),
                    lent: &lent,
                    by_pid: BTreeMap::new(),
                    launch_attacker: Some(json!({"kind":"player","id":1,"inventory":[]})),
                    launch_area_charged: false,
                };
                hooks.finalize_hits(&context, &mut hits);
            }
            assert_eq!(
                policy.calls, 1,
                "one decision per rolled opponent, not per hitsplat"
            );
            for hit in &hits {
                assert_eq!(hit.damage, if evaded { 0 } else { 11 });
                assert_eq!(hit.max_hit, if evaded { 0 } else { 11 });
                assert_eq!(hit.landed, !evaded);
                assert_eq!(hit.burn, if evaded { 0 } else { 2 });
                assert_eq!(hit.successful_rolls, if evaded { 0 } else { 2 });
                assert_eq!(hit.pre_protection, if evaded { 0 } else { 10 });
            }
            let mut queue = kit_combat::HitQueue::default();
            queue.enqueue(attack, &hits[0], AttackType::Melee, 5);
            let restored: kit_combat::HitQueue =
                serde_json::from_value(serde_json::to_value(&queue).unwrap()).unwrap();
            let pending = restored.iter().next().unwrap();
            assert_eq!(pending.damage, hits[0].damage);
            assert_eq!(pending.landed, hits[0].landed);
            assert_eq!(pending.burn, hits[0].burn);
        }
    }
}

#[cfg(test)]
mod powered_profile_tests {
    use super::*;
    #[test]
    fn profile_alias_is_special_only_and_invalid_references_do_not_fall_back() {
        let mut world = World::new(
            "test".into(),
            0,
            [0; 32],
            0,
            Default::default(),
            CollisionWorld::new(),
            vec![],
            crate::ruleset::default_rules(),
        );
        world.rules.powered_staves.insert(
            77,
            crate::PoweredStaff::from_json(
                &json!({"canTargetPlayers":true,"maxHit":{"divisor":4,"offset":-2}}),
            ),
        );
        world.rules.specials.insert(
            66,
            crate::Special::from_json(&json!({"name":"fixture","energyCost":50,"hitCount":1,
            "roll":{"poweredSpellWeaponId":77}}))
            .unwrap(),
        );
        assert!(
            powered_spell_profile(&world, 66, false).is_none(),
            "ordinary attacks do not borrow the spell"
        );
        assert_eq!(
            powered_spell_profile(&world, 66, true)
                .unwrap()
                .max_hit
                .unwrap()
                .at(80),
            18
        );
        assert!(
            !world.rules.powered_staves.contains_key(&66),
            "no permanent weapon-mode registration"
        );
        world.rules.powered_staves.insert(
            66,
            crate::PoweredStaff::from_json(&json!({"maxHit":{"divisor":2}})),
        );
        for invalid in [json!(999), json!("77"), json!(i64::MAX)] {
            world.rules.specials.get_mut(&66).unwrap().raw["roll"]["poweredSpellWeaponId"] =
                invalid;
            assert!(powered_spell_profile(&world, 66, true).is_none());
            assert_eq!(
                powered_spell_profile(&world, 66, false)
                    .unwrap()
                    .max_hit
                    .unwrap()
                    .at(80),
                40
            );
        }
    }
}
