mod support;

use kit_combat::*;
use kit_core::Mulberry32;

#[derive(Default)]
struct Calls {
    proc: usize,
    transform: usize,
}
impl CombatHooks for Calls {
    fn accuracy_proc(&mut self, _: &RollCtx, _: &mut Mulberry32) -> Proc {
        self.proc += 1;
        Proc::default()
    }
    fn transform_roll(
        &mut self,
        _: &RollCtx,
        _: bool,
        _: &mut i64,
        _: &mut i64,
        _: &mut Mulberry32,
    ) {
        self.transform += 1;
    }
}

#[test]
fn dependent_accuracy_skips_later_rolls_and_procs_but_keeps_accurate_zero_hits() {
    let attacker = Fighter::new(
        Stats::Npc(NpcCombatDef {
            attack_level: 60,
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
    let traits = Traits::new(AttackType::Melee, None, 1, 4);
    let plan = RollPlan {
        hit_count: 3,
        max_hit_split: 3,
        accuracy_requires_previous_hit: true,
        ..Default::default()
    };
    let mut outcomes = std::collections::BTreeSet::new();
    let mut zero_followed_by_hit = false;
    for protected in [false, true] {
        target.overhead = protected.then_some(AttackType::Melee);
        for seed in 0..512 {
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
            let mut hooks = Calls::default();
            let hits = evaluate_plan(&ctx, &support::rules(), &mut rng, &mut hooks);
            assert_eq!(hits.len(), 3);
            let mut previous = true;
            let mut calls = 0;
            for (index, h) in hits.iter().enumerate() {
                let maximum = [7, 8, 8][index];
                let eligible = previous;
                let landed = eligible && roll_accuracy(h.hit_chance, &mut oracle);
                let raw = if landed {
                    (oracle.random() * (maximum + 1) as f64).floor() as i64
                } else {
                    0
                };
                assert_eq!(
                    (h.max_hit, h.landed, h.pre_protection),
                    (maximum, landed, raw)
                );
                assert_eq!(h.damage, if protected { 0 } else { raw });
                assert_eq!(h.successful_rolls, u32::from(landed));
                if !eligible {
                    assert_eq!(h.hit_chance, 0);
                }
                calls += usize::from(eligible);
                previous = landed;
            }
            assert_eq!(
                (hooks.proc, hooks.transform),
                (calls, calls),
                "blocked hits skip proc and rolled-hit callbacks"
            );
            assert_eq!(
                rng.random(),
                oracle.random(),
                "no extra accuracy/damage/proc draws after failure"
            );
            zero_followed_by_hit |= hits[0].landed && hits[0].pre_protection == 0 && hits[1].landed;
            outcomes.insert((hits[0].landed, hits[1].landed, hits[2].landed));
        }
    }
    assert_eq!(outcomes.len(), 4, "only success prefixes are possible");
    assert!(
        zero_followed_by_hit,
        "zero rolled/protected damage must not break an accurate chain"
    );
}

#[test]
fn blocked_hits_cannot_proc_past_the_dependency_or_gain_negative_armour_damage() {
    struct GuaranteedLater(usize);
    impl CombatHooks for GuaranteedLater {
        fn accuracy_proc(&mut self, _: &RollCtx, _: &mut Mulberry32) -> Proc {
            self.0 += 1;
            Proc {
                guaranteed: self.0 > 1,
                ..Default::default()
            }
        }
    }
    let attacker = Fighter::new(
        Stats::Player(PlayerCombat {
            attack: 20,
            ..Default::default()
        }),
        0,
        0,
        0,
        99,
    );
    let target = Fighter::new(
        Stats::Npc(NpcCombatDef {
            defence_level: 99,
            flat_armour: -5,
            ..Default::default()
        }),
        1,
        0,
        0,
        100,
    );
    let traits = Traits::new(AttackType::Melee, None, 1, 4);
    let plan = RollPlan {
        hit_count: 2,
        max_hit_split: 2,
        max_hit_override: Some(1),
        accuracy_requires_previous_hit: true,
        guaranteed_first_roll: true,
        guaranteed_roll_hit: 1,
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
    let mut failed = false;
    let mut accurate_zero = false;
    for seed in 0..128 {
        let mut hooks = GuaranteedLater(0);
        let hits = evaluate_plan(
            &ctx,
            &support::rules(),
            &mut Mulberry32::new(seed),
            &mut hooks,
        );
        if hits[0].landed {
            assert_eq!(
                hits[0].damage, 5,
                "accurate zero gets per-hit negative armour"
            );
            assert!(hits[1].landed);
            assert!((5..=6).contains(&hits[1].damage));
            assert_eq!(hooks.0, 2);
            accurate_zero = true;
        } else {
            assert!(
                !hits[1].landed,
                "later guarantees cannot bypass a failed dependency"
            );
            assert_eq!(hits[1].damage, 0);
            assert_eq!(hooks.0, 1);
            failed = true;
        }
    }
    assert!(failed && accurate_zero);
}
