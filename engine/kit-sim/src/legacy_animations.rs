//! Tile/shape animation requests flush after geometry, like named requests.
use crate::{
    dispatch::Data,
    host::LocKey,
    locations::LocationReader,
    world::{Outbox, World},
};
use kit_protocol::wire::ServerMessage;
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct PendingAnimation {
    pub viewer: u32,
    pub key: LocKey,
    pub message: ServerMessage,
    pub source: Json,
}

/// Capture live geometry plus scene/lifetime and scoped mutation revisions.
/// Delivery independently requires a resolved identity, including for old snapshots.
pub(crate) fn source(world: &World, data: &mut Data, viewer: u32, key: LocKey, id: i64) -> Json {
    let (wv, _, level, x, y, _) = key;
    let placement =
        LocationReader { world, data }.live_placement_in(viewer, wv, (x, y, level), id, None);
    json!({
        "placement":placement,
        "shared":world.content.loc_revisions.get(&(wv,-1,level,x,y)).copied().unwrap_or(0).to_string(),
        "personal":world.content.loc_revisions.get(&(wv,i64::from(viewer),level,x,y)).copied().unwrap_or(0).to_string(),
        "entity":world.content.entity_generations.get(&wv).map(u64::to_string),
        "mapping":crate::locations::scene_mapping(world,viewer,wv),
    })
}

/// Bind a persistent request to its authored scope without using viewer transforms.
pub(crate) fn persistent_source(
    world: &World,
    data: &mut Data,
    key: LocKey,
    message: &ServerMessage,
) -> Option<String> {
    let ServerMessage::LocAnim {
        loc_id,
        shape,
        rotation,
        ..
    } = message
    else {
        return None;
    };
    let owner = if key.1 == -1 {
        u32::MAX
    } else {
        u32::try_from(key.1).ok()?
    };
    let source = LocationReader { world, data }.animation_source_in(
        owner,
        key.0,
        (key.3, key.4, key.2),
        *loc_id,
    );
    if source["shape"].as_i64() != Some(*shape)
        || source["rotation"].as_i64().map(|r| r & 3) != Some(*rotation & 3)
    {
        return None;
    }
    // Persist a compact fingerprint, not another full copy of the scene template.
    Some(kit_core::hex(&Sha256::digest(
        serde_json::to_vec(&source).expect("animation provenance serializes"),
    )))
}

fn geometry_visible(
    world: &World,
    data: &mut Data,
    viewer: u32,
    key: LocKey,
    message: &ServerMessage,
) -> bool {
    let ServerMessage::LocAnim {
        loc_id,
        tile,
        level,
        shape,
        rotation,
        ..
    } = message
    else {
        return false;
    };
    if (key.1 != -1 && key.1 != i64::from(viewer))
        || !crate::zones::animation_visible(
            world,
            crate::zones::zone((tile.x, tile.y), *level, key.0),
            viewer,
            message,
            data,
        )
    {
        return false;
    }
    if matches!(
        message,
        ServerMessage::LocAnim {
            persistent: true,
            ..
        }
    ) {
        let Some(saved) = world.content.loc_anim_sources.get(&key) else {
            return false;
        };
        if persistent_source(world, data, key, message).as_ref() != Some(saved) {
            return false;
        }
    }
    let Ok(id) = i32::try_from(*loc_id) else {
        return false;
    };
    let mut reader = LocationReader { world, data };
    if reader.transformed_loc(viewer, id).is_none() {
        return false;
    }
    let placement =
        reader.live_placement_in(viewer, key.0, (tile.x, tile.y, *level), *loc_id, None);
    placement["identity"].is_string()
        && placement["shape"].as_i64() == Some(*shape)
        && placement["rotation"].as_i64().map(|r| r & 3) == Some(*rotation & 3)
}

/// Use the same effective layers and private precedence for live delivery and replay.
pub(crate) fn visible(
    world: &World,
    data: &mut Data,
    viewer: u32,
    key: LocKey,
    message: &ServerMessage,
) -> bool {
    if !geometry_visible(world, data, viewer, key, message) {
        return false;
    }
    let private = (key.0, i64::from(viewer), key.2, key.3, key.4, key.5);
    key.1 != -1
        || !world
            .content
            .loc_anims
            .get(&private)
            .is_some_and(|message| geometry_visible(world, data, viewer, private, message))
}

pub(crate) fn flush(world: &mut World, out: &mut Outbox, data: &mut Data) {
    let pending = std::mem::take(&mut world.content.pending_legacy_loc_anims);
    let mut selected = std::collections::BTreeMap::new();
    for play in pending {
        let (wv, owner, level, x, y, shape) = play.key;
        if !world
            .players
            .get(&play.viewer)
            .is_some_and(|p| p.connected())
            || (world.content.world_view(play.viewer) != wv
                && !crate::entities::watchers(world, wv).contains(&play.viewer))
        {
            continue;
        }
        let ServerMessage::LocAnim { loc_id, .. } = &play.message else {
            continue;
        };
        if source(world, data, play.viewer, play.key, *loc_id) != play.source
            || !visible(world, data, play.viewer, play.key, &play.message)
        {
            continue;
        }
        let key = (play.viewer, wv, level, x, y, shape);
        if owner == -1
            && selected
                .get(&key)
                .is_some_and(|p: &PendingAnimation| p.key.1 != -1)
        {
            continue;
        }
        selected.insert(key, play);
    }
    for play in selected.into_values() {
        send_after_geometry(world, out, play.viewer, &play.message);
    }
}

/// A persistent request may already have been replayed by this tick's scene
/// rebuild. Do not send it twice, but never coalesce across a geometry reset or
/// without a request clock (a message without one cannot establish request identity).
pub(crate) fn send_after_geometry(
    world: &World,
    out: &mut Outbox,
    viewer: u32,
    message: &ServerMessage,
) {
    let message = replay(world, message);
    if matches!(&message, ServerMessage::LocAnim { clock: Some(_), .. })
        && out.players.get(&viewer).is_some_and(|messages| {
            messages
                .iter()
                .rev()
                .take_while(|sent| {
                    !matches!(
                        sent.msg,
                        ServerMessage::ZoneReset { .. } | ServerMessage::RebuildWorldentity { .. }
                    )
                })
                .any(|sent| sent.msg == message)
        })
    {
        return;
    }
    out.send(viewer, "loc_anim", &message);
}

/// Replays retain request identity; elapsed simulation time is derived at delivery.
pub(crate) fn replay(world: &World, message: &ServerMessage) -> ServerMessage {
    let mut message = message.clone();
    if let ServerMessage::LocAnim {
        clock: Some(clock), ..
    } = &mut message
    {
        clock.elapsed_ms = world
            .tick
            .saturating_sub(clock.started_tick)
            .saturating_mul(world.tick_ms);
    }
    message
}
