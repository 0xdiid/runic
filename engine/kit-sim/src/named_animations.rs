//! Persistent animations bind to one named declaration, independently of tile/shape slots.
use crate::dispatch::Data;
use crate::world::{Outbox, World};
use kit_protocol::wire::ServerMessage;
use serde_json::{Value as Json, json};

pub(crate) type Key = (i64, i64, i64, String); // world, animation owner or -1, plane, name

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct NamedAnimation {
    pub message: ServerMessage,
    pub source: Json,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct PendingAnimation {
    pub viewer: u32,
    pub key: Key,
    pub animation: NamedAnimation,
}

/// Final geometry resets must precede play requests, including non-persistent ones.
pub(crate) fn flush(world: &mut World, out: &mut Outbox, data: &mut Data) {
    let pending = std::mem::take(&mut world.content.pending_named_loc_anims);
    let mut selected = std::collections::BTreeMap::new();
    for play in pending {
        if !world
            .players
            .get(&play.viewer)
            .is_some_and(|p| p.connected())
            || !visible(world, &play.key, &play.animation, play.viewer, data)
        {
            continue;
        }
        if world.content.world_view(play.viewer) != play.key.0
            && !crate::entities::watchers(world, play.key.0).contains(&play.viewer)
        {
            continue;
        }
        let key = (play.viewer, play.key.0, play.key.2, play.key.3.clone());
        if play.key.1 == -1
            && selected
                .get(&key)
                .is_some_and(|previous: &PendingAnimation| previous.key.1 != -1)
        {
            continue;
        }
        selected.insert(key, play);
    }
    for play in selected.into_values() {
        crate::legacy_animations::send_after_geometry(
            world,
            out,
            play.viewer,
            &play.animation.message,
        );
    }
}

/// Capture canonical ownership and the complete record, including temporary ownership tokens.
/// A shared request cannot borrow a private source; a personal request may target either.
pub(crate) fn source(world: &World, key: &Key) -> Option<Json> {
    let mut candidates = Vec::new();
    for (k, record) in &world.content.loc_changes {
        if k.0 == key.0 && k.1 == key.2 && record["sourceKey"].as_str() == Some(&key.3) {
            candidates.push(json!({"owner":-1,"kind":"shared","key":k,"record":record}));
        }
    }
    for (k, record) in &world.content.temp_locs {
        if k.0 == key.0
            && k.2 == key.2
            && (k.1 == -1 || k.1 == key.1)
            && record["sourceKey"].as_str() == Some(&key.3)
            && record["targetSource"].is_null()
            && crate::entities::temporary_is_current(world, k.0, record)
        {
            candidates.push(json!({"owner":k.1,"kind":"temporary","key":k,"record":record}));
        }
    }
    for entity in world
        .content
        .world_entities
        .values()
        .filter(|e| e.view == key.0)
    {
        for loc in crate::entities::extra_locs(world, entity) {
            if loc.level == key.2 && loc.source_key.as_deref() == Some(&key.3) {
                let mut source = json!({"owner":-1,"kind":"entity","record":loc});
                if let Some(revision) =
                    world
                        .content
                        .entity_source_revisions
                        .get(&(key.0, key.2, key.3.clone()))
                {
                    source["revision"] = json!(revision.to_string());
                }
                candidates.push(source);
            }
        }
    }
    if candidates.len() == 1 {
        let mut source = candidates.pop()?;
        for (k, record) in crate::zones::temporary_layers(world) {
            if k.0 == key.0
                && k.2 == key.2
                && (k.1 == -1 || k.1 == key.1)
                && record["sourceKey"].as_str() == Some(&key.3)
                && !record["targetSource"].is_null()
            {
                source = json!({"owner":k.1,"kind":"temporary","key":k,"record":record});
            }
        }
        if let Some(generation) = world.content.entity_generations.get(&key.0) {
            source["entityGeneration"] = json!(generation.to_string());
        }
        Some(source)
    } else {
        None
    }
}

pub(crate) fn visible(
    world: &World,
    key: &Key,
    animation: &NamedAnimation,
    viewer: u32,
    data: &mut Data,
) -> bool {
    matches_source(world, key, animation, viewer, data, true)
}

fn matches_source(
    world: &World,
    key: &Key,
    animation: &NamedAnimation,
    viewer: u32,
    data: &mut Data,
    require_visible: bool,
) -> bool {
    if key.1 != -1 && key.1 != i64::from(viewer) {
        return false;
    }
    if source(world, key).as_ref() != Some(&animation.source) {
        return false;
    }
    if key.1 == -1 && viewer != u32::MAX {
        let personal_key = (key.0, i64::from(viewer), key.2, key.3.clone());
        if source(world, &personal_key).as_ref() != Some(&animation.source) {
            return false;
        }
        if world
            .content
            .named_loc_anims
            .get(&personal_key)
            .is_some_and(|personal| visible(world, &personal_key, personal, viewer, data))
        {
            return false;
        }
    }
    let ServerMessage::LocAnim {
        tile,
        level,
        loc_id,
        shape,
        rotation,
        ..
    } = &animation.message
    else {
        return false;
    };
    // A spectator uses the animated scene's mapping and their own variables,
    // never the cache geometry of the world they happen to be standing in.
    // A disconnected owner may no longer have a scene mapping. Preserve its
    // canonical declaration for retention, but never use that fallback to deliver.
    let mapped = key.0 == -1 || crate::locations::scene_mapping(world, viewer, key.0).is_some();
    if (viewer != u32::MAX && (require_visible || mapped))
        || animation.source["kind"] == "entity"
        || crate::entities::is_extra_overlay(&animation.source["record"])
    {
        let mut reader = crate::locations::LocationReader { world, data };
        let placement = if require_visible && viewer != u32::MAX {
            reader.live_placement_in(
                viewer,
                key.0,
                (tile.x, tile.y, *level),
                *loc_id,
                Some(&key.3),
            )
        } else {
            reader.animation_geometry_in(
                viewer,
                key.0,
                (tile.x, tile.y, *level),
                *loc_id,
                Some(&key.3),
            )
        };
        return placement["id"].as_i64() == Some(*loc_id)
            && placement["shape"].as_i64() == Some(*shape)
            && placement["rotation"].as_i64().map(|r| r & 3) == Some(*rotation & 3);
    }
    crate::zones::animation_visible(
        world,
        crate::zones::zone((tile.x, tile.y), *level, key.0),
        viewer,
        &animation.message,
        data,
    )
}

pub(crate) fn prune(world: &mut World, data: &mut Data) {
    let stale: Vec<_> = world
        .content
        .named_loc_anims
        .iter()
        .filter_map(|(key, animation)| {
            // Shared state is tested without any player's private masks. Delivery still
            // checks each viewer, so a private mask cannot retire another viewer's state.
            let viewer = if key.1 == -1 { u32::MAX } else { key.1 as u32 };
            // Viewer variables may hide a source without ending its lifetime.
            (!matches_source(world, key, animation, viewer, data, false)).then(|| key.clone())
        })
        .collect();
    for key in stale {
        world.content.named_loc_anims.remove(&key);
    }
}

pub(crate) fn retire_shared(world: &mut World, view: i64, plane: i64, name: &str) {
    world.content.pending_named_loc_anims.retain(|play| {
        !(play.key.0 == view
            && play.key.2 == plane
            && play.key.3 == name
            && play.animation.source["owner"] == json!(-1))
    });
    world.content.named_loc_anims.retain(|key, animation| {
        !(key.0 == view
            && key.2 == plane
            && key.3 == name
            && animation.source["owner"] == json!(-1))
    });
}
