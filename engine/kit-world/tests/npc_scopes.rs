use kit_core::rng::Mulberry32;
use kit_world::{
    CollisionScope, CollisionSquare, CollisionWorld, Idle, Npc, NpcWorld, Speeds, ViewCollision,
    flag::OBJECT,
};
use std::collections::BTreeMap;

#[test]
fn npc_batch_selects_each_scene_and_owner_without_leaking_scope() {
    let mut collision = CollisionWorld::new();
    collision.insert(50, 50, CollisionSquare::open(50, 50));
    // All actors have the same path, but only one instance and one private
    // overlay block it. Overworld collision must not leak into either instance.
    collision.temporary.add_flags(3202, 3201, 0, OBJECT);
    for view in [10, 11] {
        let mut map = ViewCollision::default();
        for x in 3200..3208 {
            for y in 3200..3208 {
                map.tiles.insert((0, x, y), 0);
            }
        }
        if view == 11 {
            map.tiles.insert((0, 3202, 3201), OBJECT);
        }
        collision.instances.insert(view, map);
    }
    collision
        .scoped
        .entry((10, 7))
        .or_default()
        .add_flags(3202, 3201, 0, OBJECT);
    let previous = CollisionScope {
        view: Some(91),
        world_view: Some(92),
        owner: Some(93),
        policy: Default::default(),
    };
    collision.set_scope(previous);
    let scopes = BTreeMap::from([
        (
            1,
            CollisionScope {
                world_view: Some(10),
                ..Default::default()
            },
        ),
        (
            2,
            CollisionScope {
                world_view: Some(11),
                ..Default::default()
            },
        ),
        (
            3,
            CollisionScope {
                world_view: Some(10),
                owner: Some(7),
                ..Default::default()
            },
        ),
        (4, CollisionScope::default()),
    ]);
    let mut npcs = NpcWorld::default();
    for id in 1..=4 {
        let mut npc = Npc::new(3201, 3201, 0, 1, 4, 32, 0);
        npc.stationary = true;
        npc.actor.set_path(&[(3202, 3201)], false);
        npcs.spawn(id, npc);
    }
    let mut rng = Mulberry32::new(42);
    for tick in 1..=8 {
        npcs.tick_ids_scoped(
            &mut collision,
            &scopes,
            &mut rng,
            tick,
            &[1, 2, 3, 4],
            &mut Idle,
            Speeds { walk: 1, run: 2 },
        );
        assert_eq!(collision.scope(), previous);
    }
    assert_eq!(npcs.npcs[&1].actor.tile_x, 3202);
    for id in [2, 3, 4] {
        assert_eq!(npcs.npcs[&id].actor.tile_x, 3201, "blocked NPC {id}");
    }
}

#[test]
fn scoped_batch_preserves_roam_budget_and_random_order() {
    let mut collision = CollisionWorld::new();
    collision.insert(50, 50, CollisionSquare::open(50, 50));
    let mut plain = NpcWorld::default();
    for id in 0..40 {
        plain.spawn(
            id,
            Npc::new(
                3208 + (id % 8) as i32 * 5,
                3208 + (id / 8) as i32 * 5,
                0,
                1,
                3,
                32,
                0,
            ),
        );
    }
    let mut scoped = NpcWorld::default();
    for (&id, npc) in &plain.npcs {
        scoped.spawn(id, npc.clone());
    }
    let ids: Vec<_> = (0..40).collect();
    let mut a = Mulberry32::new(123);
    let mut b = Mulberry32::new(123);
    for tick in 0..60 {
        plain.tick_ids(
            &collision,
            &mut a,
            tick,
            &ids,
            &mut Idle,
            Speeds { walk: 1, run: 2 },
        );
        scoped.tick_ids_scoped(
            &mut collision,
            &BTreeMap::new(),
            &mut b,
            tick,
            &ids,
            &mut Idle,
            Speeds { walk: 1, run: 2 },
        );
        assert_eq!(plain.npcs, scoped.npcs);
    }
    assert_eq!(a.next_u32(), b.next_u32());
}

#[test]
fn roaming_occupancy_filters_inactive_footprints_by_scene_and_visibility() {
    for (own_view, own_owner, other_view, other_owner, blocked) in [
        (10, None, 10, None, true),
        (10, None, 11, None, false),
        (10, None, 10, Some(7), false),
        (10, Some(7), 10, None, true),
        (10, Some(7), 10, Some(7), true),
        (10, Some(7), 10, Some(8), false),
        (10, Some(7), 11, Some(7), false),
    ] {
        let mut collision = CollisionWorld::new();
        let mut view = ViewCollision::default();
        for x in 3200..3210 {
            for y in 3200..3210 {
                view.tiles.insert((0, x, y), 0);
            }
        }
        collision.instances.insert(own_view, view);
        let mut npcs = NpcWorld::default();
        npcs.spawn(1, Npc::new(3204, 3204, 0, 1, 1, 32, 0));
        let mut scopes = BTreeMap::from([(
            1,
            CollisionScope {
                world_view: Some(own_view),
                owner: own_owner,
                ..Default::default()
            },
        )]);
        let mut id = 2;
        for x in 3203..=3205 {
            for y in 3203..=3205 {
                if (x, y) == (3204, 3204) {
                    continue;
                }
                npcs.spawn(id, Npc::new(x, y, 0, 1, 0, 32, 0));
                scopes.insert(
                    id,
                    CollisionScope {
                        world_view: Some(other_view),
                        owner: other_owner,
                        ..Default::default()
                    },
                );
                id += 1;
            }
        }
        let mut rng = Mulberry32::new(42);
        let mut moved = false;
        for tick in 0..8 {
            // Only the roaming actor ticks. Every surrounding occupant is inactive.
            npcs.tick_ids_scoped(
                &mut collision,
                &scopes,
                &mut rng,
                tick,
                &[1],
                &mut Idle,
                Speeds { walk: 1, run: 2 },
            );
            let actor = &npcs.npcs[&1].actor;
            moved |= (actor.tile_x, actor.tile_y) != (3204, 3204);
        }
        assert_eq!(
            moved, !blocked,
            "observer={own_view}/{own_owner:?} occupant={other_view}/{other_owner:?}"
        );
        if blocked {
            // A scene transfer must update visibility without rebuilding the spatial index.
            for (id, scope) in &mut scopes {
                if *id != 1 {
                    scope.world_view = Some(11);
                }
            }
            for tick in 8..40 {
                npcs.tick_ids_scoped(
                    &mut collision,
                    &scopes,
                    &mut rng,
                    tick,
                    &[1],
                    &mut Idle,
                    Speeds { walk: 1, run: 2 },
                );
                let actor = &npcs.npcs[&1].actor;
                moved |= (actor.tile_x, actor.tile_y) != (3204, 3204);
            }
            assert!(
                moved,
                "transferred footprints no longer block the original scene"
            );
        }
    }
}
