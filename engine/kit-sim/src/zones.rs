//! Zone state sync (OSRS `UPDATE_ZONE_FULL_FOLLOWS`): the world's loc changes per 8x8 zone,
//! and the revision of each zone every player last saw. A player whose view takes in a zone
//! they have not seen at its current revision gets a `zone_reset` and the zone's state.

use std::collections::{BTreeMap, BTreeSet};

use kit_protocol::wire::{ServerMessage, Tile};
use serde_json::{Value as Json, json};

use crate::dispatch::num;
use crate::world::{Outbox, World};

/// Loc updates reach players within this many tiles (a loaded map area is 104 x 104).
pub(crate) const LOC_VIEW_RADIUS: i64 = 64;

/// (world view, level, zone x, zone y).
pub type ZoneKey = (i64, i64, i64, i64);

pub(crate) fn zone((x, y): (i64, i64), level: i64, wv: i64) -> ZoneKey {
    (wv, level, x.div_euclid(8), y.div_euclid(8))
}

/// A change to `z` that the `live` players were just sent: they stay current, everyone else
/// resyncs when the zone is next in view.
pub(crate) fn changed(world: &mut World, z: ZoneKey, live: &[u32]) {
    let c = &mut world.content;
    let rev = c.zone_revs.entry(z).or_default();
    let old = *rev;
    *rev += 1;
    let new = *rev;
    for id in live {
        let seen = c.zone_seen.entry(*id).or_default().entry(z).or_default();
        if *seen == old {
            *seen = new;
        }
    }
}

fn in_view(z: ZoneKey, wv: i64, (x, y, level): (i64, i64, i64)) -> bool {
    let gap = |p: i64, zc: i64| (zc * 8 - p).max(p - (zc * 8 + 7)).max(0);
    z.0 == wv && z.1 == level && gap(x, z.2).max(gap(y, z.3)) <= LOC_VIEW_RADIUS
}

fn tile(v: &Json) -> Tile {
    Tile {
        x: num(&v["x"]).unwrap_or(0),
        y: num(&v["y"]).unwrap_or(0),
    }
}

/// A bound temporary overlay names the exact saved parent record. Only base
/// declarations may be parents; scoped overlays may independently select that base.
/// Used before lookup, collision composition and replay so stale overlays cannot
/// remain visible in one projection after their source changes in another.
pub(crate) fn named_base_source(world: &World, scope: (i64, i64, i64), name: &str) -> Option<Json> {
    let mut parents = Vec::new();
    for (key, parent) in &world.content.loc_changes {
        if (key.0, key.1) == (scope.0, scope.2) && parent["sourceKey"].as_str() == Some(name) {
            parents.push(json!(["shared", parent]));
        }
    }
    for (key, parent) in &world.content.temp_locs {
        if key.0 == scope.0
            && key.2 == scope.2
            && (key.1 == -1 || key.1 == scope.1)
            && parent["sourceKey"].as_str() == Some(name)
            && parent["targetSource"].is_null()
            && crate::entities::temporary_is_current(world, key.0, parent)
        {
            parents.push(json!(["temporary", parent]));
        }
    }
    for e in world
        .content
        .world_entities
        .values()
        .filter(|e| e.view == scope.0)
    {
        for loc in crate::entities::extra_locs(world, e) {
            if loc.level == scope.2 && loc.source_key.as_deref() == Some(name) {
                parents.push(crate::entities::extra_source(world, e, &loc)?.provenance);
            }
        }
    }
    if parents.len() == 1 {
        parents.pop()
    } else {
        None
    }
}

/// Geometry of a canonical base, without changing existing source encodings.
pub(crate) fn parent_geometry(parent: &Json) -> Option<(i64, (i64, i64), i64, i64)> {
    if parent[0] == "entity" {
        Some((
            num(&parent[4])?,
            (num(&parent[5])?, num(&parent[6])?),
            num(&parent[8])?,
            num(&parent[9])?,
        ))
    } else {
        let record = &parent[1];
        let at = if parent[0] == "shared" {
            &record["newTile"]
        } else {
            &record["tile"]
        };
        Some((
            num(&record["newId"])?,
            (num(&at["x"])?, num(&at["y"])?),
            num(&record["newShape"]).unwrap_or(crate::locations::DEFAULT_LOC_SHAPE),
            num(&record["newRotation"]).unwrap_or(0),
        ))
    }
}

fn temporary_source_is_current(world: &World, key: &crate::host::LocKey, record: &Json) -> bool {
    if !crate::entities::temporary_is_current(world, key.0, record) {
        return false;
    }
    if !record["privateSource"].is_null() {
        let revision = |owner| {
            world
                .content
                .loc_revisions
                .get(&(key.0, owner, key.2, key.3, key.4))
                .copied()
                .unwrap_or(0)
                .to_string()
        };
        return key.1 >= 0
            && record["order"].as_str() == Some(revision(key.1).as_str())
            && record["privateSharedRevision"].as_str() == Some(revision(-1).as_str());
    }
    if record["targetSource"].is_null() {
        return true;
    }
    let Some(name) = record["sourceKey"].as_str() else {
        return false;
    };
    let Some(provenance) = named_base_source(world, (key.0, key.1, key.2), name) else {
        return false;
    };
    provenance == record["targetSource"]
        && parent_geometry(&provenance).is_some_and(|(id, at, _, _)| {
            id > 0 && Some(id) == num(&record["oldId"]) && at == (key.3, key.4)
        })
}

/// Named additions precede shape overlays, matching renderer masks regardless
/// of arrival order. Within shape layers, anchors commute and shared precedes
/// private, ordered by each record's checkpointed write order. Checkpoints without one fall
/// back to their collision-store revisions and then a stable key.
pub(crate) fn temporary_layers(world: &World) -> Vec<(&crate::host::LocKey, &Json)> {
    let c = &world.content;
    let mut layers: Vec<_> = c
        .temp_locs
        .iter()
        .filter(|(key, record)| temporary_source_is_current(world, key, record))
        .collect();
    layers.sort_by_key(|(key, change)| {
        let store = if (key.0, key.1) == (-1, -1) {
            Some(&c.temp_loc_store)
        } else {
            c.scoped_temp_loc_stores.get(&(key.0, key.1))
        };
        let legacy_revision = store
            .and_then(|store| {
                store.revision(
                    num(&change["oldId"]).unwrap_or(0) as u32,
                    key.3 as i32,
                    key.4 as i32,
                    key.2 as i32,
                    num(&change["oldShape"]).unwrap_or(crate::locations::DEFAULT_LOC_SHAPE) as i32,
                )
            })
            .unwrap_or(0);
        let revision = change["order"]
            .as_str()
            .and_then(|value| value.parse::<u64>().ok())
            .unwrap_or(u64::from(legacy_revision));
        (
            change["sourceKey"].is_null(),
            key.0,
            key.1,
            key.2,
            key.3,
            key.4,
            revision,
            **key,
        )
    });
    layers
}

/// The messages that bring a client with the zone cleared to its current state.
fn geometry(
    world: &World,
    zones: &BTreeSet<ZoneKey>,
    player: u32,
    data: &mut crate::dispatch::Data,
) -> Vec<ServerMessage> {
    let c = &world.content;
    let mut msgs = Vec::new();
    for (&(wv, level, x, y, _), ch) in &c.loc_changes {
        let destination = tile(&ch["newTile"]);
        if zones.contains(&zone((x, y), level, wv))
            || zones.contains(&zone((destination.x, destination.y), level, wv))
        {
            let msg = ServerMessage::LocChange {
                old_id: num(&ch["oldId"]).unwrap_or(0),
                new_id: num(&ch["newId"]).unwrap_or(0),
                tile: tile(&ch["oldTile"]),
                level,
                old_rotation: num(&ch["oldRotation"]),
                new_rotation: num(&ch["newRotation"]),
                new_tile: Some(tile(&ch["newTile"])),
                new_shape: num(&ch["newShape"]),
                source_key: ch["sourceKey"].as_str().map(str::to_owned),
            };
            msgs.push(msg);
        }
    }
    for (&(wv, owner, level, x, y, _), ch) in temporary_layers(world) {
        if crate::entities::is_extra_overlay(ch)
            || !ch["privateSource"].is_null()
            || !zones.contains(&zone((x, y), level, wv))
            || (owner != -1 && owner != i64::from(player))
        {
            continue;
        }
        let (id, shape, rotation) = (
            num(&ch["newId"]).unwrap_or(0),
            num(&ch["newShape"]).unwrap_or(crate::locations::DEFAULT_LOC_SHAPE),
            num(&ch["newRotation"]).unwrap_or(0),
        );
        let tile = Tile { x, y };
        if let Some(name) = ch["sourceKey"].as_str() {
            msgs.push(ServerMessage::LocChange {
                old_id: 0,
                new_id: id,
                tile,
                level,
                old_rotation: None,
                new_rotation: Some(rotation),
                new_tile: None,
                new_shape: Some(shape),
                source_key: Some(name.to_owned()),
            });
            continue;
        }
        let old_shape = num(&ch["oldShape"]).unwrap_or(shape);
        if old_shape != shape {
            // A replacement in another shape layer must suppress its source
            // layer too; adding only the destination leaves the old geometry.
            msgs.push(ServerMessage::LocDel {
                tile: tile.clone(),
                level,
                shape: old_shape,
                rotation: num(&ch["oldRotation"]).unwrap_or(0),
            });
        }
        let msg = if id > 0 {
            ServerMessage::LocAddChange {
                loc_id: id,
                tile,
                level,
                shape,
                rotation,
            }
        } else {
            ServerMessage::LocDel {
                tile,
                level,
                shape,
                rotation,
            }
        };
        msgs.push(msg);
    }
    // Project bound overlays through their private declaration's packet, rather
    // than replaying a lower shape mask that the private base would overwrite.
    let bound: Vec<_> = temporary_layers(world)
        .into_iter()
        .filter(|(key, record)| {
            key.1 == i64::from(player)
                && !record["privateSource"].is_null()
                && crate::locations::LocationReader { world, data }.private_overlay_applies(
                    player,
                    key.0,
                    (key.3, key.4, key.2),
                    record,
                )
        })
        .collect();
    for (&(world_view, level, x, y, _), msg) in c.personal_locs.get(&player).into_iter().flatten() {
        let destination = match msg {
            ServerMessage::LocChange {
                new_tile: Some(to), ..
            } => (to.x, to.y),
            _ => (x, y),
        };
        if !zones.contains(&zone((x, y), level, world_view))
            && !zones.contains(&zone(destination, level, world_view))
        {
            continue;
        }
        let record = serde_json::to_value(msg).expect("location packet serializes");
        let overlay = bound.iter().find(|(key, change)| {
            key.0 == world_view && key.2 == level && change["privateSource"][1] == record
        });
        let mut projected = msg.clone();
        if let Some((_, change)) = overlay {
            let id = num(&change["newId"]).unwrap_or(0);
            let shape = num(&change["newShape"]).unwrap_or(crate::locations::DEFAULT_LOC_SHAPE);
            let rotation = num(&change["newRotation"]).unwrap_or(0);
            match &mut projected {
                ServerMessage::LocChange {
                    old_id,
                    new_id,
                    new_shape,
                    new_rotation,
                    ..
                } => {
                    if *old_id == 0 && id == 0 {
                        continue;
                    }
                    *new_id = id;
                    *new_shape = Some(shape);
                    *new_rotation = Some(rotation);
                }
                ServerMessage::LocAddChange {
                    loc_id,
                    tile,
                    level,
                    shape: layer,
                    rotation: facing,
                } => {
                    if id == 0 {
                        projected = ServerMessage::LocDel {
                            tile: tile.clone(),
                            level: *level,
                            shape: *layer,
                            rotation: *facing,
                        };
                    } else {
                        // Changing the displayed shape must still suppress the
                        // cache/shared layer owned by the original declaration.
                        if *layer != shape {
                            msgs.push(ServerMessage::LocDel {
                                tile: tile.clone(),
                                level: *level,
                                shape: *layer,
                                rotation: *facing,
                            });
                        }
                        *loc_id = id;
                        *layer = shape;
                        *facing = rotation;
                    }
                }
                _ => {}
            }
        }
        msgs.push(projected);
    }
    msgs
}

/// Animation messages also carry a loc identity. Never let an animation of a
/// lower/removed layer replace the viewer's explicit current location override.
fn animation_matches(messages: &[ServerMessage], animation: &ServerMessage) -> bool {
    let ServerMessage::LocAnim {
        loc_id,
        tile,
        level,
        shape,
        rotation,
        source_key,
        ..
    } = animation
    else {
        return false;
    };
    let mut visible = source_key.is_none(); // No override: the authored source is unchanged.
    for message in messages {
        match message {
            ServerMessage::LocChange {
                old_id,
                new_id,
                tile: from,
                level: plane,
                new_tile,
                new_rotation,
                new_shape,
                source_key: changed_source,
                ..
            } if plane == level => {
                let to = new_tile.as_ref().unwrap_or(from);
                if let Some(name) = source_key {
                    if let Some(changed) = changed_source {
                        if changed == name {
                            visible = to.x == tile.x
                                && to.y == tile.y
                                && new_id == loc_id
                                && new_shape.unwrap_or(crate::locations::DEFAULT_LOC_SHAPE)
                                    == *shape
                                && (new_rotation.unwrap_or(0) & 3) == (*rotation & 3);
                        }
                        continue;
                    }
                    // An unnamed replacement cannot become the selected named source.
                    if from.x == tile.x && from.y == tile.y && old_id == loc_id {
                        visible = false;
                    }
                    continue;
                }
                if from.x == tile.x && from.y == tile.y && old_id == loc_id {
                    visible = false;
                }
                if to.x == tile.x && to.y == tile.y && new_id == loc_id {
                    visible = new_rotation.is_none_or(|r| (r & 3) == (*rotation & 3))
                        && new_shape.is_none_or(|s| s == *shape);
                }
            }
            ServerMessage::LocAddChange {
                loc_id: current,
                tile: at,
                level: plane,
                shape: layer,
                rotation: facing,
                ..
            } if plane == level && at.x == tile.x && at.y == tile.y && layer == shape => {
                visible =
                    source_key.is_none() && current == loc_id && (*facing & 3) == (*rotation & 3)
            }
            ServerMessage::LocDel {
                tile: at,
                level: plane,
                shape: layer,
                ..
            } if plane == level && at.x == tile.x && at.y == tile.y && layer == shape => {
                visible = false
            }
            _ => {}
        }
    }
    visible
}

pub(crate) fn animation_visible(
    world: &World,
    z: ZoneKey,
    player: u32,
    animation: &ServerMessage,
    data: &mut crate::dispatch::Data,
) -> bool {
    animation_matches(
        &geometry(world, &BTreeSet::from([z]), player, data),
        animation,
    )
}

fn state(
    world: &World,
    zones: &BTreeSet<ZoneKey>,
    player: u32,
    data: &mut crate::dispatch::Data,
) -> Vec<ServerMessage> {
    let mut messages = geometry(world, zones, player, data);
    let animations: Vec<_> = world
        .content
        .loc_anims
        .iter()
        .filter_map(|(&key, message)| {
            let (wv, _, level, x, y, _) = key;
            (zones.contains(&zone((x, y), level, wv))
                && crate::legacy_animations::visible(world, data, player, key, message))
            .then(|| message.clone())
        })
        .collect();
    messages.extend(
        world
            .content
            .named_loc_anims
            .iter()
            .filter_map(|(key, animation)| {
                let ServerMessage::LocAnim { tile, level, .. } = &animation.message else {
                    return None;
                };
                (zones.contains(&zone((tile.x, tile.y), *level, key.0))
                    && crate::named_animations::visible(world, key, animation, player, data))
                .then(|| animation.message.clone())
            }),
    );
    messages.extend(animations);
    messages
        .into_iter()
        .map(|message| crate::legacy_animations::replay(world, &message))
        .collect()
}

/// A moved override belongs to both endpoint zones. Reset their connected
/// component together so clearing one endpoint cannot erase an already-replayed
/// move or leave a private destination layer unrestored.
fn connected_zones(world: &World, zones: &mut BTreeSet<ZoneKey>, player: u32) {
    loop {
        let before = zones.len();
        for (&(wv, level, x, y, _), change) in &world.content.loc_changes {
            let destination = tile(&change["newTile"]);
            let from = zone((x, y), level, wv);
            let to = zone((destination.x, destination.y), level, wv);
            if zones.contains(&from) || zones.contains(&to) {
                zones.insert(from);
                zones.insert(to);
            }
        }
        for (&(wv, level, x, y, _), msg) in world
            .content
            .personal_locs
            .get(&player)
            .into_iter()
            .flatten()
        {
            if let ServerMessage::LocChange {
                new_tile: Some(to), ..
            } = msg
            {
                let from = zone((x, y), level, wv);
                let to = zone((to.x, to.y), level, wv);
                if zones.contains(&from) || zones.contains(&to) {
                    zones.insert(from);
                    zones.insert(to);
                }
            }
        }
        if zones.len() == before {
            break;
        }
    }
}

/// Changed zones that may be in view of `at`, in key order: one range per zone column.
fn near(
    revs: &BTreeMap<ZoneKey, u64>,
    wv: i64,
    (x, y, level): (i64, i64, i64),
) -> impl Iterator<Item = (&ZoneKey, &u64)> {
    let r = LOC_VIEW_RADIUS;
    let ((x0, x1), (y0, y1)) = (
        ((x - r).div_euclid(8), (x + r).div_euclid(8)),
        ((y - r).div_euclid(8), (y + r).div_euclid(8)),
    );
    (x0..=x1).flat_map(move |zx| revs.range((wv, level, zx, y0)..=(wv, level, zx, y1)))
}

/// Resyncs every connected player's stale zones in view.
pub(crate) fn sync(world: &mut World, out: &mut Outbox, data: &mut crate::dispatch::Data) {
    let ids: Vec<u32> = world
        .players
        .values()
        .filter(|p| p.connected())
        .map(|p| p.id)
        .collect();
    for id in ids {
        let a = &world.players[&id].actor;
        let at = (i64::from(a.tile_x), i64::from(a.tile_y), i64::from(a.level));
        let wv = world.content.world_view(id);
        // Ordinary zone packets have no destination view. Entity geometry and
        // animations must be replayed through its explicit scene snapshot path.
        if world.content.world_entities.values().any(|e| e.view == wv) {
            continue;
        }
        let c = &world.content;
        let seen = c.zone_seen.get(&id);
        let mut stale: Vec<(ZoneKey, u64)> = near(&c.zone_revs, wv, at)
            .filter(|&(&z, &rev)| {
                in_view(z, wv, at) && seen.and_then(|s| s.get(&z)).copied().unwrap_or(0) != rev
            })
            .map(|(&z, &rev)| (z, rev))
            .collect();
        // Zones with only this player's own locs: stale until seen at all.
        let personal = c.personal_locs.get(&id).into_iter().flatten();
        let mut own: Vec<ZoneKey> = personal
            .flat_map(|(&(world_view, level, x, y, _), message)| {
                let mut zones = vec![zone((x, y), level, world_view)];
                if let ServerMessage::LocChange {
                    new_tile: Some(to), ..
                } = message
                {
                    zones.push(zone((to.x, to.y), level, world_view));
                }
                zones
            })
            .filter(|z| !c.zone_revs.contains_key(z) && in_view(*z, wv, at))
            .filter(|z| seen.is_none_or(|s| !s.contains_key(z)))
            .collect();
        own.dedup();
        stale.extend(own.into_iter().map(|z| (z, 0)));
        let mut zones: BTreeSet<_> = stale.into_iter().map(|(z, _)| z).collect();
        if zones.is_empty() {
            continue;
        }
        connected_zones(world, &mut zones, id);
        // All clears precede all geometry; shared changes precede private layers
        // across the entire component, independently of zone sort order.
        for z in &zones {
            out.send(
                id,
                "zone_reset",
                &ServerMessage::ZoneReset {
                    zone_x: z.2,
                    zone_y: z.3,
                    level: z.1,
                },
            );
        }
        for message in state(world, &zones, id, data) {
            out.send(id, "zone_state", &message);
        }
        for z in zones {
            let rev = world.content.zone_revs.get(&z).copied().unwrap_or(0);
            world
                .content
                .zone_seen
                .entry(id)
                .or_default()
                .insert(z, rev);
        }
    }
}

/// `player` left, or their client rebuilt its scene (an instance entered or left): nothing
/// is seen, so every changed zone in view is replayed.
pub(crate) fn forget(world: &mut World, player: u32) {
    world.content.zone_seen.remove(&player);
}
