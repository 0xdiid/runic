use kit_world::{
    Actor, CollisionSquare, CollisionWorld, PathRequest, PathService, Speeds, can_actor_step,
    flag::*,
};

fn open() -> CollisionWorld {
    let mut world = CollisionWorld::new();
    world.insert(50, 50, CollisionSquare::open(50, 50));
    world
}

#[test]
fn large_actor_can_turn_away_from_a_trailing_wall_without_crossing_it() {
    for size in [2, 3, 4] {
        let mut world = open();
        // The wall ends on the trailing north edge. Moving south-east leaves it
        // behind; a one-tile check applied to every body cell falsely hits it.
        world
            .temporary
            .add_flags(3210 + size - 1, 3210 + size - 1, 0, WALL_EAST);
        world
            .temporary
            .add_flags(3210 + size, 3210 + size - 1, 0, WALL_WEST);
        assert!(can_actor_step(&world, 3210, 3210, 3211, 3209, 0, size));
        assert!(
            !can_actor_step(&world, 3210, 3210, 3211, 3210, 0, size),
            "moving east crosses the wall"
        );
        let req = PathRequest {
            from_x: 3210,
            from_y: 3210,
            to_x: 3211,
            to_y: 3209,
            plane: 0,
            size,
        };
        let steps = PathService::default()
            .find_path_steps(&world, &req, 32, None)
            .unwrap();
        assert_eq!(steps.steps, vec![(3211, 3209)]);
        let mut actor = Actor::new(3210, 3210, 0, size);
        actor.set_path(&steps.steps, false);
        actor.process_movement(&world, 1, Speeds { walk: 1, run: 2 });
        assert_eq!((actor.tile_x, actor.tile_y), (3211, 3209));
    }
}

#[test]
fn entering_edges_corners_solids_and_missing_geometry_remain_blocked() {
    for size in [2, 3, 4] {
        for blocker in [
            WALL_NORTH,
            WALL_WEST,
            WALL_NORTH_WEST,
            OBJECT,
            FLOOR,
            FLOOR_DECORATION,
            OBJECT_ROUTE_BLOCKER,
        ] {
            let mut world = open();
            world.temporary.add_flags(3210 + size, 3209, 0, blocker);
            assert!(
                !can_actor_step(&world, 3210, 3210, 3211, 3209, 0, size),
                "size={size} blocker={blocker}"
            );
        }
        let world = open();
        assert!(!can_actor_step(
            &world,
            3264 - size,
            3210,
            3265 - size,
            3210,
            0,
            size
        ));
        // Missing trailing source geometry cannot be ignored even if the target loads.
        assert!(!can_actor_step(&world, 3199, 3210, 3200, 3210, 0, size));
    }
}
