mod support;

use kit_combat::*;
use kit_core::Mulberry32;

struct Geometry {
    wall: bool,
    los: bool,
}
impl Reach for Geometry {
    fn edge_blocked(&self, _: EntityRef, _: (i32, i32), _: (i32, i32), _: i32) -> bool {
        self.wall
    }
    fn projectile_clear(&self, _: EntityRef, _: (i32, i32), _: (i32, i32), _: i32) -> bool {
        self.los
    }
    fn route(&mut self, _: EntityRef, _: &Fighter, _: &Fighter, _: &Traits) -> bool {
        false
    }
}
fn fixture(x: i32) -> CombatWorld {
    let mut w = support::world();
    let mut npc = Fighter::new(
        Stats::Npc(NpcCombatDef {
            attack_level: 100,
            magic_level: 100,
            max_hit: 32,
            ..Default::default()
        }),
        0,
        0,
        0,
        100,
    );
    npc.traits = Some(Traits::new(AttackType::Melee, None, 2, 6));
    npc.target = Some(EntityRef::Player(1));
    npc.attack_choices = vec![
        AttackChoice {
            traits: Traits::new(AttackType::Melee, None, 2, 6),
            weight: 1,
            priority: 0,
            avoid_protected: false,
            maximum_health_percent: None,
            max_uses: None,
        },
        AttackChoice {
            traits: Traits::new(AttackType::Magic, None, 10, 6),
            weight: 1,
            priority: 0,
            avoid_protected: false,
            maximum_health_percent: None,
            max_uses: None,
        },
    ];
    let mut p = Fighter::new(Stats::Player(PlayerCombat::default()), x, 0, 0, 10000);
    p.auto_retaliate = false;
    w.npcs.insert(2, npc);
    w.players.insert(1, p);
    w
}
#[test]
fn due_choices_keep_cadence_and_produce_both_damage_categories() {
    let mut w = fixture(2);
    let mut rng = Mulberry32::new(1);
    let mut seen = Vec::new();
    for tick in 1..=120 {
        let out = w.tick(
            tick,
            &mut rng,
            &mut NoHooks,
            &mut Geometry {
                wall: false,
                los: true,
            },
        );
        for a in out.prepared {
            assert_eq!((a.clock - 1) % 6, 0);
            seen.push(a.traits.kind);
        }
    }
    assert_eq!(seen.len(), 20);
    assert!(seen.contains(&AttackType::Melee) && seen.contains(&AttackType::Magic));
}
#[test]
fn only_reachable_choices_participate_and_single_choice_spends_no_selection_rng() {
    for (x, wall, los, expected) in [
        (5, false, true, Some(AttackType::Magic)),
        (2, true, true, Some(AttackType::Magic)),
        (2, false, false, Some(AttackType::Melee)),
        (5, false, false, None),
        (0, false, true, None),
    ] {
        let mut w = fixture(x);
        w.npcs.get_mut(&2).unwrap().attack_delay = 100;
        let mut rng = Mulberry32::new(1);
        let before = rng.state();
        let out = w.tick(1, &mut rng, &mut NoHooks, &mut Geometry { wall, los });
        assert!(out.prepared.is_empty());
        assert_eq!(
            rng.state(),
            before,
            "waiting spends no selection or roll RNG"
        );
        w.npcs.get_mut(&2).unwrap().attack_delay = -1;
        let out = w.tick(2, &mut rng, &mut NoHooks, &mut Geometry { wall, los });
        assert_eq!(out.prepared.first().map(|a| a.traits.kind), expected);
        if expected.is_none() {
            assert_eq!(rng.state(), before);
            assert_eq!(w.npcs[&2].attack_delay, -1);
        }
    }
}
#[test]
fn weighted_draw_is_seeded_and_refused_preparation_keeps_cooldown() {
    struct Refuse;
    impl CombatHooks for Refuse {
        fn can_prepare_attack(&mut self, _: &mut CombatWorld, _: &Attack) -> bool {
            false
        }
    }
    let mut w = fixture(2);
    let mut rng = Mulberry32::new(7);
    assert!(
        w.tick(
            1,
            &mut rng,
            &mut Refuse,
            &mut Geometry {
                wall: false,
                los: true
            }
        )
        .prepared
        .is_empty()
    );
    assert_eq!(w.npcs[&2].attack_delay, -1);
    let mut choices = Vec::new();
    for seed in 0..100 {
        let mut a = fixture(2);
        let mut b = a.clone();
        a.npcs.get_mut(&2).unwrap().attack_choices[1].weight = 9;
        b.npcs.get_mut(&2).unwrap().attack_choices[1].weight = 9;
        let x = a.tick(
            1,
            &mut Mulberry32::new(seed),
            &mut NoHooks,
            &mut Geometry {
                wall: false,
                los: true,
            },
        );
        let y = b.tick(
            1,
            &mut Mulberry32::new(seed),
            &mut NoHooks,
            &mut Geometry {
                wall: false,
                los: true,
            },
        );
        assert_eq!(x.prepared, y.prepared);
        choices.push(x.prepared[0].traits.kind);
    }
    assert!(
        choices
            .iter()
            .filter(|&&kind| kind == AttackType::Magic)
            .count()
            > 70
    );
}
#[cfg(feature = "serde")]
#[test]
fn old_fighters_default_to_single_profile_and_choices_round_trip() {
    let w = fixture(2);
    let value = serde_json::to_value(&w.npcs[&2]).unwrap();
    let restored: Fighter = serde_json::from_value(value.clone()).unwrap();
    assert_eq!(restored.attack_choices, w.npcs[&2].attack_choices);
    let mut legacy = value;
    legacy.as_object_mut().unwrap().remove("attack_choices");
    assert!(
        serde_json::from_value::<Fighter>(legacy)
            .unwrap()
            .attack_choices
            .is_empty()
    );
}

#[test]
fn one_eligible_choice_has_the_same_rng_and_roll_as_a_single_profile() {
    let mut choices = fixture(5);
    let mut legacy = choices.clone();
    legacy.npcs.get_mut(&2).unwrap().attack_choices.clear();
    legacy.npcs.get_mut(&2).unwrap().traits = Some(Traits::new(AttackType::Magic, None, 10, 6));
    let mut a = Mulberry32::new(8);
    let mut b = a.clone();
    let selected = choices.tick(
        1,
        &mut a,
        &mut NoHooks,
        &mut Geometry {
            wall: false,
            los: true,
        },
    );
    let single = legacy.tick(
        1,
        &mut b,
        &mut NoHooks,
        &mut Geometry {
            wall: false,
            los: true,
        },
    );
    assert_eq!(selected.prepared, single.prepared);
    assert_eq!(a.state(), b.state());
}

#[test]
fn preparation_callbacks_cannot_move_the_target_out_of_the_selected_reach() {
    struct MoveTarget;
    impl CombatHooks for MoveTarget {
        fn can_prepare_attack(&mut self, w: &mut CombatWorld, _: &Attack) -> bool {
            w.players.get_mut(&1).unwrap().x = 5;
            true
        }
    }
    let mut w = fixture(2);
    w.npcs.get_mut(&2).unwrap().attack_choices.truncate(1);
    let out = w.tick(
        1,
        &mut Mulberry32::new(2),
        &mut MoveTarget,
        &mut Geometry {
            wall: false,
            los: true,
        },
    );
    assert!(out.prepared.is_empty());
    assert_eq!(w.npcs[&2].attack_delay, -1);
}

#[test]
fn invalid_direct_aggregate_refuses_without_rng_or_cooldown() {
    let mut w = fixture(2);
    w.npcs.get_mut(&2).unwrap().attack_choices[0].weight = u32::MAX;
    w.npcs.get_mut(&2).unwrap().attack_choices[1].weight = 2;
    let mut rng = Mulberry32::new(3);
    let before = rng.state();
    assert!(
        w.tick(
            1,
            &mut rng,
            &mut NoHooks,
            &mut Geometry {
                wall: false,
                los: true
            }
        )
        .prepared
        .is_empty()
    );
    assert_eq!(rng.state(), before);
    assert_eq!(w.npcs[&2].attack_delay, -1);
}
#[test]
fn each_selected_profile_supplies_its_own_cadence() {
    let mut w = fixture(2);
    w.npcs.get_mut(&2).unwrap().attack_choices[1].traits.speed = 4;
    let mut rng = Mulberry32::new(3);
    let mut next = 1;
    for tick in 1..=60 {
        let out = w.tick(
            tick,
            &mut rng,
            &mut NoHooks,
            &mut Geometry {
                wall: false,
                los: true,
            },
        );
        if let Some(a) = out.prepared.first() {
            assert_eq!(tick, next);
            next = tick + i64::from(a.traits.speed);
        } else {
            assert!(tick < next);
        }
    }
}

#[test]
fn priority_and_protection_choose_a_reachable_fallback_without_a_selection_draw() {
    for (x, protection, expected) in [
        (2, None, Some(AttackType::Melee)),
        (2, Some(AttackType::Melee), Some(AttackType::Magic)),
        (2, Some(AttackType::Magic), Some(AttackType::Melee)),
        (5, None, Some(AttackType::Magic)),
    ] {
        for seed in 0..20 {
            let mut w = fixture(x);
            w.players.get_mut(&1).unwrap().overhead = protection;
            let npc = w.npcs.get_mut(&2).unwrap();
            npc.attack_choices[0].priority = 10;
            npc.attack_choices[0].avoid_protected = true;
            let mut legacy = w.clone();
            legacy.npcs.get_mut(&2).unwrap().attack_choices.clear();
            let traits = w.npcs[&2]
                .attack_choices
                .iter()
                .find(|c| Some(c.traits.kind) == expected)
                .unwrap()
                .traits
                .clone();
            legacy.npcs.get_mut(&2).unwrap().traits = Some(traits);
            let mut a = Mulberry32::new(seed);
            let mut b = a.clone();
            let selected = w.tick(
                1,
                &mut a,
                &mut NoHooks,
                &mut Geometry {
                    wall: false,
                    los: true,
                },
            );
            let single = legacy.tick(
                1,
                &mut b,
                &mut NoHooks,
                &mut Geometry {
                    wall: false,
                    los: true,
                },
            );
            assert_eq!(selected.prepared.first().map(|a| a.traits.kind), expected);
            assert_eq!(selected.prepared, single.prepared);
            assert_eq!(
                a.state(),
                b.state(),
                "priority must not consume selection RNG"
            );
        }
    }
}

#[test]
fn all_protected_choices_refuse_without_rng_or_cooldown() {
    let mut w = fixture(2);
    w.npcs.get_mut(&2).unwrap().attack_choices.truncate(1);
    w.npcs.get_mut(&2).unwrap().attack_choices[0].avoid_protected = true;
    w.players.get_mut(&1).unwrap().overhead = Some(AttackType::Melee);
    let mut rng = Mulberry32::new(9);
    let before = rng.state();
    let out = w.tick(
        1,
        &mut rng,
        &mut NoHooks,
        &mut Geometry {
            wall: false,
            los: true,
        },
    );
    assert!(out.prepared.is_empty());
    assert_eq!(rng.state(), before);
    assert_eq!(w.npcs[&2].attack_delay, -1);
}

#[test]
fn selected_npc_maximum_survives_pending_hit_and_checkpoint() {
    for (x, expected) in [(2, 7), (5, 20)] {
        let mut w = fixture(x);
        let n = w.npcs.get_mut(&2).unwrap();
        n.attack_choices[0].priority = 1;
        n.attack_choices[0].traits.npc_max_hit = Some(7);
        n.attack_choices[1].traits.npc_max_hit = Some(20);
        for seed in 0..30 {
            let mut probe = w.clone();
            struct Maxima(Vec<i64>);
            impl CombatHooks for Maxima {
                fn damage_range(
                    &mut self,
                    _: &RollCtx,
                    base: i64,
                    min: i64,
                    max: i64,
                ) -> (i64, i64) {
                    self.0.push(base);
                    (min, max)
                }
            }
            let mut maxima = Maxima(Vec::new());
            let out = probe.tick(
                1,
                &mut Mulberry32::new(seed),
                &mut maxima,
                &mut Geometry {
                    wall: false,
                    los: true,
                },
            );
            assert_eq!(out.prepared[0].traits.npc_max_hit, Some(expected));
            assert_eq!(maxima.0, vec![i64::from(expected)]);
            for hit in probe.queue.iter() {
                assert_eq!(hit.max_hit, i64::from(expected));
                assert!(hit.damage <= i64::from(expected));
            }
            #[cfg(feature = "serde")]
            {
                let restored: HitQueue =
                    serde_json::from_value(serde_json::to_value(&probe.queue).unwrap()).unwrap();
                assert_eq!(
                    restored.iter().collect::<Vec<_>>(),
                    probe.queue.iter().collect::<Vec<_>>()
                );
            }
        }
    }
}

#[test]
fn npc_maximum_does_not_override_player_formula() {
    struct Maxima(Vec<i64>);
    impl CombatHooks for Maxima {
        fn damage_range(&mut self, _: &RollCtx, base: i64, min: i64, max: i64) -> (i64, i64) {
            self.0.push(base);
            (min, max)
        }
    }
    let mut w = fixture(1);
    w.npcs.get_mut(&2).unwrap().target = None;
    let p = w.players.get_mut(&1).unwrap();
    p.target = Some(EntityRef::Npc(2));
    let mut traits = Traits::new(AttackType::Melee, None, 1, 4);
    traits.npc_max_hit = Some(777);
    p.traits = Some(traits);
    let mut a = Maxima(Vec::new());
    w.tick(
        1,
        &mut Mulberry32::new(2),
        &mut a,
        &mut Geometry {
            wall: false,
            los: true,
        },
    );
    assert!(!a.0.is_empty());
    assert!(a.0.iter().all(|&max| max < 777));
}

#[cfg(feature = "serde")]
#[test]
fn old_alternatives_and_traits_default_new_policy_fields() {
    let w = fixture(2);
    let mut value = serde_json::to_value(&w.npcs[&2]).unwrap();
    for c in value["attack_choices"].as_array_mut().unwrap() {
        c.as_object_mut().unwrap().remove("priority");
        c.as_object_mut().unwrap().remove("avoid_protected");
        c["traits"].as_object_mut().unwrap().remove("npc_max_hit");
    }
    let restored: Fighter = serde_json::from_value(value).unwrap();
    assert!(
        restored
            .attack_choices
            .iter()
            .all(|c| c.priority == 0 && !c.avoid_protected && c.traits.npc_max_hit.is_none())
    );
}

#[test]
fn health_gated_single_use_choice_fires_at_the_boundary_then_returns_to_melee() {
    let mut w = fixture(1);
    let npc = w.npcs.get_mut(&2).unwrap();
    npc.attack_choices[1].priority = 1;
    npc.attack_choices[1].maximum_health_percent = Some(20);
    npc.attack_choices[1].max_uses = Some(1);
    let mut rng = Mulberry32::new(7);
    let mut geometry = Geometry {
        wall: false,
        los: true,
    };
    for (tick, hp, kind, uses) in [
        (1, 21, AttackType::Melee, 0),
        (7, 20, AttackType::Magic, 1),
        (13, 19, AttackType::Melee, 1),
    ] {
        w.npcs.get_mut(&2).unwrap().hp = hp;
        let out = w.tick(tick, &mut rng, &mut NoHooks, &mut geometry);
        assert_eq!(out.prepared.len(), 1);
        assert_eq!(out.prepared[0].traits.kind, kind);
        assert_eq!(
            w.npcs[&2].attack_choice_uses.get(1).copied().unwrap_or(0),
            uses
        );
    }
}
#[test]
fn unavailable_or_cooling_choice_does_not_spend_its_lifetime_use() {
    let mut w = fixture(5);
    let npc = w.npcs.get_mut(&2).unwrap();
    npc.attack_choices[0].maximum_health_percent = Some(20);
    npc.attack_choices[0].max_uses = Some(1);
    npc.attack_choices.truncate(1);
    npc.hp = 20;
    let mut rng = Mulberry32::new(7);
    let before = rng.state();
    let mut geometry = Geometry {
        wall: false,
        los: true,
    };
    assert!(
        w.tick(1, &mut rng, &mut NoHooks, &mut geometry)
            .prepared
            .is_empty()
    );
    assert!(w.npcs[&2].attack_choice_uses.is_empty());
    assert_eq!(rng.state(), before);
    w.players.get_mut(&1).unwrap().x = 1;
    w.npcs.get_mut(&2).unwrap().attack_delay = 10;
    assert!(
        w.tick(2, &mut rng, &mut NoHooks, &mut geometry)
            .prepared
            .is_empty()
    );
    assert!(w.npcs[&2].attack_choice_uses.is_empty());
    assert_eq!(
        w.tick(10, &mut rng, &mut NoHooks, &mut geometry)
            .prepared
            .len(),
        1
    );
    assert_eq!(w.npcs[&2].attack_choice_uses, [1]);
    assert!(
        w.tick(16, &mut rng, &mut NoHooks, &mut geometry)
            .prepared
            .is_empty()
    );
}
#[cfg(feature = "serde")]
#[test]
fn lifetime_choice_usage_survives_checkpoint_serialization() {
    let mut w = fixture(1);
    let npc = w.npcs.get_mut(&2).unwrap();
    npc.attack_choices[1].priority = 1;
    npc.attack_choices[1].max_uses = Some(1);
    let mut rng = Mulberry32::new(7);
    let mut geometry = Geometry {
        wall: false,
        los: true,
    };
    assert_eq!(
        w.tick(1, &mut rng, &mut NoHooks, &mut geometry).prepared[0]
            .traits
            .kind,
        AttackType::Magic
    );
    let saved = serde_json::to_string(&w.npcs[&2]).unwrap();
    let restored: Fighter = serde_json::from_str(&saved).unwrap();
    w.npcs.insert(2, restored);
    assert_eq!(
        w.tick(7, &mut rng, &mut NoHooks, &mut geometry).prepared[0]
            .traits
            .kind,
        AttackType::Melee
    );
}

#[test]
fn preparation_callback_cannot_keep_a_stale_health_or_choice_permission() {
    struct Changes {
        replace: bool,
    }
    impl CombatHooks for Changes {
        fn can_prepare_attack(&mut self, combat: &mut CombatWorld, attack: &Attack) -> bool {
            let a = combat.get_mut(attack.attacker).unwrap();
            if self.replace {
                a.attack_choices.clear();
            } else {
                a.hp = 100;
            }
            true
        }
    }
    for replace in [false, true] {
        let mut w = fixture(1);
        let a = w.npcs.get_mut(&2).unwrap();
        a.hp = 20;
        a.attack_choices[1].maximum_health_percent = Some(20);
        a.attack_choices[1].priority = 1;
        a.attack_choices[1].max_uses = Some(1);
        let out = w.tick(
            1,
            &mut Mulberry32::new(7),
            &mut Changes { replace },
            &mut Geometry {
                wall: false,
                los: true,
            },
        );
        assert!(out.prepared.is_empty());
        assert!(w.npcs[&2].attack_choice_uses.is_empty());
        assert_eq!(w.npcs[&2].attack_delay, -1);
    }
}
