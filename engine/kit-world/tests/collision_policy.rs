use kit_world::{
    CollisionBounds, CollisionReadPolicy, CollisionScope, CollisionSquare, CollisionWorld,
    PathRequest, PathService, ViewCollision, can_actor_step,
    flag::{FLOOR, FLOOR_DECORATION, OBJECT, OBJECT_ROUTE_BLOCKER, WALL_WEST},
};

fn flight() -> CollisionReadPolicy {
    CollisionReadPolicy {
        ignore_flags: FLOOR | FLOOR_DECORATION | OBJECT | OBJECT_ROUTE_BLOCKER,
        bounds: Some(CollisionBounds {
            min_x: 3200,
            min_y: 3200,
            max_x: 3204,
            max_y: 3204,
        }),
    }
}

#[test]
fn terrain_filter_preserves_walls_bounds_and_other_readers() {
    let mut world = CollisionWorld::new();
    world.insert(50, 50, CollisionSquare::open(50, 50));
    world
        .temporary
        .add_flags(3202, 3201, 0, FLOOR | OBJECT | FLOOR_DECORATION);
    assert!(!can_actor_step(&world, 3201, 3201, 3202, 3201, 0, 1));
    let previous = world.scope();
    world.set_scope(CollisionScope {
        policy: flight(),
        ..Default::default()
    });
    assert!(can_actor_step(&world, 3201, 3201, 3202, 3201, 0, 1));
    world.temporary.add_flags(3202, 3201, 0, WALL_WEST);
    assert!(!can_actor_step(&world, 3201, 3201, 3202, 3201, 0, 1));
    assert!(!can_actor_step(&world, 3204, 3201, 3205, 3201, 0, 1));
    assert!(!can_actor_step(&world, 3202, 3202, 3203, 3202, 0, 3));
    world.set_scope(previous);
    assert_eq!(world.policy, CollisionReadPolicy::default());
    assert_eq!(
        world.flag_at(3202, 3201, 0),
        Some(FLOOR | OBJECT | FLOOR_DECORATION | WALL_WEST)
    );
}

#[test]
fn optimized_routes_filter_terrain_without_crossing_authored_bounds() {
    let mut world = CollisionWorld::new();
    world.insert(50, 50, CollisionSquare::open(50, 50));
    for y in 3200..=3204 {
        world.temporary.add_flags(3202, y, 0, FLOOR | OBJECT);
    }
    let mut paths = PathService::default();
    let request = PathRequest {
        from_x: 3201,
        from_y: 3201,
        to_x: 3203,
        to_y: 3201,
        plane: 0,
        size: 1,
    };
    world.policy = flight();
    assert_eq!(
        paths.find_path(&world, &request, None).unwrap().last(),
        Some(&(3203, 3201))
    );
    let outside = PathRequest {
        to_x: 3205,
        ..request
    };
    let route = paths.find_path_steps(&world, &outside, 20, None).unwrap();
    assert!(route.steps.iter().all(|&(x, y)| flight().contains(x, y, 1)));
    assert_ne!(route.steps.last(), Some(&(3205, 3201)));
}

#[test]
fn missing_geometry_never_becomes_walkable_when_every_flag_is_ignored() {
    let mut world = CollisionWorld::new();
    world.policy = CollisionReadPolicy {
        ignore_flags: i32::MAX,
        bounds: None,
    };
    assert_eq!(world.flag_at(3201, 3201, 0), None);
    assert!(!can_actor_step(&world, 3200, 3201, 3201, 3201, 0, 1));
    let mut geometry = ViewCollision::default();
    geometry.tiles.insert((0, 3200, 3201), 0);
    geometry.tiles.insert((0, 3202, 3201), -1);
    world.instances.insert(7, geometry.clone());
    world.scope_view = Some(7);
    assert_eq!(world.flag_at(3202, 3201, 0), Some(-1));
    world
        .scoped
        .entry((7, -1))
        .or_default()
        .remove_flags(3202, 3201, 0, FLOOR);
    assert_eq!(
        world.flag_at(3202, 3201, 0),
        Some(-1),
        "overlay removal cannot turn unknown geometry into supported terrain"
    );
    assert!(!can_actor_step(&world, 3200, 3201, 3201, 3201, 0, 1));
    world.scope_view = None;
    world.views.insert(8, geometry);
    world.view = Some(8);
    assert_eq!(world.flag_at(3201, 3201, 0), Some(FLOOR));
    assert!(!can_actor_step(&world, 3200, 3201, 3201, 3201, 0, 1));
    let req = PathRequest {
        from_x: 3200,
        from_y: 3201,
        to_x: 3201,
        to_y: 3201,
        plane: 0,
        size: 1,
    };
    assert!(
        PathService::default()
            .find_path_steps(&world, &req, 20, None)
            .unwrap()
            .steps
            .is_empty()
    );
}

#[test]
fn bounds_validate_full_footprints_without_integer_overflow() {
    let p = flight();
    assert!(p.valid());
    assert!(p.contains(3203, 3203, 2));
    assert!(!p.contains(3204, 3203, 2));
    assert!(!p.contains(i32::MAX, 3203, i32::MAX));
    assert!(
        !CollisionReadPolicy {
            ignore_flags: -1,
            ..p
        }
        .valid()
    );
    assert!(
        !CollisionReadPolicy {
            bounds: Some(CollisionBounds {
                min_x: 1,
                max_x: 0,
                min_y: 0,
                max_y: 1
            }),
            ..p
        }
        .valid()
    );
}
