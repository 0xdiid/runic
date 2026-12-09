//! Combat formulas: accuracy, max hit, attack speed and combat XP.

use alloc::vec::Vec;
use kit_core::Mulberry32;

use crate::{AttackType, Style, floor, js_round};

pub const HIT_CHANCE_SCALE: i64 = 10_000;

pub fn attack_roll(effective: i64, bonus: i64) -> i64 {
    effective * (bonus + 64)
}

pub fn defence_roll(effective: i64, bonus: i64) -> i64 {
    effective * (bonus + 64)
}

fn standard_chance(a: f64, d: f64) -> f64 {
    if a > d {
        1.0 - (d + 2.0) / (2.0 * (a + 1.0))
    } else {
        a / (2.0 * (d + 1.0))
    }
}

/// RSMod's hit chance on the 0..=10,000 scale, including negative rolls.
pub fn hit_chance(attack: i64, defence: i64) -> i64 {
    let a = if attack < 0 {
        (attack + 2).min(0)
    } else {
        attack
    };
    let d = if defence < 0 {
        (defence + 2).min(0)
    } else {
        defence
    };
    let (af, df) = (a as f64, d as f64);
    let r = match (a >= 0, d >= 0) {
        (true, true) => standard_chance(af, df),
        (true, false) => 1.0 - 1.0 / (-df + 1.0) / (af + 1.0),
        (false, true) => 0.0,
        (false, false) => standard_chance(-df, -af),
    };
    js_round(r * HIT_CHANCE_SCALE as f64)
}

/// One accuracy roll: succeeds when the chance is strictly above `floor(random * 10,000)`.
pub fn roll_accuracy(chance: i64, rng: &mut Mulberry32) -> bool {
    chance > floor(rng.random() * HIT_CHANCE_SCALE as f64)
}

/// `floor((effective * (bonus + 64) + 320) / 640)`.
pub fn melee_max_hit(effective: i64, bonus: i64) -> i64 {
    (effective * (bonus + 64) + 320).div_euclid(640)
}

pub fn ranged_max_hit(effective: i64, bonus: i64) -> i64 {
    melee_max_hit(effective, bonus)
}

/// The skill role an XP award goes to; content maps roles to skill ids.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CombatSkill {
    Attack,
    Strength,
    Defence,
    Hitpoints,
    Ranged,
    Magic,
}

/// Combat XP per point of damage.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct XpRates {
    pub hitpoints: f64,
    /// One combat skill trained alone.
    pub single: f64,
    /// Each skill of a shared style (controlled melee, defensive magic).
    pub shared: f64,
    /// Each of ranged and defence on longrange.
    pub longrange: f64,
    pub magic: f64,
    /// Defence on defensive magic.
    pub magic_defence: f64,
}

/// XP per damage by style, plus the spell's base XP for magic.
pub fn combat_xp(
    damage: i64,
    kind: AttackType,
    style: Option<Style>,
    spell_xp: f64,
    r: &XpRates,
) -> Vec<(CombatSkill, f64)> {
    use CombatSkill::*;
    let d = damage as f64;
    let mut out = Vec::new();
    if damage > 0 {
        out.push((Hitpoints, d * r.hitpoints));
    }
    match kind {
        AttackType::Melee if damage > 0 => match style {
            Some(Style::Aggressive) => out.push((Strength, d * r.single)),
            Some(Style::Controlled) => out.extend([
                (Attack, d * r.shared),
                (Strength, d * r.shared),
                (Defence, d * r.shared),
            ]),
            Some(Style::Defensive) => out.push((Defence, d * r.single)),
            _ => out.push((Attack, d * r.single)),
        },
        AttackType::Ranged if damage > 0 => match style {
            Some(Style::Longrange) => {
                out.extend([(Ranged, d * r.longrange), (Defence, d * r.longrange)])
            }
            _ => out.push((Ranged, d * r.single)),
        },
        AttackType::Magic if damage > 0 || spell_xp > 0.0 => match style {
            Some(Style::Defensive | Style::Longrange) => out.extend([
                (Magic, d * r.shared + spell_xp),
                (Defence, d * r.magic_defence),
            ]),
            _ => out.push((Magic, d * r.magic + spell_xp)),
        },
        _ => {}
    }
    out
}
