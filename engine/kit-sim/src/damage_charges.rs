//! Applied-damage equipment bills. Content declares identities, slots and costs.
use crate::{ChargeDrainSource, DamageChargeDrain, DamageChargeSource};
use kit_core::{EntityRef, Mulberry32};
use kit_items::Equipment;
use std::collections::BTreeMap;

/// Impact snapshots bind both the charged item and optional saving equipment.
/// Effects which changed the charged item/store invalidate that bill. Costs are
/// processed in canonical slot order; only an eligible fractional save draws RNG.
/// Returns whether an item changed identity and gear-derived stats need refreshing.
pub(crate) fn apply(
    rules: &BTreeMap<i32, DamageChargeDrain>,
    before: &Equipment,
    equipment: &mut Equipment,
    source: EntityRef,
    rng: &mut Mulberry32,
) -> bool {
    let mut changed = false;
    for (slot, &item) in before.items.iter().enumerate() {
        let Some(rule) = rules.get(&item) else {
            continue;
        };
        if item <= 0
            || rule.slot != Some(slot)
            || rule.charges <= 0
            || rule.charges > kit_items::MAX_STACK
            || before.qty.get(slot) != Some(&1)
            || equipment.items.get(slot) != Some(&item)
            || equipment.qty.get(slot) != Some(&1)
            || before.states.get(slot).is_none()
            || equipment.states.get(slot).is_none()
            || !matches!(
                (rule.source, source),
                (DamageChargeSource::Any, _)
                    | (DamageChargeSource::Npc, EntityRef::Npc(_))
                    | (DamageChargeSource::Player, EntityRef::Player(_))
            )
        {
            continue;
        }
        let balance = match rule.charge_source {
            ChargeDrainSource::Instance => {
                let prior = before.states.get(slot).copied().flatten();
                if prior.is_none() || equipment.states.get(slot).copied().flatten() != prior {
                    continue;
                }
                prior.unwrap().charges
            }
            ChargeDrainSource::ItemType => {
                if equipment.charges(item) != before.charges(item) {
                    continue;
                }
                before.charges(item)
            }
        };
        if balance <= 0 || balance > kit_items::MAX_STACK {
            continue;
        }
        let save = rule.preserve.as_ref().is_some_and(|p| {
            let Some(slot) = p.slot else {
                return false;
            };
            if before.worn(slot) <= 0
                || before.qty.get(slot) != Some(&1)
                || !p.items.contains(&before.worn(slot))
                || !p.chance.is_finite()
                || p.chance <= 0.0
                || p.chance > 1.0
            {
                return false;
            }
            p.chance == 1.0 || rng.random() < p.chance
        });
        if save {
            continue;
        }
        let remaining = balance.saturating_sub(rule.charges).max(0);
        match rule.charge_source {
            ChargeDrainSource::Instance => {
                equipment.states[slot].as_mut().unwrap().charges = remaining
            }
            ChargeDrainSource::ItemType => equipment.set_charges(item, remaining),
        }
        if remaining == 0
            && let Some(empty) = rule.empty.filter(|&item| item > 0)
        {
            equipment.items[slot] = empty;
            equipment.states[slot] = None;
            changed = true;
        }
    }
    changed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ChargePreservation;
    use kit_items::ItemState;
    fn gear() -> Equipment {
        let mut e = Equipment::new(8);
        for (slot, item) in [(0, 101), (3, 105)] {
            e.items[slot] = item;
            e.qty[slot] = 1;
            e.states[slot] = Some(ItemState {
                instance_id: None,
                charges: 10,
                tag: Some(2),
                consumed_charges: Some(9),
            });
        }
        e.items[6] = 201;
        e.qty[6] = 1;
        e
    }
    fn rule(slot: usize) -> DamageChargeDrain {
        DamageChargeDrain {
            slot: Some(slot),
            charges: 1,
            empty: Some(102),
            ..Default::default()
        }
    }
    #[test]
    fn instance_costs_preserve_metadata_until_depletion_and_never_repeat_on_empty_forms() {
        let mut e = gear();
        e.states[0].as_mut().unwrap().charges = 3;
        let rules = BTreeMap::from([(
            101,
            DamageChargeDrain {
                charges: 2,
                ..rule(0)
            },
        )]);
        let mut rng = Mulberry32::new(7);
        assert!(!apply(
            &rules,
            &e.clone(),
            &mut e,
            EntityRef::Npc(1),
            &mut rng
        ));
        assert_eq!(
            e.states[0],
            Some(ItemState {
                instance_id: None,
                charges: 1,
                tag: Some(2),
                consumed_charges: Some(9)
            })
        );
        assert!(apply(
            &rules,
            &e.clone(),
            &mut e,
            EntityRef::Npc(1),
            &mut rng
        ));
        assert_eq!((e.items[0], e.qty[0], e.states[0]), (102, 1, None));
        let empty = e.clone();
        assert!(!apply(&rules, &empty, &mut e, EntityRef::Npc(1), &mut rng));
        assert_eq!(e, empty);
        assert_eq!(rng.random(), Mulberry32::new(7).random());
    }
    #[test]
    fn fractional_saves_draw_only_for_eligible_stores_in_canonical_slot_order() {
        let rules = BTreeMap::from([
            (
                105,
                DamageChargeDrain {
                    preserve: Some(ChargePreservation {
                        slot: Some(6),
                        items: vec![201],
                        chance: 0.1,
                    }),
                    ..rule(0)
                },
            ),
            (
                101,
                DamageChargeDrain {
                    preserve: Some(ChargePreservation {
                        slot: Some(6),
                        items: vec![201],
                        chance: 0.1,
                    }),
                    ..rule(3)
                },
            ),
        ]);
        let mut saves = 0;
        for seed in 1..100 {
            let mut rng = Mulberry32::new(seed);
            let mut oracle = rng.clone();
            let mut e = gear();
            e.items.swap(0, 3);
            let expected = [oracle.random() < 0.1, oracle.random() < 0.1];
            apply(&rules, &e.clone(), &mut e, EntityRef::Npc(1), &mut rng);
            for (slot, saved) in [0, 3].into_iter().zip(expected) {
                assert_eq!(e.states[slot].unwrap().charges, if saved { 10 } else { 9 });
                saves += i32::from(saved);
            }
            assert_eq!(rng.random(), oracle.random());
        }
        assert!(saves > 0 && saves < 198);
    }
    #[test]
    fn invalid_ineligible_and_certain_preservation_has_no_random_draw() {
        for (chance, quantity, item, saved) in [
            (0.0, 1, 201, false),
            (-1.0, 1, 201, false),
            (1.5, 1, 201, false),
            (f64::NAN, 1, 201, false),
            (f64::INFINITY, 1, 201, false),
            (0.1, 2, 201, false),
            (0.1, 0, 201, false),
            (0.1, 1, 202, false),
            (0.1, 1, -1, false),
            (1.0, 1, 201, true),
        ] {
            let mut e = gear();
            e.items[6] = item;
            e.qty[6] = quantity;
            let rules = BTreeMap::from([(
                101,
                DamageChargeDrain {
                    preserve: Some(ChargePreservation {
                        slot: Some(6),
                        items: vec![201],
                        chance,
                    }),
                    ..rule(0)
                },
            )]);
            let mut rng = Mulberry32::new(4);
            apply(&rules, &e.clone(), &mut e, EntityRef::Npc(1), &mut rng);
            assert_eq!(e.states[0].unwrap().charges, if saved { 10 } else { 9 });
            assert_eq!(rng.random(), Mulberry32::new(4).random());
        }
    }
    #[test]
    fn stale_nonphysical_empty_or_invalid_bills_never_spend_or_roll() {
        for case in [
            "quantity",
            "missing",
            "zero",
            "negative",
            "overflow",
            "slot",
            "unspecified",
            "cost",
            "costOverflow",
            "swap",
            "state",
            "truncated",
            "source",
        ] {
            let mut before = gear();
            let mut rule = rule(0);
            rule.preserve = Some(ChargePreservation {
                slot: Some(6),
                items: vec![201],
                chance: 0.5,
            });
            match case {
                "quantity" => before.qty[0] = 2,
                "missing" => before.states[0] = None,
                "zero" => before.states[0].as_mut().unwrap().charges = 0,
                "negative" => before.states[0].as_mut().unwrap().charges = -1,
                "overflow" => before.states[0].as_mut().unwrap().charges = kit_items::MAX_STACK + 1,
                "slot" => rule.slot = Some(2),
                "unspecified" => rule.slot = None,
                "cost" => rule.charges = 0,
                "costOverflow" => rule.charges = kit_items::MAX_STACK + 1,
                "source" => rule.source = DamageChargeSource::Player,
                _ => {}
            }
            let mut e = before.clone();
            match case {
                "swap" => e.items[0] = 106,
                "state" => e.states[0].as_mut().unwrap().charges = 9,
                "truncated" => e.states.clear(),
                _ => {}
            }
            let original = e.clone();
            let mut rng = Mulberry32::new(3);
            apply(
                &BTreeMap::from([(101, rule)]),
                &before,
                &mut e,
                EntityRef::Npc(1),
                &mut rng,
            );
            assert_eq!(e, original, "{case}");
            assert_eq!(rng.random(), Mulberry32::new(3).random(), "{case}");
        }
    }
    #[test]
    fn item_type_ledgers_and_source_filters_are_generic_and_bound_to_the_impact_store() {
        for (filter, source, allowed) in [
            (DamageChargeSource::Any, EntityRef::Player(1), true),
            (DamageChargeSource::Player, EntityRef::Player(1), true),
            (DamageChargeSource::Npc, EntityRef::Player(1), false),
            (DamageChargeSource::Npc, EntityRef::Npc(1), true),
        ] {
            let mut e = gear();
            e.states[0] = None;
            e.set_charges(101, 2);
            e.set_charges(999, 40);
            let rules = BTreeMap::from([(
                101,
                DamageChargeDrain {
                    charge_source: ChargeDrainSource::ItemType,
                    source: filter,
                    ..rule(0)
                },
            )]);
            let mut rng = Mulberry32::new(1);
            apply(&rules, &e.clone(), &mut e, source, &mut rng);
            assert_eq!(e.charges(101), if allowed { 1 } else { 2 });
            assert_eq!(e.charges(999), 40);
            let before = e.clone();
            e.set_charges(101, 5);
            let current = e.clone();
            apply(&rules, &before, &mut e, source, &mut rng);
            assert_eq!(e, current);
        }
    }
    #[test]
    fn invalid_successor_keeps_the_bill_and_zero_store() {
        let mut e = gear();
        e.states[0].as_mut().unwrap().charges = 1;
        let mut rng = Mulberry32::new(2);
        assert!(!apply(
            &BTreeMap::from([(
                101,
                DamageChargeDrain {
                    empty: Some(0),
                    ..rule(0)
                }
            )]),
            &e.clone(),
            &mut e,
            EntityRef::Npc(1),
            &mut rng
        ));
        assert_eq!(e.items[0], 101);
        assert_eq!(e.states[0].unwrap().charges, 0);
    }
}
