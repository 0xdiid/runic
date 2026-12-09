mod support;

use kit_combat::*;
use kit_core::Mulberry32;

#[test]
fn a_later_guaranteed_proc_overrides_inherited_shared_accuracy_misses() {
    struct Second(usize);
    impl CombatHooks for Second {
        fn attack_roll(&mut self, _: &RollCtx, _: i64) -> i64 {
            0
        }
        fn accuracy_proc(&mut self, _: &RollCtx, _: &mut Mulberry32) -> Proc {
            self.0 += 1;
            Proc {
                guaranteed: self.0 == 2,
                max_hit_cap: Some(7),
                ..Default::default()
            }
        }
    }
    let attacker = Fighter::new(
        Stats::Npc(NpcCombatDef {
            max_hit: 31,
            ..Default::default()
        }),
        0,
        0,
        0,
        100,
    );
    let target = Fighter::new(
        Stats::Player(PlayerCombat {
            defence: 99,
            ..Default::default()
        }),
        1,
        0,
        0,
        99,
    );
    let traits = Traits::new(AttackType::Melee, None, 1, 4);
    let plan = RollPlan {
        hit_count: 2,
        shared_accuracy_across_hits: true,
        ..Default::default()
    };
    let ctx = RollCtx {
        traits: &traits,
        attack_clock: 1,
        attacker: &attacker,
        target: &target,
        target_ref: EntityRef::Player(2),
        plan: &plan,
    };
    let hits = evaluate_plan(
        &ctx,
        &support::rules(),
        &mut Mulberry32::new(0),
        &mut Second(0),
    );
    assert!(!hits[0].landed);
    assert!(hits[1].landed);
    assert_eq!(hits[1].successful_rolls, 1);
    assert_eq!(hits[1].max_hit, 7);
}

struct Chance {
    chance: f64,
    cap: Option<i64>,
}
impl CombatHooks for Chance {
    fn accuracy_proc(&mut self, _: &RollCtx, rng: &mut Mulberry32) -> Proc {
        if self.chance > 0.0 && rng.random() < self.chance {
            Proc {
                guaranteed: true,
                ignore_protection: true,
                max_hit_cap: self.cap,
                ..Default::default()
            }
        } else {
            Proc::default()
        }
    }
}

#[test]
fn chance_proc_precedes_accuracy_and_caps_rng_support_before_protection() {
    let attacker = Fighter::new(
        Stats::Npc(NpcCombatDef {
            max_hit: 31,
            attack_level: 40,
            ..Default::default()
        }),
        0,
        0,
        0,
        100,
    );
    let mut target = Fighter::new(
        Stats::Player(PlayerCombat {
            defence: 99,
            ..Default::default()
        }),
        1,
        0,
        0,
        99,
    );
    target.overhead = Some(AttackType::Melee);
    let traits = Traits::new(AttackType::Melee, None, 1, 4);
    let plan = RollPlan::default();
    let ctx = RollCtx {
        traits: &traits,
        attack_clock: 1,
        attacker: &attacker,
        target: &target,
        target_ref: EntityRef::Player(2),
        plan: &plan,
    };
    let mut support = std::collections::BTreeSet::new();
    for chance in [0.0, 0.25, 1.0] {
        for seed in 0..256 {
            let mut oracle = Mulberry32::new(seed);
            let active = chance > 0.0 && oracle.random() < chance;
            let mut rng = Mulberry32::new(seed);
            let hit = evaluate(
                &ctx,
                &support::rules(),
                &mut rng,
                &mut Chance {
                    chance,
                    cap: Some(7),
                },
            );
            let landed = active || roll_accuracy(hit.hit_chance, &mut oracle);
            let maximum = if active { 7 } else { 31 };
            let raw = if landed {
                (oracle.random() * (maximum + 1) as f64).floor() as i64
            } else {
                0
            };
            assert_eq!(hit.landed, landed);
            assert_eq!(hit.max_hit, maximum);
            assert_eq!(hit.pre_protection, raw);
            assert_eq!(hit.damage, if active { raw } else { 0 });
            assert_eq!(rng.state(), oracle.state(), "chance {chance}, seed {seed}");
            if active {
                support.insert(raw);
            }
        }
    }
    assert_eq!(support, (0..=7).collect());
}

#[test]
fn proc_cap_clips_both_bounds_and_leaves_lower_maxima_unchanged() {
    let attacker = Fighter::new(
        Stats::Npc(NpcCombatDef {
            max_hit: 31,
            ..Default::default()
        }),
        0,
        0,
        0,
        100,
    );
    let target = Fighter::new(Stats::Player(PlayerCombat::default()), 1, 0, 0, 99);
    let traits = Traits::new(AttackType::Melee, None, 1, 4);
    for (cap, minimum, maximum) in [
        (Some(0), 0, 0),
        (Some(7), 7, 7),
        (Some(80), 10, 41),
        (None, 10, 41),
    ] {
        let plan = RollPlan {
            min_damage_bonus: 10,
            max_damage_bonus: 10,
            ..Default::default()
        };
        let ctx = RollCtx {
            traits: &traits,
            attack_clock: 1,
            attacker: &attacker,
            target: &target,
            target_ref: EntityRef::Player(2),
            plan: &plan,
        };
        for seed in 0..32 {
            let hit = evaluate(
                &ctx,
                &support::rules(),
                &mut Mulberry32::new(seed),
                &mut Chance { chance: 1.0, cap },
            );
            assert_eq!(hit.max_hit, maximum);
            assert!((minimum..=maximum).contains(&hit.damage));
        }
    }
}
