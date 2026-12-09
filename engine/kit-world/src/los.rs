//! Projectile line of sight: a Bresenham walk from tile to
//! tile, blocked by projectile walls and objects, and by tiles without collision data.

use crate::collision::CollisionWorld;
use crate::flag::*;

/// True when a projectile flies from `from` to `to` on `level` unobstructed.
pub fn projectile_clear(
    world: &CollisionWorld,
    from: (i32, i32),
    to: (i32, i32),
    level: i32,
) -> bool {
    trace(world, from, to, level, None)
}

/// A ray may end on the surface of an opaque object. Only the final tile's
/// object-projectile bit is ignored; walls and every earlier blocker remain.
pub fn projectile_clear_to_surface(
    world: &CollisionWorld,
    from: (i32, i32),
    to: (i32, i32),
    level: i32,
) -> bool {
    trace(world, from, to, level, Some(to))
}

fn trace(
    world: &CollisionWorld,
    from: (i32, i32),
    to: (i32, i32),
    level: i32,
    surface: Option<(i32, i32)>,
) -> bool {
    let (x1, y1) = to;
    let (mut x, mut y) = from;
    let dx = (x1 - x).abs();
    let dy = -(y1 - y).abs();
    let sx = if x < x1 { 1 } else { -1 };
    let sy = if y < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    while (x, y) != (x1, y1) {
        let e2 = err << 1;
        let (mut nx, mut ny) = (x, y);
        if e2 >= dy {
            err += dy;
            nx += sx;
        }
        if e2 <= dx {
            err += dx;
            ny += sy;
        }
        if transition_blocked(world, (x, y), (nx, ny), level, surface) {
            return false;
        }
        (x, y) = (nx, ny);
    }
    true
}

fn transition_blocked(
    world: &CollisionWorld,
    a: (i32, i32),
    b: (i32, i32),
    level: i32,
    surface: Option<(i32, i32)>,
) -> bool {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    if dx.abs() > 1 || dy.abs() > 1 {
        return true;
    }
    if dx != 0 && dy != 0 {
        return step_blocked(world, a, (a.0 + dx, a.1), level, surface)
            || step_blocked(world, a, (a.0, a.1 + dy), level, surface)
            || diagonal_blocked(world, a, b, level, surface);
    }
    (dx, dy) != (0, 0) && step_blocked(world, a, b, level, surface)
}

/// Both tiles' flags, or `None` where either has no collision data.
fn flags(
    world: &CollisionWorld,
    a: (i32, i32),
    b: (i32, i32),
    level: i32,
    surface: Option<(i32, i32)>,
) -> Option<(i32, i32)> {
    let (fa, fb) = (
        world.flag_at(a.0, a.1, level)?,
        world.flag_at(b.0, b.1, level)?,
    );
    ((surface == Some(a) || fa & OBJECT_PROJECTILE_BLOCKER == 0)
        && (surface == Some(b) || fb & OBJECT_PROJECTILE_BLOCKER == 0))
        .then_some((fa, fb))
}

fn step_blocked(
    world: &CollisionWorld,
    a: (i32, i32),
    b: (i32, i32),
    level: i32,
    surface: Option<(i32, i32)>,
) -> bool {
    let Some((fa, fb)) = flags(world, a, b, level, surface) else {
        return true;
    };
    let (wa, wb) = match (b.0 - a.0, b.1 - a.1) {
        (1, 0) => (WALL_EAST_PROJECTILE_BLOCKER, WALL_WEST_PROJECTILE_BLOCKER),
        (-1, 0) => (WALL_WEST_PROJECTILE_BLOCKER, WALL_EAST_PROJECTILE_BLOCKER),
        (0, 1) => (WALL_NORTH_PROJECTILE_BLOCKER, WALL_SOUTH_PROJECTILE_BLOCKER),
        (0, -1) => (WALL_SOUTH_PROJECTILE_BLOCKER, WALL_NORTH_PROJECTILE_BLOCKER),
        _ => return true,
    };
    fa & wa != 0 || fb & wb != 0
}

fn diagonal_blocked(
    world: &CollisionWorld,
    a: (i32, i32),
    b: (i32, i32),
    level: i32,
    surface: Option<(i32, i32)>,
) -> bool {
    let Some((fa, fb)) = flags(world, a, b, level, surface) else {
        return true;
    };
    let (wa, wb) = match (b.0 - a.0, b.1 - a.1) {
        (1, 1) => (
            WALL_NORTH_EAST_PROJECTILE_BLOCKER,
            WALL_SOUTH_WEST_PROJECTILE_BLOCKER,
        ),
        (1, -1) => (
            WALL_SOUTH_EAST_PROJECTILE_BLOCKER,
            WALL_NORTH_WEST_PROJECTILE_BLOCKER,
        ),
        (-1, 1) => (
            WALL_NORTH_WEST_PROJECTILE_BLOCKER,
            WALL_SOUTH_EAST_PROJECTILE_BLOCKER,
        ),
        _ => (
            WALL_SOUTH_WEST_PROJECTILE_BLOCKER,
            WALL_NORTH_EAST_PROJECTILE_BLOCKER,
        ),
    };
    fa & wa != 0 || fb & wb != 0
}

/// rsmod `LineValidator.coordinate`: the edge tile of `a` (south-west corner, `size`) facing
/// `b` on one axis.
pub fn los_coordinate(a: i32, b: i32, size: i32) -> i32 {
    if a >= b {
        a
    } else if a + size - 1 <= b {
        a + size - 1
    } else {
        b
    }
}
