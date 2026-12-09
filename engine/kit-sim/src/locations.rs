//! Scoped location reads. Cache placements are the baseline; world changes,
//! temporary overlays and private overrides are applied in zone replay order.
use crate::dispatch::{Data, WorldHost, num};
use crate::world::World;
use kit_core::hex;
use kit_protocol::wire::ServerMessage;
use kit_world::LocPlacement;
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};

/// The shape of a loc placed or changed without one: a centrepiece.
pub(crate) const DEFAULT_LOC_SHAPE: i64 = 10;

fn at(value: &Json) -> Option<(i64, i64)> {
    Some((num(&value["x"])?, num(&value["y"])?))
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct LiveLoc {
    pub(crate) placement: LocPlacement,
    pub(crate) source_key: Option<String>,
    // Cache root identity survives replacement, movement and deletion (id = 0).
    // Shape overlays have no cache root. Cache masks resolve after personal movement.
    pub(crate) root: Option<(i32, i32, i32)>,
    pub(crate) provenance: Json,
}
impl LiveLoc {
    pub(crate) fn cache(placement: LocPlacement) -> Self {
        Self {
            provenance: json!([
                "cache",
                placement.id,
                placement.x,
                placement.y,
                placement.level,
                placement.shape,
                placement.rotation
            ]),
            root: Some((placement.id, placement.x, placement.y)),
            source_key: None,
            placement,
        }
    }
    pub(crate) fn entity(
        placement: LocPlacement,
        source_key: Option<String>,
        view: i64,
        generation: u64,
        revision: Option<u64>,
    ) -> Self {
        if source_key.is_none() {
            return Self::cache(placement);
        }
        let mut provenance = json!([
            "entity",
            view,
            generation.to_string(),
            source_key,
            placement.id,
            placement.x,
            placement.y,
            placement.level,
            placement.shape,
            placement.rotation
        ]);
        if let Some(revision) = revision {
            provenance
                .as_array_mut()
                .unwrap()
                .push(json!(revision.to_string()));
        }
        Self {
            provenance,
            root: None,
            source_key,
            placement,
        }
    }

    fn masked(&self, masks: &std::collections::BTreeSet<(i32, i32, i32)>) -> bool {
        self.root.is_some_and(|(_, x, y)| {
            masks.contains(&(x, y, self.shape)) || masks.contains(&(self.x, self.y, self.shape))
        })
    }
}

impl core::ops::Deref for LiveLoc {
    type Target = LocPlacement;
    fn deref(&self) -> &Self::Target {
        &self.placement
    }
}

/// Compose one connected component on one plane, in canonical replay order.
/// The caller supplies scoped cache geometry and ordered layers; no visibility,
/// collision or scene lookup policy is duplicated here.
pub(crate) fn compose_locations(
    baseline: &[LocPlacement],
    plane: i32,
    changes: impl IntoIterator<Item = Json>,
    temporary: impl IntoIterator<Item = ((i32, i32), Json)>,
    personal_changes: impl IntoIterator<Item = ((i32, i32), ServerMessage)>,
    matches: impl FnMut(i32, i64) -> bool,
) -> Option<Vec<LiveLoc>> {
    compose_sources(
        baseline.iter().copied().map(LiveLoc::cache).collect(),
        plane,
        changes,
        temporary,
        personal_changes,
        matches,
    )
}

pub(crate) fn compose_sources(
    mut current: Vec<LiveLoc>,
    plane: i32,
    changes: impl IntoIterator<Item = Json>,
    temporary: impl IntoIterator<Item = ((i32, i32), Json)>,
    personal_changes: impl IntoIterator<Item = ((i32, i32), ServerMessage)>,
    mut matches: impl FnMut(i32, i64) -> bool,
) -> Option<Vec<LiveLoc>> {
    let baseline: Vec<_> = current
        .iter()
        .filter(|p| p.root.is_some())
        .map(|p| p.placement)
        .collect();
    let declared_roots: Vec<_> = current.iter().filter_map(|p| p.root).collect();
    // Shared changes name authored roots, not each other's replacement IDs.
    // Remove all baseline sources before adding their final visible placements.
    let mut added = Vec::new();
    let mut roots = std::collections::BTreeSet::new();
    for change in changes {
        let (Some(old), Some(new), Some(from), Some(to)) = (
            num(&change["oldId"]),
            num(&change["newId"]),
            at(&change["oldTile"]),
            at(&change["newTile"]),
        ) else {
            return None;
        };
        let (Ok(fx), Ok(fy)) = (i32::try_from(from.0), i32::try_from(from.1)) else {
            return None;
        };
        let sources: Vec<_> = baseline
            .iter()
            .copied()
            .filter(|p| (p.x, p.y) == (fx, fy) && matches(p.id, old))
            .collect();
        if sources.len() > 1 {
            return None;
        }
        let source = sources.first().copied();
        // Only explicit spawns can originate without a placed source.
        if old > 0 && source.is_none() {
            return None;
        }
        if let Some(source) = source {
            if !roots.insert((from, source.id, source.shape, source.rotation)) {
                // Multiple aliases claiming one authored root cannot establish identity.
                return None;
            }
            current.retain(|p| p.root != Some((source.id, fx, fy)));
        }
        if new > 0 || source.is_some() {
            let Ok(id) = i32::try_from(new.max(0)) else {
                return None;
            };
            let base = source.unwrap_or(LocPlacement {
                id,
                x: fx,
                y: fy,
                level: plane,
                shape: num(&change["newShape"])
                    .unwrap_or(DEFAULT_LOC_SHAPE)
                    .clamp(0, kit_world::shape::MAX.into()) as i32,
                rotation: 0,
            });
            let (Ok(tx), Ok(ty)) = (i32::try_from(to.0), i32::try_from(to.1)) else {
                return None;
            };
            added.push(LiveLoc {
                provenance: json!(["shared", change]),
                root: source.map(|p| (p.id, fx, fy)),
                source_key: change["sourceKey"].as_str().map(str::to_owned),
                placement: LocPlacement {
                    id,
                    x: tx,
                    y: ty,
                    rotation: num(&change["newRotation"]).map_or(base.rotation, |r| (r & 3) as i32),
                    ..base
                },
            });
        }
    }
    current.extend(added);
    // Keep cache roots addressable while composing exact overrides. The renderer
    // applies shape masks at their authored and final anchors only; a personal
    // change may move a root away from a masked intermediate destination.
    let mut masks = std::collections::BTreeSet::new();
    let mut private_overlays = Vec::new();
    for ((tx, ty), change) in temporary {
        if !change["privateSource"].is_null() {
            private_overlays.push(((tx, ty), change));
            continue;
        }
        let (Some(id), Some(shape), Some(rotation)) = (
            num(&change["newId"]),
            num(&change["newShape"]),
            num(&change["newRotation"]),
        ) else {
            return None;
        };
        if let Some(name) = change["sourceKey"].as_str() {
            if !change["targetSource"].is_null() {
                // Source-selected overlays replace one named declaration, never
                // the tile's shape layer. A changed parent invalidates the overlay.
                let candidates: Vec<_> = current
                    .iter()
                    .enumerate()
                    .filter(|(_, p)| {
                        p.source_key.as_deref() == Some(name) && (p.x, p.y) == (tx, ty)
                    })
                    .collect();
                let [(index, source)] = candidates.as_slice() else {
                    continue;
                };
                let parent = &change["targetSource"];
                let same_parent = source.provenance == *parent
                    || (source.provenance[0] == "temporary"
                        && source.provenance[1]["targetSource"] == *parent);
                if !same_parent
                    || num(&change["oldId"]) != crate::zones::parent_geometry(parent).map(|g| g.0)
                {
                    continue;
                }
                let index = *index;
                current.remove(index);
                // Keep a hidden named tombstone until all scopes compose, so
                // a later owner overlay can override a shared hide of this parent.
            }
            current.push(LiveLoc {
                provenance: json!(["temporary", change]),
                root: None,
                source_key: Some(name.to_owned()),
                placement: LocPlacement {
                    id: i32::try_from(id).ok()?,
                    x: tx,
                    y: ty,
                    level: plane,
                    shape: shape as i32,
                    rotation: (rotation & 3) as i32,
                },
            });
            continue;
        }
        // Replay removes the source layer before replacing the destination.
        // Collision composition masks both shapes in the same write order.
        let old_shape = num(&change["oldShape"])?;
        masks.insert((tx, ty, old_shape as i32));
        masks.insert((tx, ty, shape as i32));
        current.retain(|p| {
            p.root.is_some()
                || (p.x, p.y) != (tx, ty)
                || ![old_shape, shape].contains(&i64::from(p.shape))
        });
        if id > 0 {
            let Ok(id) = i32::try_from(id) else {
                return None;
            };
            current.push(LiveLoc {
                provenance: json!(["temporary", change]),
                root: None,
                source_key: None,
                placement: LocPlacement {
                    id,
                    x: tx,
                    y: ty,
                    level: plane,
                    shape: shape as i32,
                    rotation: (rotation & 3) as i32,
                },
            });
        }
    }
    for ((tx, ty), message) in personal_changes {
        let personal_record = serde_json::to_value(&message).expect("location packet serializes");
        match message {
            ServerMessage::LocChange {
                old_id,
                new_id,
                new_rotation,
                new_tile,
                ..
            } => {
                let destination =
                    new_tile.map_or((i64::from(tx), i64::from(ty)), |to| (to.x, to.y));
                let (Ok(destination_x), Ok(destination_y)) =
                    (i32::try_from(destination.0), i32::try_from(destination.1))
                else {
                    return None;
                };
                let authored: Vec<_> = current
                    .iter()
                    .filter(|&p| {
                        p.root
                            .is_some_and(|(id, x, y)| (x, y) == (tx, ty) && matches(id, old_id))
                    })
                    .cloned()
                    .collect();
                let declared = declared_roots
                    .iter()
                    .any(|&(id, x, y)| (x, y) == (tx, ty) && matches(id, old_id));
                let added: Vec<_> = current
                    .iter()
                    .filter(|&p| {
                        p.id > 0
                            && p.root.is_none()
                            && (p.x, p.y) == (tx, ty)
                            && matches(p.id, old_id)
                    })
                    .cloned()
                    .collect();
                let sources: Vec<_> = if !added.is_empty() {
                    added
                } else if authored.is_empty() && !declared {
                    current
                        .iter()
                        .filter(|&p| p.id > 0 && (p.x, p.y) == (tx, ty) && matches(p.id, old_id))
                        .cloned()
                        .collect()
                } else {
                    authored
                };
                if sources.len() > 1
                    || (old_id == 0
                        && current
                            .iter()
                            .any(|p| p.id > 0 && !p.masked(&masks) && (p.x, p.y) == (tx, ty)))
                {
                    return None;
                }
                let source = sources.first().cloned();
                if old_id > 0 && source.is_none() {
                    return None;
                }
                if let Some(source) = &source {
                    current.retain(|p| p != source);
                }
                if new_id > 0 {
                    let Ok(id) = i32::try_from(new_id) else {
                        return None;
                    };
                    let base = source
                        .as_ref()
                        .map(|p| p.placement)
                        .unwrap_or(LocPlacement {
                            id,
                            x: tx,
                            y: ty,
                            level: plane,
                            shape: 10,
                            rotation: 0,
                        });
                    current.push(LiveLoc {
                        // A private exact layer owns its final geometry independently
                        // of shared replacements underneath the authored cache root.
                        provenance: json!([
                            "personal-exact",
                            personal_record,
                            source
                                .as_ref()
                                .filter(|p| p.root.is_none())
                                .map(|p| &p.provenance)
                        ]),
                        root: source.as_ref().and_then(|p| p.root),
                        source_key: source.and_then(|p| p.source_key),
                        placement: LocPlacement {
                            id,
                            x: destination_x,
                            y: destination_y,
                            rotation: new_rotation.map_or(base.rotation, |r| (r & 3) as i32),
                            ..base
                        },
                    });
                }
            }
            ServerMessage::LocAddChange {
                loc_id,
                shape,
                rotation,
                ..
            } => {
                let Ok(id) = i32::try_from(loc_id) else {
                    return None;
                };
                masks.insert((tx, ty, shape as i32));
                current.retain(|p| {
                    p.root.is_some() || (p.x, p.y) != (tx, ty) || i64::from(p.shape) != shape
                });
                if id > 0 {
                    current.push(LiveLoc {
                        provenance: json!(["personal-shape", personal_record]),
                        root: None,
                        source_key: None,
                        placement: LocPlacement {
                            id,
                            x: tx,
                            y: ty,
                            level: plane,
                            shape: shape as i32,
                            rotation: (rotation & 3) as i32,
                        },
                    });
                }
            }
            ServerMessage::LocDel { shape, .. } => {
                masks.insert((tx, ty, shape as i32));
                current.retain(|p| {
                    p.root.is_some() || (p.x, p.y) != (tx, ty) || i64::from(p.shape) != shape
                })
            }
            _ => return None,
        }
    }
    current.retain(|p| p.id > 0 && !p.masked(&masks));
    for ((x, y), change) in private_overlays {
        let candidates: Vec<_> = current
            .iter()
            .enumerate()
            .filter(|(_, p)| {
                (p.x, p.y) == (x, y)
                    && p.provenance == change["privateSource"]
                    && Some(i64::from(p.id)) == num(&change["oldId"])
            })
            .map(|(i, _)| i)
            .collect();
        let [index] = candidates.as_slice() else {
            continue;
        };
        let mut source = current.remove(*index);
        source.placement.id = i32::try_from(num(&change["newId"])?).ok()?;
        source.placement.shape = i32::try_from(num(&change["newShape"])?).ok()?;
        source.placement.rotation = i32::try_from(num(&change["newRotation"])?).ok()?;
        source.provenance = json!(["temporary", change]);
        if source.id > 0 {
            current.push(source);
        }
    }
    Some(current)
}

/// Read effective geometry without granting mutation access to simulation state.
/// Definition decoding may populate Data's caches, but lookup cannot alter the world.
pub(crate) struct LocationReader<'a> {
    pub(crate) world: &'a World,
    pub(crate) data: &'a mut Data,
}

impl WorldHost<'_, '_> {
    pub(crate) fn live_placement(
        &mut self,
        player: u32,
        tile: (i64, i64, i64),
        requested: i64,
        source_key: Option<&str>,
    ) -> Json {
        LocationReader {
            world: self.world,
            data: self.data,
        }
        .live_placement(player, tile, requested, source_key)
    }
}

/// Every persisted instance mapping, including the authoritative shared/owned scene.
pub(crate) fn instance_mappings(world: &World) -> impl Iterator<Item = (i64, (i64, i64), &Json)> {
    let content = &world.content;
    content
        .instances
        .values()
        .map(|i| (i.world_view, i.base, &i.template))
        .chain(
            content
                .shared_instances
                .values()
                .map(|i| (i.world_view, i.base, &i.template)),
        )
        .chain(content.live_scenes.values().filter_map(|i| {
            i.geometry
                .as_ref()
                .map(|g| (i.world_view, i.base, &g.template))
        }))
}

/// One scene cannot mean different cache geometry to its visitors, edits or collider.
pub(crate) fn canonical_instance_mapping(world: &World, view: i64) -> Option<((i64, i64), Json)> {
    let mut mappings = instance_mappings(world)
        .filter(|(v, _, _)| *v == view)
        .map(|(_, base, template)| (base, template));
    let first = mappings.next()?;
    (first.1.is_array() && mappings.all(|mapping| mapping == first))
        .then(|| (first.0, first.1.clone()))
}

pub(crate) fn mapping_fingerprint(base: (i64, i64), template: &Json) -> String {
    hex(&Sha256::digest(
        serde_json::to_vec(&(base, template)).expect("scene mapping serializes"),
    ))
}

pub(crate) fn scene_mapping(world: &World, player: u32, view: i64) -> Option<((i64, i64), Json)> {
    if let Some(entity) = world
        .content
        .world_entities
        .values()
        .find(|e| e.view == view)
    {
        // Match loadWorldEntityScene's render origin, independent of source chunks.
        let width = entity.template.first().map_or(13, Vec::len) as i64 * 8;
        let height = entity
            .template
            .first()
            .and_then(|p| p.first())
            .map_or(13, Vec::len) as i64
            * 8;
        return Some((
            (
                entity.anchor.0.checked_sub(width / 2)?,
                entity.anchor.1.checked_sub(height / 2)?,
            ),
            json!(entity.template),
        ));
    }
    if player != u32::MAX
        && !world
            .content
            .instances
            .get(&player)
            .is_some_and(|i| i.world_view == view && i.template.is_array())
    {
        return None;
    }
    canonical_instance_mapping(world, view)
}

/// Entity animation and interaction levels are relative to the deck's base plane.
pub(crate) fn scene_plane(world: &World, view: i64, level: i32) -> Option<i32> {
    let offset = world
        .content
        .world_entities
        .values()
        .find(|e| e.view == view)
        .map_or(0, |e| e.base_plane);
    let plane = i64::from(level).checked_add(offset)?;
    (0..4).contains(&plane).then_some(plane as i32)
}

impl LocationReader<'_> {
    /// Client clicks carry the actor's plane. A bridge can display an authored
    /// source one plane above it. Resolve both scoped components and require a
    /// unique visible source; retain its authored plane for edits and identity.
    pub(crate) fn interaction_placement(
        &mut self,
        player: u32,
        tile: (i64, i64, i64),
        requested: i64,
        source_key: Option<&str>,
    ) -> Json {
        let view = self.world.content.world_view(player);
        let (Ok(x), Ok(y)) = (i32::try_from(tile.0), i32::try_from(tile.1)) else {
            return Json::Null;
        };
        let on_bridge = self.world.players.get(&player).is_some_and(|p| {
            self.world
                .collision
                .bridge_at(p.actor.tile_x, p.actor.tile_y, view)
        });
        if !(0..3).contains(&tile.2) || !(self.world.collision.bridge_at(x, y, view) || on_bridge) {
            return self.live_placement(player, tile, requested, source_key);
        }
        let mut planes = Vec::new();
        for level in [tile.2, tile.2 + 1] {
            let Some((current, _)) =
                self.composed_component_in(player, view, (tile.0, tile.1, level), None, false)
            else {
                return Json::Null;
            };
            for p in current.into_iter().filter(|p| {
                p.x == x
                    && p.y == y
                    && source_key.is_none_or(|key| p.source_key.as_deref() == Some(key))
            }) {
                if let Some(resolved) = self.transformed_loc(player, p.id)
                    && (i64::from(p.id) == requested || resolved == requested)
                {
                    planes.push(level);
                }
            }
        }
        let [level] = planes.as_slice() else {
            return Json::Null;
        };
        self.live_placement_in(
            player,
            view,
            (tile.0, tile.1, *level),
            requested,
            source_key,
        )
    }

    pub(crate) fn transformed_loc(&mut self, player: u32, root: i32) -> Option<i64> {
        let def = self.data.loc(i64::from(root));
        let transforms = def["transforms"].as_array();
        let Some(transforms) = transforms.filter(|t| !t.is_empty()) else {
            return Some(i64::from(root));
        };
        let vars = &self.world.players[&player].record.vars;
        let value = match (num(&def["transformVarbit"]), num(&def["transformVarp"])) {
            (Some(v), _) if v >= 0 => vars.varbit(&self.world.rules.items, v as u32),
            (_, Some(v)) if v >= 0 => vars.varp(v as u32),
            _ => -1,
        };
        let index = if value >= 0 && (value as usize) < transforms.len() - 1 {
            value as usize
        } else {
            transforms.len() - 1
        };
        num(&transforms[index]).filter(|id| *id > 0)
    }

    pub(crate) fn live_placement(
        &mut self,
        player: u32,
        (x, y, level): (i64, i64, i64),
        requested: i64,
        source_key: Option<&str>,
    ) -> Json {
        self.live_placement_in(
            player,
            self.world.content.world_view(player),
            (x, y, level),
            requested,
            source_key,
        )
    }

    /// Resolve a viewer's geometry in an explicit scene, including observed entities.
    pub(crate) fn live_placement_in(
        &mut self,
        player: u32,
        world: i64,
        tile: (i64, i64, i64),
        requested: i64,
        source_key: Option<&str>,
    ) -> Json {
        self.placement_in(player, world, tile, requested, source_key, true, false)
    }

    /// Animation retention follows source geometry, independently of temporary
    /// transform visibility. Interaction and delivery readers still require visibility.
    pub(crate) fn animation_geometry_in(
        &mut self,
        player: u32,
        world: i64,
        tile: (i64, i64, i64),
        requested: i64,
        source_key: Option<&str>,
    ) -> Json {
        self.placement_in(player, world, tile, requested, source_key, false, false)
    }

    /// Stable geometry provenance for persistent animation ownership. Tile-wide
    /// interaction revisions are excluded: unrelated co-anchored edits must not
    /// retire playback. Mutation APIs retire animations when their own source changes.
    pub(crate) fn animation_source_in(
        &mut self,
        player: u32,
        world: i64,
        tile: (i64, i64, i64),
        requested: i64,
    ) -> Json {
        self.placement_in(player, world, tile, requested, None, false, true)
    }

    /// Compose one connected component without publishing any mutations. An edit
    /// replaces a private record at the query anchor; None removes that record.
    fn composed_component_in(
        &mut self,
        player: u32,
        world: i64,
        (x, y, level): (i64, i64, i64),
        edit: Option<(i64, Option<&ServerMessage>)>,
        skip_private_overlays: bool,
    ) -> Option<(Vec<LiveLoc>, Vec<LocPlacement>)> {
        let plane = i32::try_from(level).ok()?;
        scene_plane(self.world, world, plane)?;
        // Resolve the connected moved-root component before filtering to the query tile.
        // A personal override at an authored anchor can bring a moved root back there.
        let all_changes: Vec<_> = self
            .world
            .content
            .loc_changes
            .iter()
            .filter(|(key, _)| key.0 == world && key.1 == level)
            .map(|(_, change)| change.clone())
            .collect();
        let mut anchors = std::collections::BTreeSet::from([(x, y)]);
        if let Some((
            _,
            Some(ServerMessage::LocChange {
                new_tile: Some(to), ..
            }),
        )) = edit
        {
            anchors.insert((to.x, to.y));
        }
        loop {
            let before = anchors.len();
            for change in &all_changes {
                if let (Some(from), Some(to)) = (at(&change["oldTile"]), at(&change["newTile"]))
                    && (anchors.contains(&from) || anchors.contains(&to))
                {
                    anchors.insert(from);
                    anchors.insert(to);
                }
            }
            for (key, message) in self
                .world
                .content
                .personal_locs
                .get(&player)
                .into_iter()
                .flatten()
            {
                if key.0 != world || key.1 != level {
                    continue;
                }
                if let ServerMessage::LocChange {
                    new_tile: Some(to), ..
                } = message
                {
                    let from = (key.2, key.3);
                    let to = (to.x, to.y);
                    if anchors.contains(&from) || anchors.contains(&to) {
                        anchors.insert(from);
                        anchors.insert(to);
                    }
                }
            }
            if anchors.len() == before {
                break;
            }
        }
        let mut current = Vec::new();
        for &(ax, ay) in &anchors {
            let (Ok(ax), Ok(ay)) = (i32::try_from(ax), i32::try_from(ay)) else {
                return None;
            };
            let baseline =
                (self.data).sources_in_scene(self.world, player, world, (ax, ay, plane))?;
            current.extend(baseline);
        }
        let changes = all_changes.into_iter().filter(|change| {
            at(&change["oldTile"]).is_some_and(|t| anchors.contains(&t))
                || at(&change["newTile"]).is_some_and(|t| anchors.contains(&t))
        });
        let temporary: Vec<_> = crate::zones::temporary_layers(self.world)
            .into_iter()
            .filter(|(key, record)| {
                (!skip_private_overlays || record["privateSource"].is_null())
                    && key.0 == world
                    && (key.1 == -1 || key.1 == i64::from(player))
                    && key.2 == level
                    && anchors.contains(&(key.3, key.4))
            })
            .map(|(key, change)| ((key.3 as i32, key.4 as i32), change.clone()))
            .collect();
        let mut personal_changes: std::collections::BTreeMap<_, _> = self
            .world
            .content
            .personal_locs
            .get(&player)
            .into_iter()
            .flatten()
            .filter(|(k, _)| {
                (k.0, k.1) == (world, level)
                    && anchors.contains(&(k.2, k.3))
                    && edit.is_none_or(|(root, _)| (k.2, k.3, k.4) != (x, y, root))
            })
            .map(|(k, message)| (*k, message.clone()))
            .collect();
        if let Some((root, Some(message))) = edit {
            personal_changes.insert((world, level, x, y, root), message.clone());
        }
        let baseline: Vec<_> = current.iter().map(|p| p.placement).collect();
        let current = compose_sources(
            current,
            plane,
            changes,
            temporary,
            personal_changes
                .into_iter()
                .map(|(k, m)| ((k.2 as i32, k.3 as i32), m)),
            |id, requested| self.data.loc_matches(id, requested),
        )?;
        Some((current, baseline))
    }

    pub(crate) fn private_overlay_applies(
        &mut self,
        player: u32,
        world: i64,
        tile: (i64, i64, i64),
        record: &Json,
    ) -> bool {
        self.composed_component_in(player, world, tile, None, true)
            .is_some_and(|(sources, _)| {
                sources
                    .iter()
                    .filter(|p| {
                        i64::from(p.x) == tile.0
                            && i64::from(p.y) == tile.1
                            && Some(i64::from(p.id)) == num(&record["oldId"])
                            && p.provenance == record["privateSource"]
                    })
                    .count()
                    == 1
            })
    }

    pub(crate) fn accepts_private_change_in(
        &mut self,
        player: u32,
        world: i64,
        tile: (i64, i64, i64),
        root: i64,
        message: &ServerMessage,
    ) -> bool {
        self.composed_component_in(player, world, tile, Some((root, Some(message))), false)
            .is_some()
    }

    #[allow(clippy::too_many_arguments)]
    fn placement_in(
        &mut self,
        player: u32,
        world: i64,
        (x, y, level): (i64, i64, i64),
        requested: i64,
        source_key: Option<&str>,
        require_visible: bool,
        source_only: bool,
    ) -> Json {
        let (Ok(px), Ok(py), Ok(plane)) =
            (i32::try_from(x), i32::try_from(y), i32::try_from(level))
        else {
            return Json::Null;
        };
        if scene_plane(self.world, world, plane).is_none()
            || requested <= 0
            || source_key.is_some_and(|key| !kit_core::bounded_key(key))
        {
            return Json::Null;
        }
        let mapping = if world == -1 {
            None
        } else {
            scene_mapping(self.world, player, world)
        };
        // Unknown scene mappings cannot establish absence or base object identity.
        if world != -1 && mapping.is_none() {
            return Json::Null;
        }
        let revisions = &self.world.content.loc_revisions;
        let shared = revisions
            .get(&(world, -1, level, x, y))
            .copied()
            .unwrap_or(0);
        let personal = revisions
            .get(&(world, i64::from(player), level, x, y))
            .copied()
            .unwrap_or(0);
        let Some((current, baseline)) =
            self.composed_component_in(player, world, (x, y, level), None, false)
        else {
            return Json::Null;
        };
        let mut matching = Vec::new();
        for placement in current.into_iter().filter(|p| {
            (p.x, p.y) == (px, py)
                && source_key.is_none_or(|key| p.source_key.as_deref() == Some(key))
        }) {
            let resolved = if require_visible {
                self.transformed_loc(player, placement.id)
            } else {
                Some(i64::from(placement.id))
            };
            if let Some(resolved) = resolved
                && (i64::from(placement.id) == requested
                    || resolved == requested
                    || (source_only && self.data.loc_matches(placement.id, requested)))
            {
                matching.push((placement, resolved));
            }
        }
        // Multiple anchors/layers with this ID are ambiguous without a shape selector.
        let [(p, resolved)] = matching.as_slice() else {
            return Json::Null;
        };
        // Named declarations have independent histories. The tile revision still
        // orders scene projection, but a sibling edit cannot cancel this target.
        let (shared, personal) = if let Some(name) = &p.source_key {
            let history = &self.world.content.named_loc_revisions;
            (
                history
                    .get(&(world, -1, level, name.clone()))
                    .copied()
                    .unwrap_or(0),
                history
                    .get(&(world, i64::from(player), level, name.clone()))
                    .copied()
                    .unwrap_or(0),
            )
        } else {
            (shared, personal)
        };
        if shared == u64::MAX || personal == u64::MAX {
            return Json::Null;
        }
        if source_only {
            return json!({
                "world":world,"owner":player,"level":level,"x":x,"y":y,
                "root":p.root,"id":p.id,"shape":p.shape,"rotation":p.rotation,
                "sourceKey":p.source_key,"mapping":mapping,"provenance":p.provenance,
                "baseline":baseline.iter().filter(|base|p.root == Some((base.id,base.x,base.y)))
                    .map(|base|json!([base.id,base.x,base.y,base.level,base.shape,base.rotation])).collect::<Vec<_>>(),
                "entityGeneration":self.world.content.entity_generations.get(&world).map(u64::to_string),
                "entityBasePlane":self.world.content.world_entities.values().find(|e| e.view == world).map(|e| e.base_plane),
            });
        }
        let mut identity_fields = json!([
            world,
            player,
            level,
            x,
            y,
            p.root,
            p.id,
            p.shape,
            p.rotation,
            resolved,
            shared.to_string(),
            personal.to_string(),
            mapping
        ]);
        if let Some(entity) = self
            .world
            .content
            .world_entities
            .values()
            .find(|e| e.view == world)
        {
            identity_fields
                .as_array_mut()
                .unwrap()
                .push(json!({"entityBasePlane":entity.base_plane}));
        }
        if let Some(generation) = self.world.content.entity_generations.get(&world) {
            identity_fields
                .as_array_mut()
                .unwrap()
                .push(json!({"entityGeneration":generation.to_string()}));
        }
        // Unnamed targets keep their identity encoding.
        if let Some(key) = &p.source_key {
            if let Some(revision) =
                self.world
                    .content
                    .entity_source_revisions
                    .get(&(world, level, key.clone()))
            {
                identity_fields
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"entitySourceRevision":revision.to_string()}));
            }
            identity_fields
                .as_array_mut()
                .unwrap()
                .push(json!({"sourceKey": key, "source":p.provenance}));
        }
        let identity = hex(&Sha256::digest(
            serde_json::to_vec(&identity_fields).expect("location identity is serializable"),
        ));
        // Bind physical source history independently of its current transform.
        // Keep the existing appearance-sensitive identity encoding unchanged.
        let mut source_fields = identity_fields;
        source_fields.as_array_mut().unwrap().remove(9);
        let source_identity = hex(&Sha256::digest(
            serde_json::to_vec(&source_fields).expect("location source identity is serializable"),
        ));
        let mut result = json!({ "id":p.id,"resolvedId":resolved,"shape":p.shape,"rotation":p.rotation,"level":level,"worldViewId":world,"identity":identity,"sourceIdentity":source_identity });
        if let Some(key) = &p.source_key {
            result["sourceKey"] = json!(key);
        }
        if p.source_key.is_none()
            && (matches!(
                p.provenance[0].as_str(),
                Some("personal-exact" | "personal-shape")
            ) || (p.provenance[0] == "temporary"
                && !p.provenance[1]["privateSource"].is_null()))
        {
            result["privateOwnerPlayerId"] = json!(player);
        }
        result
    }
}

/// Capture the exact visible source and its authored approach geometry. Shared
/// by input interactions and content-owned location continuations.
pub(crate) fn capture_target(
    world: &mut World,
    data: &mut Data,
    player: u32,
    id: i64,
    tile: (i32, i32, i32),
    source_key: Option<&str>,
    action: Option<&str>,
) -> Result<
    (
        crate::host::LocationTarget,
        kit_world::RouteStrategy,
        (i32, i32),
    ),
    String,
> {
    let live = crate::locations::LocationReader { world, data }.interaction_placement(
        player,
        (i64::from(tile.0), i64::from(tile.1), i64::from(tile.2)),
        id,
        source_key,
    );
    let identity = live["identity"]
        .as_str()
        .ok_or("location is absent, ambiguous or has no authoritative scene mapping")?;
    let source_level = live["level"].as_i64().ok_or("invalid location plane")? as i32;
    let placement = kit_world::LocPlacement {
        // Appearance transforms gate visibility but do not change the authored
        // collider. Match scene building and shared target adjacency geometry.
        id: live["id"].as_i64().ok_or("invalid location")? as i32,
        x: tile.0,
        y: tile.1,
        level: source_level,
        shape: live["shape"].as_i64().ok_or("invalid location shape")? as i32,
        rotation: live["rotation"]
            .as_i64()
            .ok_or("invalid location rotation")? as i32,
    };
    let door = action.is_some_and(|a| crate::ids::has_op(&world.rules.ids.door_ops, a));
    let (route, face) = crate::interact::placed_loc_route(data, placement, action, door);
    Ok((
        crate::host::LocationTarget {
            id,
            x: tile.0,
            y: tile.1,
            level: source_level,
            source_key: source_key.map(str::to_owned),
            identity: identity.to_owned(),
            route,
        },
        route,
        face,
    ))
}

#[cfg(test)]
mod source_overlay_tests {
    use super::*;

    #[test]
    fn bound_named_overlays_preserve_coanchored_sources_and_reject_stale_parents() {
        for temporary_parent in [false, true] {
            for replacement in [0, 12] {
                let shared = |name: &str| {
                    json!({"sourceKey":name,"oldId":0,"newId":10,
                    "oldTile":{"x":1,"y":2},"newTile":{"x":1,"y":2},"level":0,"newShape":10,"sourceToken":"1"})
                };
                let parent = if temporary_parent {
                    json!({"sourceKey":"one","oldId":0,"newId":10,"tile":{"x":1,"y":2},"newShape":10,"newRotation":0,"token":"1"})
                } else {
                    shared("one")
                };
                let provenance = json!([
                    if temporary_parent {
                        "temporary"
                    } else {
                        "shared"
                    },
                    parent
                ]);
                let mut overlay = json!({"sourceKey":"one","oldId":10,"newId":replacement,
                    "newShape":10,"newRotation":1,"targetSource":provenance,"token":"2"});
                let cache = [LocPlacement {
                    id: 20,
                    x: 1,
                    y: 2,
                    level: 0,
                    shape: 10,
                    rotation: 0,
                }];
                let compose = |overlays: Vec<Json>, parent: Json| {
                    let mut shared = vec![shared("two")];
                    let mut temporary = Vec::new();
                    if temporary_parent {
                        temporary.push(((1, 2), parent));
                    } else {
                        shared.push(parent);
                    }
                    temporary.extend(overlays.into_iter().map(|overlay| ((1, 2), overlay)));
                    compose_locations(&cache, 0, shared, temporary, [], |id, requested| {
                        i64::from(id) == requested
                    })
                    .unwrap()
                };
                let result = compose(vec![overlay.clone()], parent.clone());
                assert!(result.iter().any(|p| p.id == 20 && p.source_key.is_none()));
                assert!(
                    result
                        .iter()
                        .any(|p| p.id == 10 && p.source_key.as_deref() == Some("two"))
                );
                let selected: Vec<_> = result
                    .iter()
                    .filter(|p| p.source_key.as_deref() == Some("one"))
                    .collect();
                if replacement == 0 {
                    assert!(selected.is_empty());
                } else {
                    assert_eq!(selected.len(), 1);
                    assert_eq!(selected[0].id, 12);
                    assert_eq!(selected[0].rotation, 1);
                }
                let mut shared_hide = overlay.clone();
                shared_hide["newId"] = json!(0);
                let mut owner_replacement = overlay.clone();
                owner_replacement["newId"] = json!(14);
                assert!(
                    compose(vec![shared_hide, owner_replacement], parent.clone())
                        .iter()
                        .any(|p| p.id == 14 && p.source_key.as_deref() == Some("one")),
                    "an owner overlay can replace a shared hide bound to the same parent"
                );
                let mut changed = parent.clone();
                changed[if temporary_parent {
                    "token"
                } else {
                    "sourceToken"
                }] = json!("3");
                let result = compose(vec![overlay.clone()], changed);
                assert!(
                    result
                        .iter()
                        .any(|p| p.id == 10 && p.source_key.as_deref() == Some("one")),
                    "same-geometry source replacement invalidates the old overlay"
                );
                overlay["oldId"] = json!(99);
                assert!(
                    compose(vec![overlay], parent)
                        .iter()
                        .any(|p| p.id == 10 && p.source_key.as_deref() == Some("one"))
                );
            }
        }
    }
}
