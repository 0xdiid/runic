mod support;

use kit_combat::*;
use kit_core::Mulberry32;

#[test]
fn fallback_reuses_attack_and_maximum_but_rolls_another_defence_only_after_inaccuracy() {
    let attacker = Fighter::new(
        Stats::Npc(NpcCombatDef {
            attack_level: 60,
            attack_bonus: 66,
            magic_level: 1,
            max_hit: 14,
            attack_style: Some(2),
            ..Default::default()
        }),
        0,
        0,
        0,
        120,
    );
    let traits = Traits::new(AttackType::Melee, None, 1, 6);
    let mut plan = RollPlan {
        accuracy_miss_fallback: Some(AccuracyMissFallback {
            defence_type: AttackType::Magic,
            damage_type: AttackType::Magic,
            ignore_protection: true,
        }),
        ..Default::default()
    };
    let mut branches = [false; 4];
    for bypass in [false, true] {
        plan.accuracy_miss_fallback
            .as_mut()
            .unwrap()
            .ignore_protection = bypass;
        for protection in [None, Some(AttackType::Melee), Some(AttackType::Magic)] {
            for magic in [10, 90] {
                let mut bonuses = [0; 14];
                bonuses[bonus::STAB_DEFENCE + 2] = 100;
                let mut target = Fighter::new(
                    Stats::Player(PlayerCombat {
                        defence: 80,
                        magic,
                        bonuses,
                        ..Default::default()
                    }),
                    1,
                    0,
                    0,
                    99,
                );
                target.overhead = protection;
                for seed in 0..256 {
                    let ctx = RollCtx {
                        traits: &traits,
                        attack_clock: 0,
                        attacker: &attacker,
                        target: &target,
                        target_ref: EntityRef::Player(1),
                        plan: &plan,
                    };
                    let mut rng = Mulberry32::new(seed);
                    let mut oracle = Mulberry32::new(seed);
                    let physical = roll_accuracy(hit_chance(8970, 14432), &mut oracle);
                    let defence = if physical {
                        14432
                    } else {
                        ((f64::from(magic) * 0.7 + 24.0).floor() as i64 + 8) * 64
                    };
                    let landed = physical || roll_accuracy(hit_chance(8970, defence), &mut oracle);
                    let raw = if landed {
                        (oracle.random() * 15.0).floor() as i64
                    } else {
                        0
                    };
                    let mut hooks = DamageKinds::default();
                    let hit = evaluate_plan(&ctx, &support::rules(), &mut rng, &mut hooks)[0];
                    assert_eq!(
                        hooks.0,
                        vec![if physical {
                            AttackType::Melee
                        } else {
                            AttackType::Magic
                        }]
                    );
                    assert_eq!(
                        (hit.attack_roll, hit.defence_roll, hit.max_hit),
                        (8970, defence, 14)
                    );
                    assert_eq!(hit.damage_type, (!physical).then_some(AttackType::Magic));
                    assert_eq!((hit.landed, hit.pre_protection), (landed, raw));
                    assert_eq!(
                        hit.damage,
                        if (physical && protection == Some(AttackType::Melee))
                            || (!physical && !bypass && protection == Some(AttackType::Magic))
                        {
                            0
                        } else {
                            raw
                        }
                    );
                    assert_eq!(
                        rng.random(),
                        oracle.random(),
                        "only miss branches consume a second accuracy draw"
                    );
                    branches[if physical {
                        if raw == 0 { 1 } else { 0 }
                    } else if landed {
                        2
                    } else {
                        3
                    }] = true;
                    let attack = Attack {
                        attacker: EntityRef::Npc(2),
                        target: EntityRef::Player(1),
                        clock: 0,
                        traits: traits.clone(),
                        launch_data: Vec::new(),
                        origin: None,
                        lifetimes: None,
                    };
                    let mut queue = HitQueue::default();
                    queue.enqueue(attack, &hit, AttackType::Melee, 1);
                    assert_eq!(
                        queue.iter().next().unwrap().attack_type,
                        if physical {
                            AttackType::Melee
                        } else {
                            AttackType::Magic
                        }
                    );
                }
            }
        }
    }
    assert_eq!(
        branches, [true; 4],
        "physical damage, accurate zero, magical damage and double miss all exercised"
    );
}

struct NoHooks;
impl CombatHooks for NoHooks {}

#[test]
fn dependency_cannot_retry_after_the_previous_hit_missed_both_defences() {
    let attacker = Fighter::new(
        Stats::Npc(NpcCombatDef {
            attack_level: 1,
            max_hit: 14,
            ..Default::default()
        }),
        0,
        0,
        0,
        120,
    );
    let target = Fighter::new(
        Stats::Player(PlayerCombat {
            defence: 99,
            magic: 99,
            ..Default::default()
        }),
        1,
        0,
        0,
        99,
    );
    let traits = Traits::new(AttackType::Melee, None, 1, 6);
    let plan = RollPlan {
        hit_count: 2,
        accuracy_requires_previous_hit: true,
        accuracy_miss_fallback: Some(AccuracyMissFallback {
            defence_type: AttackType::Magic,
            damage_type: AttackType::Magic,
            ignore_protection: true,
        }),
        ..Default::default()
    };
    let mut checked = 0;
    for seed in 0..128 {
        let ctx = RollCtx {
            traits: &traits,
            attack_clock: 0,
            attacker: &attacker,
            target: &target,
            target_ref: EntityRef::Player(1),
            plan: &plan,
        };
        let mut rng = Mulberry32::new(seed);
        let mut oracle = Mulberry32::new(seed);
        let mut single = plan.clone();
        single.hit_count = 1;
        let first = evaluate_plan(
            &RollCtx {
                plan: &single,
                ..ctx
            },
            &support::rules(),
            &mut oracle,
            &mut NoHooks,
        )[0];
        if first.landed {
            continue;
        }
        let mut hooks = DamageKinds::default();
        let hits = evaluate_plan(&ctx, &support::rules(), &mut rng, &mut hooks);
        assert_eq!(hits[0], first);
        assert!(!hits[1].landed);
        assert_eq!((hits[1].hit_chance, hits[1].damage_type), (0, None));
        assert_eq!(hooks.0.len(), 1, "blocked hit never runs a damage callback");
        assert_eq!(
            rng.random(),
            oracle.random(),
            "blocked hit never retries accuracy"
        );
        checked += 1;
    }
    assert!(checked > 0);
}

#[derive(Default)]
struct DamageKinds(Vec<AttackType>);
impl CombatHooks for DamageKinds {
    fn transform_roll(
        &mut self,
        ctx: &RollCtx,
        _: bool,
        _: &mut i64,
        _: &mut i64,
        _: &mut Mulberry32,
    ) {
        self.0.push(ctx.traits.kind);
    }
}

#[test]
fn shared_accuracy_preserves_fallback_type_without_drawing_another_accuracy_roll() {
    let attacker = Fighter::new(
        Stats::Npc(NpcCombatDef {
            attack_level: 60,
            max_hit: 14,
            ..Default::default()
        }),
        0,
        0,
        0,
        120,
    );
    let target = Fighter::new(
        Stats::Player(PlayerCombat {
            defence: 99,
            magic: 1,
            ..Default::default()
        }),
        1,
        0,
        0,
        99,
    );
    let traits = Traits::new(AttackType::Melee, None, 1, 6);
    let plan = RollPlan {
        hit_count: 2,
        shared_accuracy_across_hits: true,
        accuracy_miss_fallback: Some(AccuracyMissFallback {
            defence_type: AttackType::Magic,
            damage_type: AttackType::Magic,
            ignore_protection: true,
        }),
        ..Default::default()
    };
    for seed in 0..256 {
        let ctx = RollCtx {
            traits: &traits,
            attack_clock: 0,
            attacker: &attacker,
            target: &target,
            target_ref: EntityRef::Player(1),
            plan: &plan,
        };
        let mut rng = Mulberry32::new(seed);
        let mut oracle = Mulberry32::new(seed);
        let mut single = plan.clone();
        single.hit_count = 1;
        let first = evaluate_plan(
            &RollCtx {
                plan: &single,
                ..ctx
            },
            &support::rules(),
            &mut oracle,
            &mut NoHooks,
        )[0];
        if first.landed {
            oracle.random();
        }
        let hits = evaluate_plan(&ctx, &support::rules(), &mut rng, &mut NoHooks);
        assert_eq!(hits[0], first);
        assert_eq!(
            (hits[1].landed, hits[1].damage_type),
            (first.landed, first.damage_type)
        );
        assert_eq!(rng.random(), oracle.random());
    }
}
