//! Host services not served in dispatch.rs: combat, actions, magic costs, locs, ground items,
//! pathing, movement, camera, projectiles, instances, followers, NPCs, secrets and the rest.
//! OSRS rules (door pairs, the music catalogue, autocast menus) live in the content pack.

use kit_content::HostResult;
use kit_core::{EntityRef, hex};
use kit_protocol::actor::{HIT_TYPE_MAX, HitsplatEvent, SMART_MAX, SpotAnimEvent};
use kit_protocol::players::{ForcedChat, ForcedMovement};
use kit_protocol::wire::{self, Camera, ServerMessage};
use kit_tasks::{LockState, Reject, Request};
use kit_world::{PathRequest, can_actor_step, projectile_clear};
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};

use crate::dispatch::{
    Args, NULL, WorldHost, not_implemented, npc_ref, num, open_options, slot_json, state_json,
    state_of,
};
use crate::host::{ContentNpc, Instance, LiveScene, LocKey, SceneOwner, SharedInstance};
use crate::rules::NpcSpawn;
use crate::views::{damage_player, face_angle};
use crate::world::{PLAYER_INDEX_OFFSET, World, npc_region_key};
use crate::zones::LOC_VIEW_RADIUS;

#[derive(Clone, Copy)]
enum LocAnimationRetirement<'a> {
    Shapes(&'a [i64]),
    ExactIds(&'a [i64]),
}

type SharedLocKey = (i64, i64, i64, i64, i64);

/// Every endpoint and recorded ID of one exact source chain, captured before mutation.
struct LocChangeImpact {
    anchors: std::collections::BTreeSet<(i64, i64)>,
    ids: Vec<i64>,
}

impl LocChangeImpact {
    fn capture(
        key: SharedLocKey,
        previous: Option<&Json>,
        from: (i64, (i64, i64)),
        to: (i64, (i64, i64)),
    ) -> Self {
        let mut anchors = std::collections::BTreeSet::from([(key.2, key.3), from.1, to.1]);
        let mut ids = vec![key.4, from.0, to.0];
        if let Some(previous) = previous {
            if let Some(at) = tile(&previous["newTile"]) {
                anchors.insert(at);
            }
            ids.extend(num(&previous["newId"]));
        }
        ids.retain(|id| *id > 0);
        ids.sort_unstable();
        ids.dedup();
        Self { anchors, ids }
    }
}

fn stamp_named_source(value: &mut Option<Json>, sequence: &mut u64) -> HostResult<()> {
    if let Some(record) = value
        && record["sourceKey"].is_string()
    {
        *sequence = sequence
            .checked_add(1)
            .ok_or("named location ownership exhausted")?;
        record["sourceToken"] = json!(sequence.to_string());
    }
    Ok(())
}

fn plan_loc_change(
    changes: &std::collections::BTreeMap<SharedLocKey, Json>,
    wv: i64,
    level: i64,
    (old, old_tile): (i64, (i64, i64)),
    (new, new_tile): (i64, (i64, i64)),
    o: &Json,
    named_root: Option<SharedLocKey>,
) -> HostResult<(SharedLocKey, Option<Json>)> {
    let at = |t: (i64, i64)| json!({ "x": t.0, "y": t.1 });
    let mut candidates = changes.iter().filter_map(|(&k, c)| {
        // Zero denotes an explicit spawn, not a continuation of a removed root.
        (old > 0
            && k.0 == wv
            && k.1 == level
            && num(&c["newId"]) == Some(old)
            && c["newTile"] == at(old_tile))
        .then_some(k)
    });
    let direct = (wv, level, old_tile.0, old_tile.1, old);
    let key = if let Some(key) = named_root {
        key
    } else if changes.contains_key(&direct) {
        // A named authored root wins over coincident replacement IDs, as on the client.
        direct
    } else {
        let continued = candidates.next();
        if candidates.next().is_some() {
            return Err("locs.emitChange: ambiguous shared location source".into());
        }
        continued.unwrap_or(direct)
    };
    let previous = changes.get(&key);
    let rotation = num(&o["newRotation"])
        .or_else(|| previous.and_then(|c| num(&c["newRotation"])))
        .map(|r| r & 3);
    let original_rotation = previous
        .map(|c| num(&c["oldRotation"]))
        .unwrap_or_else(|| num(&o["oldRotation"]))
        .map(|r| r & 3);
    // Equal IDs/tiles do not imply equal geometry. If the baseline orientation
    // is unknown, retain an explicit rotation rather than silently resetting it.
    let restored_rotation = rotation.is_none() || rotation == original_rotation;
    if (key.4 <= 0 && new == 0) || (key.4 == new && (key.2, key.3) == new_tile && restored_rotation)
    {
        return Ok((key, None));
    }
    let mut c = previous.cloned().unwrap_or_else(|| {
        json!({
            "worldViewId": wv, "oldId": old, "level": level,
            "oldTile": at(old_tile), "oldRotation": o["oldRotation"],
        })
    });
    if named_root.is_some() {
        c["oldId"] = json!(0);
        c["sourceKey"] = o["sourceKey"].clone();
    }
    c["newId"] = json!(new);
    c["newTile"] = at(new_tile);
    c["newRotation"] = json!(rotation);
    if key.4 <= 0
        && let Some(shape) = num(&o["newShape"])
    {
        c["newShape"] = json!(shape.clamp(0, kit_world::shape::MAX.into()));
    }
    Ok((key, Some(c)))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LocationCommit {
    world_view_id: i64,
    changes: Vec<LocationEdit>,
    #[serde(default)]
    state: Vec<LocationStateEdit>,
}
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LocationEdit {
    old_id: i32,
    new_id: i32,
    level: i32,
    old_tile: LocationTile,
    new_tile: LocationTile,
    old_rotation: Option<u8>,
    new_rotation: Option<u8>,
    new_shape: Option<u8>,
    source_key: Option<String>,
}
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct LocationTile {
    x: i32,
    y: i32,
}
use crate::payment::{StateEdit as LocationStateEdit, StateValue as LocationStateValue};

/// Players this far from an event's tile get it (the loaded scene's reach).
const VIEW_RADIUS: i64 = 32;
const TELEPORT_GROUP: &str = "movement.teleport";
pub(crate) const FIRST_INSTANCE_VIEW: i64 = 4000;
/// A shared instance group nobody in the world has stood in for this long (game time:
/// ticks times `tick_ms`) is dropped with its collision, ground items and locs; the next
/// `createShared` under its key builds a fresh one.
pub(crate) const SHARED_GROUP_IDLE_MS: u64 = 5 * 60 * 1000;
const INSTANCE_CHUNKS: usize = 13;
// Increment whenever persisted derived overlays need rebuilding under new semantics.
const LOC_COLLISION_VERSION: u32 = 10;
/// Node's `scryptSync` defaults: N = 2^14, r = 8, p = 1, 32-byte key.
const PIN_SCRYPT: (u8, u32, u32, usize) = (14, 8, 1, 32);
/// The player's open minigame session (`sessions.open`): game, seed and tick. Persisted.
const SESSION: &str = "session.open";

fn tile(v: &Json) -> Option<(i64, i64)> {
    Some((num(&v["x"])?, num(&v["y"])?))
}

fn level_of(v: &Json, d: i64) -> i64 {
    num(&v["level"]).or_else(|| num(&v["plane"])).unwrap_or(d)
}

/// Instance placement must be checked before retiring the player's current scene.
fn instance_destination(v: &Json) -> Option<(i64, i64, i64)> {
    let x = i64::from(i32::try_from(v["x"].as_i64()?).ok()?);
    let y = i64::from(i32::try_from(v["y"].as_i64()?).ok()?);
    let level = match v.get("level").or_else(|| v.get("plane")) {
        Some(value) => value.as_i64()?,
        None => 0,
    };
    (0..=i64::from(i32::MAX))
        .contains(&level)
        .then_some((x, y, level))
}

fn reject_reason(r: Reject) -> &'static str {
    match r {
        Reject::NotRegistered => "not_registered",
        Reject::Interrupted => "interrupted",
        Reject::GroupPending => "group_pending",
        Reject::QueueFull => "queue_full",
    }
}

fn strings(v: &Json) -> Vec<String> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|s| s.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

/// `buildInstanceTemplate`: 4 planes x 13 x 13 packed chunk references, -1 for empty.
fn build_template(copies: &Json) -> Json {
    let mut t = vec![vec![vec![-1i64; INSTANCE_CHUNKS]; INSTANCE_CHUNKS]; 4];
    for c in copies.as_array().into_iter().flatten() {
        let n = |k: &str, d: i64| num(&c[k]).unwrap_or(d);
        let (sx, sy) = (
            n("sourceBaseX", 0).div_euclid(8),
            n("sourceBaseY", 0).div_euclid(8),
        );
        let (dx, dy) = (n("destinationChunkX", 6), n("destinationChunkY", 6));
        let rot = n("rotation", 0);
        let planes: Vec<i64> = c["sourcePlanes"]
            .as_array()
            .map(|p| p.iter().filter_map(num).collect())
            .unwrap_or_else(|| vec![0, 1, 2, 3]);
        for plane in planes {
            let p = plane.clamp(0, 3);
            for x in 0..n("widthChunks", 1).max(1) {
                for y in 0..n("heightChunks", 1).max(1) {
                    let (tx, ty) = (dx + x, dy + y);
                    if !(0..INSTANCE_CHUNKS as i64).contains(&tx)
                        || !(0..INSTANCE_CHUNKS as i64).contains(&ty)
                    {
                        continue;
                    }
                    t[p as usize][tx as usize][ty as usize] = ((p & 3) << 24)
                        | (((sx + x) & 0x3ff) << 14)
                        | (((sy + y) & 0x7ff) << 3)
                        | ((rot & 3) << 1);
                }
            }
        }
    }
    json!(t)
}

impl WorldHost<'_, '_> {
    fn send(&mut self, id: u32, context: &'static str, msg: ServerMessage) {
        self.world.content.out(id).misc.push((context, msg));
    }

    /// Connected players in `world_view` on `level` within `radius` of a tile, or just
    /// `owner` when set.
    fn viewers(
        &self,
        (x, y, level): (i64, i64, i64),
        world_view: i64,
        radius: i64,
        owner: Option<u32>,
    ) -> Vec<u32> {
        self.world
            .players
            .values()
            .filter(|p| {
                let a = &p.actor;
                p.connected()
                    && owner.is_none_or(|o| o == p.id)
                    && i64::from(a.level) == level
                    && self.world.content.world_view(p.id) == world_view
                    && (i64::from(a.tile_x) - x)
                        .abs()
                        .max((i64::from(a.tile_y) - y).abs())
                        <= radius
            })
            .map(|p| p.id)
            .collect()
    }

    fn player_tile(&self, id: u32) -> (i64, i64, i64) {
        let a = &self.world.players[&id].actor;
        (i64::from(a.tile_x), i64::from(a.tile_y), i64::from(a.level))
    }

    fn live_npc(&self, id: u32) -> HostResult<u32> {
        if self.world.npcs.contains_key(&id) {
            Ok(id)
        } else {
            Err(format!("no npc {id}"))
        }
    }

    pub(crate) fn relocation_origin(&self, id: u32) -> Option<Json> {
        self.world.players.get(&id).map(|p| {
            json!({
                "x":p.actor.tile_x,"y":p.actor.tile_y,"level":p.actor.level,
                "worldViewId":self.world.content.world_view(id),
            })
        })
    }

    /// Teleport as `teleportPlayer`: snap, no walk, a new teleport generation.
    pub(crate) fn teleport_player(&mut self, id: u32, x: i32, y: i32, level: Option<i32>) {
        let from = self.relocation_origin(id);
        self.teleport_player_from(id, x, y, level, from);
    }

    /// Composite scene operations capture their origin before changing the view.
    pub(crate) fn teleport_player_from(
        &mut self,
        id: u32,
        x: i32,
        y: i32,
        level: Option<i32>,
        from: Option<Json>,
    ) {
        if let Some(p) = self.world.players.get_mut(&id) {
            p.actor.teleport(x, y, level);
            p.snap = true;
            p.walk_destination = None;
        }
        self.cp(id).teleport_generation += 1;
        if let Some(from) = from {
            let p = &self.world.players[&id];
            let to = json!({"x":p.actor.tile_x,"y":p.actor.tile_y,"level":p.actor.level,
                "worldViewId":self.world.content.world_view(id)});
            let generation = self.cp(id).teleport_generation.to_string();
            crate::events::emit(
                self.world,
                self.tick,
                "player:relocated",
                json!({
                    "player":{"$player":id},"from":from,"to":to,"generation":generation,
                }),
            );
        }
    }

    fn lock(&mut self, id: u32) -> LockState {
        self.cp(id).lock
    }

    /// `ActionScheduler.requestAction` with a kit `ActionRequest`.
    pub(crate) fn request_action(&mut self, id: u32, r: &Json, tick: i64) -> Json {
        let req = Request {
            kind: r["kind"].as_str().unwrap_or("").to_string(),
            data: r["data"].clone(),
            groups: strings(&r["groups"]),
            delay_ticks: num(&r["delayTicks"]),
            cooldown_ticks: num(&r["cooldownTicks"]),
            reject_if_group_pending: r["rejectIfGroupPending"] == json!(true),
            replace_pending_in_groups: r["replacePendingInGroups"] == json!(true),
            releases_lock: r["releasesLock"] == json!(true),
        };
        if let Some(payment) = r.get("payment") {
            let Ok(plan) = serde_json::from_value::<crate::payment::Plan>(payment.clone()) else {
                return json!({"ok":false,"reason":"invalid_payment"});
            };
            if tick != self.tick as i64
                || ["delayTicks", "cooldownTicks"].iter().any(|key| {
                    r.get(*key).is_some_and(|v| {
                        v.as_i64()
                            .is_none_or(|n| !(0..=i64::from(i32::MAX)).contains(&n))
                    })
                })
            {
                return json!({"ok":false,"reason":"invalid_timing"});
            }
            fn callback_free(value: &Json) -> bool {
                match value {
                    Json::Object(fields) => {
                        !fields.contains_key("$fn") && fields.values().all(callback_free)
                    }
                    Json::Array(values) => values.iter().all(callback_free),
                    _ => true,
                }
            }
            if r.get("data").is_none() || !callback_free(&r["data"]) {
                return json!({"ok":false,"reason":"invalid_data"});
            }
            if !kit_core::bounded_key(&req.kind)
                || r.get("groups").is_some_and(|groups| {
                    groups.as_array().is_none_or(|groups| {
                        (groups.iter())
                            .any(|g| g.as_str().is_none_or(|g| !kit_core::bounded_key(g)))
                    })
                })
                || [
                    "rejectIfGroupPending",
                    "replacePendingInGroups",
                    "releasesLock",
                ]
                .iter()
                .any(|key| r.get(*key).is_some_and(|value| !value.is_boolean()))
            {
                return json!({"ok":false,"reason":"invalid_request"});
            }
            if let Some(expected) = r.get("origin") {
                let (x, y, level) = self.player_tile(id);
                let state = self.cp(id);
                if expected
                    != &json!({"x":x,"y":y,"level":level,"worldViewId":state.world_view,
                    "teleportGeneration":state.teleport_generation})
                {
                    return json!({"ok":false,"reason":"source_changed"});
                }
            }
            let mut lock = self.lock(id);
            let mut actions = core::mem::take(&mut self.world.content.actions);
            let result = actions.transact_player(id, &mut lock, |staged, lock| {
                staged.register(id);
                let action_id = staged.request_action(id, req, tick, lock)
                    .map_err(|error| json!({"ok":false,"reason":reject_reason(error)}))?;
                if !crate::payment::apply(self.world, id, plan) {
                    return Err(json!({"ok":false,"reason":"payment_refused"}));
                }
                let action = staged.player(id).unwrap().queue.iter().find(|a| a.id == action_id).unwrap();
                Ok(json!({"ok":true,"actionId":action_id.to_string(),"executeTick":action.execute_tick}))
            });
            self.world.content.actions = actions;
            if result.is_ok() {
                self.cp(id).reconcile_lock(lock);
            }
            return result.unwrap_or_else(|failure| failure);
        }
        let mut lock = self.lock(id);
        let c = &mut self.world.content;
        c.actions.register(id);
        let out = c.actions.request_action(id, req, tick, &mut lock);
        self.cp(id).reconcile_lock(lock);
        match out {
            Ok(action_id) => {
                let action = self
                    .world
                    .content
                    .actions
                    .player(id)
                    .unwrap()
                    .queue
                    .iter()
                    .find(|action| action.id == action_id)
                    .unwrap();
                json!({ "ok": true, "actionId": action_id.to_string(), "executeTick": action.execute_tick })
            }
            Err(e) => json!({ "ok": false, "reason": reject_reason(e) }),
        }
    }

    fn cancel_interruptible(&mut self, id: u32) {
        let mut lock = self.lock(id);
        self.world
            .content
            .actions
            .cancel_interruptible_actions(id, &mut lock);
        self.cp(id).reconcile_lock(lock);
    }

    // ---------------------------------------------------------------- NPCs

    /// `spawnNpc`: a new NPC of `type_id` with the next free instance id.
    pub(crate) fn spawn_npc(&mut self, r: &Json, extra: ContentNpc) -> Option<u32> {
        let type_id = num(&r["id"])?;
        if !(0..=i64::from(i32::MAX)).contains(&type_id) {
            return None;
        }
        let (x, y) = (
            i32::try_from(num(&r["x"])?).ok()?,
            i32::try_from(num(&r["y"])?).ok()?,
        );
        let level = i32::try_from(num(&r["level"]).unwrap_or(0)).ok()?;
        let origin = if r["spawnOrigin"].is_null() {
            (x, y, level)
        } else {
            (
                i32::try_from(num(&r["spawnOrigin"]["x"])?).ok()?,
                i32::try_from(num(&r["spawnOrigin"]["y"])?).ok()?,
                i32::try_from(num(&r["spawnOrigin"]["level"])?).ok()?,
            )
        };
        let policy: kit_world::CollisionReadPolicy = if r["movementPolicy"].is_null() {
            extra.movement_policy
        } else {
            serde_json::from_value(r["movementPolicy"].clone()).ok()?
        };
        let footprint = num(&r["size"])
            .or_else(|| {
                self.world
                    .rules
                    .npc_spawn_types
                    .get(&type_id)
                    .map(|s| i64::from(s.size))
            })
            .unwrap_or(1)
            .max(1);
        let footprint = i32::try_from(footprint).ok()?;
        if !policy.valid()
            || !policy.contains(x, y, footprint)
            || !policy.contains(origin.0, origin.1, footprint)
        {
            return None;
        }
        let scripted_idle = match r.get("idleMovement") {
            None | Some(Json::Null) => false,
            Some(v) if v == "autonomous" => false,
            Some(v) if v == "scripted" => true,
            _ => return None,
        };
        let world_view = num(&r["worldViewId"]).unwrap_or(extra.world_view);
        let owner = if r["ownerPlayerId"].is_null() {
            extra.owner
        } else {
            Some(u32::try_from(num(&r["ownerPlayerId"])?).ok()?)
        };
        let source_key = if r["sourceKey"].is_null() {
            extra.source_key.clone()
        } else {
            Some(r["sourceKey"].as_str()?.to_owned())
        };
        let w = &mut *self.world;
        if let Some(key) = &source_key
            && (!kit_core::bounded_key(key)
                || w.content.npcs.iter().any(|(id, c)| {
                    w.npcs.contains_key(id)
                        && c.source_key.as_ref() == Some(key)
                        && c.world_view == world_view
                        && c.owner == owner
                }))
        {
            return None;
        }
        if w.content.next_npc == 0 {
            w.content.next_npc = w.npcs.keys().max().map_or(1, |m| m + 1);
        }
        // Ids climb, then wrap to the oldest free one; a full id space refuses the spawn.
        let max = crate::world::MAX_NPC_ID;
        let start = w.content.next_npc.clamp(1, max);
        let id = (start..=max).chain(1..start).find(|id| {
            !w.npcs.contains_key(id)
                && w.content
                    .retired_npc_generations
                    .get(id)
                    .is_none_or(|generation| (0..kit_core::MAX_SAFE_INTEGER).contains(generation))
        })?;
        let generation = w
            .content
            .retired_npc_generations
            .get(&id)
            .map_or(0, |g| g + 1);
        w.content.next_npc = if id == max { 1 } else { id + 1 };
        let known = w.rules.npc_types.contains_key(&type_id);
        let t = w.rules.npc_types.entry(type_id).or_default();
        let hp = t
            .combat
            .get("hitpoints")
            .and_then(Json::as_i64)
            .unwrap_or(10);
        let defaults = w
            .rules
            .npc_spawn_types
            .get(&type_id)
            .cloned()
            .unwrap_or(NpcSpawn {
                size: 1,
                turn_speed: 32,
                hp,
                hp_max: hp,
                health_bar_def: w.rules.health_bar_def,
                health_bar_width: w.rules.health_bar_width.max(1),
                aggression_search_delay: 1,
                respawn_delay: 50,
                ..NpcSpawn::default()
            });
        let spawn = NpcSpawn {
            id,
            type_id,
            x: origin.0,
            y: origin.1,
            level: origin.2,
            size: num(&r["size"]).unwrap_or(i64::from(defaults.size)).max(1) as i32,
            wander_radius: num(&r["wanderRadius"]).unwrap_or(0) as i32,
            rot: num(&r["direction"]).unwrap_or(i64::from(defaults.rot)) as i32 & 2047,
            health_bar_def: num(&r["healthBarDefId"]).unwrap_or(defaults.health_bar_def),
            ..defaults
        };
        w.rules.max_npc_size = w.rules.max_npc_size.max(spawn.size);
        let mut npc = kit_world::Npc::new(
            x,
            y,
            level,
            spawn.size,
            spawn.wander_radius,
            spawn.turn_speed,
            spawn.rot,
        );
        npc.stationary = spawn.wander_radius == 0;
        npc.scripted_idle = scripted_idle;
        npc.spawn_x = origin.0;
        npc.spawn_y = origin.1;
        npc.spawn_level = origin.2;
        w.npc_world.spawn(id, npc);
        w.npc_regions
            .entry(npc_region_key(x, y, level))
            .or_default()
            .insert(id);
        if known && let Some(f) = crate::world::npc_fighter(&w.rules, &spawn) {
            w.combat.npcs.insert(id, f);
        }
        w.npcs.insert(
            id,
            crate::world::Npc {
                spawn,
                interaction: -1,
                next_aggression_check: 0,
            },
        );
        let mut extra = extra;
        extra.generation = generation;
        extra.source_key = source_key;
        extra.created_tick = self.tick;
        extra.movement_policy = policy;
        extra.name = r["name"].as_str().map(str::to_string).or(extra.name);
        extra.world_view = world_view;
        extra.owner = owner;
        extra.transient = r["respawn"] != json!(true);
        extra.expires = num(&r["lifetimeTicks"])
            .filter(|&t| t > 0)
            .map(|t| self.tick + t as u64);
        if let Some((owner, _)) = extra.companion {
            extra.companion_scope = Some(w.content.interaction_scope(owner, None));
        }
        self.world.content.npcs.insert(id, extra);
        Some(id)
    }

    /// `removeNpc`: out of the world, its fights and every list.
    pub(crate) fn remove_npc(&mut self, id: u32) -> bool {
        self.world.remove_npc(id)
    }

    fn npc_spot(&mut self, id: u32, a: Args, spot: usize) -> HostResult<()> {
        self.world.content.actors.spots.push(SpotAnimEvent {
            npc_id: Some(i64::from(id)),
            spot_id: a.int(spot)?,
            height: a.opt_int(spot + 1)?,
            delay: a.opt_int(spot + 2)?,
            ..SpotAnimEvent::default()
        });
        Ok(())
    }

    // ---------------------------------------------------------------- locs

    /// Unselected edits may mask any named declaration anchored here. Selected
    /// edits use touch_named_loc instead, keeping unrelated source histories stable.
    pub(crate) fn touch_loc(&mut self, world: i64, owner: i64, level: i64, at: (i64, i64)) {
        let mut names = std::collections::BTreeSet::new();
        for (key, record) in &self.world.content.loc_changes {
            if key.0 == world
                && key.1 == level
                && (tile(&record["newTile"]) == Some(at) || tile(&record["oldTile"]) == Some(at))
                && let Some(name) = record["sourceKey"].as_str()
            {
                names.insert(name.to_owned());
            }
        }
        for (key, record) in &self.world.content.temp_locs {
            if key.0 == world
                && key.2 == level
                && (key.3, key.4) == at
                && (owner == -1 || key.1 == -1 || key.1 == owner)
                && let Some(name) = record["sourceKey"].as_str()
            {
                names.insert(name.to_owned());
            }
        }
        for entity in self
            .world
            .content
            .world_entities
            .values()
            .filter(|e| e.view == world)
        {
            for loc in crate::entities::extra_locs(self.world, entity) {
                if loc.level == level
                    && (loc.x, loc.y) == at
                    && let Some(name) = loc.source_key
                {
                    names.insert(name);
                }
            }
        }
        for name in names {
            self.touch_named_loc(world, owner, level, &name);
        }
        self.touch_loc_revision(world, owner, level, at);
    }

    fn touch_named_loc(&mut self, world: i64, owner: i64, level: i64, name: &str) {
        let revision = self
            .world
            .content
            .named_loc_revisions
            .entry((world, owner, level, name.to_owned()))
            .or_default();
        *revision = revision.saturating_add(1);
    }

    fn touch_loc_revision(&mut self, world: i64, owner: i64, level: i64, tile: (i64, i64)) {
        let revision = self
            .world
            .content
            .loc_revisions
            .entry((world, owner, level, tile.0, tile.1))
            .or_default();
        *revision = revision.saturating_add(1);
    }

    fn loc_scope_viewers(&self, scope: &Json, x: i64, y: i64, level: i64) -> Vec<u32> {
        let wv = num(&scope["worldViewId"]).unwrap_or(-1);
        let owner = num(&scope["ownerPlayerId"]).map(|o| o as u32);
        self.viewers((x, y, level), wv, LOC_VIEW_RADIUS, owner)
    }

    /// Retire animation state belonging to the mutated layer only. Other
    /// players' private layers and the underlying shared layer remain intact.
    fn retire_loc_anims(
        &mut self,
        world: i64,
        owner: i64,
        level: i64,
        (x, y): (i64, i64),
        retirement: LocAnimationRetirement<'_>,
    ) {
        let temporary: Vec<_> = crate::zones::temporary_layers(self.world)
            .into_iter()
            .map(|(key, change)| (*key, change.clone()))
            .collect();
        let content = &mut self.world.content;
        let personal = &content.personal_locs;
        content.loc_anims.retain(|key, animation| {
            let affected = match retirement {
                LocAnimationRetirement::Shapes(shapes) => shapes.is_empty() || shapes.contains(&key.5),
                LocAnimationRetirement::ExactIds(ids) => matches!(animation,
                    ServerMessage::LocAnim { loc_id, .. } if ids.contains(loc_id)),
            };
            if (key.0, key.2, key.3, key.4) != (world, level, x, y) || !affected {
                return true;
            }
            if owner != -1 {
                return key.1 != owner;
            }
            if key.1 == -1 {
                return false;
            }
            // Shared mutations preserve animations on independent private sources.
            let ServerMessage::LocAnim { loc_id, .. } = animation else {
                return false;
            };
            let private_sources: Vec<_> = personal.get(&(key.1 as u32)).into_iter().flatten()
                .filter(|(k, _)| (k.0, k.1, k.2, k.3) == (world, level, x, y))
                .map(|(_, message)| message).collect();
            if private_sources.iter().any(|message| match message {
                ServerMessage::LocChange { new_id, .. } => new_id == loc_id,
                ServerMessage::LocAddChange { loc_id: current, shape, .. } => current == loc_id && *shape == key.5,
                _ => false,
            }) { return true; }
            if private_sources.iter().any(|message| matches!(message,
                ServerMessage::LocAddChange { shape, .. } | ServerMessage::LocDel { shape, .. } if *shape == key.5)) {
                return false;
            }
            temporary
                .iter()
                .rev()
                .find(|(k, c)| {
                    (k.0, k.1, k.2, k.3, k.4) == (world, key.1, level, x, y)
                        && num(&c["newShape"]) == Some(key.5)
                })
                .is_some_and(|(_, c)| num(&c["newId"]) == Some(*loc_id))
        });
        let content = &mut self.world.content;
        content
            .loc_anim_sources
            .retain(|key, _| content.loc_anims.contains_key(key));
    }

    fn bump_zone(&mut self, wv: i64, level: i64, (x, y): (i64, i64)) {
        let live = self.viewers((x, y, level), wv, LOC_VIEW_RADIUS, None);
        crate::zones::changed(self.world, crate::zones::zone((x, y), level, wv), &live);
    }

    /// Reproject remaining layers at the normal zone-sync phase. Invalidating
    /// seen revisions coalesces repeated mutations into one final snapshot per
    /// viewer/zone, while private changes leave other viewers current.
    fn refresh_loc_zone(
        &mut self,
        world: i64,
        owner: i64,
        level: i64,
        tile: (i64, i64),
        viewers: &[u32],
        retirement: LocAnimationRetirement<'_>,
    ) {
        self.retire_loc_anims(world, owner, level, tile, retirement);
        crate::named_animations::prune(self.world, self.data);
        if self
            .world
            .content
            .world_entities
            .values()
            .any(|e| e.view == world)
        {
            self.world.content.entity_scene_dirty.insert((world, owner));
            return;
        }
        self.bump_zone(world, level, tile);
        let zone = crate::zones::zone(tile, level, world);
        for &player in viewers {
            if let Some(seen) = self.world.content.zone_seen.get_mut(&player) {
                seen.remove(&zone);
            }
        }
    }

    fn with_pathing_view<T>(
        &mut self,
        view: Option<i64>,
        read: impl FnOnce(&kit_world::CollisionWorld) -> T,
    ) -> Option<T> {
        let previous = self.world.collision.scope();
        if let Some(view) = view {
            self.world
                .collision
                .set_scope(crate::entities::shared_collision_scope(self.world, view)?);
        }
        let result = read(&self.world.collision);
        self.world.collision.set_scope(previous);
        Some(result)
    }

    /// Bind instance collision to agreeing recorded mappings. Rebuild missing,
    /// changed or legacy-unbound maps before the pipeline permits movement.
    pub(crate) fn restore_instance_collision(&mut self) {
        let views: std::collections::BTreeSet<_> = crate::locations::instance_mappings(self.world)
            .map(|(view, _, _)| view)
            .collect();
        let mut rebuilt = false;
        for view in views {
            let Some((base, template)) =
                crate::locations::canonical_instance_mapping(self.world, view)
            else {
                let collision = self.world.collision.instances.entry(view).or_default();
                rebuilt |= !collision.tiles.is_empty() || !collision.bridges.is_empty();
                *collision = Default::default();
                self.world.content.instance_collision_mappings.remove(&view);
                continue;
            };
            let fingerprint = crate::locations::mapping_fingerprint(base, &template);
            if self.world.content.instance_collision_mappings.get(&view) == Some(&fingerprint)
                && self
                    .world
                    .collision
                    .instances
                    .get(&view)
                    .is_some_and(|v| !v.tiles.is_empty())
            {
                continue;
            }
            let Ok(chunks) = serde_json::from_value::<Vec<Vec<Vec<i64>>>>(template) else {
                self.world
                    .collision
                    .instances
                    .insert(view, Default::default());
                self.world.content.instance_collision_mappings.remove(&view);
                rebuilt = true;
                continue;
            };
            let collision = self.data.instance_collision(base, &chunks);
            self.world.collision.instances.insert(view, collision);
            self.world
                .content
                .instance_collision_mappings
                .insert(view, fingerprint);
            rebuilt = true;
        }
        if rebuilt
            || !self.world.content.shared_loc_collision
            || self.world.content.loc_collision_version != LOC_COLLISION_VERSION
        {
            self.rebuild_temp_collision();
        }
    }

    /// Rebuild shared and scoped overlays from their deterministic loc stores.
    pub(crate) fn rebuild_temp_collision(&mut self) {
        // Old packs wrote doors twice: once imperatively, then as loc changes.
        // Retire that unscoped patch before any rebuild stamps the current version.
        if self.world.content.loc_collision_version < 3 {
            self.world.collision.doors = Default::default();
        }
        if self.world.content.loc_collision_version < 10 {
            // Old explicit-spawn cleanup left a zero-source/zero-result record.
            // It owns no geometry, but can poison later occupancy composition.
            for records in self.world.content.personal_locs.values_mut() {
                records.retain(|key, message| {
                    !(key.4 == 0
                        && matches!(
                            message,
                            ServerMessage::LocChange {
                                old_id: 0,
                                new_id: 0,
                                ..
                            }
                        ))
                });
            }
        }
        let extra_roots = crate::entities::extra_edit_roots(self.world, self.data);
        let temporary_layers: Vec<_> = crate::zones::temporary_layers(self.world)
            .into_iter()
            .filter(|(_, c)| !crate::entities::is_extra_overlay(c))
            .collect();
        let content = &self.world.content;
        let data = &mut *self.data;
        let collision = &self.world.collision;
        let mut rebuild = |world, owner: i64| {
            let personal: Vec<_> = u32::try_from(owner)
                .ok()
                .and_then(|owner| content.personal_locs.get(&owner))
                .into_iter()
                .flatten()
                .filter(|(key, _)| key.0 == world && !extra_roots.contains(&(owner, **key)))
                .collect();
            let changes: Vec<_> = content
                .loc_changes
                .iter()
                .filter(|(key, _)| key.0 == world && !extra_roots.contains(&(-1, **key)))
                .map(|(_, change)| change)
                .collect();
            let mut anchors = std::collections::BTreeSet::new();
            let scoped_temporary: Vec<_> = temporary_layers
                .iter()
                .filter(|(key, _)| key.0 == world && (key.1 == -1 || key.1 == owner))
                .collect();
            for (key, _) in &scoped_temporary {
                if let (Ok(level), Ok(x), Ok(y)) = (
                    i32::try_from(key.2),
                    i32::try_from(key.3),
                    i32::try_from(key.4),
                ) {
                    anchors.insert((level, x, y));
                }
            }
            for change in &changes {
                for key in ["oldTile", "newTile"] {
                    if let (Some((x, y)), Some(level)) = (tile(&change[key]), num(&change["level"]))
                        && let (Ok(x), Ok(y), Ok(level)) =
                            (i32::try_from(x), i32::try_from(y), i32::try_from(level))
                    {
                        anchors.insert((level, x, y));
                    }
                }
            }
            for (key, _) in &personal {
                if let (Ok(level), Ok(x), Ok(y)) = (
                    i32::try_from(key.1),
                    i32::try_from(key.2),
                    i32::try_from(key.3),
                ) {
                    anchors.insert((level, x, y));
                }
            }
            for (key, message) in &personal {
                if let ServerMessage::LocChange {
                    new_tile: Some(to), ..
                } = message
                    && let (Ok(level), Ok(x), Ok(y)) = (
                        i32::try_from(key.1),
                        i32::try_from(to.x),
                        i32::try_from(to.y),
                    )
                {
                    anchors.insert((level, x, y));
                }
            }
            let placements = if world == -1 {
                let all_planes = anchors
                    .iter()
                    .flat_map(|&(_, x, y)| (0..4).map(move |level| (level, x, y)))
                    .collect();
                data.collision_placements_near(&all_planes)
            } else if let Some((base, template)) =
                crate::locations::scene_mapping(self.world, u32::MAX, world)
            {
                let offset = content
                    .world_entities
                    .values()
                    .find(|e| e.view == world)
                    .map_or(0, |e| e.base_plane as i32);
                (0..4)
                    .flat_map(|level| data.instance_placements_on_plane(level, base, &template))
                    .map(|mut p| {
                        p.level -= offset;
                        p
                    })
                    .collect()
            } else {
                Vec::new()
            };
            let baseline: Vec<_> = placements
                .into_iter()
                .filter_map(|loc| {
                    Some(kit_world::PlacedLoc {
                        x: loc.x,
                        y: loc.y,
                        level: loc.level,
                        id: u32::try_from(loc.id).ok()?,
                        shape: loc.shape,
                        rotation: loc.rotation,
                    })
                })
                .collect();
            let transitions: Vec<_> = changes
                .iter()
                .filter_map(|change| {
                    let old = num(&change["oldId"])?;
                    let new = num(&change["newId"])?;
                    let (x, y) = tile(&change["oldTile"])?;
                    let level = i32::try_from(num(&change["level"])?).ok()?;
                    let (x, y) = (i32::try_from(x).ok()?, i32::try_from(y).ok()?);
                    let from = if old == 0 {
                        None
                    } else {
                        let mut matches = baseline.iter().copied().filter(|p| {
                            p.x == x
                                && p.y == y
                                && p.level == level
                                && data.loc_matches(p.id as i32, old)
                        });
                        let source = matches.next()?;
                        if matches.next().is_some() {
                            return None;
                        }
                        Some(source)
                    };
                    let to = if new <= 0 {
                        None
                    } else {
                        let (nx, ny) = tile(&change["newTile"])?;
                        Some(kit_world::PlacedLoc {
                            x: i32::try_from(nx).ok()?,
                            y: i32::try_from(ny).ok()?,
                            level,
                            id: u32::try_from(new).ok()?,
                            shape: from.map_or_else(
                                || {
                                    num(&change["newShape"])
                                        .unwrap_or(crate::locations::DEFAULT_LOC_SHAPE)
                                        .clamp(0, kit_world::shape::MAX.into())
                                        as i32
                                },
                                |p| p.shape,
                            ),
                            rotation: num(&change["newRotation"])
                                .map_or_else(|| from.map_or(0, |p| p.rotation), |r| (r & 3) as i32),
                        })
                    };
                    Some(kit_world::LocTransition { from, to })
                })
                .collect();
            // Conflicting aliases cannot claim one cache root in collision either.
            let transitions: Vec<_> = transitions
                .iter()
                .copied()
                .filter(|change| {
                    change.from.is_none()
                        || transitions
                            .iter()
                            .filter(|other| other.from == change.from)
                            .count()
                            == 1
                })
                .collect();
            let composed_transitions = if personal.is_empty() && scoped_temporary.is_empty() {
                None
            } else {
                // Resolve every temporary/private component with the live/replay reducer.
                // The collision stores are derived caches, never an independent source.
                // A stale/ambiguous personal component falls back to its shared geometry;
                // it cannot suppress valid personal edits elsewhere in the world.
                let mut pending = anchors.clone();
                let mut final_locs: Vec<_> = baseline
                    .iter()
                    .copied()
                    .filter(|p| !anchors.contains(&(p.level, p.x, p.y)))
                    .collect();
                while let Some(&(plane, x, y)) = pending.first() {
                    let mut component =
                        std::collections::BTreeSet::from([(i64::from(x), i64::from(y))]);
                    loop {
                        let before = component.len();
                        for change in &changes {
                            if num(&change["level"]) != Some(i64::from(plane)) {
                                continue;
                            }
                            if let (Some(from), Some(to)) =
                                (tile(&change["oldTile"]), tile(&change["newTile"]))
                                && (component.contains(&from) || component.contains(&to))
                            {
                                component.insert(from);
                                component.insert(to);
                            }
                        }
                        for (key, message) in &personal {
                            if key.1 != i64::from(plane) {
                                continue;
                            }
                            if let ServerMessage::LocChange {
                                new_tile: Some(to), ..
                            } = message
                            {
                                let from = (key.2, key.3);
                                let to = (to.x, to.y);
                                if component.contains(&from) || component.contains(&to) {
                                    component.insert(from);
                                    component.insert(to);
                                }
                            }
                        }
                        if component.len() == before {
                            break;
                        }
                    }
                    pending.retain(|&(level, x, y)| {
                        level != plane || !component.contains(&(i64::from(x), i64::from(y)))
                    });
                    let cache: Vec<_> = baseline
                        .iter()
                        .filter(|p| {
                            p.level == plane
                                && component.contains(&(i64::from(p.x), i64::from(p.y)))
                        })
                        .map(|p| kit_world::LocPlacement {
                            id: p.id as i32,
                            x: p.x,
                            y: p.y,
                            level: p.level,
                            shape: p.shape,
                            rotation: p.rotation,
                        })
                        .collect();
                    let shared: Vec<_> = changes
                        .iter()
                        .filter(|c| {
                            num(&c["level"]) == Some(i64::from(plane))
                                && tile(&c["oldTile"]).is_some_and(|t| component.contains(&t))
                        })
                        .map(|c| (**c).clone())
                        .collect();
                    let temporary: Vec<_> = temporary_layers
                        .iter()
                        .filter(|(key, _)| {
                            key.0 == world
                                && (key.1 == -1 || key.1 == owner)
                                && key.2 == i64::from(plane)
                                && component.contains(&(key.3, key.4))
                        })
                        .map(|(key, c)| ((key.3 as i32, key.4 as i32), (*c).clone()))
                        .collect();
                    let private: Vec<_> = personal
                        .iter()
                        .filter(|(key, _)| {
                            key.1 == i64::from(plane) && component.contains(&(key.2, key.3))
                        })
                        .map(|(key, c)| ((key.2 as i32, key.3 as i32), (*c).clone()))
                        .collect();
                    let resolved = crate::locations::compose_locations(
                        &cache,
                        plane,
                        shared.clone(),
                        temporary.clone(),
                        private,
                        |id, requested| data.loc_matches(id, requested),
                    )
                    .or_else(|| {
                        crate::locations::compose_locations(
                            &cache,
                            plane,
                            shared,
                            temporary,
                            [],
                            |id, requested| data.loc_matches(id, requested),
                        )
                    });
                    let geometry: Vec<_> = resolved
                        .map(|locs| locs.into_iter().map(|p| p.placement).collect())
                        .unwrap_or(cache);
                    final_locs.extend(geometry.into_iter().filter_map(|p| {
                        Some(kit_world::PlacedLoc {
                            id: u32::try_from(p.id).ok()?,
                            x: p.x,
                            y: p.y,
                            level: p.level,
                            shape: p.shape,
                            rotation: p.rotation,
                        })
                    }));
                }
                // Reassert touched anchors even when the final placement equals its
                // cache source (e.g. a temporary layer restores a moved source).
                Some(
                    baseline
                        .iter()
                        .filter(|p| {
                            !final_locs.contains(p) || anchors.contains(&(p.level, p.x, p.y))
                        })
                        .map(|p| kit_world::LocTransition {
                            from: Some(*p),
                            to: None,
                        })
                        .chain(
                            final_locs
                                .iter()
                                .filter(|p| {
                                    !baseline.contains(p) || anchors.contains(&(p.level, p.x, p.y))
                                })
                                .map(|p| kit_world::LocTransition {
                                    from: None,
                                    to: Some(*p),
                                }),
                        )
                        .collect::<Vec<_>>(),
                )
            };
            kit_world::TemporaryLocs::rebuild_projected_transitions(
                &[],
                &baseline,
                composed_transitions.as_deref().unwrap_or(&transitions),
                &mut |id| data.loc_shape(id),
                &mut |overlay| {
                    if world == -1 {
                        collision.project_authored_overlay(overlay)
                    } else if let Some(view) = collision.instances.get(&world) {
                        overlay.project_bridges(|x, y| view.bridges.contains(&(x, y)))
                    } else if let Some(entity) =
                        content.world_entities.values().find(|e| e.view == world)
                    {
                        overlay.project_bridges_relative(entity.base_plane as i32, |x, y| {
                            content
                                .entity_template_collision
                                .get(&world)
                                .is_some_and(|v| v.bridges.contains(&(x, y)))
                        })
                    } else {
                        overlay.clone()
                    }
                },
            )
        };
        let temporary = rebuild(-1, -1);
        let scopes: std::collections::BTreeSet<_> = content
            .temp_locs
            .keys()
            .filter(|key| (key.0, key.1) != (-1, -1))
            .map(|key| (key.0, key.1))
            .chain(
                content
                    .loc_changes
                    .keys()
                    .filter(|key| key.0 != -1)
                    .map(|key| (key.0, -1)),
            )
            .chain(content.personal_locs.iter().flat_map(|(&owner, records)| {
                records.keys().map(move |key| (key.0, i64::from(owner)))
            }))
            .collect();
        let scoped: std::collections::BTreeMap<_, _> = scopes
            .into_iter()
            .map(|scope| (scope, rebuild(scope.0, scope.1)))
            .collect();
        let scoped = scoped
            .into_iter()
            .map(|((view, owner), patch)| {
                (
                    (view, owner),
                    crate::entities::overlay_collision(self.world, view, owner, patch, self.data),
                )
            })
            .collect();
        self.world.collision.temporary = temporary;
        self.world.collision.scoped = scoped;
        self.world.content.shared_loc_collision = true;
        self.world.content.loc_collision_version = LOC_COLLISION_VERSION;
    }

    #[allow(clippy::too_many_arguments)]
    fn replace_temp_loc(
        &mut self,
        scope: &Json,
        old: i64,
        new: i64,
        (x, y): (i64, i64),
        level: i64,
        o: &Json,
        named_key: Option<LocKey>,
    ) -> Json {
        let shape = |v: &Json, d: i64| num(v).unwrap_or(d).clamp(0, kit_world::shape::MAX.into());
        let old_shape = shape(&o["oldShape"], crate::locations::DEFAULT_LOC_SHAPE);
        let old_rot = num(&o["oldRotation"]).unwrap_or(0) & 3;
        let new_shape = shape(&o["newShape"], old_shape);
        let new_rot = num(&o["newRotation"]).unwrap_or(old_rot) & 3;
        // Entity planes are signed offsets from the deck, including unnamed
        // shape layers. Ordinary legacy zone writes retain absolute planes.
        let level = if named_key.is_some() {
            level
        } else {
            self.temporary_plane(scope, level)
        };
        let lifetime = num(&o["lifetimeTicks"]).unwrap_or(0);
        let wv = num(&scope["worldViewId"]).unwrap_or(-1);
        let owner = num(&scope["ownerPlayerId"]);
        let mut scope_json = json!({ "worldViewId": wv });
        if let Some(o) = owner {
            scope_json["ownerPlayerId"] = json!(o);
        }
        let mut change = json!({
            "scope": scope_json, "oldId": old.max(0), "newId": new.max(0),
            "tile": { "x": x, "y": y }, "level": level,
            "oldShape": old_shape, "oldRotation": old_rot, "newShape": new_shape, "newRotation": new_rot,
        });
        if lifetime > 0 {
            change["expiresAtTick"] = json!(self.tick as i64 + lifetime);
        }
        let key: LocKey = named_key.unwrap_or((
            wv,
            owner.unwrap_or(-1),
            level,
            x,
            y,
            old.max(0) * 32 + old_shape,
        ));
        if !o["entityGeneration"].is_null() {
            change["entityGeneration"] = o["entityGeneration"].clone();
        }
        if !o["privateSource"].is_null() {
            change["privateSource"] = o["privateSource"].clone();
            change["privateExtra"] = o["privateExtra"].clone();
            change["privateSharedRevision"] = json!(
                self.world
                    .content
                    .loc_revisions
                    .get(&(wv, -1, level, x, y))
                    .copied()
                    .unwrap_or(0)
                    .to_string()
            );
        }
        if named_key.is_some() {
            change["sourceKey"] = o["sourceKey"].clone();
            if !o["targetSource"].is_null() {
                change["targetSource"] = o["targetSource"].clone();
            }
        }
        // Seed from legacy store revisions too: their global sequence may be
        // larger than this anchor's mutation history after an old checkpoint.
        let store = if (wv, owner.unwrap_or(-1)) == (-1, -1) {
            Some(&self.world.content.temp_loc_store)
        } else {
            self.world
                .content
                .scoped_temp_loc_stores
                .get(&(wv, owner.unwrap_or(-1)))
        };
        let previous_order = self
            .world
            .content
            .temp_locs
            .iter()
            .filter(|(k, _)| (k.0, k.1, k.2, k.3, k.4) == (wv, owner.unwrap_or(-1), level, x, y))
            .map(|(_, record)| {
                record["order"]
                    .as_str()
                    .and_then(|v| v.parse::<u64>().ok())
                    .or_else(|| {
                        store
                            .and_then(|s| {
                                s.revision(
                                    num(&record["oldId"]).unwrap_or(0) as u32,
                                    x as i32,
                                    y as i32,
                                    level as i32,
                                    num(&record["oldShape"])
                                        .unwrap_or(crate::locations::DEFAULT_LOC_SHAPE)
                                        as i32,
                                )
                            })
                            .map(u64::from)
                    })
                    .unwrap_or(0)
            })
            .max()
            .unwrap_or(0);
        let revision = self
            .world
            .content
            .loc_revisions
            .entry((wv, owner.unwrap_or(-1), level, x, y))
            .or_default();
        *revision = (*revision).max(previous_order);
        if let Some(name) = change["sourceKey"].as_str() {
            self.touch_named_loc(wv, owner.unwrap_or(-1), level, name);
            self.touch_loc_revision(wv, owner.unwrap_or(-1), level, (x, y));
        } else {
            self.touch_loc(wv, owner.unwrap_or(-1), level, (x, y));
        }
        // Ordering belongs to the visible record, not the collision store's slot.
        // Layers on different anchors commute; scopes remain ordered separately.
        change["order"] = json!(
            self.world.content.loc_revisions[&(wv, owner.unwrap_or(-1), level, x, y)].to_string()
        );
        let previous = self.world.content.temp_locs.insert(key, change.clone());
        let mut changed_shapes = vec![old_shape, new_shape];
        if let Some(shape) = previous.as_ref().and_then(|c| num(&c["newShape"])) {
            changed_shapes.push(shape);
        }
        if named_key.is_none() {
            let swap = kit_world::LocSwap {
                old_shape: Some(old_shape as i32),
                old_rotation: Some(old_rot as i32),
                new_shape: Some(new_shape as i32),
                new_rotation: Some(new_rot as i32),
                lifetime_ticks: lifetime as i32,
            };
            let store = if wv == -1 && owner.is_none() {
                &mut self.world.content.temp_loc_store
            } else {
                self.world
                    .content
                    .scoped_temp_loc_stores
                    .entry((wv, owner.unwrap_or(-1)))
                    .or_default()
            };
            store.replace(
                old.max(0) as u32,
                new.max(0) as u32,
                x as i32,
                y as i32,
                level as i32,
                swap,
                self.tick as u32,
            );
        }
        self.rebuild_temp_collision();
        if crate::entities::is_extra_overlay(&change) {
            self.world
                .content
                .entity_scene_dirty
                .insert((wv, owner.unwrap_or(-1)));
            crate::named_animations::prune(self.world, self.data);
            return change;
        }
        let viewers = self.loc_scope_viewers(scope, x, y, level);
        self.refresh_loc_zone(
            wv,
            owner.unwrap_or(-1),
            level,
            (x, y),
            &viewers,
            if change["targetSource"].is_null() {
                LocAnimationRetirement::Shapes(&changed_shapes)
            } else {
                LocAnimationRetirement::ExactIds(&[])
            },
        );
        change
    }

    /// An operator's shared loc edit (`kit-server operator loc`): the swap content makes with
    /// `locs.replaceTemporary` in world scope, tagged so a boot can drop it once the cache carries it.
    pub(crate) fn operator_loc(&mut self, action: &wire::OperatorAction) -> Result<Json, String> {
        let scope = json!({ "worldViewId": -1 });
        match *action {
            wire::OperatorAction::Loc {
                x,
                y,
                level,
                old_id,
                old_shape,
                old_rotation,
                new_id,
                new_shape,
                new_rotation,
            } => {
                let options = json!({
                    "oldShape": old_shape, "oldRotation": old_rotation,
                    "newShape": new_shape, "newRotation": new_rotation,
                });
                let args = [
                    scope.clone(),
                    json!(old_id),
                    json!(new_id),
                    json!({ "x": x, "y": y }),
                    json!(level),
                    options,
                ];
                let change = kit_content::Host::call(self, "locs.replaceTemporary", &args)?;
                let key = self.temp_key(&scope, old_id, (x, y), level, old_shape);
                if let Some(record) = self.world.content.temp_locs.get_mut(&key) {
                    record["operator"] = json!(true);
                }
                Ok(change)
            }
            wire::OperatorAction::LocClear {
                x,
                y,
                level,
                old_id,
                old_shape,
            } => {
                let args = [
                    scope,
                    json!(old_id),
                    json!({ "x": x, "y": y }),
                    json!(level),
                    json!(old_shape),
                ];
                kit_content::Host::call(self, "locs.clearTemporary", &args)
            }
            _ => Err("not a loc action".into()),
        }
    }

    /// Drops every operator loc edit: the cache a boot loads was rebuilt since they were made.
    pub(crate) fn clear_operator_locs(&mut self) -> usize {
        let keys: Vec<LocKey> = (self.world.content.temp_locs.iter())
            .filter(|(_, c)| c["operator"] == json!(true))
            .map(|(k, _)| *k)
            .collect();
        for key in &keys {
            self.clear_temp_loc(*key);
        }
        keys.len()
    }

    /// Drop the swap and restore the remaining scoped layers (or the cache baseline).
    pub(crate) fn clear_temp_loc(&mut self, key: LocKey) -> bool {
        let Some(c) = self.world.content.temp_locs.remove(&key) else {
            return false;
        };
        let n = |k: &str| num(&c[k]).unwrap_or(0);
        let (x, y) = (
            num(&c["tile"]["x"]).unwrap_or(0),
            num(&c["tile"]["y"]).unwrap_or(0),
        );
        let scope = (key.0, key.1);
        let store = if scope == (-1, -1) {
            Some(&mut self.world.content.temp_loc_store)
        } else {
            self.world.content.scoped_temp_loc_stores.get_mut(&scope)
        };
        if let Some(store) = store
            && c["sourceKey"].is_null()
        {
            store.clear(
                n("oldId") as u32,
                x as i32,
                y as i32,
                n("level") as i32,
                Some(n("oldShape") as i32),
            );
        }
        self.world
            .content
            .scoped_temp_loc_stores
            .retain(|_, store| !store.is_empty());
        self.rebuild_temp_collision();
        let viewers = self.loc_scope_viewers(&c["scope"], x, y, n("level"));
        if let Some(name) = c["sourceKey"].as_str() {
            self.touch_named_loc(key.0, key.1, n("level"), name);
            self.touch_loc_revision(key.0, key.1, n("level"), (x, y));
        } else {
            self.touch_loc(key.0, key.1, n("level"), (x, y));
        }
        if crate::entities::is_extra_overlay(&c) {
            self.world.content.entity_scene_dirty.insert(scope);
            crate::named_animations::prune(self.world, self.data);
            return true;
        }
        let changed_shapes = [n("oldShape"), n("newShape")];
        self.refresh_loc_zone(
            key.0,
            key.1,
            n("level"),
            (x, y),
            &viewers,
            if c["targetSource"].is_null() {
                LocAnimationRetirement::Shapes(&changed_shapes)
            } else {
                LocAnimationRetirement::ExactIds(&[])
            },
        );
        true
    }

    /// Physical identity for a cache root or unnamed authored entity extra.
    /// Explicit spawns have no baseline; exact edits require one unique source.
    #[allow(clippy::type_complexity)]
    fn shared_loc_source(
        &mut self,
        key: SharedLocKey,
    ) -> HostResult<Option<(i32, i32, i32, i32, i32, i32)>> {
        if key.4 <= 0 {
            return Ok(None);
        }
        let at = (
            i32::try_from(key.2).map_err(|_| "location source x out of range")?,
            i32::try_from(key.3).map_err(|_| "location source y out of range")?,
            i32::try_from(key.1).map_err(|_| "location source plane out of range")?,
        );
        let placements = self
            .data
            .cache_placements_in_scene(self.world, key.0, at)
            .ok_or("locs.commitChanges: unknown or conflicting source scene")?;
        let mut sources: Vec<_> = placements
            .into_iter()
            .filter(|p| self.data.loc_matches(p.id, key.4))
            .collect();
        if let Some(entity) = self
            .world
            .content
            .world_entities
            .values()
            .find(|e| e.view == key.0)
        {
            for loc in crate::entities::extra_locs(self.world, entity) {
                if (loc.x, loc.y, loc.level) != (key.2, key.3, key.1)
                    || !i32::try_from(loc.id).is_ok_and(|id| self.data.loc_matches(id, key.4))
                {
                    continue;
                }
                if loc.source_key.is_some() {
                    return Err(
                        "locs.commitChanges: named entity source requires its source key".into(),
                    );
                }
                if let Some(source) = crate::entities::extra_source(self.world, entity, &loc) {
                    sources.push(source.placement);
                }
            }
        }
        if sources.len() != 1 {
            return Err("locs.commitChanges: missing or ambiguous scene source".into());
        }
        let p = sources[0];
        Ok(Some((p.level, p.x, p.y, p.id, p.shape, p.rotation)))
    }

    fn net_loc_change(
        &mut self,
        wv: i64,
        level: i64,
        from: (i64, (i64, i64)),
        to: (i64, (i64, i64)),
        o: &Json,
    ) -> HostResult<(LocChangeImpact, bool)> {
        if let Some(entity) = self
            .world
            .content
            .world_entities
            .values()
            .find(|e| e.view == wv)
        {
            if from.0 < 0
                || to.0 < 0
                || i32::try_from(from.0).is_err()
                || i32::try_from(to.0).is_err()
                || !crate::entities::valid_loc_tile(entity, level, from.1)
                || !crate::entities::valid_loc_tile(entity, level, to.1)
            {
                return Err("locs.emitChange: invalid entity geometry".into());
            }
            for (field, max) in [
                ("oldRotation", 3),
                ("newRotation", 3),
                ("newShape", kit_world::shape::MAX.into()),
            ] {
                if !o[field].is_null()
                    && !num(&o[field]).is_some_and(|value| (0..=max).contains(&value))
                {
                    return Err("locs.emitChange: invalid entity orientation".into());
                }
            }
        }
        let (key, mut value) = plan_loc_change(
            &self.world.content.loc_changes,
            wv,
            level,
            from,
            to,
            o,
            None,
        )?;
        let entity_template = self
            .world
            .content
            .world_entities
            .values()
            .any(|e| e.view == wv);
        if entity_template {
            let source = self.shared_loc_source(key)?;
            if value.is_some() && source.is_some() {
                let siblings: Vec<_> = self
                    .world
                    .content
                    .loc_changes
                    .keys()
                    .copied()
                    .filter(|other| {
                        *other != key
                            && other.0 == key.0
                            && other.1 == key.1
                            && (other.2, other.3) == (key.2, key.3)
                            && other.4 > 0
                    })
                    .collect();
                for sibling in siblings {
                    if self.shared_loc_source(sibling)? == source {
                        return Err(
                            "locs.emitChange: cache source already claimed by another alias".into(),
                        );
                    }
                }
            }
            if i32::try_from(to.0).is_err()
                || (to.0 > 0
                    && self
                        .world
                        .content
                        .world_entities
                        .values()
                        .find(|e| e.view == wv)
                        .is_some_and(|e| !crate::entities::valid_loc_tile(e, level, to.1)))
            {
                return Err("locs.emitChange: invalid entity destination".into());
            }
        }
        let mut sequence = self.world.content.next_named_loc_token;
        stamp_named_source(&mut value, &mut sequence)?;
        self.world.content.next_named_loc_token = sequence;
        let impact =
            LocChangeImpact::capture(key, self.world.content.loc_changes.get(&key), from, to);
        if let Some(value) = value {
            self.world.content.loc_changes.insert(key, value);
        } else {
            self.world.content.loc_changes.remove(&key);
        }
        Ok((impact, entity_template))
    }

    fn temporary_plane(&self, scope: &Json, level: i64) -> i64 {
        let view = num(&scope["worldViewId"]).unwrap_or(-1);
        if self
            .world
            .content
            .world_entities
            .values()
            .any(|e| e.view == view)
        {
            level
        } else {
            level.clamp(0, 3)
        }
    }

    fn temp_key(
        &self,
        scope: &Json,
        old: i64,
        (x, y): (i64, i64),
        level: i64,
        shape: i64,
    ) -> LocKey {
        (
            num(&scope["worldViewId"]).unwrap_or(-1),
            num(&scope["ownerPlayerId"]).unwrap_or(-1),
            self.temporary_plane(scope, level),
            x,
            y,
            old.max(0) * 32 + shape.clamp(0, kit_world::shape::MAX.into()),
        )
    }

    // ---------------------------------------------------------------- the dispatch

    pub(crate) fn services(&mut self, method: &str, a: Args) -> HostResult<Json> {
        let tick = self.tick;
        Ok(match method {
            // ------------------------------------------------------------ world areas
            "world.hasAreaFlag" => {
                let (x, y) = tile(a.v(1)).ok_or_else(|| a.bad(1, "a tile"))?;
                json!(self.world.rules.areas.flagged(
                    a.str(0)?,
                    x,
                    y,
                    level_of(a.v(1), 0),
                    a.int_or(2, -1)?
                ))
            }
            "world.isMultiCombat" => {
                let areas = &self.world.rules.areas;
                json!(areas.is_multi(a.int(0)?, a.int(1)?, a.int(2)?))
            }
            "world.pvpLevel" | "world.inPvpLevelArea" => {
                let areas = &self.world.rules.areas;
                let level = areas.pvp_level(a.int(0)?, a.int(1)?, a.int_or(2, 0)?);
                if method == "world.inPvpLevelArea" {
                    json!(level > 0)
                } else {
                    json!(level)
                }
            }
            "world.inPvpArea" => {
                let id = self.live(a.player(0)?)?;
                let (x, y, level) = self.player_tile(id);
                let wv = self.world.content.world_view(id);
                json!(self.world.rules.areas.is_pvp(x, y, level, wv))
            }
            "world.allowsPvpSupplies" => {
                let id = self.live(a.player(0)?)?;
                let (x, y, level) = self.player_tile(id);
                json!(self.world.rules.areas.allows_pvp_supplies(x, y, level))
            }

            // ------------------------------------------------------------ messages
            "messages.forcedChat" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.actors.forced_chats.push(ForcedChat {
                    target_id: i64::from(id),
                    text: a.str(1)?.to_string(),
                });
                NULL
            }
            "messages.notify" => {
                let id = self.live(a.int(0)? as u32)?;
                let p = a.v(1);
                let msg = ServerMessage::Notification {
                    kind: p["kind"].as_str().map(str::to_string),
                    title: p["title"].as_str().map(str::to_string),
                    message: p["message"].as_str().map(str::to_string),
                    item_id: num(&p["itemId"]).unwrap_or(-1),
                    quantity: num(&p["quantity"]).unwrap_or(0),
                    duration_ms: num(&p["durationMs"]).unwrap_or(0),
                };
                self.send(id, "notification", msg);
                NULL
            }
            "messages.chat" => {
                let m = a.v(0);
                let targets: Vec<u32> = match m["targetPlayerIds"].as_array() {
                    Some(t) => t.iter().filter_map(num).map(|t| t as u32).collect(),
                    None => self
                        .world
                        .players
                        .values()
                        .filter(|p| p.connected())
                        .map(|p| p.id)
                        .collect(),
                };
                for t in targets
                    .into_iter()
                    .filter(|t| self.world.players.contains_key(t))
                {
                    self.world.content.out(t).chat.push(ServerMessage::Chat {
                        message_type: m["messageType"].as_str().unwrap_or("game").to_string(),
                        text: m["text"].as_str().unwrap_or("").to_string(),
                        from: m["from"].as_str().map(str::to_string),
                        prefix: m["prefix"].as_str().map(str::to_string),
                        player_id: num(&m["playerId"]),
                        chat_type: num(&m["chatType"]),
                        player_type: None,
                    });
                }
                NULL
            }

            // ------------------------------------------------------------ data
            // The pack's price file, else the cache value.
            "data.guidePrice" => {
                let id = a.int(0)?;
                match self.data.guide_price(id) {
                    Some(p) => json!(p),
                    None if a.v(1)["allowFallback"] == json!(false) => NULL,
                    None => self.data.obj(id)["price"].clone(),
                }
            }

            // ------------------------------------------------------------ inventory, equipment
            "inventory.ownedCounts" => {
                let id = self.live(a.player(0)?)?;
                let player = &self.world.players[&id];
                let mut counts = std::collections::BTreeMap::<i32, [i64; 5]>::new();
                let mut add = |item: i32, quantity: i64, bucket: usize| -> HostResult<()> {
                    if item > 0 && quantity > 0 {
                        let entry = &mut counts.entry(item).or_default()[bucket];
                        *entry = entry
                            .checked_add(quantity)
                            .filter(|n| *n <= kit_core::MAX_SAFE_INTEGER)
                            .ok_or("Owned item count exceeds safe integer range")?;
                    }
                    Ok(())
                };
                for slot in &player.record.inventory.slots {
                    add(slot.item, slot.qty, 0)?;
                }
                for (item, quantity) in player
                    .record
                    .equipment
                    .items
                    .iter()
                    .zip(&player.record.equipment.qty)
                {
                    add(*item, *quantity, 1)?;
                }
                for slot in &player.record.bank.slots {
                    add(slot.item, slot.qty, 2)?;
                }
                for stack in self.world.ground.stacks() {
                    if stack.reward_owner.as_deref() == Some(player.account.as_str())
                        && stack.expires.is_none_or(|expiry| expiry > self.tick as i64)
                    {
                        add(stack.item_id, stack.quantity, 3)?;
                    }
                }
                for drop in self.world.npc_deaths.pending_drops_for(&player.account) {
                    add(drop.item_id, drop.quantity, 4)?;
                }
                json!(counts.into_iter().map(|(item, n)| json!({"itemId": item,
                        "inventory": n[0], "equipment": n[1], "bank": n[2], "ground": n[3], "pending": n[4]
                    })).collect::<Vec<_>>())
            }
            "inventory.findOwned" => {
                let id = self.live(a.player(0)?)?;
                let item = a.int(1)? as i32;
                let r = &self.world.players[&id].record;
                if item <= 0 {
                    NULL
                } else if r
                    .inventory
                    .slots
                    .iter()
                    .any(|s| s.item == item && s.qty > 0)
                {
                    json!("inventory")
                } else if r.equipment.items.contains(&item) {
                    json!("equipment")
                } else if r.bank.slots.iter().any(|s| s.item == item && s.qty > 0) {
                    json!("bank")
                } else {
                    NULL
                }
            }
            "inventory.sendContainer" => {
                let id = self.live(a.player(0)?)?;
                let s = a.v(1);
                let slots = s["slots"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|e| wire::ItemSlot {
                        slot: num(&e["slot"]).unwrap_or(0),
                        item_id: num(&e["itemId"]).unwrap_or(-1),
                        quantity: num(&e["quantity"]).unwrap_or(0),
                    })
                    .collect();
                let msg = ServerMessage::ItemContainer {
                    container_id: num(&s["containerId"]).ok_or_else(|| a.bad(1, "a container"))?,
                    capacity: num(&s["capacity"]).unwrap_or(0),
                    slots,
                };
                self.send(id, "item_container", msg);
                NULL
            }
            "equipment.performAction" => {
                let id = self.live(a.player(0)?)?;
                let act = a.v(1);
                if act["optionLabel"]
                    .as_str()
                    .is_some_and(|o| o.eq_ignore_ascii_case("remove"))
                {
                    let args = [json!(id), act["slot"].clone()];
                    self.call_service("equipment.unequip", &args)?
                } else {
                    // Worn item ops (rub, operate, check) run the registry's equipment
                    // bindings, which only the content driver can see.
                    let (slot, item) = (num(&act["slot"]), num(&act["itemId"]));
                    let label = act["optionLabel"].as_str().unwrap_or("").to_string();
                    let (Some(slot), Some(item)) = (slot, item) else {
                        return Err(a.bad(1, "{ slot, itemId, optionLabel }"));
                    };
                    let c = &mut self.world.content;
                    c.equipment_ops.push((id, slot, item, label));
                    json!(true)
                }
            }
            "equipment.refreshAfterTutorialDeparture" => {
                let id = self.live(a.player(0)?)?;
                self.cp(id).autocast = None;
                self.cp(id).autocast_memory = None;
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    f.autocast = None;
                }
                self.combat_state(id);
                NULL
            }
            "equipment.refreshWeapon" => {
                let id = self.live(a.player(0)?)?;
                let worn = self.world.players[&id]
                    .record
                    .equipment
                    .worn(self.world.rules.ids.slots.weapon);
                let cached = self
                    .cp(id)
                    .props
                    .insert("combat.weaponItemId".into(), json!(worn));
                let changed = cached.is_some_and(|c| c != json!(worn));
                json!({ "categoryChanged": changed, "weaponItemChanged": changed })
            }

            // ------------------------------------------------------------ animation, sound
            "animation.playerHitsplat" => {
                let id = self.live(a.player(0)?)?;
                let damage = a
                    .v(1)
                    .as_i64()
                    .ok_or_else(|| a.bad(1, "a whole hitsplat amount from 0 to 32767"))?;
                let style = if a.v(2).is_null() {
                    i64::from(self.world.rules.combat.hitsplats.damage)
                } else {
                    a.v(2)
                        .as_i64()
                        .ok_or_else(|| a.bad(2, "a hitsplat type ID from 0 to 32765"))?
                };
                if !(0..=SMART_MAX).contains(&damage) {
                    return Err(a.bad(1, "a whole hitsplat amount from 0 to 32767"));
                }
                if !(0..=HIT_TYPE_MAX).contains(&style) {
                    return Err(a.bad(2, "a hitsplat type ID from 0 to 32765"));
                }
                self.world.content.actors.hitsplats.push(HitsplatEvent {
                    target_id: i64::from(id),
                    target_type: "player".into(),
                    damage,
                    style: Some(style),
                    source_type: Some("status".into()),
                    tick: Some(self.tick as i64),
                    ..HitsplatEvent::default()
                });
                NULL
            }
            "animation.playerSpot" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.actors.spots.push(SpotAnimEvent {
                    player_id: Some(i64::from(id)),
                    spot_id: a.int(1)?,
                    height: Some(a.int_or(2, 0)?),
                    delay: Some(a.int_or(3, 0)?),
                    slot: a.opt_int(4)?.map(|s| s & 0xff),
                    ..SpotAnimEvent::default()
                });
                NULL
            }
            "animation.spotAnimation" => {
                let e: SpotAnimEvent =
                    serde_json::from_value(a.v(0).clone()).map_err(|e| a.bad(0, &e.to_string()))?;
                self.world.content.actors.spots.push(e);
                NULL
            }
            "animation.locAnimation" => {
                let o = a.v(0);
                let ((x, y), level) = (
                    tile(&o["tile"]).ok_or_else(|| a.bad(0, "a tile"))?,
                    level_of(o, 0),
                );
                let (loc, anim) = (
                    num(&o["locId"]).unwrap_or(0),
                    num(&o["animId"]).unwrap_or(0),
                );
                if loc > 0 && anim > 0 {
                    let wv = num(&o["worldViewId"]).unwrap_or(-1);
                    let owner = if o["playerId"].is_null() {
                        None
                    } else {
                        let id = num(&o["playerId"])
                            .and_then(|id| u32::try_from(id).ok())
                            .ok_or("animation.locAnimation: invalid player scope")?;
                        Some(self.live(id)?)
                    };
                    let shape = num(&o["shape"]).unwrap_or(crate::locations::DEFAULT_LOC_SHAPE);
                    let persistent = o["persistent"] == json!(true);
                    let source_key = if o["sourceKey"].is_null() {
                        None
                    } else {
                        let name = o["sourceKey"]
                            .as_str()
                            .filter(|name| kit_core::bounded_key(name))
                            .ok_or("animation.locAnimation: invalid source key")?;
                        Some(name.to_owned())
                    };
                    let mut msg = ServerMessage::LocAnim {
                        loc_id: loc,
                        tile: wire::Tile { x, y },
                        level,
                        shape,
                        rotation: num(&o["rotation"]).unwrap_or(0),
                        anim_id: anim,
                        world_view_id: Some(wv),
                        persistent,
                        source_key: source_key.clone(),
                        clock: None,
                    };
                    let mut named = if let Some(name) = source_key {
                        let key = (wv, owner.map_or(-1, i64::from), level, name);
                        let source = crate::named_animations::source(self.world, &key)
                            .ok_or("animation.locAnimation: missing or ambiguous named source")?;
                        let animation = crate::named_animations::NamedAnimation {
                            message: msg.clone(),
                            source,
                        };
                        if !crate::named_animations::visible(
                            self.world,
                            &key,
                            &animation,
                            owner.unwrap_or(u32::MAX),
                            self.data,
                        ) {
                            return Err("animation.locAnimation: named source does not match visible geometry".into());
                        }
                        Some((key, animation))
                    } else {
                        None
                    };
                    let legacy_key = (wv, owner.map_or(-1, i64::from), level, x, y, shape);
                    let legacy_source = if persistent && named.is_none() {
                        Some(crate::legacy_animations::persistent_source(self.world, self.data, legacy_key, &msg)
                            .ok_or("animation.locAnimation: missing, ambiguous or mismatched source geometry")?)
                    } else {
                        None
                    };
                    let request = self
                        .world
                        .content
                        .next_loc_animation_request
                        .checked_add(1)
                        .ok_or("animation.locAnimation: request identity exhausted")?;
                    self.world.content.next_loc_animation_request = request;
                    if let ServerMessage::LocAnim { clock, .. } = &mut msg {
                        *clock = Some(wire::LocAnimationClock {
                            request_id: format!("{}:{request}", self.world.id),
                            started_tick: self.world.tick,
                            elapsed_ms: 0,
                        });
                    }
                    if let Some((_, animation)) = &mut named {
                        animation.message = msg.clone();
                    }
                    if let Some(source) = legacy_source {
                        self.world
                            .content
                            .loc_anim_sources
                            .insert(legacy_key, source);
                    }
                    // A persistent anim is zone state: everyone the zone sync counts as current gets it.
                    let radius = if persistent {
                        LOC_VIEW_RADIUS
                    } else {
                        VIEW_RADIUS
                    };
                    let mut to = self.viewers((x, y, level), wv, radius, owner);
                    // A world entity's locs also reach players showing it from outside.
                    let outside = crate::entities::animation_viewers(self.world, wv);
                    to.extend(
                        outside
                            .into_iter()
                            .filter(|p| owner.is_none_or(|o| o == *p)),
                    );
                    to.sort_unstable();
                    to.dedup();
                    for p in to {
                        let visible = if let Some((key, animation)) = &named {
                            crate::named_animations::visible(
                                self.world, key, animation, p, self.data,
                            )
                        } else {
                            crate::legacy_animations::visible(
                                self.world,
                                self.data,
                                p,
                                (wv, owner.map_or(-1, i64::from), level, x, y, shape),
                                &msg,
                            )
                        };
                        if visible {
                            if let Some((key, animation)) = &named {
                                self.world.content.pending_named_loc_anims.push(
                                    crate::named_animations::PendingAnimation {
                                        viewer: p,
                                        key: key.clone(),
                                        animation: animation.clone(),
                                    },
                                );
                            } else {
                                let key = (wv, owner.map_or(-1, i64::from), level, x, y, shape);
                                let source = crate::legacy_animations::source(
                                    self.world, self.data, p, key, loc,
                                );
                                self.world.content.pending_legacy_loc_anims.push(
                                    crate::legacy_animations::PendingAnimation {
                                        viewer: p,
                                        key,
                                        message: msg.clone(),
                                        source,
                                    },
                                );
                            }
                        }
                    }
                    let was = if let Some((key, animation)) = named {
                        let anims = &mut self.world.content.named_loc_anims;
                        if persistent {
                            anims.insert(key, animation).is_some()
                        } else {
                            anims.remove(&key).is_some()
                        }
                    } else {
                        let key = (wv, owner.map_or(-1, i64::from), level, x, y, shape);
                        let anims = &mut self.world.content.loc_anims;
                        if persistent {
                            anims.insert(key, msg).is_some()
                        } else {
                            self.world.content.loc_anim_sources.remove(&key);
                            anims.remove(&key).is_some()
                        }
                    };
                    if persistent || was {
                        self.bump_zone(wv, level, (x, y));
                    }
                }
                NULL
            }
            "animation.locGraphic" => {
                let o = a.v(0);
                let ((x, y), level) = (
                    tile(&o["tile"]).ok_or_else(|| a.bad(0, "a tile"))?,
                    level_of(o, 0),
                );
                let spot = num(&o["spotId"]).unwrap_or(0);
                if spot > 0 {
                    let wv = num(&o["worldViewId"]).unwrap_or(-1);
                    let owner = num(&o["ownerPlayerId"]).map(|p| p as u32);
                    let msg = ServerMessage::Spot {
                        spot_id: spot,
                        tile: wire::LevelTile { x, y, level },
                        height: num(&o["height"]),
                        delay: Some(
                            num(&o["delayTicks"]).unwrap_or(0).max(0)
                                * kit_protocol::actor::cycles_per_tick(self.world.tick_ms as i64),
                        ),
                    };
                    for p in self.viewers((x, y, level), wv, VIEW_RADIUS, owner) {
                        self.send(p, "spot", msg.clone());
                    }
                }
                NULL
            }
            "sound.area" | "sound.loc" => {
                let o = a.v(0);
                let (x, y) = tile(&o["tile"]).unwrap_or((0, 0));
                let level = level_of(o, 0);
                let sound = num(&o["soundId"]).unwrap_or(0);
                let radius = num(&o["radius"]).filter(|&r| r > 0).map(|r| r.min(31));
                let delay = if method == "sound.area" {
                    num(&o["delay"]).filter(|&d| d > 0).map(|d| {
                        d * kit_protocol::actor::cycles_per_tick(self.world.tick_ms as i64)
                    })
                } else {
                    num(&o["delayMs"]).map(|d| (d.max(0) as f64 / 20.0).round() as i64)
                };
                let loops = num(&o["loops"]).map(|l| l.max(1));
                self.broadcast_sound(o, sound, (x, y, level), radius, delay, loops);
                NULL
            }
            "sound.broadcast" => {
                let o = json!({ "worldViewId": a.int_or(4, -1)? });
                let at = (a.int(1)?, a.int(2)?, a.int(3)?);
                self.broadcast_sound(&o, a.int(0)?, at, None, None, None);
                NULL
            }

            // ------------------------------------------------------------ persistence
            "persistence.save" | "persistence.trySave" => {
                let id = self.live(a.player(0)?)?;
                self.world.content.saves.insert(id);
                if method == "persistence.trySave" {
                    json!(true)
                } else {
                    NULL
                }
            }

            // ------------------------------------------------------------ dialog, interfaces
            "dialog.closeInterruptible" => {
                let id = self.live(a.player(0)?)?;
                let c = &mut self.world.content;
                c.close_modal(id, false);
                c.close_dialog(id, None, None);
                c.close_chatbox_modal(id, false);
                self.close_scope(id, "sidemodal", false);
                self.emit(
                    "interfaces:closeInterruptible",
                    json!({ "player": { "$player": id } }),
                );
                NULL
            }
            "dialog.interruptSkillActions" | "gathering.stopInteraction" => {
                let id = self.live(a.player(0)?)?;
                self.cancel_interruptible(id);
                if method == "gathering.stopInteraction" {
                    self.p(id)?.clear_interaction();
                }
                NULL
            }
            "interfaces.openSidemodal" | "interfaces.openInventorySidePanel" => {
                let id = self.live(a.player(0)?)?;
                let o = a.v(1);
                let group = num(&o["interfaceId"]).ok_or_else(|| a.bad(1, "side panel options"))?;
                let mode = self.cp(id).display_mode;
                let frame = &self.world.rules.ids.gameframe;
                let (side, inv) = (
                    frame.uid("sidemodal", mode),
                    frame.uid("inventoryTab", mode),
                );
                let inventory_tab = o["destination"] == json!("inventory_tab");
                let (target, kind, scope) = if method == "interfaces.openSidemodal" {
                    if self
                        .world
                        .content
                        .by_scope(id, "sidemodal")
                        .is_some_and(|e| e.group != group)
                    {
                        self.close_scope(id, "sidemodal", false);
                    }
                    (side, 3, "sidemodal")
                } else if inventory_tab {
                    (inv, 1, "side_panel")
                } else {
                    (side, 3, "side_panel")
                };
                let mut opts = open_options(o);
                opts.target = Some(target);
                opts.kind = Some(kind);
                opts.modal = Some(false);
                opts.scope = Some(scope.into());
                let c = &mut self.world.content;
                c.open(id, group, opts);
                if let Some(s) = o.get("initScript").filter(|s| !s.is_null()) {
                    c.widget(
                        id,
                        json!({ "action": "run_script", "scriptId": s["scriptId"], "args": s["args"] }),
                    );
                }
                if let Some(f) = o.get("setFlags").filter(|f| !f.is_null()) {
                    c.widget(
                        id,
                        json!({ "action": "set_flags_range", "uid": f["uid"], "fromSlot": f["fromSlot"],
                                "toSlot": f["toSlot"], "flags": f["flags"] }),
                    );
                }
                NULL
            }
            "interfaces.closeSidemodal" => {
                let id = self.live(a.player(0)?)?;
                self.close_scope(id, "sidemodal", a.bool(1));
                NULL
            }
            "interfaces.restoreNormalInventory" => {
                let id = self.live(a.player(0)?)?;
                let mode = self.cp(id).display_mode;
                let tab = self.world.rules.ids.gameframe.uid("inventoryTab", mode);
                let last = self.world.rules.items.containers.inventory_size as i64 - 1;
                let (group, flags) = (
                    self.world.rules.ids.groups.inventory,
                    self.world.rules.ids.flags.inventory,
                );
                let c = &mut self.world.content;
                let closed = c.close_where(id, false, |e| e.scope.as_deref() == Some("side_panel"));
                if closed.iter().any(|e| e.target == Some(tab)) {
                    let opts = crate::host::OpenOptions {
                        target: Some(tab),
                        kind: Some(1),
                        modal: Some(false),
                        ..Default::default()
                    };
                    c.open(id, group, opts);
                    c.widget(
                        id,
                        json!({ "action": "set_flags_range", "uid": group << 16, "fromSlot": 0,
                                "toSlot": last, "flags": flags }),
                    );
                }
                NULL
            }

            // ------------------------------------------------------------ viewport
            "viewport.trackerFrontUid" | "viewport.popoutUid" => {
                let name = &method["viewport.".len()..method.len() - "Uid".len()];
                json!(self.world.rules.ids.gameframe.uid(name, a.int(0)?))
            }
            "viewport.uid" => json!(self.world.rules.ids.gameframe.uid(a.str(0)?, a.int(1)?)),

            // ------------------------------------------------------------ client
            "client.registerSnapshotEncoder" => {
                let key = a.str(0)?.to_string();
                let on_sent = a.handle(2).ok();
                self.world
                    .content
                    .encoders
                    .insert(key, (a.handle(1)?, on_sent));
                NULL
            }
            "client.queueGamemodeSnapshot" => {
                let key = a.str(0)?.to_string();
                if !self.world.content.encoders.contains_key(&key) {
                    return Err(format!("{method}: no encoder for {key}"));
                }
                let id = self.live(a.int(1)? as u32)?;
                self.world.content.snapshots.push((key, id, a.v(2).clone()));
                NULL
            }
            "client.send" => {
                let id = self.live(a.player(0)?)?;
                let msg = self.data.custom_message(a.str(1)?, a.v(2))?;
                self.send(id, "custom", msg);
                NULL
            }
            // The cast outcome, as the pack's `spell_result` message when it declares one.
            "client.queueSpellResult" => {
                let id = self.live(a.int(0)? as u32)?;
                if !self.data.declares_message("spell_result") {
                    return Ok(NULL);
                }
                let p = a.v(1);
                let spell = self.cp(id).autocast.map_or(-1, |(s, _)| s);
                let target = if p["targetId"].is_null() {
                    "tile"
                } else {
                    "npc"
                };
                let mut r = json!({
                    "casterId": id,
                    "spellId": num(&p["spellId"]).unwrap_or(spell),
                    "outcome": p["outcome"].as_str().unwrap_or("success"),
                    "targetType": p["targetType"].as_str().unwrap_or(target),
                    "reason": p["reason"].as_str(),
                    "targetId": num(&p["targetId"]),
                });
                let runes: Option<Vec<Json>> = (p["runesConsumed"].as_array()).and_then(|l| {
                    l.iter()
                        .map(|e| Some(json!({ "itemId": num(&e["itemId"])?, "quantity": num(&e["quantity"])? })))
                        .collect()
                });
                if let Some(runes) = runes {
                    r["runesConsumed"] = json!(runes);
                }
                if let Some((x, y)) = tile(&p["tile"]) {
                    r["tile"] = json!({ "x": x, "y": y, "plane": num(&p["tile"]["plane"]) });
                }
                let msg = self.data.custom_message("spell_result", &r)?;
                self.send(id, "spell_result", msg);
                NULL
            }

            // ------------------------------------------------------------ movement
            "movement.requestTeleport" => {
                let id = self.live(a.player(0)?)?;
                self.request_teleport(id, a.v(1))
            }
            "movement.forcedMovement" => {
                let id = self.live(a.player(0)?)?;
                let f = a.v(1);
                let move_actor = match &f["moveActor"] {
                    Json::Null => true,
                    Json::Bool(value) => *value,
                    _ => return Err("movement.forcedMovement: moveActor must be boolean".into()),
                };
                let ((sx, sy), (ex, ey)) = (
                    tile(&f["startTile"]).ok_or_else(|| a.bad(1, "forced movement"))?,
                    tile(&f["endTile"]).ok_or_else(|| a.bad(1, "forced movement"))?,
                );
                let (px, py, plane) = self.player_tile(id);
                let rel = |t: i64| (t - tick as i64).max(0);
                let end_cycle = num(&f["endTick"]).map_or(0, rel);
                self.world
                    .content
                    .actors
                    .forced_movements
                    .push(ForcedMovement {
                        target_id: i64::from(id),
                        start_delta_x: sx - px,
                        start_delta_y: sy - py,
                        end_delta_x: ex - px,
                        end_delta_y: ey - py,
                        start_cycle: num(&f["startTick"]).map_or(0, rel),
                        end_cycle,
                        direction: num(&f["direction"]).unwrap_or(0),
                    });
                // Default placement runs at the end tick (`place_forced`).
                // Presentation-only replacement cancels any earlier placement.
                self.p(id)?.actor.clear_path();
                let from = (px as i32, py as i32);
                let scope = self.world.content.interaction_scope(id, None);
                let teleport_generation = self.cp(id).teleport_generation;
                self.cp(id).forced_end = move_actor.then_some(crate::host::ForcedEnd {
                    tick: tick + end_cycle as u64,
                    from,
                    to: (ex as i32, ey as i32),
                    scope: Some(scope),
                    plane: Some(plane as i32),
                    teleport_generation: Some(teleport_generation),
                });
                crate::services::place_forced(self.world, id, tick);
                NULL
            }
            "movement.faceTile" => {
                let id = self.live(a.player(0)?)?;
                let (x, y) = tile(a.v(1)).ok_or_else(|| a.bad(1, "a tile"))?;
                let p = self.p(id)?;
                let rot = face_angle((p.actor.sub_x(), p.actor.sub_y()), (x as i32, y as i32));
                p.face(rot);
                NULL
            }
            "movement.walkStep" => {
                let id = self.live(a.player(0)?)?;
                let (x, y) = tile(a.v(1)).ok_or_else(|| a.bad(1, "a tile"))?;
                let run = a.v(2)["run"] == json!(true);
                let handle = self.world.content.next_id();
                let p = self.p(id)?;
                p.actor.set_path(&[(x as i32, y as i32)], run);
                p.walk_destination = None;
                if let Some((old, _)) = self
                    .cp(id)
                    .walk_step
                    .replace((handle, (x as i32, y as i32)))
                {
                    self.world.content.walk_steps.insert(old, false);
                }
                json!(handle)
            }
            "movement.walkStep.completed" => {
                let handle = a.int(0)? as u32;
                json!(self.world.content.walk_steps.get(&handle) == Some(&true))
            }
            "movement.walkStep.cancel" => {
                let handle = a.int(0)? as u32;
                let owner = self
                    .world
                    .content
                    .players
                    .iter()
                    .find(|(_, p)| p.walk_step.is_some_and(|(h, _)| h == handle))
                    .map(|(&id, _)| id);
                if let Some(id) = owner {
                    self.cp(id).walk_step = None;
                    if let Some(p) = self.world.players.get_mut(&id) {
                        p.actor.clear_path();
                    }
                }
                self.world.content.walk_steps.insert(handle, false);
                NULL
            }
            "movement.setTemporaryAnimations" => {
                let id = self.live(a.player(0)?)?;
                let anims = a.v(1);
                let saved = self.cp(id).props.get("movement.baseAnims").cloned();
                let p = self.world.players.get_mut(&id).unwrap();
                match (anims.is_null(), saved) {
                    (true, Some(base)) => {
                        if let Ok(base) = serde_json::from_value(base) {
                            p.anim = base;
                        }
                        self.cp(id).props.remove("movement.baseAnims");
                    }
                    (true, None) => {}
                    (false, saved) => {
                        let base = serde_json::to_value(&p.anim).unwrap_or(NULL);
                        for (k, slot) in [
                            ("stand", &mut p.anim.idle),
                            ("walk", &mut p.anim.walk),
                            ("run", &mut p.anim.run),
                        ] {
                            if let Some(v) = num(&anims[k]) {
                                *slot = Some(v);
                            }
                        }
                        p.appearance_changed = true;
                        if saved.is_none() {
                            self.cp(id).props.insert("movement.baseAnims".into(), base);
                        }
                    }
                }
                self.p(id)?.appearance_changed = true;
                NULL
            }
            "movement.registerTransientSceneExit" => {
                let id = self.live(a.player(0)?)?;
                let (x, y, level) = {
                    let p = &self.world.players[&id].actor;
                    (p.tile_x, p.tile_y, p.level)
                };
                let tiles = match a.v(2) {
                    Json::Array(t) => Json::Array(t.clone()),
                    _ => json!([{ "x": x, "y": y, "level": level }]),
                };
                let world_view = self.cp(id).world_view;
                let generation = self.cp(id).teleport_generation;
                let token = if a.v(3).is_null() {
                    self.world.content.next_id()
                } else {
                    let token = a.int(3)?;
                    if self
                        .cp(id)
                        .props
                        .get(crate::host::TRANSIENT_EXIT)
                        .and_then(|exit| exit["token"].as_i64())
                        != Some(token)
                    {
                        return Err("Transient scene exit ownership changed".into());
                    }
                    u32::try_from(token).map_err(|_| "Invalid transient scene exit token")?
                };
                self.cp(id).props.insert(
                    crate::host::TRANSIENT_EXIT.into(),
                    json!({ "exit": a.v(1), "tiles": tiles, "worldViewId": world_view,
                        "actorLevel": level, "generation": generation, "token": token }),
                );
                json!(token)
            }
            "movement.releaseTransientSceneExit" | "movement.transientSceneExit" => {
                let id = self.live(a.player(0)?)?;
                let token = if a.v(1).is_null() {
                    None
                } else {
                    Some(a.int(1)?)
                };
                let c = self.cp(id);
                let matches = c
                    .props
                    .get(crate::host::TRANSIENT_EXIT)
                    .is_some_and(|exit| {
                        token.is_none_or(|token| exit["token"].as_i64() == Some(token))
                    });
                if method == "movement.releaseTransientSceneExit" {
                    if matches {
                        self.cp(id).props.remove(crate::host::TRANSIENT_EXIT);
                    }
                    json!(matches)
                } else if matches && token.is_some() {
                    let saved = c.save_json();
                    crate::phases::transient_exit(&saved, &self.world.players[&id])
                        .map_or(NULL, |(x, y, level)| json!({"x":x,"y":y,"level":level}))
                } else {
                    NULL
                }
            }

            // ------------------------------------------------------------ pathing
            "pathing.findPath" | "pathing.findPathSteps" => {
                let r = a.v(0);
                let (fx, fy) = tile(&r["from"]).ok_or_else(|| a.bad(0, "a path request"))?;
                let (tx, ty) = tile(&r["to"]).ok_or_else(|| a.bad(0, "a path request"))?;
                let req = PathRequest {
                    from_x: fx as i32,
                    from_y: fy as i32,
                    plane: level_of(&r["from"], 0) as i32,
                    to_x: tx as i32,
                    to_y: ty as i32,
                    size: num(&r["size"]).unwrap_or(1) as i32,
                };
                let max = num(&a.v(1)["maxSteps"])
                    .or_else(|| num(&r["maxSteps"]))
                    .map_or(kit_world::DEFAULT_MAX_STEPS, |m| m.max(0) as usize);
                let owner = if r["ownerPlayerId"].is_null() {
                    None
                } else {
                    let id = num(&r["ownerPlayerId"])
                        .and_then(|v| u32::try_from(v).ok())
                        .ok_or_else(|| a.bad(0, "a live ownerPlayerId"))?;
                    Some(self.live(id)?)
                };
                let view = if r["worldViewId"].is_null() {
                    owner.map(|id| self.world.content.world_view(id))
                } else {
                    Some(num(&r["worldViewId"]).ok_or_else(|| a.bad(0, "a numeric worldViewId"))?)
                };
                let w = &mut *self.world;
                let previous = w.collision.scope();
                if let Some(view) = view {
                    let Some(mut scope) = crate::entities::shared_collision_scope(w, view) else {
                        return Ok(json!({"ok":false,"message":"Unknown collision view"}));
                    };
                    scope.owner = owner;
                    w.collision.set_scope(scope);
                }
                let tiles = |v: &[(i32, i32)]| {
                    json!(
                        v.iter()
                            .map(|&(x, y)| json!({ "x": x, "y": y }))
                            .collect::<Vec<_>>()
                    )
                };
                let result = if method == "pathing.findPath" {
                    match w.paths.find_path(&w.collision, &req, None) {
                        Ok(wp) => json!({ "ok": true, "waypoints": tiles(&wp) }),
                        Err(e) => json!({ "ok": false, "message": e.message() }),
                    }
                } else {
                    match w.paths.find_path_steps(&w.collision, &req, max, None) {
                        Ok(s) => {
                            let mut o = json!({ "ok": true, "steps": tiles(&s.steps) });
                            if let Some((x, y)) = s.end {
                                o["end"] = json!({ "x": x, "y": y });
                            }
                            o
                        }
                        Err(e) => json!({ "ok": false, "message": e.message() }),
                    }
                };
                w.collision.set_scope(previous);
                result
            }
            "pathing.canActorStep" | "pathing.canNpcStep" => {
                let (from, to) = (a.v(0), a.v(1));
                let (fx, fy) = tile(from).ok_or_else(|| a.bad(0, "a tile"))?;
                let (tx, ty) = tile(to).ok_or_else(|| a.bad(1, "a tile"))?;
                let size = a.int_or(2, 1)? as i32;
                json!(
                    self.with_pathing_view(a.opt_int(3)?, |collision| can_actor_step(
                        collision,
                        fx as i32,
                        fy as i32,
                        tx as i32,
                        ty as i32,
                        level_of(from, 0) as i32,
                        size
                    ))
                    .unwrap_or(false)
                )
            }
            "pathing.collisionFlagAt" => {
                let (x, y, plane) = (a.int(0)? as i32, a.int(1)? as i32, a.int(2)? as i32);
                self.with_pathing_view(a.opt_int(3)?, |collision| collision.flag_at(x, y, plane))
                    .flatten()
                    .map_or(NULL, |f| json!(f))
            }
            "pathing.projectileRaycast" => {
                let (from, to) = (a.v(0), a.v(1));
                let (fx, fy) = tile(from).ok_or_else(|| a.bad(0, "a tile"))?;
                let (tx, ty) = tile(to).ok_or_else(|| a.bad(1, "a tile"))?;
                let clear = self
                    .with_pathing_view(a.opt_int(2)?, |collision| {
                        projectile_clear(
                            collision,
                            (fx as i32, fy as i32),
                            (tx as i32, ty as i32),
                            level_of(from, 0) as i32,
                        )
                    })
                    .unwrap_or(false);
                json!({ "clear": clear, "tiles": (tx - fx).abs().max((ty - fy).abs()) })
            }

            // ------------------------------------------------------------ camera, projectiles
            "camera.reset" => {
                let id = self.live(a.player(0)?)?;
                self.send(id, "camera", ServerMessage::Camera(Camera::Reset));
                NULL
            }
            "camera.lookAt" | "camera.move" => {
                let id = self.live(a.player(0)?)?;
                let (x, y) = tile(a.v(1)).ok_or_else(|| a.bad(1, "a tile"))?;
                let (height, instant) = (a.int(2)?, a.bool(3));
                let cam = if method == "camera.lookAt" {
                    Camera::Look {
                        x,
                        y,
                        height,
                        instant,
                    }
                } else {
                    Camera::Move {
                        x,
                        y,
                        height,
                        instant,
                    }
                };
                self.send(id, "camera", ServerMessage::Camera(cam));
                NULL
            }
            "camera.shake" => {
                let id = self.live(a.player(0)?)?;
                let cam = Camera::Shake {
                    slot: a.int(1)?,
                    random_amplitude: a.int(2)?,
                    sine_amplitude: a.int(3)?,
                    sine_frequency: a.int(4)?,
                };
                self.send(id, "camera", ServerMessage::Camera(cam));
                NULL
            }
            "projectiles.launch" | "projectiles.launchForViewers" => {
                let v = a.v(0);
                let p: wire::Projectile =
                    serde_json::from_value(v.clone()).map_err(|e| a.bad(0, &e.to_string()))?;
                let at = (p.source.tile_x, p.source.tile_y, p.source.plane);
                let wv = num(&v["worldViewId"]).unwrap_or(-1);
                let owner = num(&v["ownerPlayerId"]).map(|o| o as u32);
                for id in self.viewers(at, wv, VIEW_RADIUS, owner) {
                    let msg = ServerMessage::Projectiles {
                        list: vec![p.clone()],
                    };
                    self.send(id, "projectiles", msg);
                }
                NULL
            }

            // ------------------------------------------------------------ instances
            "instances.buildTemplate" => build_template(a.v(0)),
            "instances.spawnNpc" => {
                let player = self.live(a.player(0)?)?;
                let Some(inst) = self.world.content.instances.get(&player).cloned() else {
                    return Ok(NULL);
                };
                if self.world.content.world_view(player) != inst.world_view {
                    return Ok(NULL);
                }
                let config = a.v(1);
                if !config.is_object()
                    || ["worldViewId", "ownerPlayerId", "follower"]
                        .iter()
                        .any(|key| config.get(key).is_some())
                {
                    return Err("instances.spawnNpc: scope is owned by the instance".into());
                }
                let Some((x, y, level)) = instance_destination(config) else {
                    return Ok(NULL);
                };
                if !(0..4).contains(&level)
                    || x < inst.base.0
                    || y < inst.base.1
                    || x >= inst.base.0 + (INSTANCE_CHUNKS * 8) as i64
                    || y >= inst.base.1 + (INSTANCE_CHUNKS * 8) as i64
                {
                    return Ok(NULL);
                }
                if let Some(home) = config.get("spawnOrigin") {
                    let Some((hx, hy, hl)) = instance_destination(home) else {
                        return Ok(NULL);
                    };
                    if !(0..4).contains(&hl)
                        || hx < inst.base.0
                        || hy < inst.base.1
                        || hx >= inst.base.0 + (INSTANCE_CHUNKS * 8) as i64
                        || hy >= inst.base.1 + (INSTANCE_CHUNKS * 8) as i64
                    {
                        return Ok(NULL);
                    }
                }
                let edits: Vec<LocationStateEdit> = if a.v(2).is_null() {
                    Vec::new()
                } else {
                    serde_json::from_value(a.v(2).clone())
                        .map_err(|e| format!("instances.spawnNpc: invalid state edits: {e}"))?
                };
                let mut keys = std::collections::BTreeSet::new();
                for edit in &edits {
                    if !keys.insert(&edit.key) {
                        return Err("instances.spawnNpc: duplicate state key".into());
                    }
                    if self
                        .world
                        .content
                        .players
                        .get(&player)
                        .and_then(|p| p.state.get(&edit.key))
                        != edit.expected.value()
                    {
                        return Err("instances.spawnNpc: stale state precondition".into());
                    }
                }
                let mut config = config.clone();
                config["worldViewId"] = json!(inst.world_view);
                config["ownerPlayerId"] = json!(player);
                let Some(npc) = self.spawn_npc(&config, ContentNpc::default()) else {
                    return Ok(NULL);
                };
                self.cp(player).instance_npcs.insert(npc);
                for edit in edits {
                    if let Some(next) = edit.next {
                        match next {
                            LocationStateValue::Missing => {
                                self.cp(player).state.remove(&edit.key);
                            }
                            LocationStateValue::Value { value } => {
                                self.cp(player).state.insert(edit.key, value);
                            }
                        }
                    }
                }
                npc_ref(npc)
            }
            "instances.create" => {
                let id = self.live(a.player(0)?)?;
                let spec = a.v(1);
                self.classified_scene_travel(id, spec.get("travelKind"), |host| {
                    Ok(host.create_instance(id, spec, None))
                })?
            }
            "instances.createShared" => {
                let id = self.live(a.player(0)?)?;
                let (key, capacity, spec) = (a.str(1)?.to_string(), a.int(2)?, a.v(3));
                if key.is_empty() || capacity < 1 {
                    return Err(format!("{method}: invalid shared instance group"));
                }
                self.classified_scene_travel(id, spec.get("travelKind"), |host| {
                    host.create_shared_instance(id, key, capacity, spec)
                })?
            }
            "instances.get" => {
                let id = a.int(0)? as u32;
                self.world
                    .content
                    .instances
                    .get(&id)
                    .map_or(NULL, |i| instance_json(id, i))
            }
            "instances.dispose" => {
                let id = self.live(a.player(0)?)?;
                let dest = a.v(1);
                let dest = (!dest.is_null()).then_some(dest);
                self.classified_scene_travel(id, (!a.v(2).is_null()).then(|| a.v(2)), |host| {
                    let exit = dest.or_else(|| {
                        host.world
                            .content
                            .instances
                            .get(&id)
                            .and_then(|i| i.exit.as_ref())
                    });
                    if exit.is_some_and(|exit| instance_destination(exit).is_none()) {
                        return Ok(json!(false));
                    }
                    Ok(json!(host.dispose_instance(id, dest)))
                })?
            }

            // ------------------------------------------------------------ owned scenes
            "scenes.define" => {
                let (owner, key, spec) = (self.scene_owner(a, 0)?, a.str(1)?.to_string(), a.v(2));
                let scene = self.owned_scenes(&owner)?.entry(key).or_default();
                scene.template = spec["templateChunks"].clone();
                scene.destination = spec["destination"].clone();
                scene.exit = spec["exit"].clone();
                if !spec["access"].is_null() {
                    scene.access = spec["access"].clone();
                } else if scene.access.is_null() {
                    scene.access = json!("owner");
                }
                NULL
            }
            "scenes.setAccess" => {
                let owner = self.scene_owner(a, 0)?;
                let (key, access) = (a.str(1)?, a.v(2).clone());
                let scene = self
                    .owned_scenes(&owner)?
                    .get_mut(key)
                    .ok_or("no such scene")?;
                scene.access = access;
                NULL
            }
            "scenes.placeLoc" | "scenes.removeLoc" => {
                let owner = self.scene_owner(a, 0)?;
                let (key, l) = (a.str(1)?.to_string(), a.v(2));
                let at = (
                    num(&l["offsetX"]).unwrap_or(0),
                    num(&l["offsetY"]).unwrap_or(0),
                    num(&l["level"]).unwrap_or(0).clamp(0, 3),
                );
                let place = (method == "scenes.placeLoc").then(|| {
                    let n = |k: &str| num(&l[k]).unwrap_or(0);
                    (
                        n("id"),
                        num(&l["shape"]).unwrap_or(crate::locations::DEFAULT_LOC_SHAPE),
                        n("rotation"),
                    )
                });
                let scene = self
                    .owned_scenes(&owner)?
                    .get_mut(&key)
                    .ok_or("no such scene")?;
                match place {
                    Some(loc) => scene.locs.insert(at, loc),
                    None => scene.locs.remove(&at),
                };
                self.show_scene_loc(&(owner, key), at, place);
                NULL
            }
            "scenes.enter" => {
                let id = self.live(a.player(0)?)?;
                let owner = self.scene_owner(a, 1)?;
                let key = a.str(2)?.to_string();
                self.classified_scene_travel(id, (!a.v(3).is_null()).then(|| a.v(3)), |host| {
                    Ok(host.enter_scene(id, owner, key))
                })?
            }

            // ------------------------------------------------------------ groups
            "groups.define" => {
                let name = a.str(0)?.to_string();
                if name.is_empty() {
                    return Err(a.bad(0, "a group name"));
                }
                let members = (a.v(1).as_array().into_iter().flatten())
                    .filter_map(|m| m.as_str().map(|n| self.account_of(n)))
                    .collect();
                self.world
                    .content
                    .groups
                    .entry(name.clone())
                    .or_default()
                    .members = members;
                self.world.content.group_saves.insert(name);
                NULL
            }
            "groups.addMember" | "groups.removeMember" => {
                let name = a.str(0)?.to_string();
                let account = self.account_of(a.str(1)?);
                let g = self
                    .world
                    .content
                    .groups
                    .get_mut(&name)
                    .ok_or("no such group")?;
                let changed = if method == "groups.addMember" {
                    g.members.insert(account)
                } else {
                    g.members.remove(&account)
                };
                self.world.content.group_saves.insert(name);
                json!(changed)
            }
            "groups.members" => {
                (self.world.content.groups.get(a.str(0)?)).map_or(NULL, |g| json!(g.members))
            }

            // ------------------------------------------------------------ locs
            "locs.livePlacement" => {
                let player = self.live(a.player(0)?)?;
                let (x, y) = tile(a.v(1)).ok_or_else(|| a.bad(1, "a tile"))?;
                self.live_placement(
                    player,
                    (x, y, a.int(2)?),
                    a.int(3)?,
                    if a.v(4).is_null() {
                        None
                    } else {
                        Some(a.str(4)?)
                    },
                )
            }
            "locs.placement" => {
                let (x, y) = tile(a.v(0)).ok_or_else(|| a.bad(0, "a tile"))?;
                let (level, id) = (a.int(1)?, a.int(2)?);
                let placement = if a.v(3).is_null() {
                    self.data.placement(id, (x as i32, y as i32, level as i32))
                } else {
                    if i32::try_from(x).is_err()
                        || i32::try_from(y).is_err()
                        || !(0..4).contains(&level)
                        || id <= 0
                    {
                        return Ok(NULL);
                    }
                    let player = self.live(a.player(3)?)?;
                    self.data.placement_in_view(
                        self.world,
                        player,
                        id,
                        (x as i32, y as i32, level as i32),
                    )
                };
                match placement {
                    Some(p) => {
                        json!({ "id": p.id, "shape": p.shape, "rotation": p.rotation, "level": p.level })
                    }
                    None => NULL,
                }
            }
            "locs.commitChanges" => {
                let transaction: LocationCommit = serde_json::from_value(a.v(0).clone())
                    .map_err(|error| format!("locs.commitChanges: invalid transaction: {error}"))?;
                if transaction.world_view_id < -1 {
                    return Err("locs.commitChanges: invalid world view".into());
                }
                let mut state_keys = std::collections::BTreeSet::new();
                for edit in &transaction.state {
                    if !state_keys.insert(&edit.key) {
                        return Err("locs.commitChanges: duplicate state key".into());
                    }
                    if self.world.content.world_state.get(&edit.key) != edit.expected.value() {
                        return Err("locs.commitChanges: stale state precondition".into());
                    }
                }
                let wv = transaction.world_view_id;
                let mut plans = std::collections::BTreeMap::new();
                let mut named_sequence = self.world.content.next_named_loc_token;
                let mut entity_plan = None;
                let mut entity_revisions = Vec::new();
                let mut affected: std::collections::BTreeMap<(i64, (i64, i64)), Vec<i64>> =
                    std::collections::BTreeMap::new();
                let mut named_edits = std::collections::BTreeSet::new();
                let mut unselected_anchors = std::collections::BTreeSet::new();
                for edit in &transaction.changes {
                    if edit.old_id < 0
                        || edit.new_id < 0
                        || crate::locations::scene_plane(self.world, wv, edit.level).is_none()
                        || edit.old_rotation.is_some_and(|r| r > 3)
                        || edit.new_rotation.is_some_and(|r| r > 3)
                        || edit
                            .new_shape
                            .is_some_and(|s| i32::from(s) > kit_world::shape::MAX)
                    {
                        return Err("locs.commitChanges: invalid location geometry".into());
                    }
                    let from = (i64::from(edit.old_tile.x), i64::from(edit.old_tile.y));
                    let to = (i64::from(edit.new_tile.x), i64::from(edit.new_tile.y));
                    let level = i64::from(edit.level);
                    if edit.new_id > 0
                        && self
                            .world
                            .content
                            .world_entities
                            .values()
                            .find(|e| e.view == wv)
                            .is_some_and(|e| !crate::entities::valid_loc_tile(e, level, to))
                    {
                        return Err("locs.commitChanges: invalid entity destination".into());
                    }
                    let options = serde_json::to_value(edit).expect("location edit serializes");
                    let named_root = if let Some(name) = &edit.source_key {
                        if !kit_core::bounded_key(name)
                            || !named_edits.insert((level, name.clone()))
                        {
                            return Err(
                                "locs.commitChanges: invalid or duplicate spawn source key".into(),
                            );
                        }
                        if self.world.content.temp_locs.iter().any(|(key, c)| {
                            key.0 == wv
                                && key.2 == level
                                && c["sourceKey"].as_str() == Some(name.as_str())
                                && c["targetSource"].is_null()
                        }) {
                            return Err(
                                "locs.commitChanges: source key conflicts with a temporary spawn"
                                    .into(),
                            );
                        }
                        let entity = self
                            .world
                            .content
                            .world_entities
                            .iter()
                            .find(|(_, e)| e.view == wv);
                        // Existing legacy zone declarations keep their source identity.
                        // New names in an entity view belong to that entity's extra list.
                        let legacy_spawn = self.world.content.loc_changes.iter().any(|(k, c)| {
                            k.0 == wv && k.1 == level && c["sourceKey"].as_str() == Some(name)
                        });
                        if crate::entities::reserves_source(self.world, wv, level, name)
                            || (entity.is_some() && !legacy_spawn)
                        {
                            let (&entity_key, entity) =
                                entity.ok_or("locs.commitChanges: missing entity")?;
                            let original = crate::entities::extra_locs(self.world, entity);
                            let existing = original.iter().find(|loc| {
                                loc.level == level && loc.source_key.as_ref() == Some(name)
                            });
                            if edit.old_id != 0
                                && !existing.is_some_and(|loc| {
                                    loc.id == i64::from(edit.old_id)
                                        && (loc.x, loc.y) == from
                                        && edit
                                            .old_rotation
                                            .is_none_or(|r| loc.rotation == i64::from(r))
                                })
                            {
                                return Err("locs.commitChanges: stale entity source".into());
                            }
                            let (_, next) =
                                entity_plan.get_or_insert_with(|| (entity_key, original.clone()));
                            next.retain(|loc| {
                                !(loc.level == level && loc.source_key.as_ref() == Some(name))
                            });
                            if edit.new_id != 0 {
                                if !crate::entities::valid_loc_tile(entity, level, to) {
                                    return Err(
                                        "locs.commitChanges: invalid entity geometry".into()
                                    );
                                }
                                next.push(kit_protocol::wire::WorldEntityLoc {
                                    id: i64::from(edit.new_id),
                                    x: to.0,
                                    y: to.1,
                                    level,
                                    shape: edit
                                        .new_shape
                                        .map(i64::from)
                                        .or_else(|| existing.map(|l| l.shape))
                                        .unwrap_or(crate::locations::DEFAULT_LOC_SHAPE),
                                    rotation: edit
                                        .new_rotation
                                        .map(i64::from)
                                        .or_else(|| existing.map(|l| l.rotation))
                                        .unwrap_or(0),
                                    source_key: Some(name.clone()),
                                });
                            }
                            named_sequence = named_sequence
                                .checked_add(1)
                                .ok_or("locs.commitChanges: source identity exhausted")?;
                            entity_revisions.push(((wv, level, name.clone()), named_sequence));
                            continue;
                        }
                        let existing: Vec<_> = self
                            .world
                            .content
                            .loc_changes
                            .iter()
                            .filter(|(key, value)| {
                                key.0 == wv
                                    && key.1 == level
                                    && value["sourceKey"].as_str() == Some(name.as_str())
                            })
                            .collect();
                        if existing.len() > 1 {
                            return Err("locs.commitChanges: ambiguous named spawn".into());
                        }
                        if let Some((&key, value)) = existing.first().copied() {
                            if key.4 >= 0 || num(&value["oldId"]) != Some(0) {
                                return Err(
                                    "locs.commitChanges: named source is not a spawn".into()
                                );
                            }
                            if edit.old_id != 0
                                && (num(&value["newId"]) != Some(i64::from(edit.old_id))
                                    || tile(&value["newTile"]) != Some(from))
                            {
                                return Err("locs.commitChanges: stale named spawn".into());
                            }
                            Some(key)
                        } else {
                            if edit.old_id != 0 {
                                return Err("locs.commitChanges: missing named spawn".into());
                            }
                            let mut key = (wv, level, from.0, from.1, -1);
                            while self.world.content.loc_changes.contains_key(&key)
                                || plans.contains_key(&key)
                            {
                                key.4 = key
                                    .4
                                    .checked_sub(1)
                                    .ok_or("locs.commitChanges: spawn identity exhausted")?;
                            }
                            Some(key)
                        }
                    } else {
                        None
                    };
                    // Every source resolves against the pre-commit map. One leaf's
                    // replacement must not become another leaf's source by iteration order.
                    let (key, mut value) = plan_loc_change(
                        &self.world.content.loc_changes,
                        wv,
                        level,
                        (i64::from(edit.old_id), from),
                        (i64::from(edit.new_id), to),
                        &options,
                        named_root,
                    )?;
                    if plans.contains_key(&key) {
                        return Err("locs.commitChanges: conflicting location sources".into());
                    }
                    let impact = LocChangeImpact::capture(
                        key,
                        self.world.content.loc_changes.get(&key),
                        (i64::from(edit.old_id), from),
                        (i64::from(edit.new_id), to),
                    );
                    for at in impact.anchors {
                        if edit.source_key.is_none() {
                            unselected_anchors.insert((level, at));
                        }
                        affected.entry((level, at)).or_default().extend(&impact.ids);
                    }
                    stamp_named_source(&mut value, &mut named_sequence)?;
                    plans.insert(key, value);
                }
                // Distinct map keys may be transform aliases of one cache root.
                // Check attempted sources together, then surviving writes against
                // untouched overlays at those anchors. A removal may repair a
                // legacy duplicate; it must not be blocked by the surviving alias.
                let entity_view = self
                    .world
                    .content
                    .world_entities
                    .values()
                    .any(|e| e.view == wv);
                let mut entity_template_anchors = std::collections::BTreeSet::new();
                let mut physical = std::collections::BTreeSet::new();
                let mut surviving = std::collections::BTreeSet::new();
                let mut anchors = std::collections::BTreeSet::new();
                for (&key, value) in &plans {
                    if let Some(source) = self.shared_loc_source(key)? {
                        if entity_view {
                            entity_template_anchors.insert((key.1, (key.2, key.3)));
                            for change in [self.world.content.loc_changes.get(&key), value.as_ref()]
                                .into_iter()
                                .flatten()
                            {
                                if let Some(at) = tile(&change["newTile"]) {
                                    entity_template_anchors.insert((key.1, at));
                                }
                            }
                        }
                        if !physical.insert(source) {
                            return Err(
                                "locs.commitChanges: conflicting cache source aliases".into()
                            );
                        }
                        if value.is_some() {
                            surviving.insert(source);
                            anchors.insert((key.1, key.2, key.3));
                        }
                    }
                }
                let untouched: Vec<_> = self
                    .world
                    .content
                    .loc_changes
                    .keys()
                    .copied()
                    .filter(|key| {
                        key.0 == wv
                            && !plans.contains_key(key)
                            && anchors.contains(&(key.1, key.2, key.3))
                    })
                    .collect();
                for key in untouched {
                    if let Some(source) = self.shared_loc_source(key)?
                        && surviving.contains(&source)
                    {
                        return Err(
                            "locs.commitChanges: cache source already claimed by another alias"
                                .into(),
                        );
                    }
                }
                // No fallible parsing, source resolution or callbacks after publication.
                self.world.content.next_named_loc_token = named_sequence;
                for (key, value) in plans {
                    if let Some(value) = value {
                        self.world.content.loc_changes.insert(key, value);
                    } else {
                        self.world.content.loc_changes.remove(&key);
                    }
                }
                for edit in transaction.state {
                    if let Some(next) = edit.next {
                        match next {
                            LocationStateValue::Missing => {
                                self.world.content.world_state.remove(&edit.key);
                            }
                            LocationStateValue::Value { value } => {
                                self.world.content.world_state.insert(edit.key, value);
                            }
                        }
                    }
                }
                self.world
                    .content
                    .entity_source_revisions
                    .extend(entity_revisions);
                for (plane, name) in named_edits {
                    self.touch_named_loc(wv, -1, plane, &name);
                    crate::named_animations::retire_shared(self.world, wv, plane, &name);
                }
                if let Some((key, locs)) = entity_plan {
                    self.commit_entity_locs(key, locs);
                }
                if !affected.is_empty() {
                    self.rebuild_temp_collision();
                }
                for ((level, at), ids) in affected {
                    if unselected_anchors.contains(&(level, at)) {
                        self.touch_loc(wv, -1, level, at);
                    } else {
                        self.touch_loc_revision(wv, -1, level, at);
                    }
                    if entity_template_anchors.contains(&(level, at)) {
                        self.retire_loc_anims(
                            wv,
                            -1,
                            level,
                            at,
                            LocAnimationRetirement::ExactIds(&ids),
                        );
                        crate::named_animations::prune(self.world, self.data);
                        self.world.content.entity_scene_dirty.insert((wv, -1));
                        continue;
                    }
                    let viewers = self.viewers((at.0, at.1, level), wv, LOC_VIEW_RADIUS, None);
                    self.refresh_loc_zone(
                        wv,
                        -1,
                        level,
                        at,
                        &viewers,
                        LocAnimationRetirement::ExactIds(&ids),
                    );
                }
                NULL
            }
            "locs.emitChange" => {
                let (old, new) = (a.int(0)?, a.int(1)?);
                let t = tile(a.v(2)).ok_or_else(|| a.bad(2, "a tile"))?;
                let (level, o) = (a.int(3)?, a.v(4));
                let wv = num(&o["worldViewId"]).unwrap_or(-1);
                let old_tile = tile(&o["oldTile"]).unwrap_or(t);
                let new_tile = tile(&o["newTile"]).unwrap_or(t);
                // Resolve the source before revisions, animation retirement or zone output.
                // A refused ambiguous write must leave every observable layer unchanged.
                let (impact, entity_template) =
                    self.net_loc_change(wv, level, (old, old_tile), (new, new_tile), o)?;
                self.rebuild_temp_collision();
                let ids = impact.ids;
                for at in impact.anchors {
                    self.touch_loc(wv, -1, level, at);
                    if entity_template {
                        self.retire_loc_anims(
                            wv,
                            -1,
                            level,
                            at,
                            LocAnimationRetirement::ExactIds(&ids),
                        );
                        crate::named_animations::prune(self.world, self.data);
                        self.world.content.entity_scene_dirty.insert((wv, -1));
                        continue;
                    }
                    let viewers = self.viewers((at.0, at.1, level), wv, LOC_VIEW_RADIUS, None);
                    self.refresh_loc_zone(
                        wv,
                        -1,
                        level,
                        at,
                        &viewers,
                        LocAnimationRetirement::ExactIds(&ids),
                    );
                }
                NULL
            }
            "locs.sendChangeToPlayer" => {
                let id = self.live(a.player(0)?)?;
                let world_view = self.world.content.world_view(id);
                let (old, new) = (a.int(1)?, a.int(2)?);
                if old < 0 || new < 0 || i32::try_from(old).is_err() || i32::try_from(new).is_err()
                {
                    return Err("locs.sendChangeToPlayer: invalid location IDs".into());
                }
                let (x, y) = tile(a.v(3)).ok_or_else(|| a.bad(3, "a tile"))?;
                let level = a.int(4)?;
                if let Some(entity) = self
                    .world
                    .content
                    .world_entities
                    .values()
                    .find(|e| e.view == world_view)
                    && !crate::entities::valid_loc_tile(entity, level, (x, y))
                {
                    return Err("locs.sendChangeToPlayer: invalid entity geometry".into());
                }
                let layers = self.world.content.personal_locs.get(&id);
                let direct = (world_view, level, x, y, old);
                let mut root = old;
                if !layers.is_some_and(|m| m.contains_key(&direct)) {
                    let candidates: Vec<_> = layers
                        .into_iter()
                        .flatten()
                        .filter_map(|(key, message)| match message {
                            ServerMessage::LocChange { old_id, new_id, .. }
                                if old > 0
                                    && (key.0, key.1, key.2, key.3)
                                        == (world_view, level, x, y)
                                    && *new_id == old =>
                            {
                                Some(*old_id)
                            }
                            _ => None,
                        })
                        .collect();
                    match candidates.as_slice() {
                        [source] => root = *source,
                        [] => {}
                        _ => {
                            return Err(
                                "locs.sendChangeToPlayer: ambiguous personal location source"
                                    .into(),
                            );
                        }
                    }
                }
                let entity_template = root > 0
                    && self
                        .world
                        .content
                        .world_entities
                        .values()
                        .any(|e| e.view == world_view);
                let destination = (x, y);
                let (root, x, y) = if entity_template {
                    if new < 0 || i32::try_from(new).is_err() {
                        return Err("locs.sendChangeToPlayer: invalid entity replacement".into());
                    }
                    let mut reader = crate::locations::LocationReader {
                        world: self.world,
                        data: self.data,
                    };
                    let mut geometry =
                        reader.animation_source_in(id, world_view, (x, y, level), root);
                    if geometry.is_null() {
                        geometry =
                            reader.animation_source_in(u32::MAX, world_view, (x, y, level), root);
                    }
                    let cache_root = geometry["root"]
                        .as_array()
                        .and_then(|r| Some((num(r.first()?)?, num(r.get(1)?)?, num(r.get(2)?)?)))
                        .unwrap_or((root, x, y));
                    let private_bases: Vec<_> = self
                        .world
                        .content
                        .personal_locs
                        .get(&id)
                        .into_iter()
                        .flatten()
                        .filter_map(|(key, message)| match message {
                            ServerMessage::LocAddChange { loc_id, .. }
                                if (key.0, key.1, key.2, key.3) == (world_view, level, x, y)
                                    && i32::try_from(*loc_id)
                                        .is_ok_and(|id| self.data.loc_matches(id, root)) =>
                            {
                                Some(*loc_id)
                            }
                            _ => None,
                        })
                        .collect();
                    if private_bases.len() > 1 {
                        return Err("locs.sendChangeToPlayer: ambiguous private spawn".into());
                    }
                    if let [base] = private_bases.as_slice() {
                        (*base, x, y)
                    } else {
                        self.shared_loc_source((
                            world_view,
                            level,
                            cache_root.1,
                            cache_root.2,
                            cache_root.0,
                        ))?
                        .ok_or("locs.sendChangeToPlayer: missing entity template root")?;
                        cache_root
                    }
                } else {
                    (root, x, y)
                };
                let previous = self
                    .world
                    .content
                    .personal_locs
                    .get(&id)
                    .and_then(|records| records.get(&(world_view, level, x, y, root)));
                let previous_id = match previous {
                    Some(ServerMessage::LocChange { new_id, .. }) => Some(*new_id),
                    _ => None,
                };
                let mut affected = std::collections::BTreeSet::from([(x, y), destination]);
                if let Some(ServerMessage::LocChange {
                    new_tile: Some(to), ..
                }) = previous
                {
                    affected.insert((to.x, to.y));
                }
                let mut animation_ids = vec![root, old, new];
                animation_ids.extend(previous_id);
                let msg = ServerMessage::LocChange {
                    old_id: root,
                    new_id: new,
                    tile: wire::Tile { x, y },
                    level,
                    old_rotation: None,
                    new_rotation: None,
                    new_tile: Some(wire::Tile {
                        x: destination.0,
                        y: destination.1,
                    }),
                    new_shape: None,
                    source_key: None,
                };
                // Validate against the complete composed scene before touching
                // records, revisions, animations, collision or replay state.
                let remove_spawn = root == 0 && new == 0;
                if !remove_spawn
                    && !(crate::locations::LocationReader {
                        world: self.world,
                        data: self.data,
                    })
                    .accepts_private_change_in(
                        id,
                        world_view,
                        (x, y, level),
                        root,
                        &msg,
                    )
                {
                    return Err(
                        "locs.sendChangeToPlayer: missing, ambiguous or occupied source".into(),
                    );
                }
                let records = self.world.content.personal_locs.entry(id).or_default();
                if remove_spawn {
                    records.remove(&(world_view, level, x, y, root));
                } else {
                    records.insert((world_view, level, x, y, root), msg);
                }
                self.rebuild_temp_collision();
                for at in &affected {
                    self.touch_loc(world_view, i64::from(id), level, *at);
                }
                if entity_template {
                    for at in affected {
                        self.retire_loc_anims(
                            world_view,
                            i64::from(id),
                            level,
                            at,
                            LocAnimationRetirement::ExactIds(&animation_ids),
                        );
                    }
                    crate::named_animations::prune(self.world, self.data);
                    self.world
                        .content
                        .entity_scene_dirty
                        .insert((world_view, i64::from(id)));
                    return Ok(NULL);
                }
                self.refresh_loc_zone(
                    world_view,
                    i64::from(id),
                    level,
                    (x, y),
                    &[id],
                    LocAnimationRetirement::ExactIds(&animation_ids),
                );
                NULL
            }
            "locs.spawnForPlayer" => {
                let id = self.live(a.player(0)?)?;
                let world_view = self.world.content.world_view(id);
                let loc = a.int(1)?;
                let (x, y) = tile(a.v(2)).ok_or_else(|| a.bad(2, "a tile"))?;
                let (level, shape, rot) = (a.int(3)?, a.int(4)?, a.int(5)?);
                if let Some(entity) = self
                    .world
                    .content
                    .world_entities
                    .values()
                    .find(|e| e.view == world_view)
                    && (loc < 0
                        || i32::try_from(loc).is_err()
                        || !(0..=i64::from(kit_world::shape::MAX)).contains(&shape)
                        || !(0..=3).contains(&rot)
                        || !crate::entities::valid_loc_tile(entity, level, (x, y)))
                {
                    return Err("locs.spawnForPlayer: invalid entity geometry".into());
                }
                let tile = wire::Tile { x, y };
                let message = if loc > 0 {
                    ServerMessage::LocAddChange {
                        loc_id: loc,
                        tile,
                        level,
                        shape,
                        rotation: rot,
                    }
                } else {
                    ServerMessage::LocDel {
                        tile,
                        level,
                        shape,
                        rotation: rot,
                    }
                };
                let layers = self.world.content.personal_locs.entry(id).or_default();
                let key = (world_view, level, x, y, -2 - shape);
                // A new shape placement supersedes exact changes attached to
                // the previous private source, without discarding other shapes.
                let prior_source = match layers.get(&key) {
                    Some(ServerMessage::LocAddChange { loc_id, .. }) => Some(*loc_id),
                    _ => None,
                };
                if let Some(source) = prior_source {
                    layers.remove(&(world_view, level, x, y, source));
                }
                layers.insert(key, message);
                self.rebuild_temp_collision();
                self.touch_loc(world_view, i64::from(id), level, (x, y));
                self.refresh_loc_zone(
                    world_view,
                    i64::from(id),
                    level,
                    (x, y),
                    &[id],
                    LocAnimationRetirement::Shapes(&[shape]),
                );
                NULL
            }
            "locs.replaceTemporary" | "locs.removeTemporary" => {
                let (scope, old) = (a.v(0), a.int(1)?);
                let (new, at) = if method == "locs.replaceTemporary" {
                    (a.int(2)?, 3)
                } else {
                    (0, 2)
                };
                let t = tile(a.v(at)).ok_or_else(|| a.bad(at, "a tile"))?;
                let level = a.int(at + 1)?;
                let mut normalized = a.v(at + 2).clone();
                if !normalized["targetSource"].is_null() {
                    return Err("targetSource is internal; use targetSourceKey".into());
                }
                if !normalized["entityGeneration"].is_null() {
                    return Err("entityGeneration is internal".into());
                }
                if !normalized["privateSource"].is_null()
                    || !normalized["privateExtra"].is_null()
                    || !normalized["privateSharedRevision"].is_null()
                {
                    return Err("private source binding is internal".into());
                }
                if !normalized["targetPrivateIdentity"].is_null() {
                    if !normalized["targetSourceKey"].is_null()
                        || !normalized["sourceKey"].is_null()
                    {
                        return Err("temporary source selectors are mutually exclusive".into());
                    }
                    let view =
                        num(&scope["worldViewId"]).ok_or("private target requires world scope")?;
                    let player = num(&scope["ownerPlayerId"])
                        .and_then(|v| u32::try_from(v).ok())
                        .ok_or("private target requires owner scope")?;
                    self.live(player)?;
                    if self.world.content.world_view(player) != view {
                        return Err("private target requires the owner's scene".into());
                    }
                    let live = self.live_placement(player, (t.0, t.1, level), old, None);
                    if live.is_null() || live["identity"] != normalized["targetPrivateIdentity"] {
                        return Err("stale private target identity".into());
                    }
                    let source = crate::locations::LocationReader {
                        world: self.world,
                        data: self.data,
                    }
                    .animation_source_in(player, view, (t.0, t.1, level), old);
                    if !matches!(
                        source["provenance"][0].as_str(),
                        Some("personal-exact" | "personal-shape")
                    ) {
                        return Err("target is not an unnamed private declaration".into());
                    }
                    for (field, source_field) in [
                        ("oldShape", "shape"),
                        ("newShape", "shape"),
                        ("oldRotation", "rotation"),
                        ("newRotation", "rotation"),
                    ] {
                        if field.starts_with("old")
                            && !normalized[field].is_null()
                            && normalized[field] != source[source_field]
                        {
                            return Err("private target orientation mismatch".into());
                        }
                        if normalized[field].is_null() {
                            normalized[field] = source[source_field].clone();
                        }
                    }
                    let roots = crate::entities::extra_edit_roots(self.world, self.data);
                    normalized["privateExtra"] = json!(roots.iter().any(|(owner, key)| *owner
                        == i64::from(player)
                        && key.0 == view
                        && key.1 == level
                        && source["root"] == json!([key.4, key.2, key.3])));
                    normalized["privateSource"] = source["provenance"].clone();
                }
                let mut target_previous = None;
                let target_key = if !normalized["targetSourceKey"].is_null() {
                    if !normalized["sourceKey"].is_null() {
                        return Err("temporary source selectors are mutually exclusive".into());
                    }
                    let name = normalized["targetSourceKey"]
                        .as_str()
                        .ok_or("invalid target source key")?
                        .to_owned();
                    let wv =
                        num(&scope["worldViewId"]).ok_or("target source requires world scope")?;
                    let owner = if scope["ownerPlayerId"].is_null() {
                        -1
                    } else {
                        let owner = num(&scope["ownerPlayerId"]).ok_or("invalid target owner")?;
                        let id = u32::try_from(owner).map_err(|_| "invalid target owner")?;
                        self.live(id)?;
                        owner
                    };
                    if !kit_core::bounded_key(&name)
                        || wv < -1
                        || old <= 0
                        || new < 0
                        || i32::try_from(old).is_err()
                        || i32::try_from(new).is_err()
                        || i32::try_from(level)
                            .ok()
                            .and_then(|plane| crate::locations::scene_plane(self.world, wv, plane))
                            .is_none()
                        || i32::try_from(t.0).is_err()
                        || i32::try_from(t.1).is_err()
                    {
                        return Err("invalid source-selected temporary geometry".into());
                    }
                    let parent =
                        crate::zones::named_base_source(self.world, (wv, owner, level), &name)
                            .ok_or("missing or ambiguous temporary target source")?;
                    let (parent_id, parent_tile, shape, rotation) =
                        crate::zones::parent_geometry(&parent).ok_or("invalid temporary parent")?;
                    if parent_id != old
                        || parent_tile != t
                        || num(&parent[1]["expiresAtTick"])
                            .is_some_and(|deadline| deadline <= self.tick as i64)
                    {
                        return Err("stale temporary target source".into());
                    }
                    for (field, expected, limit) in [
                        ("oldShape", shape, kit_world::shape::MAX.into()),
                        ("oldRotation", rotation, 3),
                        ("newShape", shape, kit_world::shape::MAX.into()),
                        ("newRotation", rotation, 3),
                    ] {
                        let value = if normalized[field].is_null() {
                            expected
                        } else {
                            num(&normalized[field]).ok_or("invalid temporary orientation")?
                        };
                        if !(0..=limit).contains(&value)
                            || (field.starts_with("old") && value != expected)
                        {
                            return Err("temporary orientation does not match target".into());
                        }
                        normalized[field] = json!(value);
                    }
                    if !normalized["lifetimeTicks"].is_null() {
                        let lifetime = num(&normalized["lifetimeTicks"])
                            .ok_or("invalid temporary lifetime")?;
                        if lifetime <= 0
                            || lifetime > i64::from(i32::MAX)
                            || (self.tick as i64).checked_add(lifetime).is_none()
                        {
                            return Err("invalid temporary lifetime".into());
                        }
                    }
                    for (&key, c) in &self.world.content.temp_locs {
                        if (key.0, key.1, key.2) == (wv, owner, level)
                            && c["sourceKey"].as_str() == Some(&name)
                            && !c["targetSource"].is_null()
                            && target_previous.replace(key).is_some()
                        {
                            return Err("ambiguous existing target overlay".into());
                        }
                    }
                    normalized["sourceKey"] = json!(name);
                    normalized["targetSource"] = parent;
                    Some((wv, owner, level))
                } else {
                    None
                };
                // Every entity temporary layer belongs to its scene lifetime,
                // whether it declares a named extra or masks an unnamed shape.
                if target_key.is_none() {
                    let view = num(&scope["worldViewId"]).unwrap_or(-1);
                    if let Some(entity) = self
                        .world
                        .content
                        .world_entities
                        .values()
                        .find(|e| e.view == view)
                    {
                        let width = entity.template.first().map_or(13, Vec::len) as i64 * 8;
                        let height = entity
                            .template
                            .first()
                            .and_then(|p| p.first())
                            .map_or(13, Vec::len) as i64
                            * 8;
                        if old < 0
                            || new < 0
                            || i32::try_from(old).is_err()
                            || i32::try_from(new).is_err()
                            || !level
                                .checked_add(entity.base_plane)
                                .is_some_and(|plane| (0..4).contains(&plane))
                            || !entity
                                .anchor
                                .0
                                .checked_sub(width / 2)
                                .and_then(|base| t.0.checked_sub(base))
                                .is_some_and(kit_world::in_scene_interior)
                            || !entity
                                .anchor
                                .1
                                .checked_sub(height / 2)
                                .and_then(|base| t.1.checked_sub(base))
                                .is_some_and(kit_world::in_scene_interior)
                        {
                            return Err("invalid entity temporary geometry".into());
                        }
                        for (field, limit) in [
                            ("oldShape", kit_world::shape::MAX.into()),
                            ("newShape", kit_world::shape::MAX.into()),
                            ("oldRotation", 3),
                            ("newRotation", 3),
                        ] {
                            if !normalized[field].is_null()
                                && !num(&normalized[field])
                                    .is_some_and(|n| (0..=limit).contains(&n))
                            {
                                return Err("invalid entity temporary orientation".into());
                            }
                        }
                        if !normalized["lifetimeTicks"].is_null()
                            && !num(&normalized["lifetimeTicks"]).is_some_and(|n| {
                                n > 0
                                    && n <= i64::from(i32::MAX)
                                    && (self.tick as i64).checked_add(n).is_some()
                            })
                        {
                            return Err("invalid entity temporary lifetime".into());
                        }
                        if !scope["ownerPlayerId"].is_null() {
                            let id = num(&scope["ownerPlayerId"])
                                .and_then(|v| u32::try_from(v).ok())
                                .ok_or("invalid entity temporary owner")?;
                            self.live(id)?;
                        }
                        normalized["entityGeneration"] = json!(
                            self.world
                                .content
                                .entity_generations
                                .get(&view)
                                .copied()
                                .unwrap_or(0)
                                .to_string()
                        );
                    }
                }
                let o = &normalized;
                let token = self
                    .world
                    .content
                    .next_temp_loc_token
                    .checked_add(1)
                    .ok_or("temporary location ownership exhausted")?;
                let named_key = if let Some((wv, owner, plane)) = target_key {
                    let slot =
                        i64::try_from(token).map_err(|_| "temporary named identity exhausted")?;
                    if let Some(key) = target_previous {
                        self.clear_temp_loc(key);
                    }
                    Some((wv, owner, plane, t.0, t.1, -slot))
                } else if !o["sourceKey"].is_null() {
                    let name = o["sourceKey"]
                        .as_str()
                        .ok_or("invalid temporary source key")?;
                    let wv = num(&scope["worldViewId"]).unwrap_or(-1);
                    if !kit_core::bounded_key(name)
                        || old != 0
                        || new <= 0
                        || i32::try_from(new).is_err()
                        || i32::try_from(level)
                            .ok()
                            .and_then(|plane| crate::locations::scene_plane(self.world, wv, plane))
                            .is_none()
                        || i32::try_from(t.0).is_err()
                        || i32::try_from(t.1).is_err()
                    {
                        return Err(
                            "named temporary locations require a name, oldId 0 and positive newId"
                                .into(),
                        );
                    }
                    let owner = num(&scope["ownerPlayerId"]).unwrap_or(-1);
                    let plane = level;
                    if crate::entities::reserves_source(self.world, wv, plane, name) {
                        return Err("temporary source key belongs to an entity extra".into());
                    }
                    if self.world.content.loc_changes.iter().any(|(key, c)| {
                        key.0 == wv && key.1 == plane && c["sourceKey"].as_str() == Some(name)
                    }) {
                        return Err("temporary source key conflicts with a persistent spawn".into());
                    }
                    let mut previous = None;
                    for (&key, c) in &self.world.content.temp_locs {
                        if key.0 != wv
                            || key.2 != plane
                            || c["sourceKey"].as_str() != Some(name)
                            || !c["targetSource"].is_null()
                        {
                            continue;
                        }
                        if key.1 == owner {
                            previous = Some(key);
                        } else if key.1 == -1 || owner == -1 {
                            return Err(
                                "temporary source key conflicts with a visible scope".into()
                            );
                        }
                    }
                    let slot =
                        i64::try_from(token).map_err(|_| "temporary named identity exhausted")?;
                    // All validation precedes retirement. Zone output coalesces the move.
                    if let Some(key) = previous {
                        self.clear_temp_loc(key);
                    }
                    Some((wv, owner, plane, t.0, t.1, -slot))
                } else {
                    None
                };
                let mut change = self.replace_temp_loc(scope, old, new, t, level, o, named_key);
                self.world.content.next_temp_loc_token = token;
                change["token"] = json!(token.to_string());
                let key = named_key.unwrap_or_else(|| {
                    self.temp_key(
                        &change["scope"],
                        num(&change["oldId"]).unwrap(),
                        t,
                        num(&change["level"]).unwrap(),
                        num(&change["oldShape"]).unwrap(),
                    )
                });
                self.world.content.temp_locs.insert(key, change.clone());
                change
            }
            "locs.clearTemporary" => {
                let t = tile(a.v(2)).ok_or_else(|| a.bad(2, "a tile"))?;
                let mut key = self.temp_key(a.v(0), a.int(1)?, t, a.int(3)?, a.int_or(4, 10)?);
                if !a.v(6).is_null() {
                    // A named receipt selects its authored plane, including an
                    // entity's negative deck-relative levels.
                    key.2 = a.int(3)?;
                    let name = a.str(6)?;
                    let expected = if a.v(5).is_null() {
                        None
                    } else {
                        Some(a.str(5)?)
                    };
                    let mut matches = self.world.content.temp_locs.iter().filter(|(k, c)| {
                        (k.0, k.1, k.2) == (key.0, key.1, key.2)
                            && c["sourceKey"].as_str() == Some(name)
                            && expected.is_none_or(|token| c["token"].as_str() == Some(token))
                    });
                    let Some((&named, record)) = matches.next() else {
                        return Ok(json!(false));
                    };
                    if matches.next().is_some()
                        || (expected.is_none() && !record["targetSource"].is_null())
                    {
                        return Ok(json!(false));
                    }
                    key = named;
                }
                if !a.v(5).is_null() {
                    let token = a.str(5)?;
                    if self
                        .world
                        .content
                        .temp_locs
                        .get(&key)
                        .is_none_or(|record| record["token"].as_str() != Some(token))
                    {
                        return Ok(json!(false));
                    }
                }
                json!(self.clear_temp_loc(key))
            }
            "locs.isAdjacentToLoc" => {
                let id = self.live(a.player(0)?)?;
                let loc = a.int(1)?;
                let (x, y) = tile(a.v(2)).ok_or_else(|| a.bad(2, "a tile"))?;
                let (px, py, pl) = self.player_tile(id);
                let level = a.int_or(3, pl)?;
                let (Ok(tx), Ok(ty), Ok(plane)) =
                    (i32::try_from(x), i32::try_from(y), i32::try_from(level))
                else {
                    return Ok(json!(false));
                };
                if pl != level
                    && !(pl + 1 == level
                        && (self.world.collision.bridge_at(
                            tx,
                            ty,
                            self.world.content.world_view(id),
                        ) || self.world.collision.bridge_at(
                            px as i32,
                            py as i32,
                            self.world.content.world_view(id),
                        ))
                        && self
                            .data
                            .placement_in_view(self.world, id, loc, (tx, ty, plane))
                            .is_some())
                {
                    return Ok(json!(false));
                }
                let data = &mut *self.data;
                let (available, cx, cy) = crate::entities::with_view(self.world, id, |world| {
                    let (x, y, w, h) = if loc > 0 {
                        let shape = data.loc_shape(loc as u32);
                        let size = (
                            i64::from(shape.size_x.max(1)),
                            i64::from(shape.size_y.max(1)),
                        );
                        match data.placement_in_view(world, id, loc, (tx, ty, plane)) {
                            Some(p) if p.rotation & 1 == 1 => (x, y, size.1, size.0),
                            Some(_) => (x, y, size.0, size.1),
                            None => loc_collision_rect(&world.collision, (x, y, level), size)
                                .unwrap_or((x, y, size.0, size.1)),
                        }
                    } else {
                        (x, y, 1, 1)
                    };
                    let (cx, cy) = (px.clamp(x, x + w - 1), py.clamp(y, y + h - 1));
                    let available =
                        adjacency_tiles_available(&world.collision, (px, py), (cx, cy), pl as i32);
                    (available, cx, cy)
                });
                json!(available && (px - cx).abs() <= 1 && (py - cy).abs() <= 1)
            }
            "locs.isAdjacentToNpc" | "locs.isWithinNpcRange" => {
                let range = if method == "locs.isWithinNpcRange" {
                    let Some(range) = a
                        .v(2)
                        .as_f64()
                        .filter(|r| r.fract() == 0.0 && (1.0..=32.0).contains(r))
                    else {
                        return Ok(json!(false));
                    };
                    range as i32
                } else {
                    1
                };
                let id = self.live(a.player(0)?)?;
                let npc = self.live_npc(a.npc(1)?)?;
                let Some((nx, ny, nl)) = self.npc_tile(npc) else {
                    return Ok(json!(false));
                };
                let scope = self
                    .world
                    .content
                    .interaction_scope(id, Some(EntityRef::Npc(npc)));
                let (px, py, pl) = self.player_tile(id);
                if pl != i64::from(nl)
                    || !self.world.content.interaction_scope_valid(id, Some(scope))
                {
                    return Ok(json!(false));
                }
                let size = i64::from(self.world.npcs[&npc].spawn.size.max(1));
                let (nx, ny) = (i64::from(nx), i64::from(ny));
                let (cx, cy) = (px.clamp(nx, nx + size - 1), py.clamp(ny, ny + size - 1));
                let reached = crate::entities::with_view(self.world, id, |w| {
                    if range > 1 {
                        kit_world::RouteStrategy::RectLineOfSight {
                            x: nx as i32,
                            y: ny as i32,
                            width: size as i32,
                            height: size as i32,
                            range,
                        }
                        .has_arrived(
                            px as i32,
                            py as i32,
                            1,
                            &w.collision,
                            nl,
                        )
                    } else {
                        adjacency_tiles_available(&w.collision, (px, py), (cx, cy), nl)
                            && (px - cx).abs().max((py - cy).abs()) == 1
                    }
                });
                json!(reached)
            }
            "locs.resolveTransformId" => {
                let id = self.live(a.player(0)?)?;
                let def = match a.v(1) {
                    Json::Null => return Ok(NULL),
                    v if v.is_number() => self.data.loc(num(v).unwrap()),
                    v => v.clone(),
                };
                let transforms = def["transforms"].as_array().cloned().unwrap_or_default();
                if transforms.is_empty() {
                    return Ok(def["id"].clone());
                }
                let r = &self.world.players[&id].record.vars;
                let value = match (num(&def["transformVarbit"]), num(&def["transformVarp"])) {
                    (Some(vb), _) if vb >= 0 => r.varbit(&self.world.rules.items, vb as u32),
                    (_, Some(vp)) if vp >= 0 => r.varp(vp as u32),
                    _ => -1,
                };
                let i = if value >= 0 && (value as usize) < transforms.len() - 1 {
                    value as usize
                } else {
                    transforms.len() - 1
                };
                let t = num(&transforms[i]).unwrap_or(-1);
                if t >= 0 { json!(t) } else { NULL }
            }

            // ------------------------------------------------------------ combat
            "combat.isPlayerInCombat" => {
                let id = self.live(a.player(0)?)?;
                let p = &self.world.players[&id];
                let fighting = self
                    .world
                    .combat
                    .players
                    .get(&id)
                    .is_some_and(|f| f.target.is_some());
                let me = Some(EntityRef::Player(id));
                let targeted = self.world.combat.npcs.values().any(|f| f.target == me);
                json!(p.combat_timer > 0 || fighting || targeted)
            }
            "combat.queueInstantSpecial" => {
                let id = self.live(a.player(0)?)?;
                crate::special::queue_instant(self.world, id, tick)
            }
            "combat.isPlayerStunned" => {
                let id = self.live(a.player(0)?)?;
                json!(tick < self.cp(id).stun_until)
            }
            "combat.stunPlayer" => {
                let id = self.live(a.player(0)?)?;
                let until = tick + a.int(1)?.max(0) as u64;
                self.cp(id).stun_until = until;
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    f.stun_until = until as i64;
                }
                self.p(id)?.actor.clear_path();
                NULL
            }
            "combat.setAttackDelay" => {
                let id = self.live(a.player(0)?)?;
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    f.attack_delay = a.int(1)?;
                }
                NULL
            }
            "combat.applySelfDamage" => {
                let id = self.live(a.player(0)?)?;
                let style = i64::from(self.world.rules.combat.hitsplats.damage);
                damage_player(self.world, id, a.int(1)?, style, None, tick);
                NULL
            }
            "combat.applyPlayerHitsplat" | "combat.applyNpcDamageToPlayer" => {
                let (id, style, damage, source, state_index) =
                    if method == "combat.applyNpcDamageToPlayer" {
                        let npc = self.live_npc(a.npc(0)?)?;
                        (
                            self.live(a.player(1)?)?,
                            a.int(2)?,
                            a.int(3)?,
                            Some(EntityRef::Npc(npc)),
                            5,
                        )
                    } else {
                        (self.live(a.player(0)?)?, a.int(1)?, a.int(2)?, None, 4)
                    };
                let edits: Vec<LocationStateEdit> = if a.v(state_index).is_null() {
                    Vec::new()
                } else {
                    serde_json::from_value(a.v(state_index).clone())
                        .map_err(|error| format!("{method}: invalid state edits: {error}"))?
                };
                let mut keys = std::collections::BTreeSet::new();
                for edit in &edits {
                    if !keys.insert(&edit.key) {
                        return Err(format!("{method}: duplicate state key"));
                    }
                    if self
                        .world
                        .content
                        .players
                        .get(&id)
                        .and_then(|p| p.state.get(&edit.key))
                        != edit.expected.value()
                    {
                        return Err(format!("{method}: stale state precondition"));
                    }
                }
                // Validation is complete before state, HP, hitsplat or death changes.
                for edit in edits {
                    if let Some(next) = edit.next {
                        match next {
                            LocationStateValue::Missing => {
                                self.cp(id).state.remove(&edit.key);
                            }
                            LocationStateValue::Value { value } => {
                                self.cp(id).state.insert(edit.key, value);
                            }
                        }
                    }
                }
                damage_player(self.world, id, damage, style, source, tick)
            }
            "combat.applyStatuses" => {
                let id = self.live(a.player(0)?)?;
                let session = self.player_call(
                    "player.sessionIdentity",
                    "sessionIdentity",
                    id,
                    Args {
                        m: "sessionIdentity",
                        a: &[],
                    },
                )?;
                let inventory = self.player_call(
                    "player.inventory.entries",
                    "inventory.entries",
                    id,
                    Args {
                        m: "inventory.entries",
                        a: &[],
                    },
                )?;
                let (next, errors) = select_prayers(self.world, id, strings(a.v(1)));
                let p = self.cp(id);
                let activated: Vec<String> = next
                    .iter()
                    .filter(|n| !p.prayers.contains(n))
                    .cloned()
                    .collect();
                let deactivated: Vec<String> = p
                    .prayers
                    .iter()
                    .filter(|o| !next.contains(o))
                    .cloned()
                    .collect();
                let changed = !activated.is_empty() || !deactivated.is_empty();
                if !p.set_active_statuses(next.clone(), tick) {
                    return Err("status activation identity exhausted".into());
                }
                if !activated.is_empty() {
                    p.prayer_activated = tick;
                }
                // Each prayer turned on sounds; else one turned off does.
                let prayers = &self.world.rules.prayers;
                let sounds: Vec<i64> = if activated.is_empty() {
                    (deactivated.first())
                        .and_then(|n| prayers.get(n)?.off_sound)
                        .into_iter()
                        .collect()
                } else {
                    (activated.iter())
                        .filter_map(|n| prayers.get(n)?.sound)
                        .collect()
                };
                for sound in sounds {
                    play_sound(self.world, id, sound);
                }
                // The client's prayer script lit the button already; send the resolved set.
                if changed || !errors.is_empty() {
                    self.combat_state(id);
                }
                if changed {
                    self.emit(
                        "combat:statusesChanged",
                        json!({
                            "player": crate::dispatch::player_ref(id), "sessionIdentity": session,
                            "active": next, "activated": activated, "deactivated": deactivated,
                            "inventory": inventory,
                        }),
                    );
                }
                let errors: Vec<Json> = (errors.into_iter())
                    .map(|(prayer, message)| json!({ "status": prayer, "message": message }))
                    .collect();
                json!({
                    "changed": changed, "errors": errors, "active": next,
                    "activated": activated, "deactivated": deactivated,
                })
            }
            "combat.clearPlayerFaceTarget" => {
                let id = self.live(a.player(0)?)?;
                self.p(id)?.clear_interaction_target();
                NULL
            }
            "combat.queueCombatState" => {
                let id = self.live(a.player(0)?)?;
                self.combat_state(id);
                NULL
            }
            "combat.resolvePlayerAttackType" => {
                let id = self.live(a.player(0)?)?;
                if self.cp(id).autocast.is_some() {
                    json!("magic")
                } else {
                    let kind = &self.world.players[&id].combat_rules.traits.kind;
                    json!(match kind.as_str() {
                        "ranged" | "magic" => kind.as_str(),
                        _ => "melee",
                    })
                }
            }
            "combat.hasRecentPvpCombat" => {
                let id = self.live(a.player(0)?)?;
                json!(
                    self.world.players[&id]
                        .pvp
                        .recent_pvp(tick, self.world.rules.constants.pvp.recent_pvp_ticks)
                )
            }

            "inventory.invokeOption" => {
                let id = self.live(a.player(0)?)?;
                let selected = a.v(1);
                let Some(slot) = selected["slot"]
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                else {
                    return Ok(json!(false));
                };
                let requested = a.str(2)?.trim();
                let Some(actor) = self
                    .world
                    .players
                    .get(&id)
                    .filter(|p| p.connected() && !p.locked)
                else {
                    return Ok(json!(false));
                };
                let Some(entry) = actor.record.inventory.slots.get(slot).filter(|entry| {
                    entry.item > 0 && entry.qty > 0 && slot_json(slot, entry) == *selected
                }) else {
                    return Ok(json!(false));
                };
                let item = i64::from(entry.item);
                let option = self.data.obj(item)["iops"].as_array().and_then(|ops| {
                    ops.iter()
                        .filter_map(Json::as_str)
                        .find(|op| !op.is_empty() && op.trim().eq_ignore_ascii_case(requested))
                        .map(str::to_owned)
                });
                let Some(option) = option else {
                    return Ok(json!(false));
                };
                let input = json!({"kind":"option","source":selected,"option":option});
                let c = &mut self.world.content;
                let scope = c.interaction_scope(id, None);
                let job = c.job(crate::host::Job::InventoryOption {
                    player: id,
                    scope,
                    input,
                });
                c.scheduler.schedule_at(
                    self.tick as i64,
                    job,
                    None,
                    Some(kit_tasks::Owner::Player(id)),
                );
                json!(true)
            }

            // ------------------------------------------------------------ actions
            "actions.request" => {
                if a.v(1).get("payment").is_some() && !a.v(2).is_null() && a.v(2).as_i64().is_none()
                {
                    return Ok(json!({"ok":false,"reason":"invalid_timing"}));
                }
                let id = self.live(a.player(0)?)?;
                let at = a.int_or(2, tick as i64)?;
                self.request_action(id, a.v(1), at)
            }
            "actions.schedule" => {
                if a.v(1).get("payment").is_some() && !a.v(2).is_null() && a.v(2).as_i64().is_none()
                {
                    return Ok(json!({"ok":false,"reason":"invalid_timing"}));
                }
                let id = self.live(a.int(0)? as u32)?;
                let at = a.int_or(2, tick as i64)?;
                self.request_action(id, a.v(1), at)
            }

            "actions.cancelSequence" => {
                let id = self.live(a.player(0)?)?;
                let kind = a.str(1)?;
                let token = a.int(2)?;
                let player = self.cp(id);
                if token <= 0
                    || player.lock_owner != Some(token)
                    || player.lock_owner_name.as_deref() != Some(kind)
                {
                    json!(0)
                } else {
                    let mut lock = self.lock(id);
                    let removed =
                        self.world
                            .content
                            .actions
                            .cancel_actions(id, &mut lock, |action| {
                                action.kind == kind && action.data["token"].as_i64() == Some(token)
                            });
                    self.cp(id).reconcile_lock(lock);
                    json!(removed)
                }
            }
            "actions.pending" | "actions.cancel" => {
                let id = self.live(a.player(0)?)?;
                let raw = a.str(1)?;
                let action_id = raw
                    .parse::<u64>()
                    .ok()
                    .filter(|n| *n > 0 && n.to_string() == raw)
                    .ok_or_else(|| a.bad(1, "an action receipt ID"))?;
                if method == "actions.pending" {
                    json!(
                        self.world
                            .content
                            .actions
                            .player(id)
                            .is_some_and(|p| p.queue.iter().any(|action| action.id == action_id))
                    )
                } else {
                    let mut lock = self.lock(id);
                    let removed =
                        self.world
                            .content
                            .actions
                            .cancel_actions(id, &mut lock, |action| action.id == action_id);
                    self.cp(id).reconcile_lock(lock);
                    json!(removed > 0)
                }
            }

            // ------------------------------------------------------------ magic costs
            "magic.checkCost" | "magic.maxCasts" => {
                // `RuneValidator` over the supplies content passes, with the staves and
                // combination runes of the equipment it passes.
                let stacks = |v: &Json| -> Vec<(i32, i64)> {
                    (v.as_array().into_iter().flatten())
                        .filter_map(|s| Some((num(&s["itemId"])? as i32, num(&s["quantity"])?)))
                        .collect()
                };
                let costs: Vec<(i32, i64)> = (a.v(0).as_array().into_iter().flatten())
                    .filter_map(|c| Some((num(&c["runeId"])? as i32, num(&c["quantity"])?.max(0))))
                    .collect();
                let worn: Vec<i32> = (a.v(2).as_array().into_iter().flatten())
                    .filter_map(|i| num(i).map(|i| i as i32))
                    .collect();
                let rules = &self.world.rules.runes;
                let src = crate::magic::Sources {
                    supplies: stacks(a.v(1)),
                    negated: crate::magic::negated(rules, &worn),
                };
                if method == "magic.maxCasts" {
                    let limit = a.int_or(3, i64::MAX)?.max(0);
                    json!(crate::magic::max_casts(rules, &src, &costs, limit))
                } else {
                    let given = a.v(3);
                    let request = crate::magic::cost_request(
                        num(&given["spellId"])
                            .and_then(|id| i32::try_from(id).ok())
                            .unwrap_or(0),
                        &costs,
                        &src,
                    );
                    let costs = if let Some(selected) = given.get("selectedCosts") {
                        let Ok(costs) = crate::magic::selected_costs(selected, &costs) else {
                            return Ok(json!({ "canCast": false, "missingRunes": [] }));
                        };
                        costs
                    } else {
                        costs
                    };
                    let mut outcome = match crate::magic::allocate(rules, &src, &costs) {
                        Ok(bill) => {
                            let consumed: Vec<Json> = (bill.iter())
                                .map(|&(r, q)| json!({ "runeId": r, "quantity": q }))
                                .collect();
                            json!({ "canCast": true, "runesConsumed": consumed })
                        }
                        Err(missing) => {
                            let missing: Vec<Json> = (missing.iter())
                                .map(|&(r, n, h)| json!({ "runeId": r, "need": n, "have": h }))
                                .collect();
                            json!({ "canCast": false, "missingRunes": missing })
                        }
                    };
                    if given["costSelection"] == true {
                        outcome["costRequest"] = request;
                    }
                    outcome
                }
            }
            "magic.unmetUnlockRequirement" => {
                let id = self.live(a.player(0)?)?;
                crate::magic::unmet_unlock(self.world, id, a.v(1)).unwrap_or(NULL)
            }
            "magic.spellbookRequirementFailure" => {
                let id = self.live(a.player(0)?)?;
                let Some(name) = a.v(1)["spellbook"].as_str() else {
                    return Ok(NULL);
                };
                let want = self.world.rules.ids.spellbook(name);
                let book = self.call_service("player.combat.spellbook", &[json!(id)])?;
                if num(&book) == Some(want) {
                    NULL
                } else {
                    json!("That spell is not in your current spellbook.")
                }
            }
            "magic.beginLocSpell" => {
                // The quantity picked for a waiting loc conversion batch; 0 drops it.
                let id = self.live(a.player(0)?)?;
                let quantity = a.int(1)?;
                let tick = self.tick;
                let c = self.cp(id);
                let ready = c.loc_spell_ready.max(tick);
                match c.loc_spell.as_mut().filter(|b| b.next == u64::MAX) {
                    Some(b) if quantity > 0 => {
                        b.left = b.left.min(quantity);
                        b.next = ready;
                        json!(true)
                    }
                    Some(_) => {
                        c.loc_spell = None;
                        json!(false)
                    }
                    None => json!(false),
                }
            }
            "magic.applyAutocast" | "magic.clearAutocast" => {
                let id = self.live(a.player(0)?)?;
                let auto = if method == "magic.applyAutocast" {
                    Some((a.int(1)?, a.bool(2)))
                } else {
                    None
                };
                self.cp(id).autocast = auto;
                self.cp(id).autocast_memory = None;
                if let Some(f) = self.world.combat.players.get_mut(&id) {
                    f.autocast = auto.map(|(s, d)| (s as i32, d));
                }
                self.combat_state(id);
                NULL
            }

            // ------------------------------------------------------------ npcs
            "npcs.spawn" => {
                let r = a.v(0);
                // A follower follows its owner and is the owner's companion.
                let owner = num(&r["ownerPlayerId"]).map(|o| o as u32);
                let follower = (owner.filter(|o| self.world.players.contains_key(o)))
                    .filter(|_| r["follower"].is_object())
                    .map(|o| (o, num(&r["follower"]["itemId"]).unwrap_or(-1)));
                let extra = ContentNpc {
                    companion: follower,
                    ..ContentNpc::default()
                };
                let Some(npc) = self.spawn_npc(r, extra) else {
                    return Ok(NULL);
                };
                if let Some((o, _)) = follower {
                    self.cp(o).companion = Some(npc);
                }
                npc_ref(npc)
            }
            "npcs.claimSource" => {
                let id = self.live_npc(a.npc(0)?)?;
                let key = a.str(1)?;
                if !kit_core::bounded_key(key) {
                    return Err("Invalid NPC source key".into());
                }
                let c = self
                    .world
                    .content
                    .npcs
                    .get(&id)
                    .cloned()
                    .unwrap_or_default();
                if c.source_key.as_deref().is_some_and(|old| old != key)
                    || self.world.content.npcs.iter().any(|(&other, record)| {
                        other != id
                            && self.world.npcs.contains_key(&other)
                            && record.source_key.as_deref() == Some(key)
                            && record.world_view == c.world_view
                            && record.owner == c.owner
                    })
                {
                    return Ok(json!(false));
                }
                self.world.content.npcs.entry(id).or_default().source_key = Some(key.to_owned());
                json!(true)
            }
            "npcs.setRoaming" => {
                let id = self.live_npc(a.npc(0)?)?;
                let radius = a.int(1)?;
                let meta = &self.world.npcs[&id].spawn;
                if !(0..=i64::from((i32::MAX - 1) / 2)).contains(&radius)
                    || [meta.x, meta.y].iter().any(|&n| {
                        i64::from(n) - radius < i64::from(i32::MIN)
                            || i64::from(n) + radius > i64::from(i32::MAX)
                    })
                {
                    return Ok(json!(false));
                }
                let Some(actor) = self.world.npc_world.npcs.get_mut(&id) else {
                    return Ok(json!(false));
                };
                if actor.wander_radius != radius as i32 {
                    actor.wander_radius = radius as i32;
                    actor.stationary = radius == 0;
                    actor.actor.clear_path();
                    self.world.npcs.get_mut(&id).unwrap().spawn.wander_radius = radius as i32;
                }
                json!(true)
            }
            "npcs.setMovementPolicy" => {
                let id = self.live_npc(a.npc(0)?)?;
                let policy: kit_world::CollisionReadPolicy = serde_json::from_value(a.v(1).clone())
                    .map_err(|_| "Invalid NPC movement policy")?;
                let n = &self.world.npcs[&id].spawn;
                let Some(actor) = self.world.npc_world.npcs.get(&id) else {
                    return Ok(json!(false));
                };
                if !policy.valid()
                    || !policy.contains(actor.actor.tile_x, actor.actor.tile_y, n.size)
                    || !policy.contains(n.x, n.y, n.size)
                {
                    return Ok(json!(false));
                }
                let c = self.world.content.npcs.entry(id).or_default();
                if c.movement_policy != policy {
                    c.movement_policy = policy;
                    self.world
                        .npc_world
                        .npcs
                        .get_mut(&id)
                        .unwrap()
                        .actor
                        .clear_path();
                }
                json!(true)
            }
            "npcs.watchDeath" => {
                let player = self.live(a.player(0)?)?;
                let npc = self.live_npc(a.npc(1)?)?;
                let stream = a.str(2)?;
                let mut ledger = std::mem::take(&mut self.world.npc_deaths.watches);
                let result = ledger.watch(self.world, player, npc, stream);
                self.world.npc_deaths.watches = ledger;
                json!(result?)
            }
            "npcs.deathReceipt" => {
                let player = self.live(a.player(0)?)?;
                let stream = a.str(1)?;
                crate::death_receipts::valid_stream(stream)?;
                let account = &self.world.players[&player].account;
                self.world
                    .npc_deaths
                    .watches
                    .receipt(account, stream)
                    .map_or(NULL, |r| json!(r))
            }
            "npcs.commitDeathReceipt" => {
                let player = self.live(a.player(0)?)?;
                let stream = a.str(1)?;
                let token = a.str(2)?;
                crate::death_receipts::valid_stream(stream)?;
                let edits: Vec<LocationStateEdit> = if a.v(3).is_null() {
                    Vec::new()
                } else {
                    serde_json::from_value(a.v(3).clone())
                        .map_err(|e| format!("death receipt: invalid state edits: {e}"))?
                };
                let mut keys = std::collections::BTreeSet::new();
                for edit in &edits {
                    if !keys.insert(&edit.key) {
                        return Err("death receipt: duplicate state key".into());
                    }
                }
                let account = self.world.players[&player].account.clone();
                if self
                    .world
                    .npc_deaths
                    .watches
                    .receipt(&account, stream)
                    .is_none_or(|r| r.token != token)
                    || edits.iter().any(|e| {
                        self.world
                            .content
                            .players
                            .get(&player)
                            .and_then(|p| p.state.get(&e.key))
                            != e.expected.value()
                    })
                {
                    return Ok(json!(false));
                }
                for edit in edits {
                    if let Some(next) = edit.next {
                        match next {
                            LocationStateValue::Missing => {
                                self.cp(player).state.remove(&edit.key);
                            }
                            LocationStateValue::Value { value } => {
                                self.cp(player).state.insert(edit.key, value);
                            }
                        }
                    }
                }
                json!(
                    self.world
                        .npc_deaths
                        .watches
                        .acknowledge(&account, stream, token)
                )
            }
            "npcs.remove" => json!(self.remove_npc(a.int(0)? as u32)),
            "npcs.replace" => {
                let old = self.live_npc(a.npc(0)?)?;
                let (x, y, level) = self.npc_tile(old).ok_or("npc is not in the world")?;
                let new_type = a.int(1)?;
                if !(0..=i64::from(i32::MAX)).contains(&new_type) {
                    return Err("Invalid replacement NPC type".into());
                }
                let home = self.world.npcs[&old].spawn.clone();
                let direction = self.world.npc_world.npcs[&old].actor.rot;
                let scripted_idle = self.world.npc_world.npcs[&old].scripted_idle;
                let memberships: Vec<_> = self
                    .world
                    .content
                    .players
                    .iter()
                    .filter_map(|(&id, p)| p.instance_npcs.contains(&old).then_some(id))
                    .collect();
                let mut c = self
                    .world
                    .content
                    .npcs
                    .get(&old)
                    .cloned()
                    .unwrap_or_default();
                let source_key = c.source_key.take();
                let companion = c.companion;
                if let Some((owner, _)) = companion
                    && self
                        .world
                        .content
                        .players
                        .get(&owner)
                        .is_none_or(|p| p.companion != Some(old))
                {
                    return Err("NPC companion linkage changed".into());
                }
                if let Some(item) = a.opt_int(3)? {
                    if !(1..=i64::from(i32::MAX)).contains(&item) {
                        return Err("Invalid companion item identity".into());
                    }
                    let Some((owner, _)) = companion else {
                        return Err("NPC is not a companion".into());
                    };
                    c.companion = Some((owner, item));
                }
                c.generation = 0;
                c.attributes.clear();
                let mut r = json!({ "id": new_type, "x": x, "y": y, "level": level,
                        "spawnOrigin": {"x":home.x,"y":home.y,"level":home.level},
                        "wanderRadius":home.wander_radius, "direction":direction,
                        "idleMovement": if scripted_idle { "scripted" } else { "autonomous" } });
                if let Some(t) = a.opt_int(2)? {
                    r["lifetimeTicks"] = json!(t);
                }
                if !c.transient {
                    r["respawn"] = json!(true);
                }
                // Allocation and construction happen while the old actor still
                // owns its slot. Refusal cannot delete or retire the original.
                let Some(new) = self.spawn_npc(&r, c) else {
                    return Ok(NULL);
                };
                self.remove_npc(old);
                self.world.content.npcs.get_mut(&new).unwrap().source_key = source_key;
                for player in memberships {
                    self.world.content.player(player).instance_npcs.insert(new);
                }
                if let Some((owner, _)) = companion {
                    self.world.content.player(owner).companion = Some(new);
                }
                npc_ref(new)
            }

            "npcs.despawnForRespawn" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let delay = a.int(1)?.max(1) as u64;
                json!(crate::npcs::despawn_for_respawn(
                    self.world, npc, delay, tick
                ))
            }
            "npcs.moveTo" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let (x, y) = tile(a.v(1)).ok_or_else(|| a.bad(1, "a tile"))?;
                let Some((nx, ny, level)) = self.npc_tile(npc) else {
                    return Ok(json!(false));
                };
                let req = PathRequest {
                    from_x: nx,
                    from_y: ny,
                    plane: level,
                    to_x: x as i32,
                    to_y: y as i32,
                    size: self.world.npcs[&npc].spawn.size,
                };
                let scope = crate::entities::npc_collision_scope(self.world, npc);
                let w = &mut *self.world;
                let previous = w.collision.scope();
                w.collision.set_scope(scope);
                let path =
                    w.paths
                        .find_path_steps(&w.collision, &req, kit_world::DEFAULT_MAX_STEPS, None);
                let arrived = kit_world::RouteStrategy::Exact {
                    x: x as i32,
                    y: y as i32,
                }
                .has_arrived(nx, ny, req.size, &w.collision, level);
                w.collision.set_scope(previous);
                match path {
                    Ok(s) if !s.steps.is_empty() => {
                        if let Some(n) = w.npc_world.npcs.get_mut(&npc) {
                            n.actor.set_path(&s.steps, a.bool(2));
                        }
                        json!(true)
                    }
                    Ok(_) => json!(arrived),
                    Err(_) => json!(false),
                }
            }
            "npcs.stop" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let hold = a.int_or(1, 0)?.max(0) as u32;
                if let Some(n) = self.world.npc_world.npcs.get_mut(&npc) {
                    n.actor.clear_path();
                    if hold > 0 {
                        n.actor.hold_movement_until(tick as u32 + hold);
                    }
                }
                NULL
            }
            "npcs.relocate" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let current_level = self
                    .world
                    .npc_world
                    .npcs
                    .get(&npc)
                    .filter(|n| !n.dead)
                    .map(|n| n.actor.level)
                    .ok_or("NPC is not active")?;
                let t = a.v(1);
                let x = t["x"]
                    .as_i64()
                    .and_then(|v| i32::try_from(v).ok())
                    .ok_or_else(|| a.bad(1, "an integer i32 x coordinate"))?;
                let y = t["y"]
                    .as_i64()
                    .and_then(|v| i32::try_from(v).ok())
                    .ok_or_else(|| a.bad(1, "an integer i32 y coordinate"))?;
                let level = match t.get("level") {
                    None | Some(Json::Null) => current_level,
                    Some(v) => v
                        .as_i64()
                        .and_then(|v| i32::try_from(v).ok())
                        .ok_or_else(|| a.bad(1, "an integer plane"))?,
                };
                if self
                    .world
                    .content
                    .npcs
                    .get(&npc)
                    .is_some_and(|n| n.generation >= kit_core::MAX_SAFE_INTEGER)
                {
                    return Err("NPC interaction generation exhausted".into());
                }
                self.npc_teleport(npc, x, y, level);
                self.world
                    .npc_world
                    .npcs
                    .get_mut(&npc)
                    .unwrap()
                    .reanchor(x, y, level);
                let meta = &mut self.world.npcs.get_mut(&npc).unwrap().spawn;
                (meta.x, meta.y, meta.level) = (x, y, level);
                NULL
            }
            "npcs.teleport" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let t = a.v(1);
                let (x, y) = tile(t).ok_or_else(|| a.bad(1, "a tile"))?;
                let level =
                    num(&t["level"]).unwrap_or(i64::from(self.world.npcs[&npc].spawn.level));
                self.npc_teleport(npc, x as i32, y as i32, level as i32);
                NULL
            }
            "npcs.faceTile" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let (x, y) = tile(a.v(1)).ok_or_else(|| a.bad(1, "a tile"))?;
                if let Some(n) = self.world.npc_world.npcs.get_mut(&npc) {
                    let rot = face_angle((n.actor.sub_x(), n.actor.sub_y()), (x as i32, y as i32));
                    n.actor.face_rot(rot);
                    self.world.content.actors.npc_faces.insert(npc, (x, y));
                }
                NULL
            }
            "npcs.facePlayer" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let id = self.live(a.player(1)?)?;
                self.world.npcs.get_mut(&npc).unwrap().interaction =
                    PLAYER_INDEX_OFFSET + i64::from(id);
                NULL
            }
            "npcs.hasLineOfSightToPlayer" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let id = self.live(a.player(1)?)?;
                let scope = crate::entities::npc_collision_scope(self.world, npc);
                let visible = scope.world_view.unwrap_or(-1) == self.world.content.world_view(id)
                    && scope.owner.is_none_or(|owner| owner == id);
                let (px, py, pl) = self.player_tile(id);
                let previous = self.world.collision.scope();
                self.world.collision.set_scope(scope);
                let clear = visible
                    && self.npc_tile(npc).is_some_and(|(x, y, l)| {
                        i64::from(l) == pl
                            && projectile_clear(
                                &self.world.collision,
                                (x, y),
                                (px as i32, py as i32),
                                l,
                            )
                    });
                self.world.collision.set_scope(previous);
                json!(clear)
            }
            "npcs.engageCombat" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let id = self.live(a.player(1)?)?;
                self.npc_engage(npc, id);
                NULL
            }
            "npcs.forcedChat" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let text = a.str(1)?.to_string();
                self.world.content.actors.npc_say.insert(npc, text);
                NULL
            }
            "npcs.seq" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let seq = a.int(1)?;
                self.world.content.actors.npc_seqs.push((npc, seq));
                NULL
            }
            "npcs.spotAnim" => {
                let npc = self.live_npc(a.npc(0)?)?;
                self.npc_spot(npc, a, 1)?;
                NULL
            }
            "npcs.isVisibleTo" => {
                let npc = self.live_npc(a.npc(0)?)?;
                let id = self.live(a.player(1)?)?;
                json!(self.world.npc_visible_to(id, npc))
            }

            // ------------------------------------------------------------ ground items
            "groundItems.grant" | "groundItems.getGrant" | "rewards.grant" | "rewards.getGrant" => {
                let id = self.live(a.player(0)?)?;
                let item_reward = method.starts_with("rewards.");
                let receipt_key = if item_reward {
                    "rewards.itemGrants"
                } else {
                    "ground.rewardGrants"
                };
                let reading = method.ends_with(".getGrant");
                let key = a.v(1).as_str().ok_or("Ground grant key must be a string")?;
                if !kit_core::bounded_key(key) {
                    return Err("Invalid ground grant key".into());
                }
                // One retained receipt per authored stream. Advancing is contiguous,
                // so every older sequence is known delivered without storing its payload.
                let sequence_index = if !reading { 3 } else { 2 };
                let sequence = match a.v(sequence_index) {
                    Json::Null => 1,
                    value => value
                        .as_i64()
                        .filter(|n| (1..=kit_core::MAX_SAFE_INTEGER).contains(n))
                        .ok_or("Invalid ground reward sequence")?,
                };
                let previous = match self.cp(id).props.get(receipt_key) {
                    Some(value) => value
                        .as_object()
                        .ok_or("Invalid ground grant receipts")?
                        .get(key)
                        .cloned(),
                    None => None,
                };
                let previous_sequence = match previous.as_ref() {
                    None => 0,
                    Some(value) => match value.get("sequence") {
                        None => 1, // Legacy single-delivery receipts.
                        Some(v) => v
                            .as_i64()
                            .filter(|n| (1..=kit_core::MAX_SAFE_INTEGER).contains(n))
                            .ok_or("Invalid ground reward sequence receipt")?,
                    },
                };
                let delivered_receipt = |value: &Json| {
                    let mut receipt = json!({ "grantKey": key, "sequence": previous_sequence, "status": "delivered" });
                    if value["receipt"]["destination"] == "inventory" {
                        receipt["destination"] = json!("inventory");
                    } else {
                        receipt["stackId"] = value["receipt"]["stackId"].clone();
                        if item_reward {
                            receipt["destination"] = json!("ground");
                        }
                    }
                    receipt
                };
                if let Some(previous) = &previous {
                    let inventory = item_reward
                        && previous["request"]["delivery"] == "inventory-or-ground"
                        && previous["receipt"]["destination"] == "inventory";
                    if !previous["request"].is_object()
                        || previous["receipt"]["grantKey"] != json!(key)
                        || (!inventory
                            && previous["receipt"]["stackId"]
                                .as_u64()
                                .filter(|n| *n <= u32::MAX as u64)
                                .is_none())
                    {
                        return Err("Invalid reward receipt".into());
                    }
                }
                if sequence < previous_sequence {
                    json!({ "grantKey": key, "sequence": sequence, "status": "retired" })
                } else if reading {
                    if sequence == previous_sequence {
                        previous.as_ref().map(delivered_receipt).unwrap_or(NULL)
                    } else {
                        NULL
                    }
                } else {
                    let request = a.v(2);
                    if let Some(previous) = previous.filter(|_| sequence == previous_sequence) {
                        if previous["request"] != *request {
                            return Err("Ground grant key belongs to another reward".into());
                        }
                        delivered_receipt(&previous)
                    } else {
                        if sequence != previous_sequence + 1 {
                            return Err("Ground reward sequence must advance by one".into());
                        }
                        if previous_sequence == 0
                            && self
                                .cp(id)
                                .props
                                .get(receipt_key)
                                .and_then(Json::as_object)
                                .is_some_and(|m| m.len() >= 1024)
                        {
                            return Err("Ground reward stream limit reached".into());
                        }
                        let fields = request
                            .as_object()
                            .ok_or("Ground reward must be an object")?;
                        let delivery = if item_reward {
                            request["delivery"]
                                .as_str()
                                .filter(|v| ["ground", "inventory-or-ground"].contains(v))
                                .ok_or("Invalid item reward delivery")?
                        } else {
                            "ground"
                        };
                        if !item_reward && fields.contains_key("delivery") {
                            return Err("Ground grant cannot select inventory delivery".into());
                        }
                        if fields.keys().any(|k| {
                            ![
                                "delivery",
                                "itemId",
                                "quantity",
                                "tile",
                                "worldViewId",
                                "state",
                                "privateTicks",
                                "durationTicks",
                                "creditOnPickup",
                            ]
                            .contains(&k.as_str())
                        }) {
                            return Err("Unknown ground reward field".into());
                        }
                        if request
                            .get("creditOnPickup")
                            .is_some_and(|value| !value.is_boolean())
                        {
                            return Err("Invalid reward pickup credit policy".into());
                        }
                        let item = request["itemId"]
                            .as_i64()
                            .and_then(|v| i32::try_from(v).ok())
                            .filter(|v| *v > 0)
                            .ok_or("Invalid ground reward item")?;
                        let qty = request["quantity"]
                            .as_i64()
                            .filter(|v| (1..=kit_ground::MAX_QUANTITY).contains(v))
                            .ok_or("Invalid ground reward quantity")?;
                        if request["tile"].as_object().is_none_or(|v| {
                            v.len() != 3
                                || v.keys().any(|k| !["x", "y", "level"].contains(&k.as_str()))
                        }) {
                            return Err(
                                "Ground reward tile must contain only x, y and level".into()
                            );
                        }
                        let coord = |name: &str| {
                            request["tile"][name]
                                .as_i64()
                                .and_then(|v| i32::try_from(v).ok())
                                .ok_or("Invalid ground reward tile")
                        };
                        let gt = kit_ground::Tile {
                            x: coord("x")?,
                            y: coord("y")?,
                            level: coord("level")?,
                        };
                        if gt.level < 0 {
                            return Err("Invalid ground reward level".into());
                        }
                        let wv = request["worldViewId"]
                            .as_i64()
                            .and_then(|v| i32::try_from(v).ok())
                            .filter(|v| *v >= -1)
                            .ok_or("Ground reward requires explicit world identity")?;
                        let duration = |name: &str| -> HostResult<Option<i64>> {
                            match request.get(name) {
                                None => Ok(None),
                                Some(v) => v
                                    .as_i64()
                                    .filter(|n| {
                                        *n >= 0 && *n <= kit_core::MAX_SAFE_INTEGER - tick as i64
                                    })
                                    .map(Some)
                                    .ok_or_else(|| "Invalid ground reward duration".into()),
                            }
                        };
                        let state = state_of(&request["state"])?;
                        if request.get("state").is_some()
                            && (state_json(&state).as_ref() != Some(&request["state"]) || qty != 1)
                        {
                            return Err("Invalid ground reward metadata".into());
                        }
                        let opts = kit_ground::SpawnOpts {
                            owner: Some(i64::from(id)),
                            reward_owner: Some(self.world.players[&id].account.clone()),
                            skip_log: request["creditOnPickup"] == json!(false),
                            private_ticks: duration("privateTicks")?,
                            duration_ticks: duration("durationTicks")?,
                            state,
                            pvp: self.world.rules.areas.pvp_level(
                                i64::from(gt.x),
                                i64::from(gt.y),
                                i64::from(gt.level),
                            ) > 0,
                            ..Default::default()
                        };
                        if !self.world.rules.item_rules.contains_key(&item) {
                            return Ok(NULL);
                        }
                        let mut receipt =
                            json!({ "grantKey": key, "sequence": sequence, "status": "delivered" });
                        if delivery == "inventory-or-ground"
                            && self.inv_add(id, i64::from(item), qty, true, state)? == qty
                        {
                            receipt["destination"] = json!("inventory");
                        } else {
                            let Some(stack) =
                                self.world
                                    .ground
                                    .spawn(item, qty, gt, tick as i64, &opts, wv)
                            else {
                                return Ok(NULL);
                            };
                            receipt["stackId"] = json!(stack);
                            if item_reward {
                                receipt["destination"] = json!("ground");
                            }
                        }
                        self.cp(id).props.entry(receipt_key.into()).or_insert_with(|| json!({}))
                            .as_object_mut().expect("reward receipts validated before delivery")
                            .insert(key.to_string(), json!({ "sequence": sequence, "request": request, "receipt": receipt }));
                        receipt
                    }
                }
            }
            "groundItems.drop" => {
                let id = self.live(a.player(0)?)?;
                let expected = a.v(1);
                let Some(slot) = expected["slot"]
                    .as_u64()
                    .and_then(|v| usize::try_from(v).ok())
                else {
                    return Ok(NULL);
                };
                let player = &self.world.players[&id];
                let Some(entry) = player.record.inventory.slots.get(slot).cloned() else {
                    return Ok(NULL);
                };
                let (x, y, level) = self.player_tile(id);
                let world = self.world.content.world_view(id);
                if entry.item <= 0
                    || entry.qty <= 0
                    || slot_json(slot, &entry) != *expected
                    || *a.v(2) != json!({"x":x,"y":y,"level":level,"worldViewId":world})
                {
                    return Ok(NULL);
                }
                let options = a.v(3);
                if !options.is_null()
                    && options.as_object().is_none_or(|o| {
                        o.keys()
                            .any(|k| !["privateTicks", "durationTicks"].contains(&k.as_str()))
                    })
                {
                    return Err("Invalid inventory drop options".into());
                }
                let duration = |name: &str| -> HostResult<Option<i64>> {
                    match options.get(name) {
                        None => Ok(None),
                        Some(v) => v
                            .as_i64()
                            .filter(|n| *n >= 0 && *n <= kit_core::MAX_SAFE_INTEGER - tick as i64)
                            .map(Some)
                            .ok_or_else(|| "Invalid inventory drop duration".into()),
                    }
                };
                let opts = kit_ground::SpawnOpts {
                    owner: Some(i64::from(id)),
                    reward_owner: Some(self.world.players[&id].account.clone()),
                    private_ticks: duration("privateTicks")?,
                    duration_ticks: duration("durationTicks")?,
                    state: entry.state,
                    skip_log: true,
                    ..Default::default()
                };
                let tile = kit_ground::Tile {
                    x: x as i32,
                    y: y as i32,
                    level: level as i32,
                };
                // All fallible validation precedes publication. Spawn either refuses
                // without mutation or commits a pile; the following slot clear cannot
                // fail and makes no callbacks into content.
                let Some(stack) = self.world.ground.spawn(
                    entry.item,
                    entry.qty,
                    tile,
                    tick as i64,
                    &opts,
                    world as i32,
                ) else {
                    return Ok(NULL);
                };
                self.world
                    .players
                    .get_mut(&id)
                    .unwrap()
                    .record
                    .inventory
                    .slots[slot] = kit_items::Slot::EMPTY;
                self.inv_dirty(id);
                self.world.ground_views.force_snapshot(i64::from(id));
                ground_json(self.world.ground.get(stack).expect("newly committed pile"))
            }
            "itemInstances.issue" => {
                let id = self.live(a.player(0)?)?;
                const ITEM_INSTANCE_SERIAL_KEY: &str = "runic.itemInstances.serial";
                let previous = match self
                    .world
                    .content
                    .player(id)
                    .state
                    .get(ITEM_INSTANCE_SERIAL_KEY)
                {
                    None => 0,
                    Some(v) => v
                        .as_str()
                        .and_then(|s| s.parse::<u64>().ok())
                        .ok_or("Invalid item instance cursor")?,
                };
                let next = previous
                    .checked_add(1)
                    .ok_or("Item instance identity exhausted")?;
                let mut digest = Sha256::new();
                digest.update(b"runic.itemInstance.v1\0");
                digest.update(self.world.players[&id].account.as_bytes());
                digest.update([0]);
                digest.update(next.to_be_bytes());
                let hash = digest.finalize();
                self.world
                    .content
                    .player(id)
                    .state
                    .insert(ITEM_INSTANCE_SERIAL_KEY.into(), json!(next.to_string()));
                json!(hex(&hash[..16]))
            }
            "groundItems.spawn" => {
                let (item, qty, t) = (a.int(0)? as i32, a.int(1)?, a.v(2));
                let (x, y) = tile(t).ok_or_else(|| a.bad(2, "a tile"))?;
                let o = a.v(3);
                let level = level_of(t, 0);
                let opts = kit_ground::SpawnOpts {
                    owner: num(&o["ownerId"]),
                    reward_owner: num(&o["ownerId"])
                        .and_then(|id| u32::try_from(id).ok())
                        .and_then(|id| self.world.players.get(&id))
                        .map(|p| p.account.clone()),
                    private_ticks: num(&o["privateTicks"]),
                    duration_ticks: num(&o["durationTicks"]),
                    monster_drop: o["isMonsterDrop"] == json!(true),
                    pvp: self.world.rules.areas.pvp_level(x, y, level) > 0,
                    consumable: o["isConsumable"] == json!(true),
                    skip_log: o["skipCollectionLog"] == json!(true),
                    state: state_of(&o["state"])?,
                    ..Default::default()
                };
                let wv = num(&o["worldViewId"]).unwrap_or(-1) as i32;
                let gt = kit_ground::Tile {
                    x: x as i32,
                    y: y as i32,
                    level: level as i32,
                };
                match self
                    .world
                    .ground
                    .spawn(item, qty, gt, tick as i64, &opts, wv)
                {
                    Some(s) => ground_json(self.world.ground.get(s).unwrap()),
                    None => NULL,
                }
            }
            "groundItems.isOwnedBy" => {
                let id = self.live(a.player(0)?)?;
                let expected = a.v(1);
                json!(
                    expected["stackId"]
                        .as_u64()
                        .and_then(|v| u32::try_from(v).ok())
                        .and_then(|id| self.world.ground.get(id))
                        .is_some_and(|stack| ground_json(stack) == *expected
                            && stack.reward_owner.as_deref()
                                == Some(self.world.players[&id].account.as_str())
                            && stack.expires.is_none_or(|end| end > tick as i64))
                )
            }
            "groundItems.collect" => {
                let id = self.live(a.player(0)?)?;
                let expected = a.v(1);
                let Some(stack_id) = expected["stackId"]
                    .as_u64()
                    .and_then(|v| u32::try_from(v).ok())
                else {
                    return Ok(NULL);
                };
                let explicit = !a.v(3).is_null();
                let mut storage = None;
                let discard = if explicit {
                    let options = a.v(3).as_object().ok_or("Invalid collection options")?;
                    if options.is_empty()
                        || options.keys().any(|k| k != "discard" && k != "storage")
                    {
                        return Err("Invalid collection options".into());
                    }
                    if let Some(value) = options.get("storage") {
                        let plan: crate::pickup_storage::StoragePlan =
                            serde_json::from_value(value.clone())
                                .map_err(|_| "Invalid ground storage plan")?;
                        if !plan.valid() {
                            return Err("Invalid ground storage plan".into());
                        }
                        if !plan.matches(self.world, id) {
                            return Ok(NULL);
                        }
                        storage = Some(plan);
                    }
                    match options.get("discard") {
                        Some(value) => value
                            .as_i64()
                            .filter(|n| (0..=kit_ground::MAX_QUANTITY).contains(n))
                            .ok_or("Invalid discard quantity")?,
                        None => 0,
                    }
                } else {
                    0
                };
                let stored = storage.as_ref().map_or(0, |s| s.quantity);
                let Some(quantity) = a.v(2).as_i64().filter(|v| {
                    (0..=kit_ground::MAX_QUANTITY).contains(v)
                        && (*v > 0 || discard > 0 || stored > 0)
                }) else {
                    return Ok(NULL);
                };
                if quantity + discard + stored > kit_ground::MAX_QUANTITY {
                    return Ok(NULL);
                }
                let Some(stack) = self.world.ground.get(stack_id).cloned() else {
                    return Ok(NULL);
                };
                let p = self.world.players.get(&id).ok_or("no player")?;
                let (_, _, level) = self.player_tile(id);
                if ground_json(&stack) != *expected
                    || stack.quantity < quantity + discard + stored
                    || stack.tile.level != level as i32
                    || i64::from(stack.world_view)
                        != self
                            .world
                            .content
                            .players
                            .get(&id)
                            .map_or(-1, |p| p.world_view)
                {
                    return Ok(NULL);
                }
                // Inventory is staged and storage preconditions already match. Ground
                // removal checks visibility/expiry before mutation. No callbacks or
                // fallible parsing remain after it succeeds.
                let mut inventory = p.record.inventory.clone();
                if quantity > 0
                    && inventory
                        .add(
                            &self.world.rules.items,
                            i64::from(stack.item_id),
                            quantity,
                            true,
                            stack.state,
                        )
                        .ok()
                        != Some(quantity)
                {
                    return Ok(NULL);
                }
                let Some(removed) = self.world.ground.remove(
                    stack_id,
                    quantity + discard + stored,
                    tick as i64,
                    Some(i64::from(id)),
                ) else {
                    return Ok(NULL);
                };
                self.world.players.get_mut(&id).unwrap().record.inventory = inventory;
                if let Some(plan) = storage {
                    plan.commit(self.world, id);
                }
                if quantity > 0 {
                    self.inv_dirty(id);
                }
                self.world.ground_views.force_snapshot(i64::from(id));
                let mut receipt = json!({ "removed": removed.removed });
                if explicit {
                    receipt["collected"] = json!(quantity);
                    receipt["discarded"] = json!(discard);
                    if stored > 0 {
                        receipt["stored"] = json!(stored);
                    }
                }
                if let Some(remaining) = removed.remaining {
                    receipt["remaining"] = json!(remaining);
                }
                receipt
            }

            "groundItems.remove" => {
                let requester = match a.v(2) {
                    Json::Null => None,
                    _ => Some(i64::from(a.player(2)?)),
                };
                match self
                    .world
                    .ground
                    .remove(a.int(0)? as u32, a.int(1)?, tick as i64, requester)
                {
                    Some(r) => {
                        let mut o = json!({ "removed": r.removed });
                        if let Some(rem) = r.remaining {
                            o["remaining"] = json!(rem);
                        }
                        o
                    }
                    None => NULL,
                }
            }
            "groundItems.query" => {
                let (t, o) = (a.v(0), a.v(1));
                let (x, y) = tile(t).ok_or_else(|| a.bad(0, "a tile"))?;
                let observer = match &o["observer"] {
                    Json::Null => None,
                    v => v.get("$player").and_then(Json::as_i64),
                };
                let center = kit_ground::Tile {
                    x: x as i32,
                    y: y as i32,
                    level: level_of(t, 0) as i32,
                };
                let radius = num(&o["radius"]).unwrap_or(0) as i32;
                let wv = num(&o["worldViewId"]).unwrap_or(-1) as i32;
                json!(
                    self.world
                        .ground
                        .query(center, radius, tick as i64, observer, wv)
                        .into_iter()
                        .map(ground_json)
                        .collect::<Vec<_>>()
                )
            }
            "groundItems.registerStatic" => {
                let s = a.v(0);
                let (x, y) = tile(&s["tile"]).ok_or_else(|| a.bad(0, "a static spawn"))?;
                let spawn = kit_ground::StaticSpawn {
                    key: None,
                    item_id: num(&s["itemId"]).unwrap_or(-1) as i32,
                    quantity: num(&s["quantity"]).unwrap_or(1),
                    tile: kit_ground::Tile {
                        x: x as i32,
                        y: y as i32,
                        level: level_of(&s["tile"], 0) as i32,
                    },
                    respawn_ticks: num(&s["respawnTicks"]).unwrap_or(100),
                    world_view: num(&s["worldViewId"]).unwrap_or(-1) as i32,
                };
                self.world.ground.register_static(&spawn, tick as i64);
                NULL
            }

            // ------------------------------------------------------------ sessions
            // A minigame the client plays at its own clock: `open` deals the seed, `close`
            // replays the input log and refuses a claimed score the replay does not reach.
            "sessions.open" => {
                let id = self.live(a.player(0)?)?;
                let game = a.str(1)?;
                if !self.data.minigames.contains_key(game) {
                    return Err(format!("{method}: no minigame {game}"));
                }
                let tag = format!("session:{id}:{game}");
                let seed = kit_core::seed(
                    &self.world.secret,
                    self.tick,
                    &kit_core::payload_root(tag.as_bytes()),
                );
                let open = json!({ "game": game, "seed": seed, "tick": self.tick });
                self.cp(id).props.insert(SESSION.into(), open);
                json!(seed)
            }
            "sessions.close" => {
                let id = self.live(a.player(0)?)?;
                let Some(open) = self.cp(id).props.remove(SESSION) else {
                    return Ok(json!({ "refused": "no open session" }));
                };
                let log: Option<Vec<u8>> = (a.v(1).as_array())
                    .and_then(|l| l.iter().map(|b| u8::try_from(b.as_u64()?).ok()).collect());
                let log = log.ok_or_else(|| a.bad(1, "a byte array"))?;
                let claimed = u32::try_from(a.int(2)?).unwrap_or(u32::MAX);
                let game = open["game"].as_str().unwrap_or_default();
                let seed = open["seed"].as_u64().unwrap_or_default() as u32;
                let verify = self.data.minigames.get(game);
                let verify = verify.ok_or_else(|| format!("{method}: no minigame {game}"))?;
                match verify(seed, &log, claimed) {
                    Ok(o) => json!({ "game": game, "score": o.score, "frames": o.frames }),
                    Err(r) => json!({ "game": game, "refused": r.to_string() }),
                }
            }

            // ------------------------------------------------------------ secrets
            "secrets.hash" => {
                let pin = a.str(0)?;
                let c = &mut self.world.content;
                c.pin_salts += 1;
                let mut h = Sha256::new();
                h.update(self.world.secret);
                h.update(tick.to_be_bytes());
                h.update(self.world.content.pin_salts.to_be_bytes());
                let salt = hex(&h.finalize()[..16]);
                json!({ "salt": salt, "hash": hex(&scrypt_pin(pin, &salt)?) })
            }
            "secrets.verify" => {
                let (pin, salt, hash) = (a.str(0)?, a.str(1)?, a.str(2)?);
                let got = hex(&scrypt_pin(pin, salt)?);
                // Constant time over equal lengths.
                let same = got.len() == hash.len()
                    && got
                        .bytes()
                        .zip(hash.bytes())
                        .fold(0, |d, (x, y)| d | (x ^ y))
                        == 0;
                json!(same)
            }

            "registry.invokeEngine" => {
                return Err(format!(
                    "{method}: no engine handler {}: the Rust engine registers none",
                    a.v(0)
                ));
            }

            // ------------------------------------------------------------ content rules
            "magic.validateCast" => {
                // The kit resolves the pack's sources (rune pouch, tomes) for read-only validation.
                let c = a.v(0);
                let given = a.v(1).clone();
                let id = self
                    .live(num(&c["playerId"]).ok_or_else(|| a.bad(0, "a cast context"))? as u32)?;
                let spell = num(&c["request"]["spellId"]).unwrap_or(-1);
                let Some(s) = i32::try_from(spell)
                    .ok()
                    .and_then(|s| self.world.rules.spells.get(&s))
                    .cloned()
                else {
                    return Ok(json!({ "success": false, "reason": "invalid_spell" }));
                };
                let t = &c["request"]["target"];
                let on = match t["type"].as_str() {
                    Some("npc") => num(&t["npcId"]).map_or(crate::magic::On::Nothing, |n| {
                        crate::magic::On::Npc(n as u32)
                    }),
                    Some("player") => num(&t["playerId"]).map_or(crate::magic::On::Nothing, |p| {
                        crate::magic::On::Player(p as u32)
                    }),
                    _ => crate::magic::On::Nothing,
                };
                let data = s.raw.clone();
                let mut src = crate::magic::sources(self.world, id);
                if let Some(supplies) = given["supplies"].as_array() {
                    src.supplies = (supplies.iter())
                        .filter_map(|e| Some((num(&e["itemId"])? as i32, num(&e["quantity"])?)))
                        .filter(|&(i, q)| i > 0 && q > 0)
                        .collect();
                }
                if let Some(negated) = given["negated"].as_array() {
                    src.negated = negated
                        .iter()
                        .filter_map(|r| num(r).map(|r| r as i32))
                        .collect();
                }
                let mut s = crate::magic::with_sack(self.world, id, &s, &src);
                let cost_request = crate::magic::cost_request(s.id, &s.runes, &src);
                if let Some(selected) = given.get("costs") {
                    let Ok(costs) = crate::magic::selected_costs(selected, &s.runes) else {
                        return Ok(
                            json!({"success":false,"reason":"out_of_runes","message":"You do not have enough runes to cast this spell.","spellData":data}),
                        );
                    };
                    s.runes = costs;
                }
                let mut outcome = match crate::magic::check(self.world, id, &s, on, &src) {
                    Err(r) => {
                        json!({ "success": false, "reason": r.reason(), "message": r.message(), "spellData": data })
                    }
                    Ok(bill) => {
                        json!({ "success": true, "spellData": data, "runesConsumed": crate::magic::bill_json(&bill) })
                    }
                };
                if given["costSelection"] == true {
                    outcome["costRequest"] = cost_request;
                }
                outcome
            }
            "projectiles.buildSpellLaunch" => {
                // `buildSpellProjectileLaunch`: byte heights times four, timing in ticks.
                let p = a.v(0);
                let id = self.live(
                    num(&p["player"]["$player"]).ok_or_else(|| a.bad(0, "a caster"))? as u32,
                )?;
                let sd = &p["spellData"];
                let Some(projectile) = num(&sd["projectileId"]) else {
                    return Ok(NULL);
                };
                let (x, y, level) = self.player_tile(id);
                let t = &p["targetTile"];
                let (tx, ty) = tile(t).ok_or_else(|| a.bad(0, "a target tile"))?;
                let d = (x - tx).abs().max((y - ty).abs()).max(1);
                let f = |v: &Json| v.as_f64();
                let start = f(&p["timing"]["startDelay"]).unwrap_or(0.0).max(0.0);
                let frames = kit_protocol::actor::cycles_per_tick(self.world.tick_ms as i64) as f64;
                let travel = f(&p["timing"]["travelTime"]).unwrap_or((10 * d - 5) as f64 / frames);
                let first = (start * frames).round() as i64;
                let last = (((start + travel) * frames).ceil() as i64).max(first + 1);
                let magic = crate::magic::Flight::default();
                json!({
                    "projectileId": projectile,
                    "source": { "tileX": x, "tileY": y, "plane": level, "actor": { "kind": "player", "serverId": id } },
                    "target": { "tileX": tx, "tileY": ty, "plane": level_of(t, level) },
                    "sourceHeight": num(&sd["projectileStartHeight"]).unwrap_or(magic.start_height) * 4,
                    "endHeight": num(&p["endHeight"]).unwrap_or(magic.end_height) * 4,
                    "slope": num(&sd["projectileSlope"]).unwrap_or(magic.slope),
                    "startPos": num(&sd["projectileSteepness"]).unwrap_or(magic.steepness),
                    "startCycleOffset": first, "endCycleOffset": last,
                    "worldViewId": self.world.content.world_view(id),
                })
            }
            m if m.starts_with("worldEntities.") => return self.world_entities(m, a),

            _ => return Err(not_implemented(method)),
        })
    }

    /// A service call from inside another (`equipment.unequip`, a player view).
    fn call_service(&mut self, method: &str, args: &[Json]) -> HostResult<Json> {
        kit_content::Host::call(self, method, args)
    }

    fn close_scope(&mut self, id: u32, scope: &str, silent: bool) {
        let c = &mut self.world.content;
        if let Some(e) = c.by_scope(id, scope) {
            c.close_hooks(id, e.group, &e.data);
            c.close_where(id, silent, |w| w.scope.as_deref() == Some(scope));
        }
    }

    /// `queueCombatState`.
    pub(crate) fn combat_state(&mut self, id: u32) {
        send_combat_state(self.world, id);
    }

    fn broadcast_sound(
        &mut self,
        o: &Json,
        sound: i64,
        (x, y, level): (i64, i64, i64),
        radius: Option<i64>,
        delay: Option<i64>,
        loops: Option<i64>,
    ) {
        if sound <= 0 {
            return;
        }
        let wv = num(&o["worldViewId"]).unwrap_or(-1);
        let owner = num(&o["ownerPlayerId"]).map(|p| p as u32);
        let reach = radius.map_or(15, |r| r + 1).max(15);
        for p in self.viewers((x, y, level), wv, reach, owner) {
            let msg = ServerMessage::Sound {
                sound_id: sound,
                x: Some(x),
                y: Some(y),
                level: Some(level),
                loops,
                delay,
                radius,
                attenuation: num(&o["attenuation"]).filter(|&v| v > 0).map(|v| v.min(31)),
            };
            self.send(p, "sound", msg);
        }
    }

    /// `requestTeleportAction`: a `movement.teleport` action, delayed under a delay lock.
    fn request_teleport(&mut self, id: u32, r: &Json) -> Json {
        let Ok(travel_kind) =
            crate::travel::kind(r.get("travelKind"), crate::travel::TravelKind::Teleport)
        else {
            return json!({"ok":false,"reason":"invalid_travel_kind"});
        };
        if !self.cp(id).travel_generations.available(travel_kind) {
            return json!({"ok":false,"reason":"travel_generation_exhausted"});
        }
        let tick = self.tick as i64;
        let immediate = r["immediate"] == json!(true);
        if r.get("immediate").is_some_and(|v| !v.is_boolean()) {
            return json!({"ok":false,"reason":"invalid_request"});
        }
        if immediate
            && (r.get("payment").is_none()
                || num(&r["delayTicks"]).unwrap_or(0) != 0
                || num(&r["cooldownTicks"]).unwrap_or(0) != 0)
        {
            return json!({"ok":false,"reason":"invalid_timing"});
        }
        if let Some(expected) = r.get("origin") {
            let (x, y, level) = self.player_tile(id);
            let state = self.cp(id);
            let actual = json!({"x":x,"y":y,"level":level,"worldViewId":state.world_view,
                "teleportGeneration":state.teleport_generation});
            if expected != &actual {
                return json!({"ok":false,"reason":"source_changed"});
            }
        }
        if let Some(payment) = r.get("payment") {
            let Ok(plan) = serde_json::from_value::<crate::payment::Plan>(payment.clone()) else {
                return json!({"ok":false,"reason":"invalid_payment"});
            };
            // Reject malformed destinations before either payment or scheduling.
            if ["x", "y"].iter().any(|key| {
                r[*key]
                    .as_i64()
                    .and_then(|n| i32::try_from(n).ok())
                    .is_none()
            }) || r
                .get("level")
                .is_some_and(|v| v.as_i64().and_then(|n| i32::try_from(n).ok()).is_none())
            {
                return json!({"ok":false,"reason":"invalid_destination"});
            }
            if ["delayTicks", "cooldownTicks"].iter().any(|key| {
                r.get(*key).is_some_and(|v| {
                    v.as_i64()
                        .is_none_or(|n| !(0..=i64::from(i32::MAX)).contains(&n))
                })
            }) {
                return json!({"ok":false,"reason":"invalid_timing"});
            }
            let mut lock = self.lock(id);
            let mut actions = core::mem::take(&mut self.world.content.actions);
            let result = actions.transact_player(id, &mut lock, |staged, lock| {
                staged.register(id);
                if r["replacePending"] == json!(true) {
                    staged.clear_actions_in_group(id, TELEPORT_GROUP, lock);
                }
                if r["rejectIfPending"] != json!(false) && staged.has_pending_action_in_group(id, TELEPORT_GROUP) {
                    return Err(json!({"ok":false,"reason":"cooldown"}));
                }
                if r["requireCanTeleport"] != json!(false) && !lock.can_teleport() {
                    return Err(json!({"ok":false,"reason":"cannot_teleport"}));
                }
                let delay = num(&r["delayTicks"]).unwrap_or(0).max(0);
                if delay > 0 && *lock == LockState::None { *lock = LockState::DelayActions; }
                let mut data = r.clone();
                data.as_object_mut().unwrap().remove("payment");
                data.as_object_mut().unwrap().remove("origin");
                let action_id = staged.request_action(id, Request {
                    kind: TELEPORT_GROUP.into(), data, groups: vec![TELEPORT_GROUP.into()],
                    delay_ticks: Some(delay), cooldown_ticks: num(&r["cooldownTicks"]),
                    reject_if_group_pending: false, replace_pending_in_groups: false,
                    releases_lock: delay > 0,
                }, tick, lock).map_err(|e|json!({"ok":false,"reason":reject_reason(e)}))?;
                if !crate::payment::apply(self.world, id, plan) {
                    return Err(json!({"ok":false,"reason":"payment_refused"}));
                }
                let action = staged.player(id).unwrap().queue.iter().find(|a|a.id==action_id).unwrap();
                Ok(json!({"ok":true,"actionId":action_id.to_string(),"executeTick":action.execute_tick}))
            });
            self.world.content.actions = actions;
            if let Ok(ok) = &result {
                self.cp(id).reconcile_lock(lock);
                if immediate {
                    let action_id = ok["actionId"].as_str().unwrap().parse::<u64>().unwrap();
                    self.world
                        .content
                        .actions
                        .cancel_actions(id, &mut lock, |action| action.id == action_id);
                    self.cp(id).reconcile_lock(lock);
                    self.perform_teleport(id, r);
                }
            }
            return result.unwrap_or_else(|failure| failure);
        }
        if r["replacePending"] == json!(true) {
            let mut lock = self.lock(id);
            self.world
                .content
                .actions
                .clear_actions_in_group(id, TELEPORT_GROUP, &mut lock);
            self.cp(id).reconcile_lock(lock);
        }
        let pending = self
            .world
            .content
            .actions
            .has_pending_action_in_group(id, TELEPORT_GROUP);
        if r["rejectIfPending"] != json!(false) && pending {
            return json!({ "ok": false, "reason": "cooldown" });
        }
        if r["requireCanTeleport"] != json!(false) && !self.lock(id).can_teleport() {
            return json!({ "ok": false, "reason": "cannot_teleport" });
        }
        let delay = num(&r["delayTicks"]).unwrap_or(0).max(0);
        if delay > 0 && self.lock(id) == LockState::None {
            self.cp(id).set_lock(LockState::DelayActions);
        }
        let req = json!({
            "kind": TELEPORT_GROUP, "data": r, "delayTicks": delay,
            "cooldownTicks": num(&r["cooldownTicks"]).unwrap_or(0).max(0),
            "groups": [TELEPORT_GROUP], "releasesLock": delay > 0,
        });
        let out = self.request_action(id, &req, tick);
        if out["ok"] != json!(true) && self.lock(id) == LockState::DelayActions && !pending {
            self.cp(id).set_lock(LockState::None);
        }
        out
    }

    /// The built-in `movement.teleport` action: place the player, then the arrival effects.
    pub(crate) fn perform_teleport(&mut self, id: u32, d: &Json) {
        let (Some(x), Some(y)) = (num(&d["x"]), num(&d["y"])) else {
            return;
        };
        let level = num(&d["level"]).map(|l| l as i32);
        let Ok(travel_kind) =
            crate::travel::kind(d.get("travelKind"), crate::travel::TravelKind::Teleport)
        else {
            return;
        };
        if self.cp(id).travel_generations.note(travel_kind).is_err() {
            return;
        }
        self.teleport_player(id, x as i32, y as i32, level);
        self.cancel_interruptible(id);
        if self.lock(id) == LockState::DelayActions
            && !self
                .world
                .content
                .actions
                .has_pending_action_in_group(id, TELEPORT_GROUP)
        {
            self.cp(id).set_lock(LockState::None);
        }
        let p = self.world.players.get_mut(&id).unwrap();
        if d["resetAnimation"] == json!(true) && d["preserveAnimation"] != json!(true) {
            p.stop_animation();
        }
        if let Some(seq) = num(&d["arriveSeqId"]) {
            p.queue_seq(seq, 0, false);
        }
        if let (Some(fx), Some(fy)) = (num(&d["arriveFaceTileX"]), num(&d["arriveFaceTileY"])) {
            let rot = face_angle((p.actor.sub_x(), p.actor.sub_y()), (fx as i32, fy as i32));
            p.face(rot);
        }
        if let Some(spot) = num(&d["endSpotAnim"]) {
            self.world.content.actors.spots.push(SpotAnimEvent {
                player_id: Some(i64::from(id)),
                spot_id: spot,
                height: num(&d["endSpotHeight"]),
                delay: num(&d["endSpotDelay"]),
                ..SpotAnimEvent::default()
            });
        }
        if let Some(sound) = num(&d["arriveSoundId"]) {
            let at = self.player_tile(id);
            let wv = json!({ "worldViewId": self.cp(id).world_view });
            self.broadcast_sound(&wv, sound, at, num(&d["arriveSoundRadius"]), None, None);
        }
        if let Some(m) = d["arriveMessage"].as_str() {
            self.chat(id, "game", m);
        }
    }

    // ---------------------------------------------------------------- instances

    /// One classified public scene operation, including scope-only movement. Internal
    /// cleanup legs are not separately classified; metadata-only/no-op calls do not count.
    fn classified_scene_travel(
        &mut self,
        id: u32,
        value: Option<&Json>,
        change: impl FnOnce(&mut Self) -> HostResult<Json>,
    ) -> HostResult<Json> {
        let kind = crate::travel::kind(value, crate::travel::TravelKind::Scripted)?;
        if !self.cp(id).travel_generations.available(kind) {
            return Err("Travel generation exhausted".into());
        }
        let before = (self.cp(id).teleport_generation, self.cp(id).world_view);
        let result = change(self);
        if before != (self.cp(id).teleport_generation, self.cp(id).world_view) {
            self.cp(id).travel_generations.note(kind)?;
        }
        result
    }

    fn create_instance(&mut self, id: u32, spec: &Json, shared: Option<String>) -> Json {
        let dest = &spec["destination"];
        let Some((x, y, level)) = instance_destination(dest) else {
            return NULL;
        };
        if spec
            .get("exit")
            .filter(|exit| !exit.is_null())
            .is_some_and(|exit| instance_destination(exit).is_none())
        {
            return NULL;
        }
        if spec
            .get("deathRecovery")
            .filter(|v| !v.is_null())
            .is_some_and(|v| v["level"].as_i64().is_none() || instance_destination(v).is_none())
        {
            return NULL;
        }
        self.dispose_instance(id, None);
        let c = &mut self.world.content;
        if c.next_world_view < FIRST_INSTANCE_VIEW {
            c.next_world_view = FIRST_INSTANCE_VIEW;
        }
        let wv = c.next_world_view;
        c.next_world_view += 1;
        let base = (((x >> 3) - 6) * 8, ((y >> 3) - 6) * 8);
        let inst = Instance {
            world_view: wv,
            base,
            template: spec["templateChunks"].clone(),
            exit: spec.get("exit").filter(|e| !e.is_null()).cloned(),
            death_recovery: spec.get("deathRecovery").filter(|v| !v.is_null()).cloned(),
            shared,
            locs: Vec::new(),
            scene: None,
        };
        // Authored replacements need the mapped baseline during collision rebuilds.
        self.world.content.instances.insert(id, inst);
        self.enter_instance(id, wv, (x, y, level), &spec["templateChunks"]);
        for n in spec["npcs"].as_array().into_iter().flatten() {
            let mut r = n.clone();
            r["x"] = json!(base.0 + num(&n["offsetX"]).unwrap_or(0));
            r["y"] = json!(base.1 + num(&n["offsetY"]).unwrap_or(0));
            r["worldViewId"] = json!(wv);
            r["ownerPlayerId"] = json!(id);
            if let Some(npc) = self.spawn_npc(&r, ContentNpc::default()) {
                self.cp(id).instance_npcs.insert(npc);
            }
        }
        let scope = json!({ "worldViewId": wv });
        for l in spec["locs"].as_array().into_iter().flatten() {
            let t = (
                base.0 + num(&l["offsetX"]).unwrap_or(0),
                base.1 + num(&l["offsetY"]).unwrap_or(0),
            );
            let level = num(&l["level"]).unwrap_or(0);
            let o = json!({ "newShape": l["shape"], "newRotation": l["rotation"] });
            self.replace_temp_loc(&scope, 0, num(&l["id"]).unwrap_or(0), t, level, &o, None);
            self.world
                .content
                .instances
                .get_mut(&id)
                .unwrap()
                .locs
                .push((scope.clone(), 0, t.0, t.1, level, 10));
        }
        instance_json(id, &self.world.content.instances[&id])
    }

    /// One XTEA key (zeros when unknown) per map square the template copies from, in the
    /// order its chunks first name them, as the rebuild sends them.
    pub(crate) fn template_keys(&self, chunks: &[Vec<Vec<i64>>]) -> Vec<Vec<i64>> {
        let mut squares: Vec<(u32, u32)> = Vec::new();
        for &c in chunks.iter().flatten().flatten().filter(|&&c| c != -1) {
            let square = (
                ((c >> 14) & 0x3ff) as u32 >> 3,
                ((c >> 3) & 0x7ff) as u32 >> 3,
            );
            if !squares.contains(&square) {
                squares.push(square);
            }
        }
        let src = self.data.defs.as_deref().map(|d| d.source());
        squares
            .into_iter()
            .map(|(x, y)| {
                let key = src.and_then(|s| s.map_key(x, y)).unwrap_or_default();
                key.iter().map(|&k| i64::from(k)).collect()
            })
            .collect()
    }

    /// Joins the player to world view `wv`: the region rebuild, then the teleport.
    fn enter_instance(
        &mut self,
        id: u32,
        wv: i64,
        (x, y, level): (i64, i64, i64),
        template: &Json,
    ) {
        let from = self.relocation_origin(id);
        self.world.content.set_world_view(id, wv);
        let template_chunks: Vec<Vec<Vec<i64>>> =
            serde_json::from_value(template.clone()).unwrap_or_default();
        let base = (((x >> 3) - 6) * 8, ((y >> 3) - 6) * 8);
        let collision = self.data.instance_collision(base, &template_chunks);
        self.world.collision.instances.insert(wv, collision);
        self.world
            .content
            .instance_collision_mappings
            .insert(wv, crate::locations::mapping_fingerprint(base, template));
        let xtea_keys = self.template_keys(&template_chunks);
        // The client drops the old scene's added locs on a rebuild: replay the new one's zones.
        crate::zones::forget(self.world, id);
        let msg = ServerMessage::RebuildRegion {
            region_x: x >> 3,
            region_y: y >> 3,
            force_reload: false,
            template_chunks,
            xtea_keys,
        };
        self.send(id, "rebuild_region", msg);
        self.teleport_player_from(id, x as i32, y as i32, Some(level as i32), from);
    }

    /// `createShared`: static scenes; capacity counts entrances, not occupancy. The creator's
    /// `locs` belong to the group (a joiner's are ignored, as its template is). NPCs are
    /// refused: instance NPCs are owned by one player and go when that player leaves.
    fn create_shared_instance(
        &mut self,
        id: u32,
        key: String,
        capacity: i64,
        spec: &Json,
    ) -> HostResult<Json> {
        let (x, y, level) = instance_destination(&spec["destination"])
            .ok_or("instances.createShared: invalid destination")?;
        if spec["npcs"].as_array().is_some_and(|a| !a.is_empty()) {
            return Err("instances.createShared: shared scenes take no npcs".into());
        }
        if let Some(i) = self.world.content.instances.get(&id).cloned()
            && i.shared.as_deref() == Some(&key)
        {
            // A login can retain this registration while the actor starts in the
            // public view. Reattach to the stored geometry without buying another
            // admission; only a player actually in that view is a no-op.
            if self.cp(id).world_view != i.world_view {
                if (((x >> 3) - 6) * 8, ((y >> 3) - 6) * 8) != i.base {
                    return Err(
                        "instances.createShared: destination changes the shared scene base".into(),
                    );
                }
                self.enter_instance(id, i.world_view, (x, y, level), &i.template);
            }
            return Ok(instance_json(id, &i));
        }
        let group = self.world.content.shared_instances.get(&key).cloned();
        if let Some(g) = &group
            && g.capacity != capacity
        {
            return Err("instances.createShared: shared instance capacity changed".into());
        }
        match group.filter(|g| g.admissions < g.capacity) {
            Some(g) => {
                if (((x >> 3) - 6) * 8, ((y >> 3) - 6) * 8) != g.base {
                    return Err(
                        "instances.createShared: destination changes the shared scene base".into(),
                    );
                }
                self.dispose_instance(id, None);
                self.enter_instance(id, g.world_view, (x, y, level), &g.template);
                let inst = Instance {
                    world_view: g.world_view,
                    base: g.base,
                    template: g.template.clone(),
                    exit: spec.get("exit").filter(|e| !e.is_null()).cloned(),
                    death_recovery: None,
                    shared: Some(key.clone()),
                    locs: Vec::new(),
                    scene: None,
                };
                let out = instance_json(id, &inst);
                self.world.content.instances.insert(id, inst);
                let g = self.world.content.shared_instances.get_mut(&key).unwrap();
                g.admissions += 1;
                g.empty_since = None;
                Ok(out)
            }
            None => {
                let out = self.create_instance(id, spec, Some(key.clone()));
                if let Some(i) = self.world.content.instances.get_mut(&id) {
                    let g = SharedInstance {
                        world_view: i.world_view,
                        admissions: 1,
                        capacity,
                        base: i.base,
                        template: spec["templateChunks"].clone(),
                        empty_since: None,
                        // The group's, not the creator's: they stay when the creator leaves.
                        locs: std::mem::take(&mut i.locs),
                    };
                    self.world.content.shared_instances.insert(key, g);
                }
                Ok(out)
            }
        }
    }

    /// Shows a placed loc (or its removal) in a live scene.
    fn show_scene_loc(
        &mut self,
        k: &(SceneOwner, String),
        at: (i64, i64, i64),
        loc: Option<(i64, i64, i64)>,
    ) {
        let Some(live) = self.world.content.live_scenes.get_mut(k) else {
            return;
        };
        match loc {
            Some(_) => live.placed.insert(at),
            None => live.placed.remove(&at),
        };
        let (live, (x, y, level)) = (live.clone(), at);
        let scope = json!({ "worldViewId": live.world_view });
        let t = (live.base.0 + x, live.base.1 + y);
        let key = self.temp_key(&scope, 0, t, level, 10);
        self.clear_temp_loc(key);
        if let Some((loc, shape, rotation)) = loc {
            let o = json!({ "newShape": shape, "newRotation": rotation });
            self.replace_temp_loc(&scope, 0, loc, t, level, &o, None);
        }
    }

    /// The save key of the account named `name`: a player in the world, else the name key.
    fn account_of(&self, name: &str) -> String {
        (self.world.player_by_name(name))
            .map_or_else(|| crate::world::account_key(name), |p| p.account.clone())
    }

    /// A scene owner argument: a player, or `{ group: name }` for a defined group.
    fn scene_owner(&self, a: Args, i: usize) -> HostResult<SceneOwner> {
        if let Some(name) = a.v(i)["group"].as_str() {
            if !self.world.content.groups.contains_key(name) {
                return Err("no such group".into());
            }
            return Ok(SceneOwner::Group(name.to_string()));
        }
        Ok(SceneOwner::Account(self.live(a.player(i)?)?))
    }

    /// The scenes `owner` owns, for a change: a group's are saved with this tick.
    fn owned_scenes(
        &mut self,
        owner: &SceneOwner,
    ) -> HostResult<&mut std::collections::BTreeMap<String, crate::host::OwnedScene>> {
        Ok(match owner {
            SceneOwner::Account(id) => &mut self.cp(*id).scenes,
            SceneOwner::Group(name) => {
                self.world.content.group_saves.insert(name.clone());
                let g = self.world.content.groups.get_mut(name);
                &mut g.ok_or("no such group")?.scenes
            }
        })
    }

    /// `scenes.enter`: into `owner`'s scene `key` if its access admits the player, building
    /// it with its placed locs when nobody is inside.
    fn enter_scene(&mut self, id: u32, owner: SceneOwner, key: String) -> Json {
        let (name, account) = {
            let p = &self.world.players[&id];
            (p.name.clone(), p.account.clone())
        };
        let (scene, owns) = match &owner {
            SceneOwner::Account(o) => (
                self.world
                    .content
                    .players
                    .get(o)
                    .and_then(|p| p.scenes.get(&key))
                    .cloned(),
                self.world.players[o].account == account,
            ),
            SceneOwner::Group(g) => {
                let g = self.world.content.groups.get(g);
                (
                    g.and_then(|g| g.scenes.get(&key)).cloned(),
                    g.is_some_and(|g| g.members.contains(&account)),
                )
            }
        };
        let Some(mut scene) = scene else {
            return json!({ "ok": false, "reason": "no_scene" });
        };
        if !scene.admits(owns, &name) {
            return json!({ "ok": false, "reason": "no_access" });
        }
        let live_key = (owner, key);
        if let Some(live) = self.world.content.live_scenes.get(&live_key).cloned() {
            let geometry = match live.geometry {
                Some(geometry) => geometry,
                None => {
                    // Legacy views can adopt the saved definition only when every
                    // visitor's recorded template and base prove it is the same scene.
                    let visitors: Vec<_> = self
                        .world
                        .content
                        .instances
                        .values()
                        .filter(|i| i.world_view == live.world_view)
                        .collect();
                    let base = tile(&scene.destination)
                        .map(|(x, y)| (((x >> 3) - 6) * 8, ((y >> 3) - 6) * 8));
                    if base != Some(live.base)
                        || visitors.is_empty()
                        || visitors
                            .iter()
                            .any(|i| i.base != live.base || i.template != scene.template)
                    {
                        return json!({"ok":false,"reason":"scene_rebuild_required"});
                    }
                    crate::host::LiveSceneGeometry {
                        template: scene.template.clone(),
                        destination: scene.destination.clone(),
                    }
                }
            };
            scene.template = geometry.template.clone();
            scene.destination = geometry.destination.clone();
            self.world
                .content
                .live_scenes
                .get_mut(&live_key)
                .unwrap()
                .geometry = Some(geometry);
        }
        let dest = &scene.destination;
        let Some((x, y)) = tile(dest) else {
            return json!({ "ok": false, "reason": "no_destination" });
        };
        let already_here = self
            .world
            .content
            .instances
            .get(&id)
            .is_some_and(|i| i.scene.as_ref() == Some(&live_key));
        if !already_here {
            self.dispose_instance(id, None);
        }
        let live = match self.world.content.live_scenes.get(&live_key).cloned() {
            Some(live) => live,
            None => {
                let c = &mut self.world.content;
                c.next_world_view = c.next_world_view.max(FIRST_INSTANCE_VIEW);
                let live = LiveScene {
                    geometry: Some(crate::host::LiveSceneGeometry {
                        template: scene.template.clone(),
                        destination: scene.destination.clone(),
                    }),
                    world_view: c.next_world_view,
                    base: (((x >> 3) - 6) * 8, ((y >> 3) - 6) * 8),
                    placed: Default::default(),
                };
                c.next_world_view += 1;
                c.live_scenes.insert(live_key.clone(), live.clone());
                live
            }
        };
        let inst = Instance {
            world_view: live.world_view,
            base: live.base,
            template: scene.template.clone(),
            exit: Some(scene.exit.clone()).filter(|e| !e.is_null()),
            death_recovery: None,
            shared: None,
            locs: Vec::new(),
            scene: Some(live_key.clone()),
        };
        let mut out = instance_json(id, &inst);
        out["ok"] = json!(true);
        self.world.content.instances.insert(id, inst);
        self.enter_instance(
            id,
            live.world_view,
            (x, y, level_of(dest, 0)),
            &scene.template,
        );
        if live.placed.is_empty() {
            for (&at, &loc) in &scene.locs {
                self.show_scene_loc(&live_key, at, Some(loc));
            }
        }
        out
    }

    /// Drops shared group `key`: its locs, and its world view's collision and ground items
    /// once no instance stands in it. Instance records of players no longer in the world
    /// (a logout inside) cannot reattach, so they go with it.
    fn free_shared_group(&mut self, key: &str) {
        let Some(g) = self.world.content.shared_instances.remove(key) else {
            return;
        };
        for (scope, old, x, y, level, shape) in &g.locs {
            let k = self.temp_key(scope, *old, (*x, *y), *level, *shape);
            self.clear_temp_loc(k);
        }
        let wv = g.world_view;
        let players = &self.world.players;
        (self.world.content.instances)
            .retain(|id, i| i.world_view != wv || players.contains_key(id));
        if !self
            .world
            .content
            .instances
            .values()
            .any(|i| i.world_view == wv)
        {
            self.world.collision.instances.remove(&wv);
            self.world.content.instance_collision_mappings.remove(&wv);
            self.world.ground.remove_world_view(wv as i32);
        }
    }

    pub(crate) fn dispose_instance(&mut self, id: u32, dest: Option<&Json>) -> bool {
        let Some(inst) = self.world.content.instances.remove(&id) else {
            return false;
        };
        for (scope, old, x, y, level, shape) in &inst.locs {
            let key = self.temp_key(scope, *old, (*x, *y), *level, *shape);
            self.clear_temp_loc(key);
        }
        self.world
            .content
            .scheduler
            .cancel_owner(&kit_tasks::Owner::Player(id));
        let owned: Vec<u32> = self
            .world
            .content
            .npcs
            .iter()
            .filter(|(_, c)| {
                c.owner == Some(id) && c.world_view == inst.world_view && c.companion.is_none()
            })
            .map(|(&n, _)| n)
            .collect();
        for n in owned {
            self.remove_npc(n);
        }
        let wv = inst.world_view;
        let others = self
            .world
            .content
            .instances
            .values()
            .any(|i| i.world_view == wv);
        let shared = inst
            .shared
            .as_ref()
            .and_then(|k| self.world.content.shared_instances.get(k).cloned());
        if shared.is_none() {
            self.world
                .ground
                .remove_owned_by(i64::from(id), Some(wv as i32));
        }
        if !others && let Some(k) = &inst.scene {
            // The last one out: the scene's locs go, its world view frees.
            let placed = (self.world.content.live_scenes.get(k)).map(|l| l.placed.clone());
            for at in placed.into_iter().flatten() {
                self.show_scene_loc(k, at, None);
            }
            self.world.content.live_scenes.remove(k);
        }
        match (&inst.shared, &shared) {
            (Some(k), Some(g)) if !others && g.admissions >= g.capacity => {
                self.free_shared_group(k);
            }
            (Some(k), Some(_)) if !others => {
                let g = self.world.content.shared_instances.get_mut(k).unwrap();
                g.empty_since.get_or_insert(self.tick);
            }
            _ if !others => {
                self.world.collision.instances.remove(&wv);
                self.world.content.instance_collision_mappings.remove(&wv);
                self.world.ground.remove_world_view(wv as i32);
            }
            _ => {}
        }
        self.cp(id).instance_npcs.clear();
        let still_inside = self.cp(id).world_view == wv;
        if still_inside {
            let from = self.relocation_origin(id);
            self.world.content.set_world_view(id, -1);
            if let Some(exit) = dest.or(inst.exit.as_ref())
                && let Some((x, y)) = tile(exit)
            {
                crate::zones::forget(self.world, id);
                let msg = ServerMessage::RebuildNormal {
                    region_x: x >> 3,
                    region_y: y >> 3,
                };
                self.send(id, "rebuild_normal", msg);
                self.teleport_player_from(
                    id,
                    x as i32,
                    y as i32,
                    Some(level_of(exit, 0) as i32),
                    from,
                );
            }
        }
        true
    }
}

fn instance_json(id: u32, i: &Instance) -> Json {
    let mut o = json!({ "playerId": id, "worldViewId": i.world_view, "baseX": i.base.0, "baseY": i.base.1 });
    if let Some(e) = &i.exit {
        o["exit"] = e.clone();
    }
    if let Some(s) = &i.shared {
        o["sharedGroup"] = json!(s);
    }
    o
}

pub(crate) fn ground_json(s: &kit_ground::Stack) -> Json {
    let mut o = json!({
        "stackId": s.id, "itemId": s.item_id, "quantity": s.quantity,
        "tile": { "x": s.tile.x, "y": s.tile.y, "level": s.tile.level },
        "worldViewId": s.world_view,
    });
    if s.skip_log {
        o["creditOnPickup"] = json!(false);
    }
    if let Some(owner) = s.owner {
        o["ownerId"] = json!(owner);
    }
    if let Some(st) = state_json(&s.state) {
        o["state"] = st;
    }
    o
}

fn scrypt_pin(pin: &str, salt: &str) -> HostResult<Vec<u8>> {
    let (log_n, r, p, len) = PIN_SCRYPT;
    let params = scrypt::Params::new(log_n, r, p, len).map_err(|e| e.to_string())?;
    let mut out = vec![0; len];
    scrypt::scrypt(pin.as_bytes(), salt.as_bytes(), &params, &mut out)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

/// Engine upkeep the host owns, once per tick before content's tick handlers: NPC lifetimes,
/// transient NPCs that died, temporary loc expiry, scripted walk steps and followers.
pub(crate) fn upkeep(host: &mut WorldHost) {
    let tick = host.tick;
    let w = &mut *host.world;
    let expired: Vec<u32> = w
        .content
        .npcs
        .iter()
        .filter(|&(&id, c)| {
            c.expires.is_some_and(|e| tick >= e)
                || (c.transient && crate::npcs::is_respawning(w, id))
        })
        .map(|(&id, _)| id)
        .collect();
    for id in expired {
        host.remove_npc(id);
    }
    let due: Vec<LocKey> = host
        .world
        .content
        .temp_locs
        .iter()
        .filter(|(_, c)| num(&c["expiresAtTick"]).is_some_and(|t| tick as i64 >= t))
        .map(|(&k, _)| k)
        .collect();
    for k in due {
        host.clear_temp_loc(k);
    }
    host.world.content.temp_loc_store.expire(tick as u32);
    drop_idle_shared_groups(host);
    walk_steps(host.world);
    follow(host);
}

/// Marks the shared groups no player in the world stands in, and drops those idle for
/// [`SHARED_GROUP_IDLE_MS`].
fn drop_idle_shared_groups(host: &mut WorldHost) {
    let w = &mut *host.world;
    if w.content.shared_instances.is_empty() {
        return;
    }
    let (tick, idle) = (host.tick, SHARED_GROUP_IDLE_MS.div_ceil(w.tick_ms.max(1)));
    let occupied: std::collections::BTreeSet<i64> = (w.content.instances.iter())
        .filter(|(id, _)| w.players.contains_key(id))
        .map(|(_, i)| i.world_view)
        .collect();
    let mut idle_groups = Vec::new();
    for (k, g) in w.content.shared_instances.iter_mut() {
        if occupied.contains(&g.world_view) {
            g.empty_since = None;
        } else if tick.saturating_sub(*g.empty_since.get_or_insert(tick)) >= idle {
            idle_groups.push(k.clone());
        }
    }
    for k in idle_groups {
        host.free_shared_group(&k);
    }
}

fn walk_steps(w: &mut World) {
    let ids: Vec<u32> = w.content.players.keys().copied().collect();
    for id in ids {
        let Some((handle, (x, y))) = w.content.players[&id].walk_step else {
            continue;
        };
        let Some(p) = w.players.get(&id) else {
            continue;
        };
        let arrived = (p.actor.tile_x, p.actor.tile_y) == (x, y);
        if arrived || !p.actor.has_path() {
            w.content.walk_steps.insert(handle, arrived);
            w.content.player(id).walk_step = None;
        }
    }
}

/// A companion is attached to its owner's scene, including while following is paused.
/// Run before NPC movement so old routes cannot take one final step after a transfer.
pub(crate) fn prepare_companions(host: &mut WorldHost) {
    let pairs: Vec<_> = host
        .world
        .content
        .npcs
        .iter()
        .filter_map(|(&id, c)| c.companion.map(|(owner, _)| (id, owner)))
        .collect();
    for (npc, owner) in pairs {
        let Some(p) = host.world.players.get(&owner).filter(|p| p.connected()) else {
            continue;
        };
        let (x, y, level) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
        let scope = host.world.content.interaction_scope(owner, None);
        let view = host.world.content.world_view(owner);
        let Some((_, _, npc_level)) = host.npc_tile(npc) else {
            continue;
        };
        let c = &host.world.content.npcs[&npc];
        let changed =
            c.world_view != view || npc_level != level || c.companion_scope != Some(scope);
        let paused = host
            .world
            .content
            .players
            .get(&owner)
            .is_some_and(|p| p.companion_paused_until > host.tick);
        if changed {
            host.world
                .content
                .retire_combat_lifetime(EntityRef::Npc(npc));
            let c = host.world.content.npcs.get_mut(&npc).unwrap();
            c.world_view = view;
            c.companion_scope = Some(scope);
            host.world.npcs.get_mut(&npc).unwrap().interaction = -1;
            {
                host.world.combat_routes.remove(&EntityRef::Npc(npc));
                if let Some(f) = host.world.combat.npcs.get_mut(&npc) {
                    f.target = None;
                    f.manual_spell = None;
                }
            }
            // last_tile can belong to the scene the owner just left.
            host.npc_teleport(npc, x, y, level);
        }
        if let Some(n) = host.world.npc_world.npcs.get_mut(&npc) {
            if paused {
                n.actor.clear_path();
            }
            // Companions have mobile homes; ordinary NPC recovery is unchanged.
            let (nx, ny, nl) = (n.actor.tile_x, n.actor.tile_y, n.actor.level);
            n.reanchor(nx, ny, nl);
            if let Some(meta) = host.world.npcs.get_mut(&npc) {
                meta.spawn.x = nx;
                meta.spawn.y = ny;
                meta.spawn.level = nl;
            }
        }
    }
}

/// Followers walk to the tile behind their owner when they fall out of reach.
fn follow(host: &mut WorldHost) {
    prepare_companions(host);
    let pairs: Vec<(u32, u32)> = host
        .world
        .content
        .npcs
        .iter()
        .filter_map(|(&n, c)| c.companion.map(|(o, _)| (n, o)))
        .filter(|&(_, o)| {
            host.world
                .content
                .players
                .get(&o)
                .is_none_or(|p| p.companion_paused_until <= host.tick)
        })
        .collect();
    for (npc, owner) in pairs {
        let Some(p) = host.world.players.get(&owner) else {
            continue;
        };
        let (px, py, pl) = (p.actor.tile_x, p.actor.tile_y, p.actor.level);
        let (lx, ly) = (p.actor.last_tile_x, p.actor.last_tile_y);
        let Some((nx, ny, nl)) = host.npc_tile(npc) else {
            continue;
        };
        let d = (nx - px).abs().max((ny - py).abs());
        if nl != pl || d > 12 {
            host.npc_teleport(npc, lx, ly, pl);
            continue;
        }
        if d <= 1 && (nx, ny) != (px, py) {
            continue;
        }
        let req = PathRequest {
            from_x: nx,
            from_y: ny,
            plane: nl,
            to_x: lx,
            to_y: ly,
            size: 1,
        };
        let scope = crate::entities::npc_collision_scope(host.world, npc);
        let w = &mut *host.world;
        let previous = w.collision.scope();
        w.collision.set_scope(scope);
        let path = w.paths.find_path_steps(&w.collision, &req, 8, None);
        w.collision.set_scope(previous);
        if let Ok(s) = path
            && let Some(n) = w.npc_world.npcs.get_mut(&npc)
        {
            n.actor.set_path(&s.steps, d > 2);
        }
    }
}

/// `PrayerSystem.applySelection`: the requested prayers in order, each refused when a level or
/// unlock is missing, each turning off the earlier ones it conflicts with.
fn select_prayers(
    world: &World,
    id: u32,
    requested: Vec<String>,
) -> (Vec<String>, Vec<(String, String)>) {
    let p = &world.players[&id];
    let mut next: Vec<String> = Vec::new();
    let mut errors = Vec::new();
    for name in requested {
        if next.contains(&name) {
            continue;
        }
        if let Some(def) = world.rules.prayers.get(&name) {
            let level = (def.requirements.iter())
                .find(|(skill, level, _)| {
                    p.record
                        .skills
                        .skills
                        .get(*skill)
                        .is_some_and(|s| s.base < *level)
                })
                .map(|r| &r.2);
            let unlock = (def.unlocks.iter())
                .find(|(varbit, min, _)| p.record.vars.varbit(&world.rules.items, *varbit) < *min)
                .map(|r| &r.2);
            if let Some(message) = level.or(unlock) {
                errors.push((name, message.clone()));
                continue;
            }
            next.retain(|o| {
                !world
                    .rules
                    .prayers
                    .get(o)
                    .is_some_and(|o| def.conflicts_with(o))
            });
        }
        next.push(name);
    }
    (next, errors)
}

/// One sound for one player, where they stand.
pub fn play_sound(world: &mut World, id: u32, sound: i64) {
    let msg = ServerMessage::Sound {
        sound_id: sound,
        x: None,
        y: None,
        level: None,
        loops: None,
        delay: None,
        radius: None,
        attenuation: None,
    };
    world.content.out(id).misc.push(("sound", msg));
}

pub fn send_combat_state(world: &mut World, id: u32) {
    let Some(p) = world
        .players
        .get(&id)
        .filter(|_| world.rules.features.combat)
    else {
        return;
    };
    let ids = &world.rules.ids;
    let style = p.record.vars.varp(ids.varps.attack_style);
    let weapon = p.record.equipment.worn(ids.slots.weapon);
    let category = (p.record.vars).varbit(&world.rules.items, ids.varbits.weapon_category);
    let (auto_retaliate, special) = (p.combat_rules.auto_retaliate, p.special_energy);
    let c = world.content.player(id);
    let msg = ServerMessage::Combat(wire::CombatState {
        weapon_category: category,
        weapon_item_id: Some(i64::from(weapon)),
        auto_retaliate,
        active_style: Some(style),
        active_prayers: c.prayers.clone(),
        active_spell_id: c.autocast.map(|(s, _)| s),
        special_energy: Some(special),
        special_activated: c.special_activated,
        quick_prayers: c.quick_prayers.clone(),
        quick_prayers_enabled: c.quick_prayers_enabled,
    });
    world.content.out(id).misc.push(("combat_state", msg));
}

/// Geometric adjacency may include solid target tiles, but instanced endpoints must exist.
fn adjacency_tiles_available(
    collision: &kit_world::CollisionWorld,
    from: (i64, i64),
    to: (i64, i64),
    plane: i32,
) -> bool {
    let scope = collision.scope();
    if scope.world_view.is_none() && scope.view.is_none() {
        return true;
    }
    [from, to].into_iter().all(|(x, y)| {
        let (Ok(x), Ok(y)) = (i32::try_from(x), i32::try_from(y)) else {
            return false;
        };
        collision.flag_at(x, y, plane).is_some_and(|f| f != -1)
    })
}

/// `deriveConnectedLocCollisionRect`: the loc-blocked tiles connected to the type's footprint,
/// searched over a square of its longer side, so a rotated loc reports its real extent.
fn loc_collision_rect(
    collision: &kit_world::CollisionWorld,
    (x, y, level): (i64, i64, i64),
    (w, h): (i64, i64),
) -> Option<(i64, i64, i64, i64)> {
    let span = w.max(h);
    let blocked = |tx: i64, ty: i64| {
        let mask = kit_world::flag::OBJECT | kit_world::flag::OBJECT_ROUTE_BLOCKER;
        (tx >= x && ty >= y && tx < x + span && ty < y + span)
            && collision
                .flag_at(tx as i32, ty as i32, level as i32)
                .is_some_and(|f| f & mask != 0)
    };
    let mut seen = std::collections::BTreeSet::new();
    let mut queue: Vec<(i64, i64)> = (x..x + w)
        .flat_map(|tx| (y..y + h).map(move |ty| (tx, ty)))
        .filter(|&(tx, ty)| blocked(tx, ty))
        .collect();
    seen.extend(queue.iter().copied());
    let (mut lo, mut hi) = ((i64::MAX, i64::MAX), (i64::MIN, i64::MIN));
    let mut i = 0;
    while let Some(&(cx, cy)) = queue.get(i) {
        i += 1;
        (lo, hi) = ((lo.0.min(cx), lo.1.min(cy)), (hi.0.max(cx), hi.1.max(cy)));
        for n in [(cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)] {
            if blocked(n.0, n.1) && seen.insert(n) {
                queue.push(n);
            }
        }
    }
    (!queue.is_empty()).then(|| (lo.0, lo.1, hi.0 - lo.0 + 1, hi.1 - lo.1 + 1))
}

/// Places a player at the end tick only while the original travel context remains valid.
/// Check each tick so an observed departure cannot regain authority by returning.
pub(crate) fn place_forced(world: &mut crate::World, id: u32, tick: u64) {
    let Some(c) = world.content.players.get(&id) else {
        return;
    };
    let Some(f) = c.forced_end else {
        return;
    };
    let valid = f.teleport_generation == Some(c.teleport_generation)
        && world.content.interaction_scope_valid(id, f.scope)
        && world.players.get(&id).is_some_and(|p| {
            (p.actor.tile_x, p.actor.tile_y) == f.from && Some(p.actor.level) == f.plane
        });
    if valid && tick < f.tick {
        return;
    }
    world.content.players.get_mut(&id).unwrap().forced_end = None;
    if valid {
        let p = world.players.get_mut(&id).unwrap();
        p.actor.clear_path();
        (p.actor.tile_x, p.actor.tile_y) = f.to;
    }
}

impl World {
    pub(crate) fn remove_npc(&mut self, id: u32) -> bool {
        let w = self;
        if w.npcs.remove(&id).is_none() {
            return false;
        }
        w.content
            .retired_npc_generations
            .insert(id, w.content.npcs.get(&id).map_or(0, |npc| npc.generation));
        w.content.retire_combat_lifetime(EntityRef::Npc(id));
        w.npc_world.despawn(id);
        for b in w.npc_regions.values_mut() {
            b.remove(&id);
        }
        w.npc_regions.retain(|_, b| !b.is_empty());
        {
            w.combat.npcs.remove(&id);
            w.combat_routes.remove(&EntityRef::Npc(id));
        }
        crate::npcs::forget(w, id);
        for p in w.players.values_mut() {
            if p.npc_combat == Some(id) {
                p.npc_combat = None;
            }
            if p.interaction == i64::from(id) {
                p.clear_interaction_target();
            }
        }
        for f in w.combat.players.values_mut() {
            if f.target == Some(EntityRef::Npc(id)) {
                f.target = None;
            }
        }
        if let Some(c) = w.content.npcs.remove(&id)
            && let Some((owner, _)) = c.companion
            && let Some(p) = w.content.players.get_mut(&owner)
        {
            p.companion = None;
        }
        for p in w.content.players.values_mut() {
            p.instance_npcs.remove(&id);
        }
        true
    }
}

#[cfg(test)]
mod loc_rect_tests {
    use kit_world::{CollisionSquare, CollisionWorld, flag};

    /// ENG-23: a 2x1 loc turned a quarter blocks 1x2; adjacency follows the blocked tiles.
    #[test]
    fn a_rotated_loc_reports_its_collision_rectangle() {
        let mut w = CollisionWorld::new();
        w.insert(50, 50, CollisionSquare::open(50, 50));
        for y in [3200, 3201] {
            w.temporary.add_flags(3200, y, 0, flag::OBJECT);
        }
        let rect = super::loc_collision_rect(&w, (3200, 3200, 0), (2, 1));
        assert_eq!(rect, Some((3200, 3200, 1, 2)));
        assert_eq!(super::loc_collision_rect(&w, (3210, 3210, 0), (2, 1)), None);
    }
}
