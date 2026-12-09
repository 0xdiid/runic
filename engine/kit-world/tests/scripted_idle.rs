use kit_core::Mulberry32;
use kit_world::{CollisionSquare, CollisionWorld, Npc, NpcWorld, Speeds};

const SPEEDS: Speeds = Speeds { walk: 1, run: 2 };
fn world() -> CollisionWorld {
    let mut w = CollisionWorld::new();
    w.insert(50, 50, CollisionSquare::open(50, 50));
    w
}
#[test]
fn scripted_idle_keeps_an_authored_step_at_rest_instead_of_recovering_home() {
    let w = world();
    let mut ns = NpcWorld::default();
    let mut n = Npc::new(3210, 3210, 0, 1, 0, 32, 0);
    n.scripted_idle = true;
    ns.spawn(1, n);
    ns.npcs.get_mut(&1).unwrap().actor.push_scripted(3211, 3210);
    ns.tick(&w, &mut Mulberry32::new(1), 1, SPEEDS);
    for tick in 2..80 {
        ns.tick(&w, &mut Mulberry32::new(tick), tick, SPEEDS);
        assert_eq!(
            ns.npcs[&1].actor.tile_x, 3211,
            "scripted idle cannot queue a home path at tick {tick}"
        );
    }
    ns.npcs.get_mut(&1).unwrap().actor.push_scripted(3212, 3210);
    ns.tick(&w, &mut Mulberry32::new(2), 80, SPEEDS);
    assert_eq!(ns.npcs[&1].actor.tile_x, 3212);
}
#[test]
fn default_idle_retains_autonomous_recovery() {
    let w = world();
    let mut ns = NpcWorld::default();
    let mut n = Npc::new(3210, 3210, 0, 1, 0, 32, 0);
    n.actor.push_scripted(3211, 3210);
    ns.spawn(1, n);
    ns.tick(&w, &mut Mulberry32::new(1), 1, SPEEDS);
    ns.tick(&w, &mut Mulberry32::new(2), 2, SPEEDS);
    assert_eq!(ns.npcs[&1].actor.tile_x, 3210);
}
#[test]
fn scripted_idle_still_obeys_combat_leash_recovery() {
    let w = world();
    let mut ns = NpcWorld::default();
    let mut n = Npc::new(3210, 3210, 0, 1, 0, 32, 0);
    n.scripted_idle = true;
    n.in_combat = true;
    n.actor.teleport(3220, 3210, Some(0));
    ns.spawn(1, n);
    for tick in 1..12 {
        ns.tick(&w, &mut Mulberry32::new(tick), tick, SPEEDS);
    }
    assert_eq!(ns.npcs[&1].actor.tile_x, 3210);
}
#[cfg(feature = "serde")]
#[test]
fn scripted_idle_serialization_is_durable_and_legacy_defaults_to_autonomous() {
    let mut n = Npc::new(3210, 3210, 0, 1, 0, 32, 0);
    n.scripted_idle = true;
    let mut v = serde_json::to_value(&n).unwrap();
    assert!(
        serde_json::from_value::<Npc>(v.clone())
            .unwrap()
            .scripted_idle
    );
    v.as_object_mut().unwrap().remove("scripted_idle");
    assert!(!serde_json::from_value::<Npc>(v).unwrap().scripted_idle);
}

#[test]
fn scripted_idle_suppresses_random_roaming_even_with_a_positive_radius() {
    let w = world();
    let mut ns = NpcWorld::default();
    let mut n = Npc::new(3210, 3210, 0, 1, 20, 32, 0);
    n.scripted_idle = true;
    ns.spawn(1, n);
    let mut rng = Mulberry32::new(7);
    for tick in 1..100 {
        ns.tick(&w, &mut rng, tick, SPEEDS);
        assert_eq!(
            (ns.npcs[&1].actor.tile_x, ns.npcs[&1].actor.tile_y),
            (3210, 3210)
        );
    }
}
