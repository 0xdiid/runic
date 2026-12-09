use kit_world::flag::{
    OBJECT, OBJECT_PROJECTILE_BLOCKER, WALL_EAST_PROJECTILE_BLOCKER, WALL_WEST_PROJECTILE_BLOCKER,
};
use kit_world::{
    CollisionSquare, CollisionWorld, RouteStrategy, projectile_clear, projectile_clear_to_surface,
};

fn world() -> CollisionWorld {
    let mut w = CollisionWorld::new();
    w.insert(0, 0, CollisionSquare::open(0, 0));
    w.temporary
        .add_flags(10, 11, 0, OBJECT | OBJECT_PROJECTILE_BLOCKER);
    w
}

#[test]
fn surface_reach_uses_facing_footprint_without_changing_strict_rays_or_collision() {
    let w = world();
    let surface = RouteStrategy::RectSurfaceLineOfSight {
        x: 10,
        y: 10,
        width: 1,
        height: 2,
        range: 3,
    };
    let strict = RouteStrategy::RectLineOfSight {
        x: 10,
        y: 10,
        width: 1,
        height: 2,
        range: 3,
    };
    let before = w.flag_at(10, 11, 0);
    assert!(surface.has_arrived(13, 11, 1, &w, 0));
    assert!(!strict.has_arrived(13, 11, 1, &w, 0));
    assert!(!surface.has_arrived(14, 11, 1, &w, 0));
    assert!(!surface.has_arrived(10, 11, 1, &w, 0));
    assert!(!projectile_clear(&w, (13, 11), (10, 11), 0));
    assert_eq!(before, w.flag_at(10, 11, 0));
}

#[test]
fn surface_rays_preserve_intervening_objects_endpoint_walls_and_diagonal_sides() {
    for (x, y, flag, from) in [
        (12, 11, OBJECT_PROJECTILE_BLOCKER, (13, 11)),
        (10, 11, WALL_EAST_PROJECTILE_BLOCKER, (13, 11)),
        (11, 11, WALL_WEST_PROJECTILE_BLOCKER, (13, 11)),
        (11, 12, OBJECT_PROJECTILE_BLOCKER, (12, 12)),
    ] {
        let mut w = world();
        w.temporary.add_flags(x, y, 0, flag);
        assert!(
            !projectile_clear_to_surface(&w, from, (10, 11), 0),
            "blocker {x},{y}"
        );
    }
    assert!(!projectile_clear_to_surface(
        &CollisionWorld::new(),
        (13, 11),
        (10, 11),
        0
    ));
}
