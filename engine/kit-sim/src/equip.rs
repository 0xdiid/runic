//! The worn equipment's combat profile (`refreshCombatWeaponCategory`,
//! `computeEquipmentStatBonuses`, `resolveCombatAttackTraits`): bonuses, attack type, style,
//! speed, reach and animations follow the equipment and the style slot, so a weapon switch
//! changes how the next attack rolls. Also the built-in Wield (`EquipmentHandler.equipItem`).

use std::collections::BTreeMap;

use kit_cache::Param;
use kit_core::{AttackType, bonus};
use serde_json::Value as Json;

use crate::dispatch::num;
use crate::rules::{TraitsJson, WeaponJson};
use crate::world::{Player, World};

/// One combat style slot of a weapon (`CombatStyleData`).
#[derive(Clone, Debug, PartialEq)]
pub struct WeaponStyle {
    pub kind: AttackType,
    /// Stab, slash or crush column for melee.
    pub melee: Option<u8>,
    pub style: String,
}

/// A weapon's combat profile, as content resolves it per style slot.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Weapon {
    pub category: i64,
    pub speed: Option<i32>,
    pub autocast_speed: Option<i32>,
    pub styles: [Option<WeaponStyle>; 4],
    pub sequences: [i64; 4],
    pub block: Option<i64>,
    pub physical_damage_stat: Option<String>,
    /// Ordinary weapon-attack roll overrides, independent of a special attack.
    pub normal_roll: Json,
}

impl Weapon {
    pub(crate) fn from_json(e: &Json) -> Self {
        let style = |v: &Json| {
            let t = v["attackType"].as_str()?;
            let (kind, melee) = match t {
                "ranged" => (AttackType::Ranged, None),
                "magic" => (AttackType::Magic, None),
                "stab" => (AttackType::Melee, Some(0)),
                "slash" => (AttackType::Melee, Some(1)),
                _ => (AttackType::Melee, Some(2)),
            };
            Some(WeaponStyle {
                kind,
                melee,
                style: v["attackStyle"].as_str().unwrap_or("accurate").into(),
            })
        };
        let styles = &e["styles"];
        let seqs = &e["sequences"];
        Self {
            normal_roll: e["normalRoll"].clone(),
            physical_damage_stat: e["physicalDamageStat"]
                .as_str()
                .filter(|s| matches!(*s, "strength" | "ranged"))
                .map(Into::into),
            category: num(&e["category"]).unwrap_or(0),
            speed: num(&e["attackSpeed"]).filter(|&s| s > 0).map(|s| s as i32),
            autocast_speed: e["autocastSpeed"]
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .filter(|n| *n > 0),
            styles: std::array::from_fn(|i| style(&styles[i])),
            sequences: std::array::from_fn(|i| num(&seqs[i]).unwrap_or(-1)),
            block: num(&e["blockSequence"]).filter(|&b| b >= 0),
        }
    }

    pub(crate) fn normal_plan(&self, style_slot: i64) -> Option<kit_combat::RollPlan> {
        crate::special::normal_roll(&self.normal_roll, style_slot)
    }

    pub(crate) fn damage_stat(&self) -> Option<kit_combat::PhysicalDamageStat> {
        match self.physical_damage_stat.as_deref() {
            Some("strength") => Some(kit_combat::PhysicalDamageStat::Strength),
            Some("ranged") => Some(kit_combat::PhysicalDamageStat::Ranged),
            _ => None,
        }
    }

    /// The style in `slot`, else the highest one below it (`getCombatStyle`'s clamp).
    fn style(&self, slot: usize) -> Option<&WeaponStyle> {
        (0..=slot.min(3))
            .rev()
            .find_map(|i| self.styles[i].as_ref())
            .or_else(|| self.styles.iter().flatten().next())
    }
}

/// What a worn item gives: the fourteen bonuses, the levels to wear it, speed and reach.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Worn {
    pub bonuses: [i32; bonus::COUNT],
    /// Signed fractional parts in thousandths of a bonus point.
    pub bonus_milli: [i32; bonus::COUNT],
    pub requirements: Vec<(usize, i64)>,
    pub speed: Option<i32>,
    pub range: Option<i32>,
}

impl Worn {
    pub(crate) fn from_params(ids: &crate::ids::ParamIds, params: &BTreeMap<u32, Param>) -> Self {
        let int = |k: u32| match params.get(&k) {
            Some(Param::Int(i)) => Some(*i),
            _ => None,
        };
        let get = |k: u32| int(k).unwrap_or(0);
        let mut bonuses = [0; bonus::COUNT];
        for (b, &param) in bonuses
            .iter_mut()
            .zip(&ids.bonuses)
            .take(bonus::MELEE_STRENGTH)
        {
            *b = get(param);
        }
        bonuses[bonus::MELEE_STRENGTH] = get(ids.strength);
        bonuses[bonus::RANGED_STRENGTH] = get(ids.ranged_strength);
        // The param is in tenths of a percent.
        let magic_damage = get(ids.magic_damage);
        bonuses[bonus::MAGIC_DAMAGE] = magic_damage / 10;
        let mut bonus_milli = [0; bonus::COUNT];
        bonus_milli[bonus::MAGIC_DAMAGE] = (magic_damage % 10) * (bonus::SUBUNITS_PER_POINT / 10);
        bonuses[bonus::PRAYER] = get(ids.prayer);
        let requirements = (ids.requirements.iter())
            .filter_map(|&(s, l)| Some((usize::try_from(int(s)?).ok()?, i64::from(int(l)?))))
            .filter(|&(_, l)| l > 1)
            .collect();
        Self {
            bonuses,
            bonus_milli,
            requirements,
            speed: int(ids.speed).filter(|&s| s > 0),
            range: int(ids.range).filter(|&r| r > 0),
        }
    }
}

/// A weapon's (speed, range): the profile's or the worn item's speed, the worn item's range,
/// else the pack's defaults.
pub(crate) fn default_traits(
    rules: &crate::rules::SimRules,
    profile: &Weapon,
    style: &WeaponStyle,
    worn: Option<&Worn>,
) -> (i32, i32) {
    let a = &rules.constants.attack;
    let speed = weapon_speed(rules, profile, worn);
    let range = worn.and_then(|w| w.range).unwrap_or(match style.kind {
        AttackType::Ranged => a.default_ranged_range,
        _ => 1,
    });
    (speed, range.max(1))
}

/// A weapon's speed before its style: the profile's, else the worn item's, else the pack's default.
pub fn weapon_speed(rules: &crate::rules::SimRules, profile: &Weapon, worn: Option<&Worn>) -> i32 {
    (profile.speed.or(worn.and_then(|w| w.speed))).unwrap_or(rules.constants.attack.default_speed)
}

/// The wielded weapon's profile (unarmed when it has none) and worn stats.
fn wielded<'a>(
    rules: &'a crate::rules::SimRules,
    items: &[i32],
) -> (i32, Option<&'a Weapon>, Option<&'a Worn>) {
    let weapon = items.get(rules.ids.slots.weapon).copied().unwrap_or(-1);
    let profile =
        (rules.weapon_profiles.get(&weapon.max(0))).or_else(|| rules.weapon_profiles.get(&0));
    (weapon, profile, rules.worn.get(&weapon))
}

/// The wielded weapon's speed before its style; `None` for a pack with no weapon profiles.
pub(crate) fn unstyled_speed(world: &World, id: u32) -> Option<i32> {
    let rules = &world.rules;
    if rules.weapon_profiles.is_empty() {
        return None;
    }
    let (_, profile, worn) = wielded(rules, &world.players.get(&id)?.record.equipment.items);
    Some(weapon_speed(
        rules,
        profile.unwrap_or(&Weapon::default()),
        worn,
    ))
}

/// Re-derives `combat_rules` from the worn items and style slot. A pack with no weapon
/// profiles (the parity fixtures) keeps the account's resolved rules.
pub(crate) fn refresh(world: &mut World, id: u32) {
    let rules = &world.rules;
    if rules.weapon_profiles.is_empty() {
        return;
    }
    let Some(p) = world.players.get(&id) else {
        return;
    };
    let items = &p.record.equipment.items;
    let (weapon, profile, worn_weapon) = wielded(rules, items);
    let unarmed = Weapon::default();
    let profile = profile.unwrap_or(&unarmed);
    let slot = p.record.vars.varp(rules.ids.varps.attack_style).clamp(0, 3) as usize;
    let style = profile.style(slot).cloned().unwrap_or(WeaponStyle {
        kind: AttackType::Melee,
        melee: Some(2),
        style: "accurate".into(),
    });
    let (speed, range) = crate::combat_rules(&*world.ruleset).equip_traits(
        rules,
        profile,
        &style,
        slot,
        worn_weapon,
    );
    let mut bonuses = [0i32; bonus::COUNT];
    let mut bonus_milli = [0i64; bonus::COUNT];
    for (slot, &item) in items.iter().enumerate().filter(|(_, i)| **i > 0) {
        // An exhausted declared store supplies its depleted form's bonuses,
        // including instances with no state. Identity changes on debit.
        let effective = rules
            .damage_charge_drains
            .get(&item)
            .filter(|rule| {
                rule.slot == Some(slot) && rule.charges > 0 && rule.charges <= kit_items::MAX_STACK
            })
            .filter(|rule| match rule.charge_source {
                crate::ChargeDrainSource::Instance => p
                    .record
                    .equipment
                    .states
                    .get(slot)
                    .copied()
                    .flatten()
                    .is_none_or(|state| state.charges <= 0),
                crate::ChargeDrainSource::ItemType => p.record.equipment.charges(item) <= 0,
            })
            .and_then(|rule| rule.empty.filter(|&id| id > 0))
            .unwrap_or(item);
        if let Some(w) = rules.worn.get(&effective) {
            for (t, b) in bonuses.iter_mut().zip(w.bonuses) {
                *t += b;
            }
            for (t, b) in bonus_milli.iter_mut().zip(w.bonus_milli) {
                *t += i64::from(b);
            }
        }
    }
    let scale = i64::from(bonus::SUBUNITS_PER_POINT);
    for (whole, fraction) in bonuses.iter_mut().zip(&mut bonus_milli) {
        *whole =
            (i64::from(*whole) + *fraction / scale).clamp(i32::MIN.into(), i32::MAX.into()) as i32;
        *fraction %= scale;
    }
    for (pieces, bonus) in &rules.prayer_sets {
        if pieces
            .iter()
            .all(|(slot, ids)| items.get(*slot).is_some_and(|i| ids.contains(i)))
        {
            bonuses[kit_core::bonus::PRAYER] += bonus;
        }
    }
    let kind = match style.kind {
        AttackType::Melee => "melee",
        AttackType::Ranged => "ranged",
        AttackType::Magic => "magic",
    };
    let anim = profile.sequences[slot];
    let category = profile.category;
    let default_attack = rules.combat.attack_anim;
    let default_block = rules.combat.block_anim;
    let p = world.players.get_mut(&id).expect("checked");
    let previous_weapon = p.combat_rules.traits.weapon_id;
    let c = &mut p.combat_rules;
    c.traits = TraitsJson {
        kind: kind.into(),
        style: Some(style.style),
        range_tiles: range,
        speed_ticks: speed,
        weapon_id: (weapon > 0).then_some(weapon),
    };
    c.bonuses = bonuses.to_vec();
    c.bonus_milli = if bonus_milli.iter().any(|&v| v != 0) {
        bonus_milli.map(|v| v as i32).to_vec()
    } else {
        Vec::new()
    };
    c.melee_bonus_index = style.melee;
    c.attack_anim = if anim > 0 { anim } else { default_attack };
    c.block_anim = profile.block.unwrap_or(default_block);
    if c.weapon.as_ref().map(|w| w.id) != (weapon > 0).then_some(weapon) {
        c.weapon = (weapon > 0).then(|| {
            (world.rules.ammo_weapons.get(&weapon).cloned()).unwrap_or(WeaponJson {
                id: weapon,
                ..WeaponJson::default()
            })
        });
    }
    sync_appearance(p);
    let item_rules = &world.rules.items;
    let category_varbit = world.rules.ids.varbits.weapon_category;
    let shown_category = p.record.vars.varbit(item_rules, category_varbit);
    let weapon_changed = previous_weapon != (weapon > 0).then_some(weapon);
    if shown_category != category {
        p.record
            .vars
            .set_varbit(item_rules, category_varbit, category);
        world
            .content
            .out(id)
            .vars
            .push(kit_protocol::wire::ServerMessage::Varbit {
                varbit_id: i64::from(category_varbit),
                value: category,
            });
    }
    if weapon_changed {
        // Virulence's minimum belongs to the halberd it was cast with.
        (world.content.player(id).state).remove(crate::special::NEXT_HIT_MINIMUM);
        // A non-magic weapon parks the autocast; the next magic weapon takes it back.
        // Content clears it when the new staff cannot cast the spell.
        let magic = magic_weapon(world, id);
        let retain = crate::combat_rules(&*world.ruleset).retain_autocast_on_weapon_change(
            world,
            id,
            previous_weapon,
            (weapon > 0).then_some(weapon),
        );
        let c = world.content.player(id);
        if !retain {
            c.autocast = None;
            c.autocast_memory = None;
        } else if magic {
            c.autocast = c.autocast.or(c.autocast_memory.take());
        } else if c.autocast.is_some() {
            c.autocast_memory = c.autocast.take();
        }
        let auto = c.autocast;
        if let Some(f) = world.combat.players.get_mut(&id) {
            f.autocast = auto.map(|(s, d)| (s as i32, d));
        }
    }
    if shown_category != category || weapon_changed {
        crate::services::send_combat_state(world, id);
    }
}

/// Whether the player wields a staff a spell is cast with (`hasMagicWeapon`).
pub(crate) fn magic_weapon(world: &World, id: u32) -> bool {
    let Some(p) = world.players.get(&id) else {
        return false;
    };
    let weapon = p.record.equipment.worn(world.rules.ids.slots.weapon);
    world
        .rules
        .weapon_profiles
        .get(&weapon)
        .is_some_and(|w| world.rules.ids.categories.magic.contains(&w.category))
}

/// Worn visuals are independent of combat rules, including games with custom combat.
pub(crate) fn sync_appearance(p: &mut Player) {
    let e = &p.record.equipment;
    let shown: Vec<i64> = e.items.iter().map(|&i| i64::from(i)).collect();
    if p.appearance.equip.as_ref() != Some(&shown)
        || p.appearance.equip_qty.as_ref() != Some(&e.qty)
    {
        p.appearance.equip = Some(shown);
        p.appearance.equip_qty = Some(e.qty.clone());
        p.appearance_changed = true;
    }
}
