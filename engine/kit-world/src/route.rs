//! Arrival tests for the route finder. Movers are square;
//! `(x, y)` is the mover's south-west tile.

use crate::collision::CollisionWorld;
use crate::flag::{
    BLOCK_EAST, BLOCK_NORTH, BLOCK_SOUTH, BLOCK_WEST, WALL_EAST, WALL_NORTH, WALL_SOUTH, WALL_WEST,
};
use crate::los::{los_coordinate, projectile_clear, projectile_clear_to_surface};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum RouteStrategy {
    /// Arrive on exactly this tile, ignoring mover size.
    Exact { x: i32, y: i32 },
    /// Stand with any footprint tile on the rectangle.
    Rect {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
    },
    /// Cardinally adjacent to the rectangle with no wall on the shared edge.
    /// `block_access` is the rotated N=1, E=2, S=4, W=8 mask.
    RectAdjacent {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        allow_overlap: bool,
        allow_large_diagonal: bool,
        block_access: i32,
    },
    /// Cardinally adjacent to the rectangle, walls ignored (for doors: either side of the
    /// wall). Overlap counts for movers larger than one tile.
    CardinalAdjacent {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        allow_overlap: bool,
    },
    /// Within Chebyshev `range` of the rectangle and not underneath it.
    RectWithinRange {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        range: i32,
    },
    /// As `RectWithinRange`, with projectile line of sight from the facing tile of the mover
    /// to the facing tile of the rectangle.
    RectLineOfSight {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        range: i32,
    },
    /// As `RectLineOfSight`, but the ray ends on an opaque object's surface.
    /// The final tile's object mask does not obstruct its own surface; walls do.
    RectSurfaceLineOfSight {
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        range: i32,
    },
    /// A wall (shapes 0-3, 9) or wall decoration (4-8) placed with `rotation`: the client's
    /// `reachWall` and `reachWallDecor`. Its own tile, its open face, and sides whose tile has
    /// no wall toward it.
    WallLoc {
        x: i32,
        y: i32,
        shape: i32,
        rotation: i32,
    },
}

#[derive(Clone, Copy)]
enum Side {
    West,
    East,
    South,
    North,
}

impl RouteStrategy {
    /// The south-west corner used by the alternative-route search.
    pub fn approx_dest(&self) -> (i32, i32) {
        match *self {
            Self::Exact { x, y }
            | Self::Rect { x, y, .. }
            | Self::RectAdjacent { x, y, .. }
            | Self::CardinalAdjacent { x, y, .. }
            | Self::RectWithinRange { x, y, .. }
            | Self::RectLineOfSight { x, y, .. }
            | Self::RectSurfaceLineOfSight { x, y, .. }
            | Self::WallLoc { x, y, .. } => (x, y),
        }
    }

    pub fn dest_size(&self) -> (i32, i32) {
        match *self {
            Self::Exact { .. } | Self::WallLoc { .. } => (1, 1),
            Self::Rect { width, height, .. }
            | Self::RectAdjacent { width, height, .. }
            | Self::CardinalAdjacent { width, height, .. }
            | Self::RectWithinRange { width, height, .. }
            | Self::RectLineOfSight { width, height, .. }
            | Self::RectSurfaceLineOfSight { width, height, .. } => (width.max(1), height.max(1)),
        }
    }

    pub fn has_arrived(
        &self,
        x: i32,
        y: i32,
        size: i32,
        world: &CollisionWorld,
        plane: i32,
    ) -> bool {
        // Geometric arrival alone cannot authorize an interaction in a scene
        // whose collision has not been installed (or has been disposed).
        if world.scope_view.is_some_and(|view| view != -1) || world.view.is_some() {
            let available = |(x, y)| world.flag_at(x, y, plane).is_some_and(|flags| flags != -1);
            if !available((x, y)) || !available(self.approx_dest()) {
                return false;
            }
        }
        let s = size.max(1);
        let (src_max_x, src_max_y) = (x + s - 1, y + s - 1);
        let (min_x, min_y) = self.approx_dest();
        let (w, h) = self.dest_size();
        let (max_x, max_y) = (min_x + w - 1, min_y + h - 1);
        let overlaps = x <= max_x && src_max_x >= min_x && y <= max_y && src_max_y >= min_y;
        match *self {
            Self::Exact { x: dx, y: dy } => x == dx && y == dy,
            Self::Rect { .. } => overlaps,
            // ponytail: movers larger than one tile use the rect-adjacent test, not the
            // client's `reachWallN`; only NPCs are that large and they do not op locs.
            Self::WallLoc { .. } if s > 1 => Self::RectAdjacent {
                x: min_x,
                y: min_y,
                width: 1,
                height: 1,
                allow_overlap: false,
                allow_large_diagonal: false,
                block_access: 0,
            }
            .has_arrived(x, y, s, world, plane),
            Self::WallLoc {
                shape, rotation, ..
            } => {
                let Some(flags) = world.flag_at(x, y, plane) else {
                    return false;
                };
                reach_wall_loc(shape, rotation & 3, (x - min_x, y - min_y), flags)
            }
            Self::CardinalAdjacent { allow_overlap, .. } => {
                if overlaps {
                    return s > 1 || allow_overlap;
                }
                let y_overlap = y <= max_y && src_max_y >= min_y;
                let x_overlap = x <= max_x && src_max_x >= min_x;
                ((src_max_x == min_x - 1 || x == max_x + 1) && y_overlap)
                    || ((src_max_y == min_y - 1 || y == max_y + 1) && x_overlap)
            }
            Self::RectLineOfSight { range, .. } | Self::RectSurfaceLineOfSight { range, .. } => {
                let within = Self::RectWithinRange {
                    x: min_x,
                    y: min_y,
                    width: w,
                    height: h,
                    range,
                };
                within.has_arrived(x, y, s, world, plane) && {
                    let from = (los_coordinate(x, min_x, s), los_coordinate(y, min_y, s));
                    let to = (los_coordinate(min_x, x, w), los_coordinate(min_y, y, h));
                    if matches!(self, Self::RectSurfaceLineOfSight { .. }) {
                        projectile_clear_to_surface(world, from, to, plane)
                    } else {
                        projectile_clear(world, from, to, plane)
                    }
                }
            }
            Self::RectWithinRange { range, .. } => {
                if overlaps {
                    return false;
                }
                let dx = if x > max_x {
                    x - max_x
                } else if min_x > src_max_x {
                    min_x - src_max_x
                } else {
                    0
                };
                let dy = if y > max_y {
                    y - max_y
                } else if min_y > src_max_y {
                    min_y - src_max_y
                } else {
                    0
                };
                dx.max(dy) <= range.max(1)
            }
            Self::RectAdjacent {
                allow_overlap,
                allow_large_diagonal,
                block_access,
                ..
            } => {
                if overlaps {
                    return allow_overlap;
                }
                let y_overlap = y <= max_y && src_max_y >= min_y;
                let x_overlap = x <= max_x && src_max_x >= min_x;
                let on_west = src_max_x == min_x - 1 && y_overlap;
                let on_east = x == max_x + 1 && y_overlap;
                let on_south = src_max_y == min_y - 1 && x_overlap;
                let on_north = y == max_y + 1 && x_overlap;

                if !(on_west || on_east || on_south || on_north) {
                    if allow_large_diagonal {
                        let x_touch = src_max_x == min_x - 1 || x == max_x + 1;
                        let y_touch = src_max_y == min_y - 1 || y == max_y + 1;
                        return x_touch && y_touch;
                    }
                    return false;
                }
                let b = block_access;
                if (on_north && b & 1 != 0)
                    || (on_east && b & 2 != 0)
                    || (on_south && b & 4 != 0)
                    || (on_west && b & 8 != 0)
                {
                    return false;
                }

                // Arrived if any tile along the shared edge is not walled off.
                if on_west || on_east {
                    let (px, tx, side) = if on_west {
                        (src_max_x, min_x, Side::West)
                    } else {
                        (x, max_x, Side::East)
                    };
                    (y.max(min_y)..=src_max_y.min(max_y))
                        .any(|ty| !edge_wall_blocked(world, plane, px, ty, tx, ty, side))
                } else {
                    let (py, ty, side) = if on_south {
                        (src_max_y, min_y, Side::South)
                    } else {
                        (y, max_y, Side::North)
                    };
                    (x.max(min_x)..=src_max_x.min(max_x))
                        .any(|tx| !edge_wall_blocked(world, plane, tx, py, tx, ty, side))
                }
            }
        }
    }
}

/// The mover's offset from a wall loc's tile and the flags of the mover's tile.
fn reach_wall_loc(shape: i32, rotation: i32, offset: (i32, i32), flags: i32) -> bool {
    // Sides in rotation order; a mover on side `i` checks `block[i]` on its own tile.
    const SIDES: [(i32, i32); 4] = [(-1, 0), (0, 1), (1, 0), (0, -1)];
    const BLOCK: [i32; 4] = [BLOCK_WEST, BLOCK_NORTH, BLOCK_EAST, BLOCK_SOUTH];
    const WALL: [i32; 4] = [WALL_EAST, WALL_SOUTH, WALL_WEST, WALL_NORTH];
    if offset == (0, 0) {
        return true;
    }
    let Some(side) = SIDES.iter().position(|&s| s == offset) else {
        return false;
    };
    let r = rotation as usize;
    let free = |mask: i32| flags & mask == 0;
    match shape {
        // A straight wall: its face is free, the two ends past no wall.
        0 => side == r || (side != (r + 2) % 4 && free(BLOCK[side])),
        // A corner: both faces free, the other sides past no wall.
        2 => side == r || side == (r + 1) % 4 || free(BLOCK[side]),
        // A diagonal wall, and a diagonal decoration on both corners.
        9 | 8 => free(WALL[side]),
        // A diagonal decoration on one corner: the two sides it faces.
        6 | 7 => {
            let a = if shape == 7 { (r + 2) % 4 } else { r };
            // Rotation 0 faces east and south, each next one a quarter turn on.
            let faces = [[2, 3], [0, 3], [0, 1], [2, 1]][a];
            faces.contains(&side) && free(WALL[side])
        }
        // Corner pieces and straight decorations: only from their own tile.
        _ => false,
    }
}

/// `side` is where the mover stands relative to the target.
fn edge_wall_blocked(
    world: &CollisionWorld,
    plane: i32,
    px: i32,
    py: i32,
    tx: i32,
    ty: i32,
    side: Side,
) -> bool {
    let mover = world.flag_at(px, py, plane).unwrap_or(-1);
    let target = world.flag_at(tx, ty, plane).unwrap_or(-1);
    let (mover_wall, target_wall) = match side {
        Side::West => (WALL_EAST, WALL_WEST),
        Side::East => (WALL_WEST, WALL_EAST),
        Side::South => (WALL_NORTH, WALL_SOUTH),
        Side::North => (WALL_SOUTH, WALL_NORTH),
    };
    mover & mover_wall != 0 || target & target_wall != 0
}

#[cfg(test)]
mod tests {
    use super::*;

    const W: (i32, i32) = (-1, 0);
    const N: (i32, i32) = (0, 1);
    const E: (i32, i32) = (1, 0);
    const S: (i32, i32) = (0, -1);

    #[test]
    fn wall_loc_reach_follows_the_client_tables() {
        let reach = |shape, rot, side, flags| reach_wall_loc(shape, rot, side, flags);
        // A straight west wall: its face, the ends past no wall, never its back.
        assert!(reach(0, 0, W, WALL_EAST));
        assert!(reach(0, 0, N, 0) && !reach(0, 0, N, WALL_SOUTH));
        assert!(!reach(0, 0, E, 0));
        // A north-east corner (rotation 1): both faces free.
        assert!(reach(2, 1, N, WALL_SOUTH) && reach(2, 1, E, WALL_WEST));
        assert!(reach(2, 1, S, 0) && !reach(2, 1, S, WALL_NORTH));
        // A diagonal decoration at rotation 0 faces east and south; shape 7 turns it half.
        assert!(reach(6, 0, E, 0) && reach(6, 0, S, 0) && !reach(6, 0, W, 0));
        assert!(reach(7, 0, W, 0) && reach(7, 0, N, 0) && !reach(7, 0, E, 0));
        // A straight decoration only from its own tile.
        assert!(reach(4, 0, (0, 0), 0) && !reach(4, 0, W, 0));
        // Diagonals: every side, past no wall.
        assert!(reach(9, 2, S, 0) && !reach(9, 2, S, WALL_NORTH));
    }
}
