//! Static collision per 64x64 map square, decoded from the precomputed
//! `cache/collision/{mapX}_{mapY}.bin` files.

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::vec::Vec;

use crate::overlay::OverlayStore;

#[derive(Clone)]
struct Plane {
    size_x: i32,
    size_y: i32,
    flags: Vec<i32>,
}

/// One map square with its border; local tile 0 is world tile `base`.
#[derive(Clone)]
pub struct CollisionSquare {
    base_x: i32,
    base_y: i32,
    size: i32,
    planes: Vec<Plane>,
    /// Bridge columns (render flag 0x2 on plane 1): collision reads drop one plane.
    link_below: Vec<u8>,
}

impl CollisionSquare {
    /// Decode a v1 or v2 collision file. `None` for anything the server would also reject.
    pub fn decode(bytes: &[u8]) -> Option<Self> {
        let mut r = Reader {
            data: bytes,
            pos: 0,
        };
        if bytes.len() < 24 {
            return None;
        }
        let version = r.u8()?;
        if version != 1 && version != 2 {
            return None;
        }
        r.u8()?; // border size
        let size = i32::from(r.u16()?);
        let plane_count = r.u8()?;
        r.take(5)?; // reserved, header map x and y
        let base_x = r.i32()?;
        let base_y = r.i32()?;
        r.take(6)?; // duplicated size and border, padding

        let mut planes = Vec::with_capacity(usize::from(plane_count));
        for _ in 0..plane_count {
            let size_x = i32::from(r.u16()?);
            let size_y = i32::from(r.u16()?);
            let count = r.u32()? as usize;
            let raw = r.take(count.checked_mul(4)?)?;
            let flags = raw
                .as_chunks::<4>()
                .0
                .iter()
                .map(|b| i32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                .collect();
            planes.push(Plane {
                size_x,
                size_y,
                flags,
            });
        }

        let mut link_below = Vec::new();
        if version == 2
            && let Some(len) = r.u32().map(|l| l as usize)
            && len > 0
            && r.remaining() >= len * 5
        {
            link_below = r.take(len)?.to_vec();
        }
        Some(Self {
            base_x,
            base_y,
            size,
            planes,
            link_below,
        })
    }

    /// Map square (`map_x`, `map_y`) with nothing in the way on every plane.
    pub fn open(map_x: i32, map_y: i32) -> Self {
        let plane = Plane {
            size_x: 64,
            size_y: 64,
            flags: alloc::vec![0; 64 * 64],
        };
        Self {
            base_x: map_x * 64,
            base_y: map_y * 64,
            size: 64,
            planes: alloc::vec![plane; 4],
            link_below: Vec::new(),
        }
    }

    fn local(&self, x: i32, y: i32) -> Option<(i32, i32)> {
        let (lx, ly) = (x - self.base_x, y - self.base_y);
        (lx >= 0 && ly >= 0 && lx < self.size && ly < self.size).then_some((lx, ly))
    }

    fn links_below(&self, lx: i32, ly: i32) -> bool {
        let idx = (lx * self.size + ly) as usize;
        self.link_below
            .get(idx >> 3)
            .is_some_and(|b| b & (1 << (idx & 7)) != 0)
    }
}

/// Optional limits for an actor's collision reader, inclusive on both axes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase", deny_unknown_fields)
)]
pub struct CollisionBounds {
    pub min_x: i32,
    pub min_y: i32,
    pub max_x: i32,
    pub max_y: i32,
}
/// Content-selected collision facts. Filtering never supplies missing geometry.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct CollisionReadPolicy {
    pub ignore_flags: i32,
    pub bounds: Option<CollisionBounds>,
}
impl CollisionReadPolicy {
    pub fn valid(self) -> bool {
        self.ignore_flags >= 0
            && self
                .bounds
                .is_none_or(|b| b.min_x <= b.max_x && b.min_y <= b.max_y)
    }
    pub fn contains(self, x: i32, y: i32, size: i32) -> bool {
        self.bounds.is_none_or(|b| {
            x >= b.min_x
                && y >= b.min_y
                && i64::from(x) + i64::from(size.max(1)) - 1 <= i64::from(b.max_x)
                && i64::from(y) + i64::from(size.max(1)) - 1 <= i64::from(b.max_y)
        })
    }
    fn apply(self, x: i32, y: i32, flags: i32) -> i32 {
        if flags == -1 || !self.contains(x, y, 1) {
            -1
        } else {
            flags & !self.ignore_flags
        }
    }
}

/// The reader's scene and private overlay owner; independent of actor position.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct CollisionScope {
    #[cfg_attr(feature = "serde", serde(default))]
    pub policy: CollisionReadPolicy,
    pub view: Option<i64>,
    pub world_view: Option<i64>,
    pub owner: Option<u32>,
}

/// All loaded map squares plus the dynamic overlays. Missing squares read as `None` (blocked).
#[derive(Clone, Default)]
pub struct CollisionWorld {
    pub policy: CollisionReadPolicy,
    squares: BTreeMap<(i32, i32), CollisionSquare>,
    pub doors: OverlayStore,
    /// Shared overworld temporary locs (the world view -1 scoped overlay).
    pub temporary: OverlayStore,
    /// Temporary scenery scoped by (world view, owner); -1 denotes a shared view.
    pub scoped: BTreeMap<(i64, i64), OverlayStore>,
    /// Collision reader's content view and player, selected around routing/movement.
    pub scope_view: Option<i64>,
    pub owner: Option<u32>,
    /// World views with their own collision (a world entity's deck), by view key.
    pub views: BTreeMap<i64, ViewCollision>,
    /// Template-derived static collision, keyed by content world view.
    pub instances: BTreeMap<i64, ViewCollision>,
    /// The view reads come from: set around an actor's routing and movement in that view.
    pub view: Option<i64>,
}

/// A world view's own collision: a reader in it sees only these tiles, the rest blocked.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ViewCollision {
    /// Destination bridge columns; reads above plane zero resolve one plane down.
    pub bridges: BTreeSet<(i32, i32)>,
    /// `(plane, x, y)` -> flags.
    #[cfg_attr(feature = "serde", serde(with = "kit_core::pairs"))]
    pub tiles: BTreeMap<(i32, i32, i32), i32>,
}

impl CollisionWorld {
    pub fn scope(&self) -> CollisionScope {
        CollisionScope {
            view: self.view,
            world_view: self.scope_view,
            owner: self.owner,
            policy: self.policy,
        }
    }

    pub fn set_scope(&mut self, scope: CollisionScope) {
        self.view = scope.view;
        self.scope_view = scope.world_view;
        self.owner = scope.owner;
        self.policy = scope.policy;
    }

    pub fn new() -> Self {
        Self::default()
    }

    pub fn insert(&mut self, map_x: i32, map_y: i32, square: CollisionSquare) {
        self.squares.insert((map_x, map_y), square);
    }

    /// A rendered bridge column in the requested scene. Interaction readers use
    /// this metadata to distinguish an upper authored source from a wrong plane.
    pub fn bridge_at(&self, x: i32, y: i32, view: i64) -> bool {
        if view != -1 {
            return self
                .views
                .get(&view)
                .or_else(|| self.instances.get(&view))
                .is_some_and(|v| v.bridges.contains(&(x, y)));
        }
        self.square(x.div_euclid(64), y.div_euclid(64))
            .and_then(|s| s.local(x, y).map(|(lx, ly)| s.links_below(lx, ly)))
            .unwrap_or(false)
    }

    pub(crate) fn square(&self, map_x: i32, map_y: i32) -> Option<&CollisionSquare> {
        if map_x < 0 || map_y < 0 {
            return None;
        }
        self.squares.get(&(map_x, map_y))
    }

    /// Convert authored overworld overlay planes using loaded cache bridge metadata.
    pub fn project_authored_overlay(&self, overlay: &OverlayStore) -> OverlayStore {
        overlay.project_bridges(|x, y| {
            self.square(x.div_euclid(64), y.div_euclid(64))
                .and_then(|square| {
                    square
                        .local(x, y)
                        .map(|(lx, ly)| square.links_below(lx, ly))
                })
                .unwrap_or(false)
        })
    }

    /// The collision flag of a world tile (`PathService.getCollisionFlagAt` without world views).
    pub fn flag_at(&self, x: i32, y: i32, plane: i32) -> Option<i32> {
        if !self.policy.contains(x, y, 1) {
            return None;
        }
        if let Some(v) = self.view_collision() {
            // Entity decks use relative planes, including negative hold levels.
            // Ordinary instances retain their absolute cache-plane convention.
            let plane = if self.instance_collision().is_some() {
                plane.clamp(0, 3)
            } else {
                plane
            };
            let plane = plane - i32::from(plane > 0 && v.bridges.contains(&(x, y)));
            return Some(self.scoped_overlay(
                x,
                y,
                plane,
                if self.instance_collision().is_some() {
                    *v.tiles.get(&(plane, x, y))?
                } else {
                    // A deck's absent tile is unsupported space, not a floor
                    // obstruction an actor may elect to ignore.
                    match v.tiles.get(&(plane, x, y)) {
                        Some(flags) => *flags,
                        None => return Some(crate::flag::FLOOR),
                    }
                },
            ));
        }
        // A named scene/deck must never borrow geometry from the overworld
        // while absent, unbuilt or disposed. Only the overworld has no view.
        if self.scope_view.is_some_and(|view| view != -1) || self.view.is_some() {
            return None;
        }
        let (plane, flag) = self
            .square(x.div_euclid(64), y.div_euclid(64))?
            .flag_at(x, y, plane)?;
        Some(self.overlay(x, y, plane, flag))
    }

    /// The collision of the view being read, when it has its own.
    pub fn view_collision(&self) -> Option<&ViewCollision> {
        self.instance_collision()
            .or_else(|| self.views.get(&self.view?))
    }

    pub fn instance_collision(&self) -> Option<&ViewCollision> {
        self.instances.get(&self.scope_view?)
    }

    /// Overlays apply on the plane the tile resolved to.
    pub(crate) fn overlay(&self, x: i32, y: i32, plane: i32, flag: i32) -> i32 {
        // Unsupported geometry is a sentinel, not a set of removable flags.
        if flag == -1 {
            return -1;
        }
        let flag = self.doors.apply(x, y, plane, flag);
        let flag = if self.composed_owner().is_some() {
            flag
        } else {
            self.temporary.apply(x, y, plane, flag)
        };
        self.scoped_overlay(x, y, plane, flag)
    }

    fn composed_owner(&self) -> Option<&OverlayStore> {
        self.scoped
            .get(&(self.scope_view.unwrap_or(-1), i64::from(self.owner?)))
    }

    fn scoped_overlay(&self, x: i32, y: i32, plane: i32, flag: i32) -> i32 {
        if flag == -1 {
            return -1;
        }
        self.policy
            .apply(x, y, self.scoped_flags(x, y, plane, flag))
    }
    fn scoped_flags(&self, x: i32, y: i32, plane: i32, mut flag: i32) -> i32 {
        if let Some(owner) = self.composed_owner() {
            return owner.apply(x, y, plane, flag);
        }
        let view = self.scope_view.unwrap_or(-1);
        if let Some(shared) = self.scoped.get(&(view, -1)) {
            flag = shared.apply(x, y, plane, flag);
        }
        if let Some(owner) = self
            .owner
            .and_then(|id| self.scoped.get(&(view, i64::from(id))))
        {
            flag = owner.apply(x, y, plane, flag);
        }
        flag
    }
}

impl CollisionSquare {
    /// The static flag and the plane it was read from.
    pub(crate) fn flag_at(&self, x: i32, y: i32, plane: i32) -> Option<(i32, i32)> {
        let (lx, ly) = self.local(x, y)?;
        let plane = plane.clamp(0, 3);
        // Bridge columns read collision one plane down.
        let plane = if plane > 0 && self.links_below(lx, ly) {
            plane - 1
        } else {
            plane
        };
        let p = self.planes.get(plane as usize)?;
        if lx >= p.size_x || ly >= p.size_y {
            return None;
        }
        let flag = *p.flags.get((lx + ly * p.size_x) as usize)?;
        Some((plane, flag))
    }
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn remaining(&self) -> usize {
        self.data.len() - self.pos
    }

    fn take(&mut self, n: usize) -> Option<&[u8]> {
        let out = self.data.get(self.pos..self.pos.checked_add(n)?)?;
        self.pos += n;
        Some(out)
    }

    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }

    fn u16(&mut self) -> Option<u16> {
        let b = self.take(2)?;
        Some(u16::from_le_bytes([b[0], b[1]]))
    }

    fn u32(&mut self) -> Option<u32> {
        let b = self.take(4)?;
        Some(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn i32(&mut self) -> Option<i32> {
        self.u32().map(|v| v as i32)
    }
}

#[cfg(test)]
mod bridge_overlay_tests {
    use super::*;
    use crate::flag::*;

    #[test]
    fn authored_overlay_planes_follow_cache_bridge_columns_and_wall_edges() {
        let mut square = CollisionSquare::open(0, 0);
        square.link_below = alloc::vec![0; 64 * 64 / 8];
        let index = 20 * 64 + 20;
        square.link_below[index / 8] |= 1 << (index % 8);
        square.planes[0].flags[20 + 20 * 64] = OBJECT | FLOOR;
        let mut world = CollisionWorld::new();
        world.insert(0, 0, square);
        let mut authored = OverlayStore::default();
        authored.remove_flags(20, 20, 1, OBJECT);
        authored.add_flags(20, 20, 1, FLOOR_DECORATION);
        authored.add_flags(21, 20, 1, OBJECT | WALL_WEST | WALL_WEST_PROJECTILE_BLOCKER);
        authored.add_flags(20, 20, 0, OBJECT_PROJECTILE_BLOCKER);
        world.temporary = world.project_authored_overlay(&authored);
        assert_eq!(world.flag_at(20, 20, 1), Some(FLOOR | FLOOR_DECORATION));
        assert_eq!(
            world.flag_at(21, 20, 1),
            Some(OBJECT | WALL_WEST | WALL_WEST_PROJECTILE_BLOCKER)
        );
        assert_eq!(
            world.flag_at(21, 20, 0),
            Some(WALL_WEST | WALL_WEST_PROJECTILE_BLOCKER)
        );
        assert_eq!(
            world.temporary.apply(20, 20, 1, 0),
            0,
            "authored upper object flags do not remain upstairs"
        );
    }
    #[test]
    fn bridge_projection_restores_contributors_from_other_authored_planes() {
        let mut square = CollisionSquare::open(0, 0);
        square.link_below = alloc::vec![0;64*64/8];
        let index = 20 * 64 + 20;
        square.link_below[index / 8] |= 1 << (index % 8);
        let mut world = CollisionWorld::new();
        world.insert(0, 0, square);
        let source = crate::PlacedLoc {
            x: 21,
            y: 20,
            level: 1,
            id: 100,
            shape: 0,
            rotation: 0,
        };
        let survivor = crate::PlacedLoc {
            level: 0,
            id: 101,
            ..source
        };
        let mut layer = crate::TemporaryLocs::default();
        layer.replace(
            100,
            0,
            21,
            20,
            1,
            crate::LocSwap {
                old_shape: Some(0),
                ..Default::default()
            },
            0,
        );
        let types = &mut |_| crate::LocShape {
            size_x: 1,
            size_y: 1,
            clip_type: 2,
            blocks_projectile: true,
        };
        let overlay = crate::TemporaryLocs::rebuild_projected(
            &[&layer],
            &[source, survivor],
            types,
            &mut |overlay| world.project_authored_overlay(overlay),
        );
        let wall = WALL_WEST | WALL_WEST_PROJECTILE_BLOCKER;
        assert_eq!(
            overlay.apply(21, 20, 0, wall),
            wall,
            "ground wall survives removal of a copied upper wall"
        );
        assert_eq!(overlay.apply(21, 20, 1, wall), 0, "upper wall is removed");
        assert_eq!(
            overlay.apply(20, 20, 0, WALL_EAST | WALL_EAST_PROJECTILE_BLOCKER),
            0,
            "ground-level contribution under bridge is not resurrected"
        );
    }
}
