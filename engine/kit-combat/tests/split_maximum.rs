mod support;

use kit_combat::*;
use kit_core::Mulberry32;

#[test]
fn split_maximum_uses_independent_accuracy_and_damage_draws_before_protection() {
    let attacker = Fighter::new(
        Stats::Npc(NpcCombatDef {
            attack_level: 100,
            max_hit: 23,
            ..Default::default()
        }),
        0,
        0,
        0,
        100,
    );
    let mut target = Fighter::new(
        Stats::Player(PlayerCombat {
            defence: 80,
            ..Default::default()
        }),
        1,
        0,
        0,
        99,
    );
    let traits = Traits::new(AttackType::Melee, None, 1, 5);
    let plan = RollPlan {
        hit_count: 2,
        max_hit_split: 2,
        ..Default::default()
    };
    let mut outcomes = std::collections::BTreeSet::new();
    let mut maxima = [false; 2];
    for protected in [false, true] {
        target.overhead = protected.then_some(AttackType::Melee);
        for seed in 0..256 {
            let ctx = RollCtx {
                traits: &traits,
                attack_clock: 1,
                attacker: &attacker,
                target: &target,
                target_ref: EntityRef::Player(2),
                plan: &plan,
            };
            let mut rng = Mulberry32::new(seed);
            let mut oracle = Mulberry32::new(seed);
            let hits = evaluate_plan(&ctx, &support::rules(), &mut rng, &mut NoHooks);
            assert_eq!(hits.len(), 2);
            for (i, h) in hits.iter().enumerate() {
                let max = [11, 12][i];
                let landed = roll_accuracy(h.hit_chance, &mut oracle);
                let raw = if landed {
                    (oracle.random() * (max + 1) as f64).floor() as i64
                } else {
                    0
                };
                assert_eq!((h.max_hit, h.landed, h.pre_protection), (max, landed, raw));
                assert_eq!(h.damage, if protected { 0 } else { raw });
                maxima[i] |= raw == max;
            }
            outcomes.insert((hits[0].landed, hits[1].landed));
            assert_eq!(rng.random(), oracle.random(), "no extra or shared draws");
        }
    }
    assert_eq!(outcomes.len(), 4, "either strike can miss independently");
    assert_eq!(maxima, [true, true]);
}

#[test]
fn flat_armour_applies_to_each_accurate_split_even_when_raw_damage_is_zero() {
    let attacker = Fighter::new(Stats::Player(PlayerCombat::default()), 0, 0, 0, 99);
    let target = Fighter::new(
        Stats::Npc(NpcCombatDef {
            flat_armour: -5,
            ..Default::default()
        }),
        1,
        0,
        0,
        100,
    );
    let traits = Traits::new(AttackType::Melee, None, 1, 5);
    let plan = RollPlan {
        hit_count: 2,
        max_hit_split: 2,
        max_hit_override: Some(1),
        guaranteed_hit: true,
        ..Default::default()
    };
    let ctx = RollCtx {
        traits: &traits,
        attack_clock: 1,
        attacker: &attacker,
        target: &target,
        target_ref: EntityRef::Npc(2),
        plan: &plan,
    };
    for seed in 0..32 {
        let hits = evaluate_plan(
            &ctx,
            &support::rules(),
            &mut Mulberry32::new(seed),
            &mut NoHooks,
        );
        assert_eq!((hits[0].max_hit, hits[1].max_hit), (5, 6));
        assert_eq!(hits[0].damage, 5);
        assert!((5..=6).contains(&hits[1].damage));
    }
}
