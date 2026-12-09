use kit_world::{CollisionWorld, LocShape, SceneSource, build_instance_collision, flag::*};

struct Source {
    terrain: Option<Vec<u8>>,
    locs: Option<Vec<u8>>,
}
impl SceneSource for Source {
    fn terrain(&mut self, x: i32, y: i32) -> Option<Vec<u8>> {
        (x == 0 && y == 0).then(|| self.terrain.clone()).flatten()
    }
    fn locs(&mut self, x: i32, y: i32) -> Option<Vec<u8>> {
        (x == 0 && y == 0).then(|| self.locs.clone()).flatten()
    }
    fn loc_type(&mut self, id: u32) -> LocShape {
        LocShape {
            size_x: if id == 1 { 3 } else { 1 },
            size_y: if id == 1 { 2 } else { 1 },
            clip_type: 2,
            blocks_projectile: true,
        }
    }
}
fn terrain(flags: &[(usize, usize, usize, u16)]) -> Vec<u8> {
    let mut bytes = Vec::new();
    for plane in 0..4 {
        for x in 0..64 {
            for y in 0..64 {
                if let Some(&(_, _, _, value)) = flags
                    .iter()
                    .find(|&&(p, tx, ty, _)| (p, tx, ty) == (plane, x, y))
                {
                    bytes.extend_from_slice(&(49 + value).to_be_bytes());
                }
                bytes.extend_from_slice(&0u16.to_be_bytes());
            }
        }
    }
    bytes
}
fn smart(bytes: &mut Vec<u8>, n: u16) {
    if n < 128 {
        bytes.push(n as u8);
    } else {
        bytes.extend_from_slice(&(n + 32768).to_be_bytes());
    }
}
// One placement per increasing id: (id, plane, x, y, shape, rotation).
fn locs(placements: &[(u16, u16, u16, u16, u8, u8)]) -> Vec<u8> {
    let mut bytes = Vec::new();
    let mut previous = -1;
    for &(id, plane, x, y, shape, rotation) in placements {
        smart(&mut bytes, (i32::from(id) - previous) as u16);
        smart(&mut bytes, (plane << 12 | x << 6 | y) + 1);
        bytes.push(shape << 2 | rotation);
        bytes.push(0);
        previous = i32::from(id);
    }
    bytes.push(0);
    bytes
}
fn template() -> Vec<Vec<Vec<i64>>> {
    vec![vec![vec![-1; 13]; 13]; 4]
}
fn chunk(plane: i64, x: i64, y: i64, rotation: i64) -> i64 {
    plane << 24 | x << 14 | y << 3 | rotation << 1
}

#[test]
fn rotated_source_planes_build_rectangles_walls_and_terrain() {
    for (rotation, (ox, oy), (fx, fy), (wx, wy), wall) in [
        (0, (1, 2), (3, 4), (4, 5), WALL_WEST),
        (1, (2, 4), (4, 4), (5, 3), WALL_NORTH),
        (2, (4, 4), (4, 3), (3, 2), WALL_EAST),
        (3, (4, 1), (3, 3), (2, 4), WALL_SOUTH),
    ] {
        let mut source = Source {
            terrain: Some(terrain(&[(2, 3, 4, 1)])),
            locs: Some(locs(&[(1, 2, 1, 2, 10, 0), (2, 2, 4, 5, 0, 0)])),
        };
        let mut chunks = template();
        chunks[0][6][6] = chunk(2, 0, 0, rotation);
        let view = build_instance_collision((1000, 2000), &chunks, &mut source).unwrap();
        let at = |x, y| view.tiles[&(0, 1048 + x, 2048 + y)];
        let (width, height) = if rotation & 1 == 0 { (3, 2) } else { (2, 3) };
        for dx in 0..width {
            for dy in 0..height {
                assert_eq!(
                    at(ox + dx, oy + dy) & (OBJECT | OBJECT_PROJECTILE_BLOCKER),
                    OBJECT | OBJECT_PROJECTILE_BLOCKER
                );
            }
        }
        assert_eq!(at(fx, fy) & FLOOR, FLOOR);
        assert_eq!(at(wx, wy) & wall, wall);
        assert_eq!(at(wx, wy) & (wall << 9), wall << 9);
        assert_eq!(
            view.tiles[&(0, 1001, 2001)],
            -1,
            "missing chunk stays blocked"
        );
        assert_eq!(
            view.tiles[&(1, 1049, 2050)],
            -1,
            "source plane is remapped, not copied in place"
        );
    }
}

#[test]
fn destination_bridges_copy_wall_edges_across_chunk_boundaries() {
    let mut source = Source {
        terrain: Some(terrain(&[(2, 7, 2, 3)])),
        locs: Some(locs(&[(2, 2, 8, 2, 0, 0)])),
    };
    let mut chunks = template();
    for (cx, column) in chunks[0].iter_mut().enumerate().take(8).skip(6) {
        column[6] = chunk(0, (cx - 6) as i64, 0, 0);
    }
    for (cx, column) in chunks[1].iter_mut().enumerate().take(8).skip(6) {
        column[6] = chunk(2, (cx - 6) as i64, 0, 0);
    }
    let view = build_instance_collision((1000, 2000), &chunks, &mut source).unwrap();
    assert!(view.bridges.contains(&(1055, 2050)));
    assert_eq!(
        view.tiles[&(0, 1055, 2050)] & (FLOOR | WALL_EAST),
        FLOOR | WALL_EAST
    );
    assert_eq!(
        view.tiles[&(0, 1056, 2050)] & (WALL_WEST | WALL_WEST_PROJECTILE_BLOCKER),
        WALL_WEST | WALL_WEST_PROJECTILE_BLOCKER
    );
    let mut world = CollisionWorld::new();
    world.views.insert(5, view);
    world.view = Some(5);
    assert_eq!(
        world.flag_at(1055, 2050, 1),
        world.flag_at(1055, 2050, 0),
        "bridge reads resolve to the projected plane"
    );
    assert_eq!(world.flag_at(1056, 2050, 1).unwrap() & WALL_WEST, WALL_WEST);
}

#[test]
fn incomplete_sources_and_coordinate_overflow_do_not_open_chunks() {
    let mut chunks = template();
    chunks[0][6][6] = chunk(0, 0, 0, 0);
    for (map, placements) in [
        (None, Some(vec![0])),
        (Some(vec![0]), Some(vec![0])),
        (Some(terrain(&[])), None),
        (Some(terrain(&[])), Some(vec![2, 1])),
    ] {
        let mut source = Source {
            terrain: map,
            locs: placements,
        };
        let view = build_instance_collision((0, 0), &chunks, &mut source).unwrap();
        assert!(view.tiles.values().all(|&flags| flags == -1));
        assert!(build_instance_collision((i32::MAX, 0), &chunks, &mut source).is_none());
    }
}

#[test]
fn unknown_scene_and_deck_reads_never_borrow_overworld_collision() {
    use kit_world::{
        CollisionScope, CollisionSquare, CollisionWorld, ViewCollision, can_actor_step,
        projectile_clear,
    };
    let mut world = CollisionWorld::new();
    world.insert(50, 50, CollisionSquare::open(50, 50));
    assert_eq!(world.flag_at(3202, 3202, 0), Some(0));
    for scope in [
        CollisionScope {
            world_view: Some(123),
            ..Default::default()
        },
        CollisionScope {
            view: Some(456),
            ..Default::default()
        },
        CollisionScope {
            world_view: Some(-2),
            ..Default::default()
        },
    ] {
        world.set_scope(scope);
        assert_eq!(world.flag_at(3202, 3202, 0), None);
        assert!(
            !kit_world::RouteStrategy::Exact { x: 3202, y: 3202 }
                .has_arrived(3202, 3202, 1, &world, 0)
        );
        assert!(!can_actor_step(&world, 3202, 3202, 3203, 3202, 0, 1));
        assert!(!projectile_clear(&world, (3202, 3202), (3204, 3202), 0));
    }
    let mut view = ViewCollision::default();
    for x in 3201..3206 {
        view.tiles.insert((0, x, 3202), 0);
    }
    world.instances.insert(123, view);
    world.set_scope(CollisionScope {
        world_view: Some(123),
        ..Default::default()
    });
    assert!(can_actor_step(&world, 3202, 3202, 3203, 3202, 0, 1));
    world.instances.remove(&123);
    assert!(!can_actor_step(&world, 3202, 3202, 3203, 3202, 0, 1));
    world.set_scope(CollisionScope {
        world_view: Some(-1),
        ..Default::default()
    });
    assert!(can_actor_step(&world, 3202, 3202, 3203, 3202, 0, 1));
}

#[test]
fn instance_arrival_requires_loaded_source_and_target_tiles() {
    use kit_world::{CollisionScope, RouteStrategy, ViewCollision};
    let mut world = CollisionWorld::new();
    let mut view = ViewCollision::default();
    view.tiles.insert((0, 3202, 3202), 0);
    world.instances.insert(10, view);
    world.set_scope(CollisionScope {
        world_view: Some(10),
        ..Default::default()
    });
    let strategies = [
        RouteStrategy::RectAdjacent {
            x: 3203,
            y: 3202,
            width: 1,
            height: 1,
            allow_overlap: false,
            allow_large_diagonal: false,
            block_access: 0,
        },
        RouteStrategy::CardinalAdjacent {
            x: 3203,
            y: 3202,
            width: 1,
            height: 1,
            allow_overlap: false,
        },
        RouteStrategy::WallLoc {
            x: 3203,
            y: 3202,
            shape: 0,
            rotation: 0,
        },
        RouteStrategy::RectWithinRange {
            x: 3203,
            y: 3202,
            width: 1,
            height: 1,
            range: 2,
        },
    ];
    for flags in [None, Some(-1), Some(OBJECT)] {
        if let Some(flags) = flags {
            world
                .instances
                .get_mut(&10)
                .unwrap()
                .tiles
                .insert((0, 3203, 3202), flags);
        }
        for strategy in &strategies {
            assert_eq!(
                strategy.has_arrived(3202, 3202, 1, &world, 0),
                flags == Some(OBJECT),
                "{strategy:?} {flags:?}"
            );
        }
    }
    world
        .instances
        .get_mut(&10)
        .unwrap()
        .tiles
        .insert((0, 3202, 3202), -1);
    assert!(!RouteStrategy::Exact { x: 3202, y: 3202 }.has_arrived(3202, 3202, 1, &world, 0));
}
