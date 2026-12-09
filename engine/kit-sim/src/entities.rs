//! World entities: moving sub-worlds (a boat) with their own world view, scene, deck
//! collision and pose. Keyed by (owner, index), content's name for it; each takes a world
//! view unique in the world (OSRS: the entity index), which the client keys it by. A player in
//! that view stands in its owner's entity (or the one it boarded); its tile is in the entity's
//! local frame, so it moves with the entity.

use kit_content::HostResult;
use kit_protocol::wire::{
    ServerMessage, WorldEntityBuildArea, WorldEntityLoc, WorldEntityNpc, WorldEntityPose,
    WorldEntitySpawn, WorldEntityUpdate,
};
use kit_world::ViewCollision;
use serde_json::{Value as Json, json};

use crate::dispatch::{Args, Data, NULL, WorldHost, num};
use crate::world::{Outbox, World};
use crate::zones::LOC_VIEW_RADIUS;

/// Fine units per tile and orientation units per half turn (the client's pose format).
const FINE: i64 = 128; // format: client fine coordinates
const HALF_TURN: f64 = 1024.0; // format: 2048 orientation units a turn

pub type Pose = WorldEntityPose;
/// An entity a client shows, by (owner, index), with the pose it was last sent.
pub type Shown = ((u32, i64), Pose);
/// A rectangle (min x, min y, max x, max y).
type Rect = (i64, i64, i64, i64);

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct WorldEntity {
    /// The world view (the client's entity index), unique among live entities.
    #[serde(default)]
    pub view: i64,
    pub config_id: i64,
    pub size_x: i64,
    pub size_z: i64,
    pub draw_mode: i64,
    /// The local frame's home tile: a pose of `anchor * 128` at orientation 0 is the identity.
    pub anchor: (i64, i64),
    pub base_plane: i64,
    pub template: Vec<Vec<Vec<i64>>>,
    /// The template's XTEA keys, as its scene sends them.
    #[serde(default)]
    pub xtea_keys: Vec<Vec<i64>>,
    pub build_areas: Vec<WorldEntityBuildArea>,
    pub locs: Vec<WorldEntityLoc>,
    pub npcs: Vec<WorldEntityNpc>,
    pub pose: Pose,
    /// The last move was a set (a jump), not a glide.
    pub snapped: bool,
    /// Walkable local tiles `(level, x, y)`; the rest of the view is blocked.
    pub deck: Vec<(i64, i64, i64)>,
    /// The hull about the pose in fine units: (min x, min z, max x, max z).
    pub hull: Option<Rect>,
    /// Where the hull may go. `None`: anywhere.
    pub water: Option<Water>,
}

/// Where a hull may go: on tiles without `block` collision flags, inside one of `areas`
/// (world rectangles; none means anywhere) and, when `textures` names any, over level-0
/// floor overlays with one of those textures, clear of a cut tile's uncovered part.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Water {
    pub areas: Vec<Rect>,
    pub textures: Vec<u16>,
    pub block: i64,
}

/// The collision view key of an entity.
fn view_key((owner, index): (u32, i64)) -> i64 {
    (i64::from(owner) << 32) | (index & 0xffff_ffff)
}

/// The entity player `id` stands in, if any.
pub(crate) fn entity_of(world: &World, id: u32) -> Option<(u32, i64)> {
    let c = &world.content;
    let wv = c.world_view(id);
    if wv == -1 {
        return None;
    }
    let owner = c.aboard.get(&id).copied().unwrap_or(id);
    (c.world_entities
        .range((owner, i64::MIN)..=(owner, i64::MAX)))
    .find(|(_, e)| e.view == wv)
    .map(|(k, _)| *k)
}

/// The view a new entity takes: content's `index` when free, else the next free one below
/// the instance views.
// ponytail: linear scan per candidate, an allocator if worlds hold thousands of entities.
fn free_view(world: &World, index: i64) -> Option<i64> {
    let used = |v: i64| {
        world.content.world_entities.values().any(|e| e.view == v)
            || world.content.entity_generations.get(&v) == Some(&u64::MAX)
    };
    let first = crate::services::FIRST_INSTANCE_VIEW;
    (index.max(0)..first)
        .chain(0..index.clamp(0, first))
        .find(|&v| !used(v))
}

/// The persistent loc animations in `view` that `id` may see, for a scene it just loaded.
fn loc_anims(
    world: &World,
    view: i64,
    id: u32,
    data: &mut crate::dispatch::Data,
) -> Vec<ServerMessage> {
    (world.content.loc_anims.iter())
        .filter(|(k, message)| {
            k.0 == view && crate::legacy_animations::visible(world, data, id, **k, message)
        })
        .map(|(_, m)| m.clone())
        .collect::<Vec<_>>()
        .into_iter()
        .chain(
            world
                .content
                .named_loc_anims
                .iter()
                .filter(|(key, animation)| {
                    key.0 == view
                        && crate::named_animations::visible(world, key, animation, id, data)
                })
                .map(|(_, animation)| animation.message.clone()),
        )
        .map(|message| crate::legacy_animations::replay(world, &message))
        .collect()
}

/// Players showing the entity in world view `view` without standing in it.
pub(crate) fn watchers(world: &World, view: i64) -> Vec<u32> {
    let c = &world.content;
    (c.entity_views.iter())
        .filter(|&(&p, shown)| {
            c.world_view(p) != view
                && shown
                    .iter()
                    .any(|(k, _)| c.world_entities.get(k).is_some_and(|e| e.view == view))
        })
        .map(|(&p, _)| p)
        .collect()
}

/// The same eligibility used by entity sync, including scenes first shown this tick.
fn visible_to(world: &World, id: u32, key: (u32, i64)) -> bool {
    key.0 == id
        || entity_of(world, id) == Some(key)
        || map_tile(world, id).is_some_and(|(x, y)| {
            let pose = world.content.world_entities[&key].pose;
            (pose.x / FINE - x).abs().max((pose.z / FINE - y).abs()) <= LOC_VIEW_RADIUS
        })
}

pub(crate) fn animation_viewers(world: &World, view: i64) -> Vec<u32> {
    let Some((&key, _)) = world
        .content
        .world_entities
        .iter()
        .find(|(_, e)| e.view == view)
    else {
        return Vec::new();
    };
    world
        .players
        .values()
        .filter(|p| p.connected() && visible_to(world, p.id, key))
        .map(|p| p.id)
        .collect()
}

/// A local tile's world tile at the entity's pose.
fn world_tile_of(e: &WorldEntity, (x, y): (i64, i64)) -> (i64, i64) {
    let (fx, fz) = (
        ((x - e.anchor.0) * FINE) as f64,
        ((y - e.anchor.1) * FINE) as f64,
    );
    let (wx, wz) = to_world(&e.pose, fx, fz);
    let tile = |f: f64| (f / FINE as f64).round() as i64;
    (tile(wx), tile(wz))
}

/// Where player `id` is on the map: carried by its entity, else its tile in the overworld
/// view; `None` in any other view.
fn map_tile(world: &World, id: u32) -> Option<(i64, i64)> {
    let a = &world.players.get(&id)?.actor;
    let tile = (i64::from(a.tile_x), i64::from(a.tile_y));
    match entity_of(world, id) {
        Some(k) => Some(world_tile_of(&world.content.world_entities[&k], tile)),
        None => (world.content.world_view(id) == -1).then_some(tile),
    }
}

fn template_centre(e: &WorldEntity) -> (i64, i64) {
    (e.template.iter())
        .filter_map(|p| p.get(6).and_then(|r| r.get(6)).filter(|&&c| c != -1))
        .next()
        .map_or((e.anchor.0 >> 3, e.anchor.1 >> 3), |&c| {
            ((c >> 14) & 0x3ff, (c >> 3) & 0x7ff) // format: packed template chunk
        })
}

pub(crate) fn reserves_source(world: &World, view: i64, level: i64, name: &str) -> bool {
    world
        .content
        .entity_source_revisions
        .contains_key(&(view, level, name.to_owned()))
        || world.content.world_entities.values().any(|e| {
            e.view == view
                && extra_locs(world, e)
                    .iter()
                    .any(|loc| loc.level == level && loc.source_key.as_deref() == Some(name))
        })
}

/// Normalize old checkpoints at the read boundary; new authoring is always deck-relative.
pub(crate) fn extra_locs(world: &World, e: &WorldEntity) -> Vec<WorldEntityLoc> {
    if world.content.entity_deck_locs.contains(&e.view) {
        return e.locs.clone();
    }
    let (cx, cy) = template_centre(e);
    let width = e.template.first().map_or(13, Vec::len) as i64 * 8;
    let height = e
        .template
        .first()
        .and_then(|p| p.first())
        .map_or(13, Vec::len) as i64
        * 8;
    e.locs
        .iter()
        .filter_map(|loc| {
            Some(WorldEntityLoc {
                x: loc
                    .x
                    .checked_sub((cx - 6).checked_mul(8)?)?
                    .checked_add(e.anchor.0.checked_sub(width / 2)?)?,
                y: loc
                    .y
                    .checked_sub((cy - 6).checked_mul(8)?)?
                    .checked_add(e.anchor.1.checked_sub(height / 2)?)?,
                level: loc.level.checked_sub(e.base_plane)?,
                ..loc.clone()
            })
        })
        .collect()
}

/// Authored coordinates inside an entity's finite scene, including relative planes.
pub(crate) fn valid_loc_tile(e: &WorldEntity, level: i64, at: (i64, i64)) -> bool {
    let width = e.template.first().map_or(13, Vec::len) as i64 * 8;
    let height = e
        .template
        .first()
        .and_then(|p| p.first())
        .map_or(13, Vec::len) as i64
        * 8;
    level
        .checked_add(e.base_plane)
        .is_some_and(|p| (0..4).contains(&p))
        && e.anchor
            .0
            .checked_sub(width / 2)
            .and_then(|b| at.0.checked_sub(b))
            .is_some_and(kit_world::in_scene_interior)
        && e.anchor
            .1
            .checked_sub(height / 2)
            .and_then(|b| at.1.checked_sub(b))
            .is_some_and(kit_world::in_scene_interior)
}

/// Canonical baseline provenance shared by lookup and source-selected overlays.
pub(crate) fn extra_source(
    world: &World,
    e: &WorldEntity,
    loc: &WorldEntityLoc,
) -> Option<crate::locations::LiveLoc> {
    Some(crate::locations::LiveLoc::entity(
        kit_world::LocPlacement {
            id: i32::try_from(loc.id).ok()?,
            x: i32::try_from(loc.x).ok()?,
            y: i32::try_from(loc.y).ok()?,
            level: i32::try_from(loc.level).ok()?,
            shape: i32::try_from(loc.shape).ok()?,
            rotation: (loc.rotation & 3) as i32,
        },
        loc.source_key.clone(),
        e.view,
        *world.content.entity_generations.get(&e.view).unwrap_or(&0),
        loc.source_key.as_ref().and_then(|name| {
            world
                .content
                .entity_source_revisions
                .get(&(e.view, loc.level, name.clone()))
                .copied()
        }),
    ))
}

/// Records rendered as post-bridge entity extras rather than template geometry.
pub(crate) fn is_extra_overlay(record: &Json) -> bool {
    if !record["privateSource"].is_null() {
        return record["privateExtra"].as_bool() == Some(true);
    }
    (!record["entityGeneration"].is_null() && record["sourceKey"].is_string())
        || record["targetSource"][0] == "entity"
        || (record["targetSource"][0] == "temporary"
            && !record["targetSource"][1]["entityGeneration"].is_null())
}

/// New temporary declarations belong to one entity lifetime. Records without the
/// marker require explicit retirement or reauthoring on migration.
pub(crate) fn temporary_is_current(world: &World, view: i64, record: &Json) -> bool {
    if record["entityGeneration"].is_null() {
        return true;
    }
    let Some(generation) = record["entityGeneration"]
        .as_str()
        .and_then(|s| s.parse::<u64>().ok())
    else {
        return false;
    };
    world
        .content
        .world_entities
        .values()
        .any(|e| e.view == view)
        && generation == *world.content.entity_generations.get(&view).unwrap_or(&0)
}

fn retire_template_changes(world: &mut World, view: i64) -> bool {
    let before = world.content.loc_changes.len();
    world.content.loc_changes.retain(|k, _| k.0 != view);
    let mut retired = before != world.content.loc_changes.len();
    for changes in world.content.personal_locs.values_mut() {
        let before = changes.len();
        changes.retain(|k, _| k.0 != view);
        retired |= before != changes.len();
    }
    retired
}

fn retire_temporary_additions(world: &mut World, view: i64) -> bool {
    let before = world.content.temp_locs.len();
    let mut retired = Vec::new();
    world.content.temp_locs.retain(|k, c| {
        let keep = k.0 != view;
        if !keep && c["sourceKey"].is_null() {
            retired.push((
                *k,
                num(&c["oldId"]).unwrap_or(0),
                num(&c["oldShape"]).unwrap_or(crate::locations::DEFAULT_LOC_SHAPE),
            ));
        }
        keep
    });
    for (key, old, shape) in &retired {
        if let Some(store) = world
            .content
            .scoped_temp_loc_stores
            .get_mut(&(key.0, key.1))
        {
            store.clear(
                *old as u32,
                key.3 as i32,
                key.4 as i32,
                key.2 as i32,
                Some(*shape as i32),
            );
        }
    }
    world
        .content
        .scoped_temp_loc_stores
        .retain(|_, store| !store.is_empty());
    before != world.content.temp_locs.len()
}

/// Exact keys whose authored root is an unnamed entity extra. Keep their
/// post-bridge geometry out of template projection and generic collision.
#[allow(clippy::type_complexity)]
pub(crate) fn extra_edit_roots(
    world: &World,
    data: &mut Data,
) -> std::collections::BTreeSet<(i64, (i64, i64, i64, i64, i64))> {
    let keys: std::collections::BTreeSet<_> = world
        .content
        .loc_changes
        .keys()
        .map(|k| (-1, *k))
        .chain(
            world
                .content
                .personal_locs
                .iter()
                .flat_map(|(&owner, records)| records.keys().map(move |k| (i64::from(owner), *k))),
        )
        .filter(|(_, k)| k.4 > 0)
        .collect();
    let mut result = std::collections::BTreeSet::new();
    for e in world.content.world_entities.values() {
        for loc in extra_locs(world, e)
            .into_iter()
            .filter(|l| l.source_key.is_none())
        {
            for &(owner, key) in &keys {
                if (key.0, key.1, key.2, key.3) != (e.view, loc.level, loc.x, loc.y)
                    || !i32::try_from(loc.id).is_ok_and(|id| data.loc_matches(id, key.4))
                {
                    continue;
                }
                let private_base = u32::try_from(owner)
                    .ok()
                    .and_then(|p| world.content.personal_locs.get(&p))
                    .is_some_and(|records| {
                        records.iter().any(|(k,m)| {
                        (k.0,k.1,k.2,k.3)==(key.0,key.1,key.2,key.3)
                        && matches!(m,ServerMessage::LocAddChange {loc_id,..} if *loc_id==key.4)
                    })
                    });
                if !private_base {
                    result.insert((owner, key));
                }
            }
        }
    }
    result
}

/// Entity extras use the same source reducer as interaction lookup. The viewer
/// selects private ownership; appearance transforms remain the client's concern.
fn visible_extras(
    world: &World,
    e: &WorldEntity,
    owner: i64,
    data: &mut Data,
) -> Vec<WorldEntityLoc> {
    let baseline = extra_locs(world, e);
    let layers = crate::zones::temporary_layers(world);
    let roots = extra_edit_roots(world, data);
    let shared: Vec<_> = world
        .content
        .loc_changes
        .iter()
        .filter(|(k, _)| k.0 == e.view && roots.contains(&(-1, **k)))
        .collect();
    let personal: Vec<_> = u32::try_from(owner)
        .ok()
        .and_then(|p| world.content.personal_locs.get(&p))
        .into_iter()
        .flatten()
        .filter(|(k, message)| {
            k.0 == e.view
                && (roots.contains(&(owner, **k))
                    || matches!(
                        message,
                        ServerMessage::LocAddChange { .. } | ServerMessage::LocDel { .. }
                    ))
        })
        .collect();
    if shared.is_empty()
        && personal.is_empty()
        && !layers
            .iter()
            .any(|(k, _)| k.0 == e.view && (k.1 == -1 || k.1 == owner))
    {
        return baseline;
    }
    let mut result = Vec::new();
    let planes: std::collections::BTreeSet<_> = baseline
        .iter()
        .map(|l| l.level)
        .chain(
            layers
                .iter()
                .filter(|(k, _)| k.0 == e.view && (k.1 == -1 || k.1 == owner))
                .map(|(k, _)| k.2),
        )
        .collect();
    for plane in planes {
        let sources: Vec<_> = baseline
            .iter()
            .filter(|l| l.level == plane)
            .filter_map(|l| extra_source(world, e, l))
            .collect();
        let overlays = layers
            .iter()
            .filter(|(k, _)| k.0 == e.view && k.2 == plane && (k.1 == -1 || k.1 == owner))
            .map(|(k, c)| ((k.3 as i32, k.4 as i32), (*c).clone()));
        let composed = crate::locations::compose_sources(
            sources.clone(),
            plane as i32,
            shared
                .iter()
                .filter(|(k, _)| k.1 == plane)
                .map(|(_, c)| (*c).clone()),
            overlays,
            personal
                .iter()
                .filter(|(k, _)| k.1 == plane)
                .map(|(k, c)| ((k.2 as i32, k.3 as i32), (*c).clone())),
            |id, requested| data.loc_matches(id, requested),
        )
        .unwrap_or(sources);
        result.extend(
            composed
                .into_iter()
                .filter(|p| {
                    p.id > 0
                        && p.provenance[0] != "personal-shape"
                        && (p.provenance[0] != "temporary" || is_extra_overlay(&p.provenance[1]))
                })
                .map(|p| WorldEntityLoc {
                    id: i64::from(p.id),
                    x: i64::from(p.x),
                    y: i64::from(p.y),
                    level: plane,
                    shape: i64::from(p.shape),
                    rotation: i64::from(p.rotation),
                    source_key: p.source_key,
                }),
        );
    }
    result
}

fn template_changes(
    world: &World,
    e: &WorldEntity,
    viewer: u32,
    data: &mut Data,
) -> Vec<kit_protocol::wire::WorldLocChange> {
    let Some((base, template)) = crate::locations::scene_mapping(world, viewer, e.view) else {
        return Vec::new();
    };
    let temporary: Vec<_> = crate::zones::temporary_layers(world)
        .into_iter()
        .filter(|(k, c)| {
            k.0 == e.view && (k.1 == -1 || k.1 == i64::from(viewer)) && !is_extra_overlay(c)
        })
        .collect();
    let extra_roots = extra_edit_roots(world, data);
    let personal = world.content.personal_locs.get(&viewer);
    let planes: std::collections::BTreeSet<_> = world
        .content
        .loc_changes
        .keys()
        .filter(|k| k.0 == e.view)
        .map(|k| k.1)
        .chain(
            personal
                .into_iter()
                .flatten()
                .filter(|(k, _)| k.0 == e.view)
                .map(|(k, _)| k.1),
        )
        .chain(temporary.iter().map(|(k, _)| k.2))
        .collect();
    let mut result = Vec::new();
    for level in planes {
        let Ok(level) = i32::try_from(level) else {
            continue;
        };
        let Some(plane) = crate::locations::scene_plane(world, e.view, level) else {
            continue;
        };
        let baseline: Vec<_> = data
            .instance_placements_on_plane(plane, base, &template)
            .into_iter()
            .map(|mut p| {
                p.level = level;
                p
            })
            .collect();
        let shared: Vec<_> = world
            .content
            .loc_changes
            .iter()
            .filter(|(k, _)| {
                k.0 == e.view && k.1 == i64::from(level) && !extra_roots.contains(&(-1, **k))
            })
            .map(|(_, c)| c.clone())
            .collect();
        let private: Vec<_> = personal
            .into_iter()
            .flatten()
            .filter(|(k, _)| {
                k.0 == e.view
                    && k.1 == i64::from(level)
                    && !extra_roots.contains(&(i64::from(viewer), **k))
            })
            .filter_map(|(k, c)| {
                Some((
                    (i32::try_from(k.2).ok()?, i32::try_from(k.3).ok()?),
                    c.clone(),
                ))
            })
            .collect();
        let temporary: Vec<_> = temporary
            .iter()
            .filter(|(k, _)| k.2 == i64::from(level))
            .map(|(k, c)| ((k.3 as i32, k.4 as i32), (*c).clone()))
            .collect();
        let at = |v: &Json| Some((num(&v["x"])?, num(&v["y"])?));
        let edges: Vec<_> = shared
            .iter()
            .filter_map(|c| Some((at(&c["oldTile"])?, at(&c["newTile"])?)))
            .chain(private.iter().map(|(from, c)| {
                let from = (i64::from(from.0), i64::from(from.1));
                let to = match c {
                    ServerMessage::LocChange {
                        new_tile: Some(to), ..
                    } => (to.x, to.y),
                    _ => from,
                };
                (from, to)
            }))
            .collect();
        let edges: Vec<_> = edges
            .into_iter()
            .chain(temporary.iter().map(|(p, _)| {
                let p = (i64::from(p.0), i64::from(p.1));
                (p, p)
            }))
            .collect();
        let mut pending: std::collections::BTreeSet<_> =
            edges.iter().flat_map(|(a, b)| [*a, *b]).collect();
        while let Some(&first) = pending.first() {
            let mut component = std::collections::BTreeSet::from([first]);
            loop {
                let before = component.len();
                for (from, to) in &edges {
                    if component.contains(from) || component.contains(to) {
                        component.insert(*from);
                        component.insert(*to);
                    }
                }
                if component.len() == before {
                    break;
                }
            }
            pending.retain(|p| !component.contains(p));
            let baseline: Vec<_> = baseline
                .iter()
                .copied()
                .filter(|p| component.contains(&(i64::from(p.x), i64::from(p.y))))
                .collect();
            let shared: Vec<_> = shared
                .iter()
                .filter(|c| at(&c["oldTile"]).is_some_and(|p| component.contains(&p)))
                .cloned()
                .collect();
            let private: Vec<_> = private
                .iter()
                .filter(|(p, _)| component.contains(&(i64::from(p.0), i64::from(p.1))))
                .cloned()
                .collect();
            let temporary: Vec<_> = temporary
                .iter()
                .filter(|(p, _)| component.contains(&(i64::from(p.0), i64::from(p.1))))
                .cloned()
                .collect();
            // Use the lookup/collision reducer, including private exact precedence
            // over moved or hidden shared roots. Invalid private layers cannot erase
            // otherwise valid shared geometry in the scene projection.
            let composed = crate::locations::compose_locations(
                &baseline,
                level,
                shared.clone(),
                temporary.clone(),
                private,
                |id, requested| data.loc_matches(id, requested),
            )
            .or_else(|| {
                crate::locations::compose_locations(
                    &baseline,
                    level,
                    shared,
                    temporary,
                    [],
                    |id, requested| data.loc_matches(id, requested),
                )
            })
            .unwrap_or_else(|| {
                baseline
                    .iter()
                    .copied()
                    .map(crate::locations::LiveLoc::cache)
                    .collect()
            });
            // Rootless geometry is already composed. It is injected before
            // bridge collision projection, without applying cache-root edits again.
            for loc in composed.iter().filter(|p| p.root.is_none()) {
                result.push(kit_protocol::wire::WorldLocChange {
                    old_id: 0,
                    new_id: i64::from(loc.id),
                    x: i64::from(loc.x),
                    y: i64::from(loc.y),
                    level: i64::from(level),
                    new_rotation: Some(i64::from(loc.rotation)),
                    move_to_x: None,
                    move_to_y: None,
                    match_type: Some(i64::from(loc.shape)),
                    match_rotation: None,
                    source_key: loc.source_key.clone(),
                });
            }
            for source in &baseline {
                let roots: Vec<_> = composed
                    .iter()
                    .filter(|p| p.root == Some((source.id, source.x, source.y)))
                    .collect();
                if roots.len() > 1 {
                    continue;
                }
                let effective = roots.first().map(|p| p.placement);
                if effective == Some(*source) {
                    continue;
                }
                result.push(kit_protocol::wire::WorldLocChange {
                    old_id: i64::from(source.id),
                    new_id: effective.map_or(0, |p| i64::from(p.id.max(0))),
                    x: i64::from(source.x),
                    y: i64::from(source.y),
                    level: i64::from(level),
                    new_rotation: effective.map(|p| i64::from(p.rotation)),
                    move_to_x: effective.map(|p| i64::from(p.x)),
                    move_to_y: effective.map(|p| i64::from(p.y)),
                    match_type: Some(i64::from(source.shape)),
                    match_rotation: Some(i64::from(source.rotation)),
                    source_key: None,
                });
            }
        }
    }
    result
}

fn scene(
    world: &World,
    e: &WorldEntity,
    board: bool,
    viewer: u32,
    data: &mut Data,
) -> ServerMessage {
    let centre = template_centre(e);
    ServerMessage::RebuildWorldentity {
        entity_index: e.view,
        config_id: e.config_id,
        size_x: e.size_x,
        size_z: e.size_z,
        zone_x: centre.0,
        zone_z: centre.1,
        region_x: centre.0,
        region_y: centre.1,
        force_reload: false,
        xtea_keys: e.xtea_keys.clone(),
        template_chunks: e.template.clone(),
        build_areas: e.build_areas.clone(),
        extra_locs: visible_extras(world, e, i64::from(viewer), data),
        template_loc_changes: template_changes(world, e, viewer, data),
        extra_npcs: e.npcs.clone(),
        world_x: e.anchor.0,
        world_y: e.anchor.1,
        base_plane: e.base_plane,
        board,
    }
}

/// Collision reads come from player `id`'s view: its entity's deck, else the world.
pub(crate) fn read_view(world: &mut World, id: Option<u32>) {
    let key = id.and_then(|id| entity_of(world, id)).map(view_key);
    world.collision.view = key;
    world.collision.owner = id;
    world.collision.scope_view = id.map(|id| world.content.world_view(id));
}

/// Runs `f` with collision read as player `id` sees it, then restores the caller's scope.
pub(crate) fn with_view<T>(world: &mut World, id: u32, f: impl FnOnce(&mut World) -> T) -> T {
    let previous = world.collision.scope();
    read_view(world, Some(id));
    let result = f(world);
    world.collision.set_scope(previous);
    result
}

/// Resolve an explicit shared collision view; never borrow overworld for an unknown scene.
pub(crate) fn shared_collision_scope(
    world: &World,
    view: i64,
) -> Option<kit_world::CollisionScope> {
    if view != -1
        && crate::locations::instance_mappings(world).any(|(candidate, _, _)| candidate == view)
    {
        let (base, template) = crate::locations::canonical_instance_mapping(world, view)?;
        let fingerprint = crate::locations::mapping_fingerprint(base, &template);
        if world.content.instance_collision_mappings.get(&view) != Some(&fingerprint) {
            return None;
        }
    }
    let deck = world
        .content
        .world_entities
        .iter()
        .find(|(_, e)| e.view == view)
        .map(|(&key, _)| view_key(key));
    if view != -1
        && !world.collision.instances.contains_key(&view)
        && !deck.is_some_and(|key| world.collision.views.contains_key(&key))
    {
        return None;
    }
    Some(kit_world::CollisionScope {
        view: deck,
        world_view: Some(view),
        owner: None,
        policy: Default::default(),
    })
}

/// NPC metadata owns its scope, even when its owner is visiting another scene.
pub(crate) fn npc_collision_scope(world: &World, id: u32) -> kit_world::CollisionScope {
    let Some(npc) = world.content.npcs.get(&id) else {
        return Default::default();
    };
    let view = world
        .content
        .world_entities
        .iter()
        .find(|(_, e)| e.view == npc.world_view)
        .map(|(&key, _)| view_key(key));
    kit_world::CollisionScope {
        view,
        world_view: Some(npc.world_view),
        owner: npc.owner,
        policy: npc.movement_policy,
    }
}

fn has_template(e: &WorldEntity) -> bool {
    e.template
        .iter()
        .flatten()
        .flatten()
        .any(|&chunk| chunk != -1)
}

fn compile_template_collision(
    world: &World,
    e: &WorldEntity,
    data: &mut crate::dispatch::Data,
) -> ViewCollision {
    let Some((base, _)) = crate::locations::scene_mapping(world, 0, e.view) else {
        return ViewCollision::default();
    };
    let template = data.instance_collision(base, &e.template);
    let mut deck = ViewCollision::default();
    for &(level, x, y) in &e.deck {
        let (Ok(l), Ok(x), Ok(y)) = (i32::try_from(level), i32::try_from(x), i32::try_from(y))
        else {
            continue;
        };
        let flags = (|| {
            let plane = crate::locations::scene_plane(world, e.view, l)?;
            let bridge = template.bridges.contains(&(x, y));
            if bridge {
                deck.bridges.insert((x, y));
            }
            let collision_plane = plane - i32::from(plane > 0 && bridge);
            let source_plane = collision_plane + i32::from(bridge);
            let cx = usize::try_from(i64::from(x).checked_sub(base.0)?.div_euclid(8)).ok()?;
            let cy = usize::try_from(i64::from(y).checked_sub(base.1)?.div_euclid(8)).ok()?;
            let chunk = e
                .template
                .get(source_plane as usize)
                .and_then(|p| p.get(cx))
                .and_then(|r| r.get(cy));
            // Explicit deck tiles can supply a surface in an empty template cell.
            // Declared source chunks whose geometry is unavailable stay blocked.
            if chunk.is_none_or(|&chunk| chunk == -1) {
                return Some(0);
            }
            Some(*template.tiles.get(&(collision_plane, x, y)).unwrap_or(&-1))
        })()
        .unwrap_or(-1);
        deck.tiles.insert((l, x, y), flags);
    }
    deck
}

fn compile_extra_collision(
    world: &World,
    e: &WorldEntity,
    data: &mut crate::dispatch::Data,
) -> kit_world::OverlayStore {
    compile_locs_collision(extra_locs(world, e), data)
}

fn compile_locs_collision(locs: Vec<WorldEntityLoc>, data: &mut Data) -> kit_world::OverlayStore {
    let transitions: Vec<_> = locs
        .into_iter()
        .filter_map(|loc| {
            Some(kit_world::LocTransition {
                from: None,
                to: Some(kit_world::PlacedLoc {
                    id: u32::try_from(loc.id).ok()?,
                    x: i32::try_from(loc.x).ok()?,
                    y: i32::try_from(loc.y).ok()?,
                    level: i32::try_from(loc.level).ok()?,
                    shape: i32::try_from(loc.shape).ok()?,
                    rotation: (loc.rotation & 3) as i32,
                }),
            })
        })
        .collect();
    // Extras are injected after template bridge construction by the client. Their
    // planes are already deck-relative here, so do not project bridges a second time.
    kit_world::TemporaryLocs::rebuild_projected_transitions(
        &[],
        &[],
        &transitions,
        &mut |id| data.loc_shape(id),
        &mut |overlay| overlay.clone(),
    )
}

/// Upgrade legacy snapshots before inputs/path requests or queued movement run.
pub(crate) fn prepare_collision(world: &mut World, data: &mut crate::dispatch::Data) {
    let missing: Vec<_> = world
        .content
        .world_entities
        .iter()
        .filter(|(_, e)| {
            !e.locs.is_empty() && !world.content.entity_extra_collision.contains_key(&e.view)
        })
        .map(|(key, e)| (*key, e.view, compile_extra_collision(world, e, data)))
        .collect();
    for (key, view, collision) in missing {
        world.content.entity_extra_collision.insert(view, collision);
        install(world, key);
    }
    let missing: Vec<_> = world
        .content
        .world_entities
        .iter()
        .filter(|(_, e)| {
            has_template(e)
                && !world
                    .content
                    .entity_template_collision
                    .contains_key(&e.view)
        })
        .map(|(key, e)| (*key, e.view, compile_template_collision(world, e, data)))
        .collect();
    for (key, view, collision) in missing {
        world
            .content
            .entity_template_collision
            .insert(view, collision);
        install(world, key);
    }
}

/// Puts every entity's deck in the collision views (after a snapshot restore).
pub(crate) fn install_all(world: &mut World) {
    world.collision.views.clear();
    let keys: Vec<_> = world.content.world_entities.keys().copied().collect();
    for k in keys {
        install(world, k);
    }
}

fn install(world: &mut World, k: (u32, i64)) {
    let Some(e) = world.content.world_entities.get(&k) else {
        world.collision.views.remove(&view_key(k));
        return;
    };
    let collision = deck_collision(world, e, world.content.entity_extra_collision.get(&e.view));
    world.collision.views.insert(view_key(k), collision);
}

fn deck_collision(
    world: &World,
    e: &WorldEntity,
    extras: Option<&kit_world::OverlayStore>,
) -> ViewCollision {
    deck_collision_with_patch(world, e, extras, &kit_world::OverlayStore::default())
}

fn deck_collision_with_patch(
    world: &World,
    e: &WorldEntity,
    extras: Option<&kit_world::OverlayStore>,
    patch: &kit_world::OverlayStore,
) -> ViewCollision {
    let tiles = (e.deck.iter())
        .map(|&(l, x, y)| {
            let (level, x, y) = (l as i32, x as i32, y as i32);
            let baseline = world
                .content
                .entity_template_collision
                .get(&e.view)
                .map_or(0, |collision| {
                    *collision.tiles.get(&(level, x, y)).unwrap_or(&-1)
                });
            let projected = world
                .content
                .entity_template_collision
                .get(&e.view)
                .is_some_and(|collision| collision.bridges.contains(&(x, y)))
                && i64::from(level)
                    .checked_add(e.base_plane)
                    .is_some_and(|plane| plane > 0);
            let extra_plane = level - i32::from(projected);
            let baseline = patch.apply(x, y, extra_plane, baseline);
            let flags = extras.map_or(baseline, |collision| {
                collision.apply(x, y, extra_plane, baseline)
            });
            ((level, x, y), flags)
        })
        .collect();
    ViewCollision {
        tiles,
        ..ViewCollision::default()
    }
}

/// Overlay the final extras on the declared deck, preserving template contributors
/// and any existing generic scoped patch. Each tile is on its final collision plane.
pub(crate) fn overlay_collision(
    world: &World,
    view: i64,
    owner: i64,
    generic: kit_world::OverlayStore,
    data: &mut Data,
) -> kit_world::OverlayStore {
    let Some(e) = world
        .content
        .world_entities
        .values()
        .find(|e| e.view == view)
    else {
        return generic;
    };
    let edited_extra = extra_edit_roots(world, data)
        .iter()
        .any(|(scope, k)| k.0 == view && (*scope == -1 || *scope == owner));
    let private_shapes = u32::try_from(owner)
        .ok()
        .and_then(|p| world.content.personal_locs.get(&p))
        .is_some_and(|records| {
            records.iter().any(|(k, m)| {
                k.0 == view
                    && matches!(
                        m,
                        ServerMessage::LocAddChange { .. } | ServerMessage::LocDel { .. }
                    )
            })
        });
    if generic.is_empty()
        && !edited_extra
        && !private_shapes
        && !crate::zones::temporary_layers(world)
            .iter()
            .any(|(k, _)| k.0 == view && (k.1 == -1 || k.1 == owner))
    {
        return generic;
    }
    let extras = compile_locs_collision(visible_extras(world, e, owner, data), data);
    let effective = deck_collision_with_patch(world, e, Some(&extras), &generic);
    let declared = deck_collision(world, e, world.content.entity_extra_collision.get(&view));
    let mut result = kit_world::OverlayStore::default();
    for (&(plane, x, y), &flags) in &effective.tiles {
        let final_flags = flags;
        let original = declared.tiles[&(plane, x, y)];
        result.remove_flags(x, y, plane, original & !final_flags);
        result.add_flags(x, y, plane, final_flags & !original);
    }
    result
}

/// A local offset's world position (fine units) at `pose`, as the client's entity transform.
fn to_world(pose: &Pose, fx: f64, fz: f64) -> (f64, f64) {
    let a = pose.orientation as f64 * std::f64::consts::PI / HALF_TURN;
    let (s, c) = a.sin_cos();
    (
        pose.x as f64 + c * fx + s * fz,
        pose.z as f64 - s * fx + c * fz,
    )
}

/// The hull corners in world tiles at `pose`.
fn hull_at((x0, z0, x1, z1): (i64, i64, i64, i64), pose: &Pose) -> [(f64, f64); 4] {
    [(x0, z0), (x1, z0), (x1, z1), (x0, z1)].map(|(x, z)| {
        let (wx, wz) = to_world(pose, x as f64, z as f64);
        (wx / FINE as f64, wz / FINE as f64)
    })
}

/// Strict interior overlap of two convex polygons; touching edges do not count.
fn overlaps(a: &[(f64, f64)], b: &[(f64, f64)]) -> bool {
    for poly in [a, b] {
        for i in 0..poly.len() {
            let (p, q) = (poly[i], poly[(i + 1) % poly.len()]);
            let (nx, ny) = (p.1 - q.1, q.0 - p.0);
            if nx == 0.0 && ny == 0.0 {
                continue;
            }
            let proj = |pts: &[(f64, f64)]| {
                pts.iter().fold((f64::MAX, f64::MIN), |(lo, hi), v| {
                    let d = v.0 * nx + v.1 * ny;
                    (lo.min(d), hi.max(d))
                })
            };
            let ((alo, ahi), (blo, bhi)) = (proj(a), proj(b));
            if ahi <= blo + 1e-9 || bhi <= alo + 1e-9 {
                return false;
            }
        }
    }
    true
}

/// The convex hull of `pts`, counter-clockwise.
fn convex_hull(mut pts: Vec<(f64, f64)>) -> Vec<(f64, f64)> {
    pts.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let cross = |o: (f64, f64), a: (f64, f64), b: (f64, f64)| {
        (a.0 - o.0) * (b.1 - o.1) - (a.1 - o.1) * (b.0 - o.0)
    };
    let mut hull: Vec<(f64, f64)> = Vec::new();
    for pass in [pts.clone(), pts.into_iter().rev().collect()] {
        let start = hull.len();
        for p in pass {
            while hull.len() >= start + 2
                && cross(hull[hull.len() - 2], hull[hull.len() - 1], p) <= 0.0
            {
                hull.pop();
            }
            hull.push(p);
        }
        hull.pop();
    }
    hull
}

/// A tile a hull covering `poly` (world tiles) may not take.
type Blocked<'a> = dyn FnMut(i64, i64, &[(f64, f64)]) -> bool + 'a;

/// The first world tile `poly` covers that `blocked` refuses.
fn obstruction(poly: &[(f64, f64)], blocked: &mut Blocked) -> Option<(i64, i64)> {
    let (min_x, max_x) = poly
        .iter()
        .fold((f64::MAX, f64::MIN), |(a, b), c| (a.min(c.0), b.max(c.0)));
    let (min_y, max_y) = poly
        .iter()
        .fold((f64::MAX, f64::MIN), |(a, b), c| (a.min(c.1), b.max(c.1)));
    for x in min_x.floor() as i64..max_x.ceil() as i64 {
        for y in min_y.floor() as i64..max_y.ceil() as i64 {
            let (fx, fy) = (x as f64, y as f64);
            let tile = [
                (fx, fy),
                (fx + 1.0, fy),
                (fx + 1.0, fy + 1.0),
                (fx, fy + 1.0),
            ];
            if overlaps(poly, &tile) && blocked(x, y, poly) {
                return Some((x, y));
            }
        }
    }
    None
}

/// The first obstruction the hull meets on the way from `from` to `to`. A glide sweeps the
/// convex hull of its two ends, which is exact; a turn goes one orientation unit at a time,
/// each step sweeping the hull of its ends (the arc between them bulges by under a millionth
/// of a tile).
fn sweep(hull: Rect, from: &Pose, to: &Pose, blocked: &mut Blocked) -> Option<(i64, i64)> {
    let mut turn = (to.orientation - from.orientation) & 2047; // format: orientation mask
    if turn > 1024 {
        // format: half turn
        turn -= 2048; // format: a full turn
    }
    let steps = turn.abs().max(1);
    let at = |i: i64| Pose {
        x: from.x + (to.x - from.x) * i / steps,
        y: to.y,
        z: from.z + (to.z - from.z) * i / steps,
        orientation: (from.orientation + turn * i / steps) & 2047, // format: orientation mask
    };
    let mut last = hull_at(hull, from);
    (1..=steps).find_map(|i| {
        let next = hull_at(hull, &at(i));
        let swept = convex_hull(last.iter().chain(&next).copied().collect());
        last = next;
        obstruction(&swept, blocked)
    })
}

/// Whether `water` refuses world tile (`x`, `y`) to a hull covering `poly`.
fn refuses(
    world: &World,
    data: &mut Data,
    water: &Water,
    (x, y): (i64, i64),
    poly: &[(f64, f64)],
) -> bool {
    let inside = |&(x0, y0, x1, y1): &Rect| (x0..=x1).contains(&x) && (y0..=y1).contains(&y);
    if !water.areas.is_empty() && !water.areas.iter().any(inside) {
        return true;
    }
    let flag = world.collision.flag_at(x as i32, y as i32, 0);
    if flag.is_none_or(|f| i64::from(f) & water.block != 0) {
        return true;
    }
    if water.textures.is_empty() {
        return false;
    }
    let Some((floor, Some(texture))) = data.floor(x as i32, y as i32) else {
        return true;
    };
    if !water.textures.contains(&texture) {
        return true;
    }
    let corner = |(fx, fz): (i32, i32)| {
        (
            x as f64 + f64::from(fx) / FINE as f64,
            y as f64 + f64::from(fz) / FINE as f64,
        )
    };
    kit_world::underlay_triangles(floor.shape, floor.rotation)
        .iter()
        .any(|t| overlaps(poly, &t.map(corner)))
}

fn pose_of(v: &Json) -> Option<Pose> {
    Some(Pose {
        x: num(&v["x"])?,
        y: num(&v["y"]).unwrap_or(0),
        z: num(&v["z"])?,
        orientation: num(&v["orientation"]).unwrap_or(0) & 2047, // format: orientation mask
    })
}

fn pose_json(p: &Pose) -> Json {
    json!({ "x": p.x, "y": p.y, "z": p.z, "orientation": p.orientation })
}

fn list<T: serde::de::DeserializeOwned>(v: &Json) -> Vec<T> {
    serde_json::from_value(v.clone()).unwrap_or_default()
}

impl WorldHost<'_, '_> {
    pub(crate) fn world_entities(&mut self, method: &str, a: Args) -> HostResult<Json> {
        Ok(match method {
            "worldEntities.spawn" => {
                let id = self.live(a.player(0)?)?;
                json!(self.spawn_entity(id, a.v(1))?)
            }
            "worldEntities.board" => {
                let id = self.live(a.player(0)?)?;
                let key = (a.int(1)? as u32, a.int(2)?);
                let Some((x, y)) = num(&a.v(3)["x"]).zip(num(&a.v(3)["y"])) else {
                    return Err(a.bad(3, "a tile"));
                };
                let Some(view) = self.world.content.world_entities.get(&key).map(|e| e.view) else {
                    return Ok(json!(false));
                };
                let from = self.relocation_origin(id);
                self.world.content.aboard.insert(id, key.0);
                self.world.content.set_world_view(id, view);
                let level = num(&a.v(3)["level"]).unwrap_or(0);
                self.teleport_player_from(id, x as i32, y as i32, Some(level as i32), from);
                self.rebuild(id, key, true);
                json!(true)
            }
            "worldEntities.move" => {
                let key = (a.int(0)? as u32, a.int(1)?);
                let to = pose_of(a.v(2)).ok_or_else(|| a.bad(2, "a pose"))?;
                let Some(e) = self.world.content.world_entities.get(&key) else {
                    return Ok(json!({ "ok": false, "reason": "no_entity" }));
                };
                if let (Some(hull), Some(water)) = (e.hull, &e.water) {
                    // Entity poses and water terrain are in the shared overworld,
                    // independently of which passenger or script moves the hull.
                    let previous = self.world.collision.scope();
                    self.world.collision.set_scope(Default::default());
                    let (world, data) = (&*self.world, &mut *self.data);
                    let mut blocked =
                        |x, y, poly: &[(f64, f64)]| refuses(world, data, water, (x, y), poly);
                    let obstruction = sweep(hull, &e.pose, &to, &mut blocked);
                    self.world.collision.set_scope(previous);
                    if let Some((x, y)) = obstruction {
                        return Ok(json!({ "ok": false, "reason": "blocked", "x": x, "y": y }));
                    }
                }
                let e = self.world.content.world_entities.get_mut(&key).unwrap();
                e.snapped |= a.bool(3);
                e.pose = to;
                json!({ "ok": true })
            }
            "worldEntities.position" => {
                let key = (a.int(0)? as u32, a.int(1)?);
                (self.world.content.world_entities.get(&key)).map_or(NULL, |e| pose_json(&e.pose))
            }
            "worldEntities.view" => {
                let key = (a.int(0)? as u32, a.int(1)?);
                (self.world.content.world_entities.get(&key)).map_or(NULL, |e| json!(e.view))
            }
            "worldEntities.worldTile" => {
                let id = self.live(a.player(0)?)?;
                let Some(k) = entity_of(self.world, id) else {
                    return Ok(NULL);
                };
                let e = &self.world.content.world_entities[&k];
                let t = &self.world.players[&id].actor;
                let (x, y) = world_tile_of(e, (i64::from(t.tile_x), i64::from(t.tile_y)));
                json!({ "x": x, "y": y, "level": t.level })
            }
            "worldEntities.remove" => {
                let id = self.live(a.player(0)?)?;
                let index = a.int(1)?;
                let view = (self.world.content.world_entities.get(&(id, index))).map(|e| e.view);
                remove(self.world, (id, index));
                // A view set without an entity (content's own bookkeeping) ends too.
                if self.world.content.world_view(id) == view.unwrap_or(index) {
                    self.world.content.set_world_view(id, -1);
                }
                NULL
            }
            _ => return Err(crate::dispatch::not_implemented(method)),
        })
    }

    /// `spawn`: a new entity (or a new scene for a live one, which keeps its pose), shown
    /// to its owner, who is put in its world view.
    fn spawn_entity(&mut self, owner: u32, s: &Json) -> HostResult<bool> {
        let index = num(&s["index"]).ok_or("worldEntities.spawn: no index")?;
        let n = |k: &str, d: i64| num(&s[k]).unwrap_or(d);
        let anchor = (num(&s["anchor"]["x"]), num(&s["anchor"]["y"]));
        let (Some(ax), Some(ay)) = anchor else {
            return Err("worldEntities.spawn: no anchor".into());
        };
        let home = Pose {
            x: ax * FINE,
            y: 0,
            z: ay * FINE,
            orientation: 0,
        };
        let key = (owner, index);
        let old = self.world.content.world_entities.get(&key);
        let view = match old {
            Some(e) => e.view,
            None => {
                free_view(self.world, index).ok_or("worldEntities.spawn: no free world view")?
            }
        };
        let generation = self
            .world
            .content
            .entity_generations
            .get(&view)
            .copied()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or("worldEntities.spawn: exhausted entity generation")?;
        let pose = old
            .map(|e| e.pose)
            .or_else(|| pose_of(&s["pose"]))
            .unwrap_or(home);
        let rect = |v: &Json, ks: [&str; 4]| -> Option<(i64, i64, i64, i64)> {
            Some((
                num(&v[ks[0]])?,
                num(&v[ks[1]])?,
                num(&v[ks[2]])?,
                num(&v[ks[3]])?,
            ))
        };
        let water = s.get("water").filter(|w| !w.is_null()).map(|w| {
            let areas = (w["areas"].as_array().into_iter().flatten())
                .filter_map(|r| rect(r, ["minX", "minY", "maxX", "maxY"]))
                .collect();
            let textures = (w["textures"].as_array().into_iter().flatten())
                .filter_map(|t| t.as_u64().and_then(|t| u16::try_from(t).ok()))
                .collect();
            Water {
                areas,
                textures,
                block: num(&w["blockFlags"]).unwrap_or(0),
            }
        });
        let template: Vec<Vec<Vec<i64>>> = list(&s["templateChunks"]);
        let e = crate::entities::WorldEntity {
            view,
            config_id: n("configId", 0),
            size_x: n("sizeX", 1),
            size_z: n("sizeZ", 1),
            draw_mode: n("drawMode", 0),
            anchor: (ax, ay),
            base_plane: n("basePlane", 0),
            xtea_keys: self.template_keys(&template),
            template,
            build_areas: list(&s["buildAreas"]),
            locs: if s["locs"].is_null() {
                Vec::new()
            } else {
                serde_json::from_value(s["locs"].clone())
                    .map_err(|_| "worldEntities.spawn: invalid extra locations")?
            },
            npcs: list(&s["npcs"]),
            pose,
            snapped: false,
            deck: (s["deck"].as_array().into_iter().flatten())
                .filter_map(|t| Some((num(&t["level"]).unwrap_or(0), num(&t["x"])?, num(&t["y"])?)))
                .collect(),
            hull: rect(&s["hull"], ["minX", "minZ", "maxX", "maxZ"]),
            water,
        };
        let width = e.template.first().map_or(13, Vec::len) as i64 * 8;
        let height = e
            .template
            .first()
            .and_then(|p| p.first())
            .map_or(13, Vec::len) as i64
            * 8;
        let base = (
            ax.checked_sub(width / 2)
                .ok_or("worldEntities.spawn: invalid anchor")?,
            ay.checked_sub(height / 2)
                .ok_or("worldEntities.spawn: invalid anchor")?,
        );
        let mut source_names = std::collections::BTreeSet::new();
        for loc in &e.locs {
            if let Some(name) = &loc.source_key
                && (!kit_core::bounded_key(name)
                    || !source_names.insert((loc.level, name.clone()))
                    || self.world.content.loc_changes.iter().any(|(k, c)| {
                        k.0 == view && k.1 == loc.level && c["sourceKey"].as_str() == Some(name)
                    })
                    || self.world.content.temp_locs.iter().any(|(k, c)| {
                        k.0 == view
                            && k.2 == loc.level
                            && c["sourceKey"].as_str() == Some(name)
                            && c["targetSource"].is_null()
                            && c["entityGeneration"].is_null()
                    }))
            {
                return Err("worldEntities.spawn: invalid or conflicting extra source key".into());
            }
            let plane = loc.level.checked_add(e.base_plane);
            if i32::try_from(loc.id).is_err()
                || loc.id <= 0
                || !(0..=i64::from(kit_world::shape::MAX)).contains(&loc.shape)
                || !(0..4).contains(&loc.rotation)
                || !plane.is_some_and(|p| (0..4).contains(&p))
                || !loc
                    .x
                    .checked_sub(base.0)
                    .is_some_and(kit_world::in_scene_interior)
                || !loc
                    .y
                    .checked_sub(base.1)
                    .is_some_and(kit_world::in_scene_interior)
            {
                return Err("worldEntities.spawn: invalid extra location".into());
            }
        }
        let retired_additions = retire_temporary_additions(self.world, view)
            | retire_template_changes(self.world, view);
        self.world
            .content
            .entity_generations
            .insert(view, generation);
        retire_animations(self.world, view);
        self.world
            .content
            .entity_source_revisions
            .retain(|k, _| k.0 != view);
        self.world.content.entity_deck_locs.insert(view);
        self.world.content.world_entities.insert(key, e);
        let e = &self.world.content.world_entities[&key];
        if e.locs.is_empty() {
            self.world.content.entity_extra_collision.remove(&view);
        } else {
            let collision = compile_extra_collision(self.world, e, self.data);
            self.world
                .content
                .entity_extra_collision
                .insert(view, collision);
        }
        let e = &self.world.content.world_entities[&key];
        if has_template(e) {
            let collision = compile_template_collision(self.world, e, self.data);
            self.world
                .content
                .entity_template_collision
                .insert(view, collision);
        } else {
            self.world.content.entity_template_collision.remove(&view);
        }
        install(self.world, key);
        if retired_additions
            || self
                .world
                .content
                .temp_locs
                .iter()
                .any(|(k, _)| k.0 == view)
        {
            self.rebuild_temp_collision();
        }
        let aboard: Vec<u32> = (self.world.players.keys().copied())
            .filter(|&p| p == owner || entity_of(self.world, p) == Some(key))
            .collect();
        // Observers already showing it get the new scene without boarding.
        let watching: Vec<u32> = (self.world.content.entity_views.iter())
            .filter(|(p, v)| !aboard.contains(p) && v.iter().any(|v| v.0 == key))
            .map(|(&p, _)| p)
            .collect();
        for p in aboard {
            self.rebuild(p, key, true);
        }
        for p in watching {
            self.rebuild(p, key, false);
        }
        Ok(true)
    }

    /// Publish an already validated extra list, preserving the entity and sibling lifetimes.
    pub(crate) fn commit_entity_locs(&mut self, key: (u32, i64), locs: Vec<WorldEntityLoc>) {
        let view = self.world.content.world_entities[&key].view;
        self.world
            .content
            .world_entities
            .get_mut(&key)
            .unwrap()
            .locs = locs;
        self.world.content.entity_deck_locs.insert(view);
        let collision = compile_extra_collision(
            self.world,
            &self.world.content.world_entities[&key],
            self.data,
        );
        self.world
            .content
            .entity_extra_collision
            .insert(view, collision);
        install(self.world, key);
        if self
            .world
            .content
            .temp_locs
            .iter()
            .any(|(k, _)| k.0 == view)
            || self.world.content.loc_changes.keys().any(|k| k.0 == view)
            || self
                .world
                .content
                .personal_locs
                .values()
                .any(|r| r.keys().any(|k| k.0 == view))
        {
            self.rebuild_temp_collision();
        }
        crate::named_animations::prune(self.world, self.data);
        let viewers: Vec<_> = self
            .world
            .players
            .keys()
            .copied()
            .filter(|&id| visible_to(self.world, id, key))
            .collect();
        for id in viewers {
            let board = id == key.0 || entity_of(self.world, id) == Some(key);
            self.rebuild(id, key, board);
        }
    }

    /// `rebuild_worldentity`: the entity's scene for `id`; `board` puts them in its view.
    fn rebuild(&mut self, id: u32, key: (u32, i64), board: bool) {
        let Some(e) = self.world.content.world_entities.get(&key) else {
            return;
        };
        let msg = scene(self.world, e, board, id, self.data);
        self.world
            .content
            .out(id)
            .misc
            .push(("rebuild_worldentity", msg));
        let view = self.world.content.world_entities[&key].view;
        for message in loc_anims(self.world, view, id, self.data) {
            self.world.content.out(id).misc.push(("loc_anim", message));
        }
    }
}

fn retire_animations(world: &mut World, view: i64) {
    world
        .content
        .pending_legacy_loc_anims
        .retain(|play| play.key.0 != view);
    world.content.loc_anims.retain(|k, _| k.0 != view);
    world.content.loc_anim_sources.retain(|k, _| k.0 != view);
    world.content.named_loc_anims.retain(|k, _| k.0 != view);
    world
        .content
        .pending_named_loc_anims
        .retain(|play| play.key.0 != view);
}

/// The entity goes; whoever stands in it is back in the overworld view.
pub(crate) fn remove(world: &mut World, key: (u32, i64)) {
    let inside: Vec<u32> = (world.players.keys().copied())
        .filter(|&p| entity_of(world, p) == Some(key))
        .collect();
    for p in inside {
        world.content.aboard.remove(&p);
        world.content.set_world_view(p, -1);
    }
    if let Some(e) = world.content.world_entities.remove(&key) {
        // The view may go to another entity; its loc animations go with this one.
        retire_animations(world, e.view);
        if retire_temporary_additions(world, e.view) | retire_template_changes(world, e.view) {
            world.collision.scoped.retain(|k, _| k.0 != e.view);
        }
        world.content.entity_deck_locs.remove(&e.view);
        world.content.entity_extra_collision.remove(&e.view);
        world.content.entity_template_collision.remove(&e.view);
    }
    install(world, key);
}

/// A player leaving the world: its entities go, and its client's entity list with it.
pub(crate) fn forget(world: &mut World, id: u32) {
    let owned: Vec<_> = (world.content.world_entities.keys().copied())
        .filter(|k| k.0 == id)
        .collect();
    for k in owned {
        remove(world, k);
    }
    world.content.aboard.remove(&id);
    world.content.entity_views.remove(&id);
}

/// `WORLDENTITY_INFO` per player whose entities changed, against what its client was last
/// sent: its own entities, the one it stands in, and others near it (an observer's, whose
/// scene and persistent loc animations load first without boarding).
pub(crate) fn sync(world: &mut World, out: &mut Outbox, data: &mut crate::dispatch::Data) {
    let dirty = std::mem::take(&mut world.content.entity_scene_dirty);
    let ids: Vec<u32> = (world.players.values())
        .filter(|p| p.connected())
        .map(|p| p.id)
        .collect();
    for id in ids {
        let here = entity_of(world, id);
        let prev = world.content.entity_views.remove(&id).unwrap_or_default();
        let ents = &world.content.world_entities;
        let mine = |k: &(u32, i64)| k.0 == id || Some(*k) == here;
        let mut visible: Vec<(u32, i64)> = Vec::new();
        let candidates = (ents.keys().filter(|k| mine(k)))
            .chain(prev.iter().map(|p| &p.0).filter(|k| ents.contains_key(k)))
            .chain(ents.keys());
        for &k in candidates {
            if visible_to(world, id, k) && !visible.contains(&k) {
                visible.push(k);
            }
        }
        if prev.is_empty() && visible.is_empty() {
            continue;
        }
        for &k in &visible {
            let e = &ents[&k];
            if (dirty.contains(&(e.view, -1)) || dirty.contains(&(e.view, i64::from(id))))
                && (mine(&k) || prev.iter().any(|p| p.0 == k))
            {
                out.send(
                    id,
                    "rebuild_worldentity",
                    &scene(world, e, mine(&k), id, data),
                );
                for message in loc_anims(world, e.view, id, data) {
                    crate::legacy_animations::send_after_geometry(world, out, id, &message);
                }
            }
        }
        let mut old_count = prev.len();
        while old_count > 0 && !visible.contains(&prev[old_count - 1].0) {
            old_count -= 1;
        }
        let (mut updates, mut next, mut changed) = (Vec::new(), Vec::new(), old_count < prev.len());
        for &(k, last) in &prev[..old_count] {
            if !visible.contains(&k) {
                updates.push(WorldEntityUpdate::default());
                changed = true;
                continue;
            }
            let e = &ents[&k];
            let now = e.pose;
            let update_type = if now == last {
                1
            } else if e.snapped {
                3
            } else {
                2
            };
            changed |= update_type != 1;
            updates.push(WorldEntityUpdate {
                update_type,
                position_delta: (update_type != 1).then_some(Pose {
                    x: now.x - last.x,
                    y: now.y - last.y,
                    z: now.z - last.z,
                    orientation: now.orientation - last.orientation,
                }),
                mask: None,
            });
            next.push((k, now));
        }
        let mut spawns = Vec::new();
        for &k in &visible {
            if prev[..old_count].iter().any(|p| p.0 == k) {
                continue;
            }
            let e = &ents[&k];
            // The owner's and riders' scenes came with the spawn and the boarding.
            if !mine(&k) {
                out.send(id, "rebuild_worldentity", &scene(world, e, false, id, data));
            }
            // Owners/riders may have received their rebuild before a later play
            // request in this tick. Every newly visible entity replays final state.
            for msg in loc_anims(world, e.view, id, data) {
                crate::legacy_animations::send_after_geometry(world, out, id, &msg);
            }
            spawns.push(WorldEntitySpawn {
                entity_index: e.view,
                size_x: e.size_x,
                size_z: e.size_z,
                config_id: e.config_id,
                draw_mode: e.draw_mode,
                position: e.pose,
                mask: None,
            });
            next.push((k, e.pose));
        }
        changed |= !spawns.is_empty();
        if changed {
            let msg = ServerMessage::WorldentityInfo {
                old_count: old_count as i64,
                old_updates: updates,
                new_spawns: spawns,
            };
            out.send(id, "worldentity_info", &msg);
        }
        if !next.is_empty() {
            world.content.entity_views.insert(id, next);
        }
    }
    for e in world.content.world_entities.values_mut() {
        e.snapped = false;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pose(x: f64, z: f64, orientation: i64) -> Pose {
        let fine = |t: f64| (t * FINE as f64) as i64;
        Pose {
            x: fine(x),
            y: 0,
            z: fine(z),
            orientation,
        }
    }

    #[test]
    fn the_sweep_covers_the_whole_way() {
        let wall = |at: (i64, i64)| move |x, y, _: &[(f64, f64)]| (x, y) == at;
        // A thin hull gliding three tiles in one move meets the tile between its ends.
        let thin = (-8, -8, 8, 8);
        let (a, b) = (pose(10.5, 10.5, 0), pose(13.5, 10.5, 0));
        assert_eq!(sweep(thin, &a, &b, &mut wall((12, 10))), Some((12, 10)));
        assert_eq!(sweep(thin, &a, &b, &mut wall((12, 11))), None);
        // A long hull turning a quarter in place sweeps a diagonal neither end covers.
        let long = (-16, -256, 16, 256);
        let (a, b) = (pose(10.5, 10.5, 0), pose(10.5, 10.5, 512));
        let hits = [(11, 11), (9, 11)].map(|t| sweep(long, &a, &b, &mut wall(t)));
        assert!(hits.iter().any(Option::is_some), "{hits:?}");
        assert_eq!(
            sweep(long, &a, &a, &mut wall((11, 11))),
            None,
            "standing still"
        );
    }

    #[test]
    fn a_turned_hull_covers_the_rotated_tiles() {
        let pose = Pose {
            x: 10 * FINE,
            y: 0,
            z: 10 * FINE,
            orientation: 512,
        };
        let c = hull_at((-64, -320, 64, 320), &pose);
        // A quarter turn swaps the 1 x 5 tile hull to 5 x 1.
        let xs = c.iter().map(|p| p.0).fold(f64::MIN, f64::max)
            - c.iter().map(|p| p.0).fold(f64::MAX, f64::min);
        let ys = c.iter().map(|p| p.1).fold(f64::MIN, f64::max)
            - c.iter().map(|p| p.1).fold(f64::MAX, f64::min);
        assert!(
            (xs - 5.0).abs() < 1e-9 && (ys - 1.0).abs() < 1e-9,
            "{xs} x {ys}"
        );
    }
}
