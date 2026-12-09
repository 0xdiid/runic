//! Differential tests against `fixtures/movement.json` (`fixtures/generate-movement.ts`):
//! seeded player walk/run traces with run energy, and NpcManager roaming over a Mulberry32
//! stream.

use std::path::PathBuf;

use kit_core::Mulberry32;
use kit_world::{
    Actor, CollisionSquare, CollisionWorld, LocShape, LocSwap, Npc, NpcWorld, Reservation,
    TemporaryLocs,
};
use serde_json::{Value, json};

/// OSRS walk and run, as the fixture was recorded.
const SPEEDS: kit_world::Speeds = kit_world::Speeds { walk: 1, run: 2 };

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn read(name: &str) -> Value {
    serde_json::from_slice(&std::fs::read(root().join("fixtures").join(name)).unwrap()).unwrap()
}

fn world() -> CollisionWorld {
    let mut world = CollisionWorld::new();
    for sq in read("world.json")["squares"].as_array().unwrap() {
        let (mx, my) = (int(&sq[0]), int(&sq[1]));
        let bytes =
            std::fs::read(root().join(format!("fixtures/collision/{mx}_{my}.bin"))).unwrap();
        world.insert(mx, my, CollisionSquare::decode(&bytes).unwrap());
    }
    world
}

fn int(v: &Value) -> i32 {
    v.as_i64().unwrap() as i32
}

fn steps_json(steps: &[kit_world::StepRecord]) -> Value {
    steps
        .iter()
        .map(|s| {
            json!([
                s.x,
                s.y,
                s.level,
                s.rot,
                i32::from(s.running),
                s.traversal,
                s.orientation,
                s.direction.map_or(-1, i32::from)
            ])
        })
        .collect()
}

#[test]
fn player_movement_matches_server() {
    let json = read("movement.json");
    let world = world();
    let specs = json["players"].as_array().unwrap();
    let mut actors: Vec<(i32, Actor, &Value)> = specs
        .iter()
        .map(|p| {
            let mut a = Actor::new(int(&p["x"]), int(&p["y"]), 0, 1);
            a.run_energy = int(&p["energy"]);
            (int(&p["id"]), a, p)
        })
        .collect();
    let inputs = json["inputs"].as_array().unwrap();
    for (i, expected) in json["playerTicks"].as_array().unwrap().iter().enumerate() {
        let tick = i as u32 + 1;
        for input in inputs
            .iter()
            .filter(|x| x["tick"].as_u64() == Some(u64::from(tick)))
        {
            let a = &mut actors
                .iter_mut()
                .find(|(id, ..)| *id == int(&input["id"]))
                .unwrap()
                .1;
            match input["kind"].as_str().unwrap() {
                "path" => {
                    let steps: Vec<_> = input["steps"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|s| (int(&s[0]), int(&s[1])))
                        .collect();
                    a.set_path(&steps, input["run"].as_bool().unwrap());
                }
                "runToggle" => a.set_run_toggle(input["on"].as_bool().unwrap()),
                "teleport" => a.teleport(
                    int(&input["x"]),
                    int(&input["y"]),
                    Some(int(&input["level"])),
                ),
                "face" => a.face_rot(int(&input["rot"])),
                "hold" => a.hold_movement_until(int(&input["until"]) as u32),
                "reserve" => {
                    for (slot, r) in input["tiles"].as_array().unwrap().iter().enumerate() {
                        a.reservations[slot] = r.as_array().map_or(Reservation::Blocked, |t| {
                            Reservation::Tile(int(&t[0]), int(&t[1]))
                        });
                    }
                }
                other => panic!("unknown input {other}"),
            }
        }
        let moved: Vec<bool> = actors
            .iter_mut()
            .map(|(_, a, _)| a.process_movement(&world, tick, SPEEDS))
            .collect();
        for ((id, a, spec), (moved, want)) in actors
            .iter_mut()
            .zip(moved.into_iter().zip(expected.as_array().unwrap()))
        {
            let steps = a.drain_steps();
            a.update_run_energy(
                &steps,
                int(&spec["weight"]) * 1000,
                int(&spec["agility"]),
                int(&spec["graceful"]),
                &kit_world::RunEnergyRules {
                    drain_base: 67,
                    drain_weight: 67,
                    weight_cap_grams: 64_000,
                    regen_divisor: 6,
                    regen_base: 8,
                    set_pieces: 6,
                    set_bonus: (13, 10),
                },
            );
            let got = json!({
                "id": id, "tile": [a.tile_x, a.tile_y, a.level], "rot": a.rot, "orientation": a.orientation,
                "running": a.running(), "runToggle": a.run_toggle, "energy": a.run_energy,
                "walkDir": a.walk_direction, "runDir": a.run_direction, "moved": moved,
                "steps": steps_json(&steps),
            });
            a.queue.teleported = false;
            assert_eq!(&got, want, "player {id} at tick {tick}");
        }
    }
}

#[test]
fn npc_roaming_with_corrected_large_actor_perimeters() {
    let json = read("movement.json");
    let world = world();
    let mut npcs = NpcWorld::default();
    for n in json["npcs"].as_array().unwrap() {
        let mut npc = Npc::new(
            int(&n["x"]),
            int(&n["y"]),
            int(&n["level"]),
            int(&n["size"]),
            int(&n["wanderRadius"]),
            int(&n["turnSpeed"]),
            int(&n["rot"]),
        );
        npc.stationary = n["stationary"].as_bool().unwrap();
        npcs.spawn(int(&n["npc"]) as u32, npc);
    }
    let corrections = read("movement-perimeter.json");
    let mut rng = Mulberry32::new(json["npcSeed"].as_u64().unwrap() as u32);
    for (i, want) in json["npcTicks"].as_array().unwrap().iter().enumerate() {
        let tick = i as u32 + 1;
        // Explicit native regression snapshots for the corrected multi-tile turn
        // rules; all unchanged ticks still use the frozen TypeScript recording.
        let want = corrections["ticks"].get(tick.to_string()).unwrap_or(want);
        for t in json["npcTeleports"].as_array().unwrap() {
            if int(&t[4]) as u32 == tick {
                npcs.teleport(int(&t[0]) as u32, int(&t[1]), int(&t[2]), int(&t[3]));
            }
        }
        let frames = npcs.tick(&world, &mut rng, tick, SPEEDS);
        let updates: Vec<Value> = frames
            .iter()
            .map(|f| {
                let moves = f
                    .steps
                    .iter()
                    .filter_map(|s| s.direction.map(|d| (d, s.traversal & 3)));
                json!({
                    "id": f.id,
                    "directions": moves.clone().map(|m| m.0).collect::<Vec<_>>(),
                    "traversals": moves.map(|m| m.1).collect::<Vec<_>>(),
                    "moved": f.moved,
                    "turned": f.turned,
                })
            })
            .collect();
        let state: Vec<Value> = npcs
            .npcs
            .iter()
            .map(|(id, n)| {
                let a = &n.actor;
                json!([id, a.tile_x, a.tile_y, a.level, a.rot, a.orientation & 2047])
            })
            .collect();
        assert_eq!(
            json!(updates),
            want["updates"],
            "npc updates at tick {tick}"
        );
        assert_eq!(json!(state), want["state"], "npc state at tick {tick}");
    }
}

/// PAR-39: an NPC that recovers from another level resets home and its footprint leaves
/// the level it stood on.
#[test]
fn a_reset_npc_leaves_no_footprint_behind() {
    let mut world = CollisionWorld::new();
    world.insert(50, 50, CollisionSquare::open(50, 50));
    let mut npcs = NpcWorld::default();
    npcs.spawn(1, Npc::new(3210, 3210, 0, 1, 2, 32, 0));
    npcs.teleport(1, 3220, 3210, 1);
    npcs.tick(&world, &mut Mulberry32::new(1), 1, SPEEDS);
    let a = &npcs.npcs[&1].actor;
    assert_eq!(
        (a.tile_x, a.tile_y, a.level),
        (3210, 3210, 0),
        "back at its spawn"
    );
    assert_eq!(
        npcs.occupancy().keys().collect::<Vec<_>>(),
        [&(3210, 3210, 0)],
        "only the spawn tile is held"
    );
}

/// PAR-38: an NPC with no step back to its spawn resets home after 500 ticks without moving.
#[test]
fn a_recovering_npc_walled_off_from_its_spawn_resets_home() {
    let mut world = CollisionWorld::new();
    // The missing square between the two reads as blocked.
    world.insert(50, 50, CollisionSquare::open(50, 50));
    world.insert(52, 50, CollisionSquare::open(52, 50));
    let mut npcs = NpcWorld::default();
    npcs.spawn(1, Npc::new(3210, 3210, 0, 1, 2, 32, 0));
    npcs.teleport(1, 3330, 3210, 0);
    let mut rng = Mulberry32::new(1);
    let at = |n: &NpcWorld| (n.npcs[&1].actor.tile_x, n.npcs[&1].actor.tile_y);
    let mut stopped = 0;
    for tick in 1..=600 {
        npcs.tick(&world, &mut rng, tick, SPEEDS);
        if at(&npcs) == (3210, 3210) {
            assert_eq!(tick - stopped, 500, "500 ticks after its last step");
            return;
        }
        if npcs.npcs[&1].actor.did_move() {
            stopped = tick;
        }
    }
    panic!("never reset, still at {:?}", at(&npcs));
}

/// PAR-39: a teleport leaves the last tile on the new one, so nothing follows to the old one.
#[test]
fn a_teleport_moves_the_last_tile() {
    let mut a = Actor::new(3200, 3200, 0, 1);
    a.teleport(3300, 3300, Some(0));
    assert_eq!((a.last_tile_x, a.last_tile_y), (3300, 3300));
}

#[test]
fn temporary_collision_uses_only_final_visible_shape_footprints() {
    use kit_world::flag::{OBJECT, OBJECT_PROJECTILE_BLOCKER};
    let mut types = |id| LocShape {
        size_x: if id == 200 { 3 } else { 1 },
        size_y: 1,
        clip_type: if id == 300 { 0 } else { 2 },
        blocks_projectile: id == 200,
    };
    let mut store = TemporaryLocs::default();
    store.replace(100, 200, 20, 20, 0, LocSwap::default(), 0);
    assert_ne!(store.rebuild(&mut types).apply(22, 20, 0, 0) & OBJECT, 0);
    store.replace(99, 300, 20, 20, 0, LocSwap::default(), 0);
    let collision = store.rebuild(&mut types);
    for x in 20..=22 {
        assert_eq!(
            collision.apply(x, 20, 0, 0) & (OBJECT | OBJECT_PROJECTILE_BLOCKER),
            0,
            "hidden large predecessor leaves no fringe"
        );
    }
    store.clear(99, 20, 20, 0, Some(10));
    assert_ne!(
        store.rebuild(&mut types).apply(22, 20, 0, 0) & OBJECT,
        0,
        "clearing upper layer restores lower footprint"
    );
    // A removal overlapping a different surviving anchor must not erase it.
    store.replace(0, 101, 21, 20, 0, LocSwap::default(), 0);
    store.replace(200, 0, 20, 20, 0, LocSwap::default(), 0);
    assert_ne!(store.rebuild(&mut types).apply(21, 20, 0, 0) & OBJECT, 0);
    // Reshaping removes the prior destination layer too.
    store.replace(0, 200, 20, 20, 0, LocSwap::default(), 0);
    store.replace(
        98,
        300,
        20,
        20,
        0,
        LocSwap {
            old_shape: Some(22),
            new_shape: Some(10),
            ..LocSwap::default()
        },
        0,
    );
    assert_eq!(store.rebuild(&mut types).apply(22, 20, 0, 0) & OBJECT, 0);
}
