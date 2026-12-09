use kit_world::{
    CollisionScope, CollisionSquare, CollisionWorld, PathRequest, PathService, ViewCollision,
    can_actor_step,
    flag::{OBJECT, OBJECT_PROJECTILE_BLOCKER},
    npc_step, projectile_clear,
};

#[test]
fn routing_steps_and_projectiles_use_entity_relative_planes() {
    let mut world = CollisionWorld::new();
    world.insert(50, 50, CollisionSquare::open(50, 50));
    let mut deck = ViewCollision::default();
    for x in 3200..3205 {
        deck.tiles.insert((-1, x, 3200), 0);
        deck.tiles
            .insert((0, x, 3200), OBJECT | OBJECT_PROJECTILE_BLOCKER);
    }
    world.views.insert(7, deck);
    world.set_scope(CollisionScope {
        view: Some(7),
        world_view: Some(7),
        owner: None,
        policy: Default::default(),
    });
    let request = PathRequest {
        from_x: 3200,
        from_y: 3200,
        to_x: 3204,
        to_y: 3200,
        plane: -1,
        size: 1,
    };
    let mut paths = PathService::default();
    assert_eq!(
        paths.find_path(&world, &request, None).unwrap().last(),
        Some(&(3204, 3200))
    );
    assert_eq!(
        paths
            .find_path_steps(&world, &request, 10, None)
            .unwrap()
            .steps,
        vec![(3201, 3200), (3202, 3200), (3203, 3200), (3204, 3200)]
    );
    assert!(can_actor_step(&world, 3200, 3200, 3201, 3200, -1, 1));
    assert_eq!(
        npc_step(&world, 3200, 3200, 3204, 3200, -1, 1),
        Some((3201, 3200))
    );
    assert!(projectile_clear(&world, (3200, 3200), (3204, 3200), -1));
    assert!(!can_actor_step(&world, 3200, 3200, 3201, 3200, 0, 1));
    assert!(!projectile_clear(&world, (3200, 3200), (3204, 3200), 0));
    world
        .views
        .get_mut(&7)
        .unwrap()
        .tiles
        .insert((-1, 3202, 3200), OBJECT | OBJECT_PROJECTILE_BLOCKER);
    assert!(!can_actor_step(&world, 3201, 3200, 3202, 3200, -1, 1));
    assert_eq!(npc_step(&world, 3201, 3200, 3204, 3200, -1, 1), None);
    assert!(!projectile_clear(&world, (3200, 3200), (3204, 3200), -1));
    assert!(
        paths
            .find_path_steps(&world, &request, 10, None)
            .unwrap()
            .steps
            .iter()
            .all(|&(x, _)| x < 3202)
    );
    // Ordinary worlds still normalize cache planes at the collision boundary.
    world.set_scope(CollisionScope::default());
    assert!(can_actor_step(&world, 3200, 3200, 3201, 3200, -1, 1));
    assert!(projectile_clear(&world, (3200, 3200), (3204, 3200), -1));
}
