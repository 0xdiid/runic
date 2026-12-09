//! Dynamic collision over the static squares: overlay stores, door wall edits, and
//! temporary loc swaps.

use alloc::collections::{BTreeMap, BTreeSet};

use crate::flag::*;
use crate::scene::{LocShape, shape};

/// Per-tile `(added, removed)` flags, keyed by `(plane, x, y)` on the collision plane
/// a tile resolves to (after bridge demotion).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct OverlayStore {
    #[cfg_attr(feature = "serde", serde(with = "kit_core::pairs"))]
    tiles: BTreeMap<(i32, i32, i32), (i32, i32)>,
}

impl OverlayStore {
    pub fn add_flags(&mut self, x: i32, y: i32, plane: i32, flags: i32) {
        let e = self.tiles.entry((plane, x, y)).or_default();
        e.0 |= flags;
        e.1 &= !flags;
    }

    pub fn remove_flags(&mut self, x: i32, y: i32, plane: i32, flags: i32) {
        let e = self.tiles.entry((plane, x, y)).or_default();
        e.1 |= flags;
        e.0 &= !flags;
    }

    pub fn apply(&self, x: i32, y: i32, plane: i32, base: i32) -> i32 {
        match self.tiles.get(&(plane, x, y)) {
            Some(&(added, removed)) => (base | added) & !removed,
            None => base,
        }
    }

    /// Restore only collision bits this overlay removed; unrelated nearby
    /// authored geometry must not expand the edited area or override other systems.
    fn restore_removed(&mut self, survivor: &Self) {
        for (&tile, &(added, _)) in &survivor.tiles {
            if let Some((own_added, removed)) = self.tiles.get_mut(&tile) {
                let restored = added & *removed;
                *own_added |= restored;
                *removed &= !restored;
            }
        }
    }

    /// Project authored collision through the cache bridge-column rules. Floor
    /// flags stay on their plane; object flags shift down, and adjacent plane-one
    /// wall edges also contribute to plane zero.
    pub fn project_bridges(&self, bridge: impl FnMut(i32, i32) -> bool) -> Self {
        self.project_bridges_relative(0, bridge)
    }

    /// Bridge projection for deck-relative planes; cache plane zero may be negative.
    pub fn project_bridges_relative(
        &self,
        base_plane: i32,
        mut bridge: impl FnMut(i32, i32) -> bool,
    ) -> Self {
        let mut out = Self::default();
        for (&(relative_plane, x, y), &(added, removed)) in &self.tiles {
            let plane = relative_plane + base_plane;
            let linked = bridge(x, y);
            let mut write = |plane, added, removed| {
                out.add_flags(x, y, plane - base_plane, added);
                out.remove_flags(x, y, plane - base_plane, removed);
            };
            if linked {
                write(plane, added & FLOOR, removed & FLOOR);
                if plane > 0 {
                    write(plane - 1, added & !FLOOR, removed & !FLOOR);
                }
            } else {
                write(plane, added, removed);
                if plane == 1 {
                    let mut mask = 0;
                    for (dx, dy, edge) in crate::scene::BRIDGE_NEIGHBOR_WALLS {
                        if bridge(x - dx, y - dy) {
                            mask |= edge;
                        }
                    }
                    write(0, added & mask, removed & mask);
                }
            }
        }
        out.tiles.retain(|_, flags| *flags != (0, 0));
        out
    }

    pub fn is_empty(&self) -> bool {
        self.tiles.is_empty()
    }

    fn edit(&mut self, add: bool, x: i32, y: i32, plane: i32, flags: i32) {
        if add {
            self.add_flags(x, y, plane, flags);
        } else {
            self.remove_flags(x, y, plane, flags);
        }
    }

    /// Door wall collision. Its corner shapes differ from `CollisionMap.addWall` (tri and rect
    /// corners mark two cardinal edges), and that difference is kept.
    #[allow(clippy::too_many_arguments)]
    pub fn wall_collision(
        &mut self,
        add: bool,
        x: i32,
        y: i32,
        plane: i32,
        rotation: i32,
        loc_shape: i32,
        blocks_projectile: bool,
        size_x: i32,
        size_y: i32,
    ) {
        let rot = rotation & 3;
        let proj = |f: i32| if blocks_projectile { f } else { 0 };
        match loc_shape {
            shape::WALL => {
                let (self_flag, neighbour, dx, dy) = [
                    (WALL_WEST, WALL_EAST, -1, 0),
                    (WALL_NORTH, WALL_SOUTH, 0, 1),
                    (WALL_EAST, WALL_WEST, 1, 0),
                    (WALL_SOUTH, WALL_NORTH, 0, -1),
                ][rot as usize];
                self.edit(add, x, y, plane, self_flag);
                self.edit(add, x + dx, y + dy, plane, neighbour);
                if blocks_projectile {
                    self.edit(add, x, y, plane, self_flag << 9);
                    self.edit(add, x + dx, y + dy, plane, neighbour << 9);
                }
            }
            shape::WALL_DIAGONAL => {
                let (w, h) = if rot & 1 == 1 {
                    (size_y, size_x)
                } else {
                    (size_x, size_y)
                };
                let flags = OBJECT | proj(OBJECT_PROJECTILE_BLOCKER);
                for dx in 0..w {
                    for dy in 0..h {
                        self.edit(add, x + dx, y + dy, plane, flags);
                    }
                }
            }
            shape::WALL_CORNER => {
                let f = [
                    WALL_NORTH_WEST,
                    WALL_NORTH_EAST,
                    WALL_SOUTH_EAST,
                    WALL_SOUTH_WEST,
                ][rot as usize];
                self.edit(add, x, y, plane, f);
                if blocks_projectile {
                    self.edit(add, x, y, plane, f << 9);
                }
            }
            shape::WALL_TRI_CORNER | shape::WALL_RECT_CORNER => {
                let (ns, ns_flag, ns_dy, ew, ew_flag, ew_dx) = [
                    (WALL_NORTH, WALL_SOUTH, 1, WALL_WEST, WALL_EAST, -1),
                    (WALL_NORTH, WALL_SOUTH, 1, WALL_EAST, WALL_WEST, 1),
                    (WALL_SOUTH, WALL_NORTH, -1, WALL_EAST, WALL_WEST, 1),
                    (WALL_SOUTH, WALL_NORTH, -1, WALL_WEST, WALL_EAST, -1),
                ][rot as usize];
                self.edit(add, x, y, plane, ns | ew);
                self.edit(add, x, y + ns_dy, plane, ns_flag);
                self.edit(add, x + ew_dx, y, plane, ew_flag);
                if blocks_projectile {
                    self.edit(add, x, y, plane, (ns | ew) << 9);
                }
            }
            _ => {}
        }
    }
}

/// A placed loc, as door transitions describe it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PlacedLoc {
    pub x: i32,
    pub y: i32,
    pub level: i32,
    pub id: u32,
    pub rotation: i32,
    pub shape: i32,
}

/// One authored root's effective replacement. None represents a spawn or removal.
/// Callers resolve identity first; transitions are applied simultaneously, not as an ID chain.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LocTransition {
    pub from: Option<PlacedLoc>,
    pub to: Option<PlacedLoc>,
}

/// Drop the old loc's wall collision, add the new one's.
pub fn transition_door_collision(
    doors: &mut OverlayStore,
    old: PlacedLoc,
    new: PlacedLoc,
    loc_type: &mut dyn FnMut(u32) -> LocShape,
) {
    for (loc, add) in [(old, false), (new, true)] {
        let t = loc_type(loc.id);
        doors.wall_collision(
            add,
            loc.x,
            loc.y,
            loc.level,
            loc.rotation,
            loc.shape,
            t.blocks_projectile,
            t.size_x,
            t.size_y,
        );
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
struct TemporaryLoc {
    old_id: u32,
    new_id: u32,
    old_shape: i32,
    old_rotation: i32,
    new_shape: i32,
    new_rotation: i32,
    expires_at: Option<u32>,
    revision: u32,
}

/// Loc swaps for one collision scope. The host keeps separate stores for the shared
/// overworld and for each (world view, owner) pair.
#[derive(Clone, Debug, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct TemporaryLocs {
    /// Keyed `(level, x, y, old_id, old_shape)`.
    #[cfg_attr(feature = "serde", serde(with = "kit_core::pairs"))]
    locs: BTreeMap<(i32, i32, i32, u32, i32), TemporaryLoc>,
    next_revision: u32,
}

/// Shape and rotation of one side of a swap; `None` fields take the server's defaults.
#[derive(Clone, Copy, Debug, Default)]
pub struct LocSwap {
    pub old_shape: Option<i32>,
    pub old_rotation: Option<i32>,
    pub new_shape: Option<i32>,
    pub new_rotation: Option<i32>,
    pub lifetime_ticks: i32,
}

fn norm_shape(s: Option<i32>) -> i32 {
    s.map_or(shape::NORMAL, |s| s.clamp(0, shape::MAX))
}

impl TemporaryLocs {
    pub fn is_empty(&self) -> bool {
        self.locs.is_empty()
    }

    /// Anchors whose authored shape layers can be masked by this scope.
    pub fn anchors(&self) -> BTreeSet<(i32, i32, i32)> {
        self.locs
            .keys()
            .map(|&(level, x, y, _, _)| (level, x, y))
            .collect()
    }

    /// Persisted write order shared by collision and scene projection.
    pub fn revision(&self, old_id: u32, x: i32, y: i32, level: i32, shape: i32) -> Option<u32> {
        self.locs
            .get(&(level, x, y, old_id, shape))
            .map(|loc| loc.revision)
    }

    /// `replaceTemporaryLoc`; a `new_id` of 0 removes the loc.
    #[allow(clippy::too_many_arguments)]
    pub fn replace(
        &mut self,
        old_id: u32,
        new_id: u32,
        x: i32,
        y: i32,
        level: i32,
        swap: LocSwap,
        current_tick: u32,
    ) {
        let old_shape = norm_shape(swap.old_shape);
        let old_rotation = swap.old_rotation.unwrap_or(0) & 3;
        self.next_revision += 1;
        let level = level.clamp(0, 3);
        self.locs.insert(
            (level, x, y, old_id, old_shape),
            TemporaryLoc {
                old_id,
                new_id,
                old_shape,
                old_rotation,
                new_shape: norm_shape(swap.new_shape.or(Some(old_shape))),
                new_rotation: swap.new_rotation.unwrap_or(old_rotation) & 3,
                expires_at: (swap.lifetime_ticks > 0)
                    .then(|| current_tick + swap.lifetime_ticks as u32),
                revision: self.next_revision,
            },
        );
    }

    /// False when nothing was stored under that key.
    pub fn clear(
        &mut self,
        old_id: u32,
        x: i32,
        y: i32,
        level: i32,
        old_shape: Option<i32>,
    ) -> bool {
        self.locs
            .remove(&(level.clamp(0, 3), x, y, old_id, norm_shape(old_shape)))
            .is_some()
    }

    /// Drop swaps whose lifetime ended; returns how many.
    pub fn expire(&mut self, current_tick: u32) -> usize {
        let before = self.locs.len();
        self.locs
            .retain(|_, l| l.expires_at.is_none_or(|t| current_tick < t));
        before - self.locs.len()
    }

    /// Resolve visible temporary shape layers in write order, remove declared
    /// sources, then add surviving geometry. Hidden intermediate footprints must
    /// not contribute collision, and source removals must not erase survivors.
    pub fn rebuild(&self, loc_type: &mut dyn FnMut(u32) -> LocShape) -> OverlayStore {
        Self::rebuild_layers(&[self], loc_type)
    }

    /// Compose lower-to-upper scopes before deriving flags; owner overlays are
    /// complete projections, not patches applied over shared geometry.
    pub fn rebuild_layers(
        layers: &[&Self],
        loc_type: &mut dyn FnMut(u32) -> LocShape,
    ) -> OverlayStore {
        Self::rebuild_with_baseline(layers, &[], loc_type)
    }

    /// Reconcile shape masks with authored occupants at the affected anchors.
    pub fn rebuild_with_baseline(
        layers: &[&Self],
        baseline: &[PlacedLoc],
        loc_type: &mut dyn FnMut(u32) -> LocShape,
    ) -> OverlayStore {
        Self::rebuild_projected(layers, baseline, loc_type, &mut |overlay| overlay.clone())
    }

    /// Project removals and survivors before reconciling their contributions:
    /// bridge folding can make objects from different authored planes overlap.
    pub fn rebuild_projected(
        layers: &[&Self],
        baseline: &[PlacedLoc],
        loc_type: &mut dyn FnMut(u32) -> LocShape,
        project: &mut dyn FnMut(&OverlayStore) -> OverlayStore,
    ) -> OverlayStore {
        Self::rebuild_projected_transitions(layers, baseline, &[], loc_type, project)
    }

    /// Compose exact authored-root transitions before temporary shape layers. Baseline
    /// must include neighboring contributors whose flags overlap removed footprints.
    pub fn rebuild_projected_transitions(
        layers: &[&Self],
        baseline: &[PlacedLoc],
        transitions: &[LocTransition],
        loc_type: &mut dyn FnMut(u32) -> LocShape,
        project: &mut dyn FnMut(&OverlayStore) -> OverlayStore,
    ) -> OverlayStore {
        // Retain each transition's authored root through masking. Equal final
        // placements can have distinct roots and must be filtered independently.
        let effective =
            || {
                baseline
                    .iter()
                    .filter(|loc| {
                        !transitions
                            .iter()
                            .any(|change| change.from.as_ref() == Some(*loc))
                    })
                    .map(|loc| (loc, Some(loc)))
                    .chain(transitions.iter().filter_map(|change| {
                        change.to.as_ref().map(|loc| (loc, change.from.as_ref()))
                    }))
            };
        let mut out = OverlayStore::default();
        let mut paint = |out: &mut OverlayStore,
                         id: u32,
                         s: i32,
                         rot: i32,
                         add: bool,
                         x: i32,
                         y: i32,
                         level: i32| {
            if id == 0 {
                return;
            }
            let t = loc_type(id);
            if t.clip_type == 0 {
                return;
            }
            match s {
                shape::WALL..=shape::WALL_RECT_CORNER => {
                    out.wall_collision(add, x, y, level, rot, s, t.blocks_projectile, 1, 1)
                }
                shape::FLOOR_DECORATION if t.clip_type == 1 => {
                    out.edit(add, x, y, level, FLOOR_DECORATION)
                }
                shape::WALL_DIAGONAL | shape::NORMAL | shape::NORMAL_DIAGONAL => {
                    let (w, h) = if rot & 1 == 1 {
                        (t.size_y, t.size_x)
                    } else {
                        (t.size_x, t.size_y)
                    };
                    let flags = OBJECT
                        | if t.blocks_projectile {
                            OBJECT_PROJECTILE_BLOCKER
                        } else {
                            0
                        };
                    for tx in x..x + w.max(1) {
                        for ty in y..y + h.max(1) {
                            out.edit(add, tx, ty, level, flags);
                        }
                    }
                }
                _ => {}
            }
        };
        for loc in transitions.iter().filter_map(|change| change.from) {
            paint(
                &mut out,
                loc.id,
                loc.shape,
                loc.rotation,
                false,
                loc.x,
                loc.y,
                loc.level,
            );
        }
        let mut visible = BTreeMap::new();
        let mut masked = BTreeSet::new();
        for layer in layers {
            let mut by_revision: alloc::vec::Vec<_> = layer.locs.iter().collect();
            by_revision.sort_by_key(|(_, loc)| loc.revision);
            for (&(level, x, y, _, _), loc) in by_revision {
                paint(
                    &mut out,
                    loc.old_id,
                    loc.old_shape,
                    loc.old_rotation,
                    false,
                    x,
                    y,
                    level,
                );
                masked.insert((level, x, y, loc.old_shape));
                masked.insert((level, x, y, loc.new_shape));
                visible.remove(&(level, x, y, loc.old_shape));
                visible.remove(&(level, x, y, loc.new_shape));
                if loc.new_id > 0 {
                    visible.insert((level, x, y, loc.new_shape), (loc.new_id, loc.new_rotation));
                }
            }
        }
        let is_masked = |loc: &PlacedLoc, root: Option<&PlacedLoc>| {
            masked.contains(&(loc.level, loc.x, loc.y, loc.shape))
                || root
                    .is_some_and(|root| masked.contains(&(root.level, root.x, root.y, root.shape)))
        };
        // Remove all masked authored footprints before restoring any survivors.
        for (loc, _) in effective().filter(|(loc, root)| is_masked(loc, *root)) {
            paint(
                &mut out,
                loc.id,
                loc.shape,
                loc.rotation,
                false,
                loc.x,
                loc.y,
                loc.level,
            );
        }
        let mut survivors = OverlayStore::default();
        for (loc, _) in effective().filter(|(loc, root)| !is_masked(loc, *root)) {
            paint(
                &mut survivors,
                loc.id,
                loc.shape,
                loc.rotation,
                true,
                loc.x,
                loc.y,
                loc.level,
            );
        }
        let mut out = project(&out);
        out.restore_removed(&project(&survivors));
        let mut additions = OverlayStore::default();
        for loc in transitions.iter().filter_map(|change| {
            change
                .to
                .filter(|loc| !is_masked(loc, change.from.as_ref()))
        }) {
            paint(
                &mut additions,
                loc.id,
                loc.shape,
                loc.rotation,
                true,
                loc.x,
                loc.y,
                loc.level,
            );
        }
        for ((level, x, y, shape), (id, rotation)) in visible {
            paint(&mut additions, id, shape, rotation, true, x, y, level);
        }
        for ((plane, x, y), (added, _)) in project(&additions).tiles {
            out.add_flags(x, y, plane, added);
        }
        out
    }
}
