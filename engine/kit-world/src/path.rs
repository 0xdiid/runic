//! Route requests over static collision, without overlays or world views.

use alloc::vec::Vec;

use crate::collision::CollisionWorld;
use crate::flag::*;
use crate::pathfinder::{DIR_EAST, DIR_NORTH, DIR_SOUTH, DIR_WEST, Pathfinder};
use crate::route::RouteStrategy;

/// The server's graph covers the loaded scene, not just 16 tiles around the actor.
pub const DEFAULT_GRAPH_SIZE: i32 = 128;
pub const DEFAULT_MAX_STEPS: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PathRequest {
    pub from_x: i32,
    pub from_y: i32,
    pub plane: i32,
    pub to_x: i32,
    pub to_y: i32,
    pub size: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PathSteps {
    /// Forward tiles, excluding the start.
    pub steps: Vec<(i32, i32)>,
    /// The selected end tile (destination or the alternative), when the mover moves.
    pub end: Option<(i32, i32)>,
}

/// Failure reasons, worded as the TypeScript server reports them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PathError {
    NoPath,
    TraceOverflow,
    TraceOutOfBounds,
    TraceMissingDirection,
    TraceBlocked,
}

impl PathError {
    pub fn message(self) -> &'static str {
        match self {
            Self::NoPath => "no path",
            Self::TraceOverflow => "path trace overflow",
            Self::TraceOutOfBounds => "path trace out of bounds",
            Self::TraceMissingDirection => "path trace missing direction",
            Self::TraceBlocked => "path trace blocked",
        }
    }
}

pub struct PathService {
    pf: Pathfinder,
    trace: Vec<(i32, i32)>,
}

impl Default for PathService {
    fn default() -> Self {
        Self::new(DEFAULT_GRAPH_SIZE)
    }
}

impl PathService {
    pub fn new(graph_size: i32) -> Self {
        Self {
            pf: Pathfinder::new(graph_size),
            trace: Vec::new(),
        }
    }

    fn search(
        &mut self,
        world: &CollisionWorld,
        req: &PathRequest,
        route: Option<RouteStrategy>,
    ) -> Option<usize> {
        // CollisionWorld normalizes cache planes and preserves entity-relative planes.
        let (size, plane) = (req.size.max(1), req.plane);
        self.pf.fill_flags(world, req.from_x, req.from_y, plane);
        let route = route.unwrap_or(RouteStrategy::Exact {
            x: req.to_x,
            y: req.to_y,
        });
        self.pf
            .find_path(req.from_x, req.from_y, size, plane, &route, world)
    }

    /// Turn-point waypoints from the source to the route end.
    pub fn find_path(
        &mut self,
        world: &CollisionWorld,
        req: &PathRequest,
        route: Option<RouteStrategy>,
    ) -> Result<Vec<(i32, i32)>, PathError> {
        let (size, plane) = (req.size.max(1), req.plane);
        let arrived = match route {
            Some(r) => r.has_arrived(req.from_x, req.from_y, size, world, plane),
            None => (req.from_x, req.from_y) == (req.to_x, req.to_y),
        };
        if arrived {
            return Ok(Vec::new());
        }
        let count = self.search(world, req, route).ok_or(PathError::NoPath)?;
        Ok(self.pf.waypoints[..count].iter().rev().copied().collect())
    }

    /// Every tile of the route, forward, at most `max_steps` of them (those nearest the source).
    pub fn find_path_steps(
        &mut self,
        world: &CollisionWorld,
        req: &PathRequest,
        max_steps: usize,
        route: Option<RouteStrategy>,
    ) -> Result<PathSteps, PathError> {
        let none = PathSteps {
            steps: Vec::new(),
            end: None,
        };
        if route.is_none() && (req.from_x, req.from_y) == (req.to_x, req.to_y) {
            return Ok(none);
        }
        let count = self.search(world, req, route).ok_or(PathError::NoPath)?;
        if count == 0 || max_steps == 0 {
            return Ok(none);
        }

        let g = self.pf.graph_size;
        let (base_x, base_y) = (req.from_x - g / 2, req.from_y - g / 2);
        let end = self.pf.waypoints[0];
        let (mut tx, mut ty) = end;
        self.trace.clear();
        let guard_max = (g * g + 8) as usize;
        while (tx, ty) != (req.from_x, req.from_y) {
            if self.trace.len() > guard_max {
                return Err(PathError::TraceOverflow);
            }
            self.trace.push((tx, ty));
            let (gx, gy) = (tx - base_x, ty - base_y);
            if gx < 0 || gy < 0 || gx >= g || gy >= g {
                return Err(PathError::TraceOutOfBounds);
            }
            let dir = self.pf.directions[self.pf.cell(gx, gy)];
            if dir == 0 {
                return Err(PathError::TraceMissingDirection);
            }
            if dir & DIR_EAST != 0 {
                tx += 1;
            } else if dir & DIR_WEST != 0 {
                tx -= 1;
            }
            if dir & DIR_NORTH != 0 {
                ty += 1;
            } else if dir & DIR_SOUTH != 0 {
                ty -= 1;
            }
        }

        let keep = self.trace.len().min(max_steps);
        let steps: Vec<_> = self.trace[self.trace.len() - keep..]
            .iter()
            .rev()
            .copied()
            .collect();
        let (mut x, mut y) = (req.from_x, req.from_y);
        for &(sx, sy) in &steps {
            if !can_actor_step(world, x, y, sx, sy, req.plane, req.size) {
                return Err(PathError::TraceBlocked);
            }
            (x, y) = (sx, sy);
        }
        Ok(PathSteps {
            steps,
            end: Some(end),
        })
    }
}

/// Whether a `size` mover can take one step from `(x, y)` to `(to_x, to_y)`.
pub fn can_actor_step(
    world: &CollisionWorld,
    x: i32,
    y: i32,
    to_x: i32,
    to_y: i32,
    plane: i32,
    size: i32,
) -> bool {
    let (dx, dy) = (to_x - x, to_y - y);
    if dx == 0 && dy == 0 {
        return true;
    }
    if dx.abs() > 1 || dy.abs() > 1 {
        return false;
    }
    can_actor_move(world, x, y, dx, dy, plane, size.max(1))
}

/// The OSRS NPC "dumb" step toward a target: diagonal, then x, then y, else stay.
pub fn npc_step(
    world: &CollisionWorld,
    x: i32,
    y: i32,
    to_x: i32,
    to_y: i32,
    plane: i32,
    size: i32,
) -> Option<(i32, i32)> {
    let (dx, dy) = ((to_x - x).signum(), (to_y - y).signum());
    let candidates: &[(i32, i32)] = match (dx, dy) {
        (0, 0) => return None,
        (_, 0) | (0, _) => &[(dx, dy)],
        _ => &[(dx, dy), (dx, 0), (0, dy)],
    };
    candidates
        .iter()
        .find(|&&(cx, cy)| can_actor_move(world, x, y, cx, cy, plane, size))
        .map(|&(cx, cy)| (x + cx, y + cy))
}

fn can_actor_move(
    world: &CollisionWorld,
    x: i32,
    y: i32,
    dx: i32,
    dy: i32,
    plane: i32,
    size: i32,
) -> bool {
    if size == 1 {
        if !can_move_direction(world, x, y, dx, dy, plane)
            || (dx != 0
                && dy != 0
                && (!can_move_direction(world, x, y, dx, 0, plane)
                    || !can_move_direction(world, x, y, 0, dy, plane)))
        {
            return false;
        }
    } else {
        // Test the entering perimeter, as the multi-tile path search does. Applying
        // a one-tile diagonal check to every body tile also tests trailing edges:
        // that incorrectly prevents a large actor turning away from a wall.
        let clear = |ox, oy, mask| {
            world
                .flag_at(x + ox, y + oy, plane)
                .is_some_and(|f| f & mask == 0)
        };
        let s = size;
        let allowed = match (dx, dy) {
            (-1, 0) => {
                clear(-1, 0, BLOCK_SOUTH_WEST)
                    && clear(-1, s - 1, BLOCK_NORTH_WEST)
                    && (1..s - 1).all(|i| clear(-1, i, BLOCK_NORTH_AND_SOUTH_EAST))
            }
            (1, 0) => {
                clear(s, 0, BLOCK_SOUTH_EAST)
                    && clear(s, s - 1, BLOCK_NORTH_EAST)
                    && (1..s - 1).all(|i| clear(s, i, BLOCK_NORTH_AND_SOUTH_WEST))
            }
            (0, -1) => {
                clear(0, -1, BLOCK_SOUTH_WEST)
                    && clear(s - 1, -1, BLOCK_SOUTH_EAST)
                    && (1..s - 1).all(|i| clear(i, -1, BLOCK_NORTH_EAST_AND_WEST))
            }
            (0, 1) => {
                clear(0, s, BLOCK_NORTH_WEST)
                    && clear(s - 1, s, BLOCK_NORTH_EAST)
                    && (1..s - 1).all(|i| clear(i, s, BLOCK_SOUTH_EAST_AND_WEST))
            }
            (-1, -1) => {
                clear(-1, -1, BLOCK_SOUTH_WEST)
                    && (1..s).all(|i| {
                        clear(-1, i - 1, BLOCK_NORTH_AND_SOUTH_EAST)
                            && clear(i - 1, -1, BLOCK_NORTH_EAST_AND_WEST)
                    })
            }
            (1, -1) => {
                clear(s, -1, BLOCK_SOUTH_EAST)
                    && (1..s).all(|i| {
                        clear(s, i - 1, BLOCK_NORTH_AND_SOUTH_WEST)
                            && clear(i, -1, BLOCK_NORTH_EAST_AND_WEST)
                    })
            }
            (-1, 1) => {
                clear(-1, s, BLOCK_NORTH_WEST)
                    && (1..s).all(|i| {
                        clear(-1, i, BLOCK_NORTH_AND_SOUTH_EAST)
                            && clear(i - 1, s, BLOCK_SOUTH_EAST_AND_WEST)
                    })
            }
            (1, 1) => {
                clear(s, s, BLOCK_NORTH_EAST)
                    && (1..s).all(|i| {
                        clear(i, s, BLOCK_SOUTH_EAST_AND_WEST)
                            && clear(s, i, BLOCK_NORTH_AND_SOUTH_WEST)
                    })
            }
            _ => false,
        };
        if !allowed {
            return false;
        }
    }
    for i in 0..size {
        for j in 0..size {
            if world.flag_at(x + i, y + j, plane).is_none() {
                return false;
            }
            match world.flag_at(x + dx + i, y + dy + j, plane) {
                Some(f) if f & (FLOOR_BLOCKED | OBJECT | OBJECT_ROUTE_BLOCKER) == 0 => {}
                _ => return false,
            }
        }
    }
    true
}

fn can_move_direction(
    world: &CollisionWorld,
    x: i32,
    y: i32,
    dx: i32,
    dy: i32,
    plane: i32,
) -> bool {
    if world.flag_at(x, y, plane).is_none() {
        return false;
    }
    let Some(dest) = world.flag_at(x + dx, y + dy, plane) else {
        return false;
    };
    let mask = match (dx, dy) {
        (-1, 0) => BLOCK_WEST,
        (1, 0) => BLOCK_EAST,
        (0, -1) => BLOCK_SOUTH,
        (0, 1) => BLOCK_NORTH,
        (-1, -1) => BLOCK_SOUTH_WEST,
        (1, -1) => BLOCK_SOUTH_EAST,
        (-1, 1) => BLOCK_NORTH_WEST,
        (1, 1) => BLOCK_NORTH_EAST,
        _ => 0,
    };
    dest & mask == 0
}
