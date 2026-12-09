mod support;

use kit_combat::*;
use kit_core::Mulberry32;

struct Open;
impl Reach for Open {
    fn edge_blocked(&self, _: EntityRef, _: (i32, i32), _: (i32, i32), _: i32) -> bool {
        false
    }
    fn projectile_clear(&self, _: EntityRef, _: (i32, i32), _: (i32, i32), _: i32) -> bool {
        true
    }
    fn route(&mut self, _: EntityRef, _: &Fighter, _: &Fighter, _: &Traits) -> bool {
        false
    }
}
struct Policy {
    chance: f64,
    calls: usize,
}
impl CombatHooks for Policy {
    fn ammo_preservation(&mut self, _: &AttackCtx) -> f64 {
        self.calls += 1;
        self.chance
    }
    fn normal_attack(&mut self, _: &AttackCtx) -> Option<RollPlan> {
        Some(RollPlan {
            hit_count: 3,
            guaranteed_hit: true,
            extra_targets: vec![EntityRef::Npc(3)],
            ..Default::default()
        })
    }
}
fn launch(chance: f64, shots: u32, quantity: i32) -> (CombatWorld, u32, usize) {
    let mut world = support::world();
    world.rules.weapons.insert(
        100,
        WeaponDef {
            ammo: Some(AmmoRule {
                compatible: vec![200],
                per_shot: shots,
                break_without_roll: vec![200],
                charge_keep: Some(0.0),
                ..Default::default()
            }),
            ..Default::default()
        },
    );
    let mut source = Fighter::new(Stats::Player(PlayerCombat::default()), 0, 0, 0, 99);
    let mut traits = Traits::new(AttackType::Ranged, None, 5, 4);
    traits.weapon = Some(100);
    source.traits = Some(traits);
    source.target = Some(EntityRef::Npc(2));
    source.ammo = (quantity > 0).then_some((200, quantity));
    source.charges = Some(10);
    world.players.insert(1, source);
    for id in [2, 3] {
        world.npcs.insert(
            id,
            Fighter::new(Stats::Npc(NpcCombatDef::default()), 1, 0, 0, 100),
        );
    }
    let mut rng = Mulberry32::new(44);
    let mut policy = Policy { chance, calls: 0 };
    let out = world.tick(1, &mut rng, &mut policy, &mut Open);
    assert!(
        out.ammo_drops.is_empty(),
        "a preserved instance unit never drops"
    );
    (world, rng.state(), policy.calls)
}
#[test]
fn preservation_is_per_paid_unit_and_does_not_waive_secondary_charges() {
    for shots in [1, 2] {
        let (spent, spent_rng, calls) = launch(0.0, shots, 2);
        let (saved, saved_rng, saved_calls) = launch(1.0, shots, 2);
        assert_eq!(
            (calls, saved_calls),
            (1, 1),
            "capture once despite three hits and a sweep"
        );
        assert_eq!(spent.players[&1].ammo.map_or(0, |a| a.1), 2 - shots as i32);
        assert_eq!(saved.players[&1].ammo, Some((200, 2)));
        assert_eq!(saved.players[&1].charges, Some(10 - shots as i32));
        assert_eq!(spent.players[&1].charges, saved.players[&1].charges);
        assert_eq!(saved.queue.iter().count(), 4);
        assert_eq!(
            spent_rng, saved_rng,
            "zero and one saving chance draw no RNG"
        );
    }
    for quantity in [0, 1] {
        let (world, _, calls) = launch(1.0, 2, quantity);
        assert_eq!(
            calls, 0,
            "saving cannot substitute for required upfront resources"
        );
        assert_eq!(world.queue.iter().count(), 0);
    }
}
#[test]
fn invalid_and_zero_probabilities_preserve_legacy_rng_and_fractional_saves_are_repeatable() {
    let (base, state, _) = launch(0.0, 2, 2);
    for chance in [-1.0, 2.0, f64::NAN, f64::INFINITY] {
        let (world, after, _) = launch(chance, 2, 2);
        assert_eq!(world.players[&1].ammo, base.players[&1].ammo);
        assert_eq!(after, state);
    }
    let (a, state_a, _) = launch(0.5, 2, 2);
    let (b, state_b, _) = launch(0.5, 2, 2);
    assert_eq!(a.players[&1].ammo, b.players[&1].ammo);
    assert_eq!(state_a, state_b);
    assert_ne!(
        state_a, state,
        "fractional saving owns additional RNG draws"
    );
}
