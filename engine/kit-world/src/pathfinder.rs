//! The BFS route finder: a breadth-first flood
//! over a square graph centred on the mover, then a turn-point trace back.

use alloc::vec;
use alloc::vec::Vec;

use crate::collision::CollisionWorld;
use crate::flag::*;
use crate::route::RouteStrategy;

const DEFAULT_DISTANCE: i32 = 99_999_999;
const ALTERNATIVE_ROUTE_MAX_DISTANCE: i32 = 100;
const ALTERNATIVE_ROUTE_RANGE: i32 = 10;
/// OSRS server routes keep at most 25 waypoints.
const MAX_WAYPOINTS: usize = 25;

pub(crate) const DIR_NORTH: i32 = 0x1;
pub(crate) const DIR_EAST: i32 = 0x2;
pub(crate) const DIR_SOUTH: i32 = 0x4;
pub(crate) const DIR_WEST: i32 = 0x8;
const DIR_SOURCE: i32 = 99;

/// Reusable search buffers. Grids are indexed `gx * graph_size + gy`.
pub(crate) struct Pathfinder {
    pub(crate) graph_size: i32,
    pub(crate) directions: Vec<i32>,
    distances: Vec<i32>,
    pub(crate) flags: Vec<i32>,
    /// BFS ring of graph coordinates.
    queue_x: Vec<i32>,
    queue_y: Vec<i32>,
    /// Waypoints from the last search: `[0]` is the route end, ascending toward the source.
    pub(crate) waypoints: Vec<(i32, i32)>,
}

impl Pathfinder {
    pub(crate) fn new(graph_size: i32) -> Self {
        assert!(
            graph_size > 0 && graph_size % 2 == 0,
            "graph size must be even"
        );
        let cells = (graph_size * graph_size) as usize;
        // The client's queue: nextPow2(cells / 4), used as a ring.
        let queue = (cells / 4).max(1).next_power_of_two();
        Self {
            graph_size,
            directions: vec![0; cells],
            distances: vec![DEFAULT_DISTANCE; cells],
            flags: vec![-1; cells],
            queue_x: vec![0; queue],
            queue_y: vec![0; queue],
            waypoints: Vec::with_capacity(MAX_WAYPOINTS),
        }
    }

    #[inline]
    pub(crate) fn cell(&self, gx: i32, gy: i32) -> usize {
        (gx * self.graph_size + gy) as usize
    }

    /// Fill the graph's flags from static collision around `(src_x, src_y)`;
    /// unknown tiles are -1 (blocked).
    pub(crate) fn fill_flags(
        &mut self,
        world: &CollisionWorld,
        src_x: i32,
        src_y: i32,
        plane: i32,
    ) {
        let half = self.graph_size / 2;
        if world.view_collision().is_some() {
            for gx in 0..self.graph_size {
                for gy in 0..self.graph_size {
                    let (x, y) = (src_x - half + gx, src_y - half + gy);
                    let i = self.cell(gx, gy);
                    self.flags[i] = world.flag_at(x, y, plane).unwrap_or(-1);
                }
            }
            return;
        }
        let mut cached = (i32::MIN, i32::MIN, None);
        for gx in 0..self.graph_size {
            let x = src_x - half + gx;
            for gy in 0..self.graph_size {
                let y = src_y - half + gy;
                let key = (x.div_euclid(64), y.div_euclid(64));
                if (cached.0, cached.1) != key {
                    cached = (key.0, key.1, world.square(key.0, key.1));
                }
                let i = self.cell(gx, gy);
                self.flags[i] = cached
                    .2
                    .and_then(|sq| sq.flag_at(x, y, plane))
                    .map_or(-1, |(p, f)| world.overlay(x, y, p, f));
            }
        }
    }

    /// Search from `(src_x, src_y)` using the current flags, falling back to the
    /// closest reachable tile near the destination. Returns the waypoint
    /// count (0 when the route ends on the source), or `None` when nothing is reachable.
    pub(crate) fn find_path(
        &mut self,
        src_x: i32,
        src_y: i32,
        size: i32,
        plane: i32,
        route: &RouteStrategy,
        world: &CollisionWorld,
    ) -> Option<usize> {
        self.directions.fill(0);
        self.distances.fill(DEFAULT_DISTANCE);
        self.waypoints.clear();

        let exit = if size == 1 {
            self.search_s1(src_x, src_y, plane, route, world)
        } else {
            self.search_sx(src_x, src_y, size, plane, route, world)
        };
        let half = self.graph_size / 2;
        let (base_x, base_y) = (src_x - half, src_y - half);

        let (end_x, end_y) = match exit {
            Some(end) => end,
            None => self.alternative_end(base_x, base_y, route)?,
        };

        if (end_x, end_y) == (src_x, src_y) {
            self.waypoints.push((end_x, end_y));
            return Some(0);
        }

        let (mut tx, mut ty) = (end_x, end_y);
        let mut direction = self.directions[self.cell(tx - base_x, ty - base_y)];
        let mut last_direction = direction;
        self.waypoints.push((tx, ty));
        while (tx, ty) != (src_x, src_y) {
            if last_direction != direction {
                // On overflow drop the waypoint nearest the destination.
                if self.waypoints.len() >= MAX_WAYPOINTS {
                    self.waypoints.remove(0);
                }
                self.waypoints.push((tx, ty));
                last_direction = direction;
            }
            if direction & DIR_EAST != 0 {
                tx += 1;
            } else if direction & DIR_WEST != 0 {
                tx -= 1;
            }
            if direction & DIR_NORTH != 0 {
                ty += 1;
            } else if direction & DIR_SOUTH != 0 {
                ty -= 1;
            }
            direction = self.directions[self.cell(tx - base_x, ty - base_y)];
        }
        Some(self.waypoints.len())
    }

    /// The reachable tile within range of the destination that is closest to it,
    /// then cheapest to reach.
    fn alternative_end(
        &self,
        base_x: i32,
        base_y: i32,
        route: &RouteStrategy,
    ) -> Option<(i32, i32)> {
        let (dest_x, dest_y) = route.approx_dest();
        let (size_x, size_y) = route.dest_size();
        let mut best: Option<(i32, i32, (i32, i32))> = None;
        for cx in dest_x - ALTERNATIVE_ROUTE_RANGE..=dest_x + ALTERNATIVE_ROUTE_RANGE {
            for cy in dest_y - ALTERNATIVE_ROUTE_RANGE..=dest_y + ALTERNATIVE_ROUTE_RANGE {
                let (gx, gy) = (cx - base_x, cy - base_y);
                if gx < 0 || gy < 0 || gx >= self.graph_size || gy >= self.graph_size {
                    continue;
                }
                let distance = self.distances[self.cell(gx, gy)];
                if distance >= ALTERNATIVE_ROUTE_MAX_DISTANCE {
                    continue;
                }
                let dx = axis_gap(cx, dest_x, size_x);
                let dy = axis_gap(cy, dest_y, size_y);
                let cost = dx * dx + dy * dy;
                let better = match best {
                    None => true,
                    Some((c, d, _)) => cost < c || (cost == c && distance < d),
                };
                if better {
                    best = Some((cost, distance, (cx, cy)));
                }
            }
        }
        best.map(|(_, _, end)| end)
    }

    #[inline]
    fn can_move(&self, gx: i32, gy: i32, mask: i32) -> bool {
        self.flags[self.cell(gx, gy)] & mask == 0
    }

    #[inline]
    fn unvisited(&self, gx: i32, gy: i32) -> bool {
        self.directions[self.cell(gx, gy)] == 0
    }

    #[inline]
    fn enqueue(&mut self, write: &mut usize, gx: i32, gy: i32, dir: i32, dist: i32) {
        self.queue_x[*write] = gx;
        self.queue_y[*write] = gy;
        *write = (*write + 1) & (self.queue_x.len() - 1);
        let i = self.cell(gx, gy);
        self.directions[i] = dir;
        self.distances[i] = dist;
    }

    fn search_s1(
        &mut self,
        src_x: i32,
        src_y: i32,
        plane: i32,
        route: &RouteStrategy,
        world: &CollisionWorld,
    ) -> Option<(i32, i32)> {
        let g = self.graph_size;
        let (base_x, base_y) = (src_x - g / 2, src_y - g / 2);
        let start = self.cell(src_x - base_x, src_y - base_y);
        self.distances[start] = 0;
        self.directions[start] = DIR_SOURCE;
        let mask = self.queue_x.len() - 1;
        let (mut read, mut write) = (0usize, 1usize);
        self.queue_x[0] = src_x - base_x;
        self.queue_y[0] = src_y - base_y;

        while read != write {
            let (gx, gy) = (self.queue_x[read], self.queue_y[read]);
            let (x, y) = (base_x + gx, base_y + gy);
            read = (read + 1) & mask;
            if route.has_arrived(x, y, 1, world, plane) {
                return Some((x, y));
            }
            let next = self.distances[self.cell(gx, gy)] + 1;
            let w = &mut write;

            if gx > 0 && self.unvisited(gx - 1, gy) && self.can_move(gx - 1, gy, BLOCK_WEST) {
                self.enqueue(w, gx - 1, gy, DIR_EAST, next);
            }
            if gx < g - 1 && self.unvisited(gx + 1, gy) && self.can_move(gx + 1, gy, BLOCK_EAST) {
                self.enqueue(w, gx + 1, gy, DIR_WEST, next);
            }
            if gy > 0 && self.unvisited(gx, gy - 1) && self.can_move(gx, gy - 1, BLOCK_SOUTH) {
                self.enqueue(w, gx, gy - 1, DIR_NORTH, next);
            }
            if gy < g - 1 && self.unvisited(gx, gy + 1) && self.can_move(gx, gy + 1, BLOCK_NORTH) {
                self.enqueue(w, gx, gy + 1, DIR_SOUTH, next);
            }
            if gx > 0
                && gy > 0
                && self.unvisited(gx - 1, gy - 1)
                && self.can_move(gx - 1, gy - 1, BLOCK_SOUTH_WEST)
                && self.can_move(gx - 1, gy, BLOCK_WEST)
                && self.can_move(gx, gy - 1, BLOCK_SOUTH)
            {
                self.enqueue(w, gx - 1, gy - 1, DIR_NORTH | DIR_EAST, next);
            }
            if gx < g - 1
                && gy > 0
                && self.unvisited(gx + 1, gy - 1)
                && self.can_move(gx + 1, gy - 1, BLOCK_SOUTH_EAST)
                && self.can_move(gx + 1, gy, BLOCK_EAST)
                && self.can_move(gx, gy - 1, BLOCK_SOUTH)
            {
                self.enqueue(w, gx + 1, gy - 1, DIR_NORTH | DIR_WEST, next);
            }
            if gx > 0
                && gy < g - 1
                && self.unvisited(gx - 1, gy + 1)
                && self.can_move(gx - 1, gy + 1, BLOCK_NORTH_WEST)
                && self.can_move(gx - 1, gy, BLOCK_WEST)
                && self.can_move(gx, gy + 1, BLOCK_NORTH)
            {
                self.enqueue(w, gx - 1, gy + 1, DIR_SOUTH | DIR_EAST, next);
            }
            if gx < g - 1
                && gy < g - 1
                && self.unvisited(gx + 1, gy + 1)
                && self.can_move(gx + 1, gy + 1, BLOCK_NORTH_EAST)
                && self.can_move(gx + 1, gy, BLOCK_EAST)
                && self.can_move(gx, gy + 1, BLOCK_NORTH)
            {
                self.enqueue(w, gx + 1, gy + 1, DIR_SOUTH | DIR_WEST, next);
            }
        }
        None
    }

    fn search_sx(
        &mut self,
        src_x: i32,
        src_y: i32,
        size: i32,
        plane: i32,
        route: &RouteStrategy,
        world: &CollisionWorld,
    ) -> Option<(i32, i32)> {
        let g = self.graph_size;
        let s = size;
        let (base_x, base_y) = (src_x - g / 2, src_y - g / 2);
        let start = self.cell(src_x - base_x, src_y - base_y);
        self.distances[start] = 0;
        self.directions[start] = DIR_SOURCE;
        let mask = self.queue_x.len() - 1;
        let (mut read, mut write) = (0usize, 1usize);
        self.queue_x[0] = src_x - base_x;
        self.queue_y[0] = src_y - base_y;

        while read != write {
            let (gx, gy) = (self.queue_x[read], self.queue_y[read]);
            let (x, y) = (base_x + gx, base_y + gy);
            read = (read + 1) & mask;
            if route.has_arrived(x, y, s, world, plane) {
                return Some((x, y));
            }
            let next = self.distances[self.cell(gx, gy)] + 1;
            let w = &mut write;

            // West: leading column at gx - 1.
            if gx > 0
                && self.unvisited(gx - 1, gy)
                && self.can_move(gx - 1, gy, BLOCK_SOUTH_WEST)
                && self.can_move(gx - 1, gy + s - 1, BLOCK_NORTH_WEST)
                && (1..s - 1).all(|i| self.can_move(gx - 1, gy + i, BLOCK_NORTH_AND_SOUTH_EAST))
            {
                self.enqueue(w, gx - 1, gy, DIR_EAST, next);
            }
            // East: leading column at gx + s.
            if gx < g - s
                && self.unvisited(gx + 1, gy)
                && self.can_move(gx + s, gy, BLOCK_SOUTH_EAST)
                && self.can_move(gx + s, gy + s - 1, BLOCK_NORTH_EAST)
                && (1..s - 1).all(|i| self.can_move(gx + s, gy + i, BLOCK_NORTH_AND_SOUTH_WEST))
            {
                self.enqueue(w, gx + 1, gy, DIR_WEST, next);
            }
            // South: leading row at gy - 1.
            if gy > 0
                && self.unvisited(gx, gy - 1)
                && self.can_move(gx, gy - 1, BLOCK_SOUTH_WEST)
                && self.can_move(gx + s - 1, gy - 1, BLOCK_SOUTH_EAST)
                && (1..s - 1).all(|i| self.can_move(gx + i, gy - 1, BLOCK_NORTH_EAST_AND_WEST))
            {
                self.enqueue(w, gx, gy - 1, DIR_NORTH, next);
            }
            // North: leading row at gy + s.
            if gy < g - s
                && self.unvisited(gx, gy + 1)
                && self.can_move(gx, gy + s, BLOCK_NORTH_WEST)
                && self.can_move(gx + s - 1, gy + s, BLOCK_NORTH_EAST)
                && (1..s - 1).all(|i| self.can_move(gx + i, gy + s, BLOCK_SOUTH_EAST_AND_WEST))
            {
                self.enqueue(w, gx, gy + 1, DIR_SOUTH, next);
            }
            if gx > 0
                && gy > 0
                && self.unvisited(gx - 1, gy - 1)
                && self.can_move(gx - 1, gy - 1, BLOCK_SOUTH_WEST)
                && (1..s).all(|i| {
                    self.can_move(gx - 1, gy + i - 1, BLOCK_NORTH_AND_SOUTH_EAST)
                        && self.can_move(gx + i - 1, gy - 1, BLOCK_NORTH_EAST_AND_WEST)
                })
            {
                self.enqueue(w, gx - 1, gy - 1, DIR_NORTH | DIR_EAST, next);
            }
            if gx < g - s
                && gy > 0
                && self.unvisited(gx + 1, gy - 1)
                && self.can_move(gx + s, gy - 1, BLOCK_SOUTH_EAST)
                && (1..s).all(|i| {
                    self.can_move(gx + s, gy + i - 1, BLOCK_NORTH_AND_SOUTH_WEST)
                        && self.can_move(gx + i, gy - 1, BLOCK_NORTH_EAST_AND_WEST)
                })
            {
                self.enqueue(w, gx + 1, gy - 1, DIR_NORTH | DIR_WEST, next);
            }
            if gx > 0
                && gy < g - s
                && self.unvisited(gx - 1, gy + 1)
                && self.can_move(gx - 1, gy + s, BLOCK_NORTH_WEST)
                && (1..s).all(|i| {
                    self.can_move(gx - 1, gy + i, BLOCK_NORTH_AND_SOUTH_EAST)
                        && self.can_move(gx + i - 1, gy + s, BLOCK_SOUTH_EAST_AND_WEST)
                })
            {
                self.enqueue(w, gx - 1, gy + 1, DIR_SOUTH | DIR_EAST, next);
            }
            if gx < g - s
                && gy < g - s
                && self.unvisited(gx + 1, gy + 1)
                && self.can_move(gx + s, gy + s, BLOCK_NORTH_EAST)
                && (1..s).all(|i| {
                    self.can_move(gx + i, gy + s, BLOCK_SOUTH_EAST_AND_WEST)
                        && self.can_move(gx + s, gy + i, BLOCK_NORTH_AND_SOUTH_WEST)
                })
            {
                self.enqueue(w, gx + 1, gy + 1, DIR_SOUTH | DIR_WEST, next);
            }
        }
        None
    }
}

/// Distance from `c` to the span `[start, start + size - 1]` on one axis.
fn axis_gap(c: i32, start: i32, size: i32) -> i32 {
    let end = start + size - 1;
    if c < start {
        start - c
    } else if c > end {
        c - end
    } else {
        0
    }
}
