mod support;

use kit_combat::*;

#[test]
fn physical_damage_stat_selection_preserves_accuracy_prayers_and_stance() {
    let target = Fighter::new(Stats::Npc(NpcCombatDef::default()), 3201, 3200, 0, 100);
    let rules = support::rules();
    for kind in [AttackType::Melee, AttackType::Ranged] {
        for source in [PhysicalDamageStat::Strength, PhysicalDamageStat::Ranged] {
            for style in [Style::Accurate, Style::Rapid, Style::Longrange] {
                for strength in [30, 80] {
                    for ranged in [50, 99] {
                        let mut p = PlayerCombat {
                            attack: 60,
                            strength,
                            ranged,
                            ..PlayerCombat::default()
                        };
                        p.bonuses[bonus::MELEE_STRENGTH] = 40;
                        p.bonuses[bonus::RANGED_STRENGTH] = 100;
                        p.prayers.push(PrayerBonus {
                            attack: 1.15,
                            strength: 1.23,
                            ranged: 1.2,
                            ranged_strength: 1.15,
                            ..PrayerBonus::default()
                        });
                        let attacker = Fighter::new(Stats::Player(p), 3200, 3200, 0, 100);
                        let traits = Traits::new(kind, Some(style), 7, 4);
                        let plan = RollPlan {
                            physical_damage_stat: Some(source),
                            ..RollPlan::default()
                        };
                        let ctx = RollCtx {
                            traits: &traits,
                            attack_clock: 0,
                            attacker: &attacker,
                            target: &target,
                            target_ref: EntityRef::Npc(1),
                            plan: &plan,
                        };
                        let actual = roll_profile(&ctx, &rules, &mut NoHooks);
                        let plain = RollPlan::default();
                        let ordinary = roll_profile(
                            &RollCtx {
                                plan: &plain,
                                ..ctx
                            },
                            &rules,
                            &mut NoHooks,
                        );
                        assert_eq!(actual.effective_attack, ordinary.effective_attack);
                        assert_eq!(actual.attack_bonus, ordinary.attack_bonus);
                        assert_eq!(actual.effective_defence, ordinary.effective_defence);
                        let (level, bonus) = match source {
                            PhysicalDamageStat::Strength => (strength, 40),
                            PhysicalDamageStat::Ranged => (ranged, 100),
                        };
                        let prayer = if kind == AttackType::Ranged {
                            1.15
                        } else {
                            1.23
                        };
                        let stance =
                            i64::from(kind == AttackType::Ranged && style == Style::Accurate) * 3;
                        let effective = (f64::from(level) * prayer).floor() as i64 + 8 + stance;
                        assert_eq!(actual.max_hit, (effective * (bonus + 64) + 320) / 640);
                    }
                }
            }
        }
    }
}
