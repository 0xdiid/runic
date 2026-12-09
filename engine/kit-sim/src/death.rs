//! Player death (`PlayerDeathService`): locked at the fatal hit, the death animation the
//! tick after, then after `deathTicks` the item rules, the restore and the respawn. Lost
//! items go to the ground or to held recovery under the game's policy. Scenes may
//! supply a public recovery location, captured at the fatal hit.

use kit_core::EntityRef;
use kit_core::TickContext;
use kit_ground::SpawnOpts;
use kit_items::ItemState;
use serde_json::{Value as Json, json};
use std::collections::{BTreeMap, BTreeSet};

use crate::content::Content;
use crate::phases::Frame;
use crate::rules::Tile;
use crate::world::{Player, World};

/// `DeathType`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum DeathKind {
    Dangerous,
    Pvp,
    /// Nothing is lost (the free-for-all arena).
    Safe,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum ItemSource {
    Inventory(usize),
    Equipment(usize),
}

/// `ValuedItem`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DeathItem {
    pub item: i32,
    pub qty: i64,
    pub source: ItemSource,
    pub value: i64,
    pub tradeable: bool,
    pub state: Option<ItemState>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
enum Phase {
    /// Dies this tick; the animation starts next tick.
    Queued,
    Animation,
}

/// Game-authored routing fixed at the fatal hit. Item-source exclusions remain
/// physical references; no game item or account identities are interpreted here.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct DeathRecoveryPolicy {
    pub hold_losses: bool,
    /// When adding losses, use this destination for new and existing storage.
    #[serde(default)]
    pub held_location: Option<Tile>,
    /// Physical sources held in addition to the global route. Explicit sources
    /// take priority over the generic supply-pile exception.
    #[serde(default)]
    pub held_sources: Vec<ItemSource>,
    /// Optional complete output distributions for selected physical sources.
    #[serde(default)]
    pub source_routes: Vec<DeathSourceRoute>,
    /// Output transforms for protected portions, independent of loss redirection.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kept_source_routes: Vec<DeathSourceRoute>,
    pub ground: Option<DeathGroundPolicy>,
    pub discard: Vec<ItemSource>,
}
/// One physical loss may produce several outputs with separate destinations.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct DeathSourceRoute {
    pub source: ItemSource,
    pub held: Vec<DeathOutput>,
    /// Returned after losses and kept equipment settle; overflow remains held.
    #[serde(default)]
    pub retained: Vec<DeathOutput>,
    pub ground: Vec<DeathOutput>,
}
#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
pub struct DeathOutput {
    pub item: i32,
    pub qty: i64,
    pub state: Option<ItemState>,
}
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct DeathGroundPolicy {
    pub private_ticks: i64,
    pub duration_ticks: i64,
    pub account_bound: bool,
    pub public_location: Option<Tile>,
}

/// One pending death and its context, fixed at the fatal hit.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct PlayerDeath {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_policy: Option<DeathRecoveryPolicy>,
    pub tick: u64,
    pub kind: DeathKind,
    pub tile: Tile,
    pub killer: Option<u32>,
    /// Ground-loot beneficiary fixed at the fatal hit, independent of later
    /// disconnects or connection-ID reuse. Deaths saved without one stay unattributed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ground_owner_account: Option<String>,
    pub pvp_level: i64,
    pub world_view: i64,
    /// Captured public recovery location for a scene that opts in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovery_tile: Option<Tile>,
    pub respawn: Tile,
    pub kept: Vec<DeathItem>,
    pub lost: Vec<DeathItem>,
    /// Lost items held for the player, filled at the respawn.
    pub held: Vec<(i32, i64)>,
    phase: Phase,
    ticks_left: i64,
}

pub(crate) fn context(d: &PlayerDeath) -> Json {
    let kind = match d.kind {
        DeathKind::Dangerous => "dangerous",
        DeathKind::Pvp => "pvp",
        DeathKind::Safe => "safe",
    };
    json!({"deathTick":d.tick,"deathType":kind,"pvpLevel":d.pvp_level,
        "deathLocation":{"x":d.tile.x,"y":d.tile.y,"level":d.tile.level,"worldViewId":d.world_view},"killerId":d.killer})
}

#[derive(serde::Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Disposition {
    Default,
    Redirect,
}
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RecoveryPlan {
    disposition: Disposition,
    #[serde(default)]
    state: Vec<crate::payment::StateEdit>,
}

fn recovery(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    id: u32,
    d: &PlayerDeath,
) -> Option<bool> {
    let losses = d
        .lost
        .iter()
        .filter(|item| {
            !d.recovery_policy
                .as_ref()
                .is_some_and(|p| p.discard.contains(&item.source))
                && !world
                    .rules
                    .item_rules
                    .get(&item.item)
                    .is_some_and(|r| r.destroyed_on_death)
        })
        .map(|item| {
            let mut row = json!({"itemId":item.item,"quantity":item.qty});
            if let Some(state) = crate::dispatch::state_json(&item.state) {
                row["state"] = state;
            }
            row
        })
        .collect::<Vec<_>>();
    let value = match content.player_death_recovery_plan(world, ctx, id, d, json!(losses)) {
        Ok(value) => value,
        Err(error) => {
            world.content.logs.push(("error".into(), error));
            return None;
        }
    };
    if value.is_null() {
        return Some(false);
    }
    let Ok(plan) = serde_json::from_value::<RecoveryPlan>(value) else {
        return None;
    };
    let mut keys = BTreeSet::new();
    if plan.state.len() > 64
        || plan.state.iter().any(|e| {
            !kit_core::bounded_key(&e.key)
                || !keys.insert(&e.key)
                || world
                    .content
                    .players
                    .get(&id)
                    .and_then(|p| p.state.get(&e.key))
                    != e.expected.value()
        })
    {
        return None;
    }
    let writes = plan.state.iter().any(|e| e.next.is_some());
    if plan.disposition == Disposition::Redirect && !writes {
        return None;
    }
    if writes && !sources_match(world, id, d) {
        return None;
    }
    for edit in plan.state {
        if let Some(next) = edit.next {
            match next {
                crate::payment::StateValue::Missing => {
                    world.content.player(id).state.remove(&edit.key);
                }
                crate::payment::StateValue::Value { value } => {
                    world.content.player(id).state.insert(edit.key, value);
                }
            }
        }
    }
    Some(plan.disposition == Disposition::Redirect)
}

fn sources_match(world: &World, id: u32, d: &PlayerDeath) -> bool {
    let Some(p) = world.players.get(&id) else {
        return false;
    };
    let mut expected = BTreeMap::new();
    for item in d.kept.iter().chain(&d.lost) {
        let source = match item.source {
            ItemSource::Inventory(slot) => (false, slot),
            ItemSource::Equipment(slot) => (true, slot),
        };
        let entry = expected
            .entry(source)
            .or_insert((item.item, 0i64, item.state));
        if entry.0 != item.item || entry.2 != item.state {
            return false;
        }
        let Some(qty) = entry.1.checked_add(item.qty) else {
            return false;
        };
        entry.1 = qty;
    }
    expected.into_iter().all(|((equipment, slot), expected)| {
        let actual = if equipment {
            p.record.equipment.items.get(slot).map(|&item| {
                (
                    item,
                    p.record.equipment.qty[slot].max(1),
                    p.record.equipment.states[slot],
                )
            })
        } else {
            p.record
                .inventory
                .slots
                .get(slot)
                .map(|s| (s.item, s.qty, s.state))
        };
        actual == Some(expected)
    })
}

/// `PlayerDeathService.startPlayerDeath`, from the fatal hit. False when already dying.
pub(crate) fn start(world: &mut World, id: u32, killer: Option<u32>, tick: u64) -> bool {
    if world.player_deaths.iter().any(|d| d.0 == id) {
        return false;
    }
    let beneficiary = world.ruleset.death_beneficiary(world, id, killer, tick);
    let Some(p) = world.players.get_mut(&id) else {
        return false;
    };
    p.locked = true;
    let tile = Tile {
        x: p.actor.tile_x,
        y: p.actor.tile_y,
        level: p.actor.level,
    };
    let areas = &world.rules.areas;
    let (x, y, level) = (tile.x.into(), tile.y.into(), tile.level.into());
    let pvp_level = areas.pvp_level(x, y, level);
    let world_view = world.content.world_view(id);
    let kind = if areas.is_safe_death(x, y, level, world_view) {
        DeathKind::Safe
    } else if beneficiary.is_some() {
        DeathKind::Pvp
    } else {
        DeathKind::Dangerous
    };
    if kind != DeathKind::Safe {
        world.ruleset.clone().prepare_death(world, id, kind);
    }
    let (kept, lost) = match kind {
        DeathKind::Safe => (Vec::new(), Vec::new()),
        _ => world.ruleset.clone().kept_items_for_death(world, id, kind),
    };
    let recovery_tile = world
        .content
        .instances
        .get(&id)
        .filter(|i| i.world_view == world_view)
        .and_then(|i| i.death_recovery.as_ref())
        .and_then(|v| {
            Some(Tile {
                x: i32::try_from(v["x"].as_i64()?).ok()?,
                y: i32::try_from(v["y"].as_i64()?).ok()?,
                level: i32::try_from(v["level"].as_i64()?).ok()?,
            })
        });
    let respawn = world.players[&id].respawn;
    let ground_owner_account = if kind == DeathKind::Pvp {
        beneficiary
    } else {
        world.players.get(&id).map(|p| p.account.clone())
    };
    let mut death = PlayerDeath {
        recovery_policy: None,
        tick,
        kind,
        tile,
        killer,
        ground_owner_account,
        pvp_level,
        world_view,
        recovery_tile,
        respawn,
        kept,
        lost,
        held: Vec::new(),
        phase: Phase::Queued,
        ticks_left: world.rules.timers.death_ticks,
    };
    death.recovery_policy = Some(world.ruleset.death_recovery_policy(world, id, &death));
    world.player_deaths.push((id, death));
    true
}

/// `runDeathPhase`: start the animation the tick after death, respawn once it has played.
pub(crate) fn tick(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    content: &mut dyn Content,
) {
    let anim = world.rules.timers.death_anim;
    let deaths = std::mem::take(&mut world.player_deaths);
    let mut keep = Vec::new();
    for (id, mut d) in deaths {
        if d.phase == Phase::Queued {
            if frame.tick > d.tick {
                if let Some(p) = world.players.get_mut(&id) {
                    p.queue_seq(anim, 0, false);
                }
                d.phase = Phase::Animation;
                let killer = d.killer.map(kit_core::EntityRef::Player);
                let ruleset = world.ruleset.clone();
                ruleset.death_effects(world, &mut ctx.rng, frame, id, killer, ctx.tick);
            }
            keep.push((id, d));
            continue;
        }
        if d.ticks_left > 0 {
            d.ticks_left -= 1;
        }
        if d.ticks_left > 0 {
            keep.push((id, d));
            continue;
        }
        if !complete(world, ctx, frame, content, id, &mut d) {
            keep.push((id, d));
            continue;
        }
        content.on_player_respawn(world, ctx, id, &d);
    }
    // Deaths started by content during the respawns follow the survivors.
    keep.append(&mut world.player_deaths);
    world.player_deaths = keep;
}

/// `completePlayerDeath`.
fn complete(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    content: &mut dyn Content,
    id: u32,
    d: &mut PlayerDeath,
) -> bool {
    if !world.players.contains_key(&id) {
        return true;
    }
    let Some(redirect) = recovery(world, ctx, content, id, d) else {
        return false;
    };
    // Launched attacks may finish during the death animation, but cannot
    // carry either actor's old life into the restored player.
    world
        .content
        .retire_combat_lifetime(kit_core::EntityRef::Player(id));
    drop_items(world, frame.tick, id, d, redirect);
    restore(world, id, frame.tick);
    // The client sees the emptied inventory and the restored stats.
    let skills = world.players[&id].record.skills.skills.len();
    let out = world.content.out(id);
    out.inventory = true;
    out.skills.extend(0..skills);
    let p = world.players.get_mut(&id).unwrap();
    // refreshAppearanceKits + queueAppearanceSnapshot now, markAppearanceDirty for next tick.
    p.appearance_snapshot = true;
    p.appearance_changed = true;
    teleport(p, frame, d.respawn);
    p.queue_seq(-1, 0, false);
    p.locked = false;
    // The skull is cleared once this death has used it.
    crate::pvp::unskull(p, world.rules.ids.icons);
    p.pvp.aggressors.clear();
    true
}

/// `processItemsOnDeath`: lost items leave the player for the grave or the ground; kept
/// equipment moves into the freed inventory.
fn drop_items(world: &mut World, tick: u64, id: u32, d: &mut PlayerDeath, redirect: bool) {
    let ruleset = world.ruleset.clone();
    let hold_losses = d.kind != DeathKind::Safe
        && d.recovery_policy
            .as_ref()
            .map_or_else(|| ruleset.death_holds_losses(d), |p| p.hold_losses);
    let ground_policy = d.recovery_policy.as_ref().and_then(|p| p.ground.as_ref());
    let mut losses = Vec::new();
    let mut retained = Vec::new();
    let owner = match d.kind {
        DeathKind::Pvp => d.killer.unwrap_or(id),
        _ => id,
    };
    let supply_piles = {
        let p = &world.players[&id];
        let (varp, mask) = world.rules.death_supply_pile;
        p.record.vars.varp(varp) & mask == 0
    };
    let portions = d
        .lost
        .iter()
        .copied()
        .map(|i| (i, false))
        .chain(d.kept.iter().copied().map(|i| (i, true)))
        .collect::<Vec<_>>();
    for (item, protected) in portions {
        let route = d.recovery_policy.as_ref().and_then(|p| {
            let routes = if protected {
                &p.kept_source_routes
            } else {
                &p.source_routes
            };
            routes.iter().find(|r| r.source == item.source)
        });
        if protected && route.is_none() {
            continue;
        }
        remove_item(world.players.get_mut(&id).unwrap(), &item);
        let r = world.rules.item_rules.get(&item.item).copied();
        if !protected
            && (redirect
                || r.is_some_and(|r| r.destroyed_on_death)
                || d.recovery_policy
                    .as_ref()
                    .is_some_and(|p| p.discard.contains(&item.source)))
        {
            continue;
        }
        let explicit_held = d.kind != DeathKind::Safe
            && d.recovery_policy
                .as_ref()
                .is_some_and(|p| p.held_sources.contains(&item.source));
        let grave = hold_losses || explicit_held;
        let supply = route.is_none()
            && grave
            && !explicit_held
            && supply_piles
            && r.is_some_and(|r| r.death_supply);
        let (held, ground) = if let Some(route) = route {
            retained.extend(route.retained.iter().copied());
            (route.held.clone(), route.ground.clone())
        } else if grave && !supply {
            (
                vec![DeathOutput {
                    item: item.item,
                    qty: item.qty,
                    state: item.state,
                }],
                vec![],
            )
        } else {
            let (drop, qty) = ruleset.lost_item_drop(world, d, &item);
            (
                vec![],
                vec![DeathOutput {
                    item: drop,
                    qty,
                    state: if drop == item.item { item.state } else { None },
                }],
            )
        };
        for output in held {
            d.held.push((output.item, output.qty));
            let mut entry = json!({ "itemId": output.item, "quantity": output.qty });
            if let Some(st) = crate::dispatch::state_json(&output.state) {
                entry["state"] = st;
            }
            losses.push(entry);
        }
        for output in ground {
            let c = world.rules.constants.death;
            let (private, duration) = if supply {
                (c.supply_pile_ticks, c.supply_pile_ticks)
            } else if let Some(policy) = ground_policy {
                (policy.private_ticks, policy.duration_ticks)
            } else {
                (c.drop_private_ticks, c.drop_ticks)
            };
            let opts = SpawnOpts {
                owner: Some(
                    d.ground_owner_account
                        .as_ref()
                        .map_or(i64::from(owner), |account| {
                            world
                                .players
                                .values()
                                .find(|p| &p.account == account)
                                .map_or(-1, |p| i64::from(p.id))
                        }),
                ),
                reward_owner: d.ground_owner_account.clone(),
                private_ticks: Some(private),
                duration_ticks: Some(duration),
                death_pile: supply || ground_policy.is_some_and(|p| p.account_bound),
                state: output.state,
                ..SpawnOpts::default()
            };
            let recovery = ground_policy.and_then(|p| p.public_location).or(if supply {
                d.recovery_tile
            } else {
                None
            });
            let tile = recovery.unwrap_or(d.tile);
            let t = kit_ground::Tile {
                x: tile.x,
                y: tile.y,
                level: tile.level,
            };
            world.ground.spawn(
                output.item,
                output.qty,
                t,
                tick as i64,
                &opts,
                if recovery.is_some() {
                    -1
                } else {
                    d.world_view as i32
                },
            );
        }
    }
    let p = world.players.get_mut(&id).unwrap();
    for item in &d.kept {
        if d.recovery_policy
            .as_ref()
            .is_some_and(|p| p.kept_source_routes.iter().any(|r| r.source == item.source))
        {
            continue;
        }
        if let ItemSource::Equipment(slot) = item.source {
            move_to_inventory(world.rules.item_rules.get(&item.item), p, slot, item);
        }
    }
    for output in retained {
        let added = world.players.get_mut(&id).unwrap().record.inventory.add(
            &world.rules.items,
            output.item.into(),
            output.qty,
            true,
            output.state,
        );
        if added != Ok(output.qty) {
            d.held.push((output.item, output.qty));
            let mut entry = json!({"itemId":output.item,"quantity":output.qty});
            if let Some(state) = crate::dispatch::state_json(&output.state) {
                entry["state"] = state;
            }
            losses.push(entry);
        }
    }
    let location = d.recovery_policy.as_ref().and_then(|p| p.held_location);
    add_losses(
        world,
        id,
        location.unwrap_or(d.recovery_tile.unwrap_or(d.tile)),
        losses,
        location.is_some(),
    );
}

/// Merge held losses and refresh their timer. An explicit captured destination
/// relocates existing storage; otherwise its previous location survives.
fn add_losses(world: &mut World, id: u32, tile: Tile, losses: Vec<Json>, relocate: bool) {
    if losses.is_empty() {
        return;
    }
    let grave_ticks = world.rules.constants.death.grave_ticks;
    let p = world.content.player(id);
    // Content runs the held losses' timer from its per-player tick.
    p.tick_awake = true;
    match &mut p.held_losses {
        Some(g) => {
            if relocate {
                g.tile = (tile.x.into(), tile.y.into(), tile.level.into());
            }
            g.ticks = grave_ticks;
            g.items.extend(losses);
        }
        None => {
            p.held_losses = Some(crate::host::HeldLosses {
                tile: (tile.x.into(), tile.y.into(), tile.level.into()),
                ticks: grave_ticks,
                items: losses,
            });
        }
    }
}

fn remove_item(p: &mut Player, item: &DeathItem) {
    match item.source {
        ItemSource::Inventory(slot) => {
            let s = &mut p.record.inventory.slots[slot];
            if s.item == item.item {
                s.qty = (s.qty - item.qty).max(0);
                if s.qty == 0 {
                    s.item = -1;
                    s.state = None;
                }
            }
        }
        ItemSource::Equipment(slot) => {
            let e = &mut p.record.equipment;
            if e.items[slot] == item.item {
                let left = (e.qty[slot].max(1) - item.qty).max(0);
                if left == 0 {
                    e.items[slot] = -1;
                    e.qty[slot] = 0;
                    e.states[slot] = None;
                } else {
                    e.qty[slot] = left;
                }
            }
        }
    }
}

/// `moveEquipmentToInventory`: onto a matching stack or into the first free slot.
fn move_to_inventory(
    rule: Option<&crate::rules::ItemRules>,
    p: &mut Player,
    slot: usize,
    item: &DeathItem,
) {
    let e = &mut p.record.equipment;
    let state = e.states[slot];
    let stackable = state.is_none() && rule.is_some_and(|r| r.ground.stackable);
    let inv = &mut p.record.inventory.slots;
    let stack = inv
        .iter()
        .position(|s| stackable && s.item == item.item && s.qty > 0 && s.state.is_none());
    let Some(dest) = stack.or_else(|| inv.iter().position(|s| s.item <= 0 || s.qty <= 0)) else {
        return;
    };
    let s = &mut inv[dest];
    s.qty = if stack.is_some() {
        s.qty + item.qty
    } else {
        item.qty
    };
    s.item = item.item;
    s.state = state;
    e.items[slot] = -1;
    e.qty[slot] = 0;
    e.states[slot] = None;
}

/// `restorePlayerState`: full stats and energy, no combat, and NPCs let go.
fn restore(world: &mut World, id: u32, tick: u64) {
    let skills = &world.rules.items.skills;
    let p = world.players.get_mut(&id).unwrap();
    let max = p.record.skills.hp_max(skills);
    p.record.skills.set_hp(skills, max);
    for s in 0..p.record.skills.skills.len() {
        if s != skills.hitpoints {
            let base = p.record.skills.skills[s].base;
            p.record.skills.set_boost(skills, s, base);
        }
    }
    if p.actor.run_energy != kit_world::RUN_ENERGY_MAX {
        p.actor.run_energy = kit_world::RUN_ENERGY_MAX;
        p.energy_dirty = true;
    }
    p.special_energy = 100;
    p.npc_combat = None;
    p.clear_interaction_target();
    p.clear_interaction();
    p.actor.clear_path();
    p.pending_walk = None;
    {
        if let Some(f) = world.combat.players.get_mut(&id) {
            f.target = None;
            f.hp = max as i32;
        }
        world.combat_routes.remove(&EntityRef::Player(id));
    }
    let c = world.content.player(id);
    // Respawn is a combat reset even when no content script clears the target.
    // Invalidate callbacks captured against the actor's previous life.
    c.combat_generation += 1;
    c.actor_life_generation = c
        .actor_life_generation
        .checked_add(1)
        .expect("actor life identity exhausted");
    c.target = None;
    c.instant_specials.clear();
    c.statuses.remove(crate::special::MELEE_HALVED);
    c.set_active_statuses(Vec::new(), tick);
    c.quick_prayers_enabled = false;
    c.prayer_drain = 0;
    // The refilled orb; an unarmed respawn changes no weapon that would send it.
    crate::services::send_combat_state(world, id);
    release_targets(world, id, tick);
}

/// Fighters targeting a respawned player stop.
fn release_targets(world: &mut World, id: u32, tick: u64) {
    let me = Some(EntityRef::Player(id));
    for (&other, f) in world
        .combat
        .players
        .iter_mut()
        .filter(|(_, f)| f.target == me)
    {
        f.target = None;
        world.combat_routes.remove(&EntityRef::Player(other));
    }
    for (&npc, f) in world.combat.npcs.iter_mut().filter(|(_, f)| f.target == me) {
        f.target = None;
        world.combat_routes.remove(&EntityRef::Npc(npc));
        if let Some(n) = world.npc_world.npcs.get_mut(&npc) {
            n.actor.clear_path();
            n.in_combat = false;
        }
        if let Some(meta) = world.npcs.get_mut(&npc) {
            meta.interaction = -1;
            meta.next_aggression_check = tick + 10;
        }
    }
}

/// `MovementService.teleportPlayer` during the tick: the frame's view jumps with it.
fn teleport(p: &mut Player, frame: &mut Frame, to: Tile) {
    p.clear_interaction();
    p.stop_animation();
    p.walk_destination = None;
    p.actor.teleport(to.x, to.y, Some(to.level));
    p.actor.queue.teleported = false;
    {
        p.aggression = None;
    }
    frame.teleported(p);
}

#[cfg(test)]
mod recovery_schema_tests {
    use super::*;
    #[test]
    fn old_pending_death_has_no_override_and_authored_recovery_survives_round_trip() {
        let legacy = json!({"tick":1,"kind":"Dangerous","tile":{"x":100,"y":200,"level":1},"killer":null,"pvp_level":0,"world_view":7,
            "respawn":{"x":3,"y":4,"level":0},"kept":[],"lost":[],"held":[],"phase":"Queued","ticks_left":6});
        let mut death: PlayerDeath = serde_json::from_value(legacy.clone()).unwrap();
        assert!(death.ground_owner_account.is_none());
        assert!(death.recovery_tile.is_none());
        assert_eq!(serde_json::to_value(&death).unwrap(), legacy);
        death.ground_owner_account = Some("original-account".into());
        death.recovery_tile = Some(Tile {
            x: 5,
            y: 6,
            level: 0,
        });
        let restored: PlayerDeath =
            serde_json::from_value(serde_json::to_value(death).unwrap()).unwrap();
        assert_eq!(restored.recovery_tile.unwrap().x, 5);
        assert_eq!(
            restored.ground_owner_account.as_deref(),
            Some("original-account")
        );
    }
}
