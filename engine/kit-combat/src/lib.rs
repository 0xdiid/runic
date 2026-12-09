//! Combat rules: accuracy and max-hit formulas, combat XP, poison/venom, NPC aggression,
//! and the combat tick (target validation, prepared attacks, deferred hits). Content-agnostic:
//! weapons, spells, NPC stats and prayers come in as data, item behaviour through `CombatHooks`.
//! Integer math, plus plain `f64` arithmetic exactly where the TypeScript rules use it.
#![no_std]

extern crate alloc;

mod aggression;
mod damage_channel;
mod engine;
mod eval;
mod formula;
mod poison;

pub use aggression::{
    AggressionRules, AggressionState, AggroCandidate, AggroNpc, is_safe_from_aggression,
    select_aggression_target, update_aggression_state,
};
pub use damage_channel::DamageChannel;
pub use engine::{
    AmmoDrop, AmmoRecovery, AmmoRule, AppliedHit, Attack, AttackChoice, AttackCtx, CombatConstants,
    CombatHooks, CombatWorld, DeathEvent, Fighter, HitQueue, Hitsplat, HitsplatIds, Lethal,
    NoHooks, PendingHit, Reach, Rejection, Rules, SpellDef, Status, TickOutput, WeaponDef,
    XpContext, XpDrop, XpPhase, reach_walk_clear,
};
pub use eval::bonus;
pub use eval::{
    AccuracyMissFallback, HitEvaluation, MaxHitSource, NpcCombatDef, PhysicalDamageStat,
    PlayerCombat, PrayerBonus, Proc, RollCtx, RollPlan, RollProfile, Stats, evaluate,
    evaluate_plan, roll_profile,
};
pub use formula::{
    CombatSkill, HIT_CHANCE_SCALE, XpRates, attack_roll, combat_xp, defence_roll, hit_chance,
    melee_max_hit, ranged_max_hit, roll_accuracy,
};
pub use poison::{
    Burn, BurnRules, Poison, PoisonRules, StatusEffects, StatusHit, StatusKind, StatusTickPolicy,
    Venom, VenomImmunity,
};

pub use kit_core::{AttackType, EntityRef};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Style {
    Accurate,
    Aggressive,
    Controlled,
    Defensive,
    Rapid,
    Longrange,
}

/// The ranged defence column a weapon rolls against.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RangedClass {
    Light,
    Standard,
    Heavy,
}

/// The attack cycle the content layer resolved for a combatant.
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Traits {
    pub kind: AttackType,
    pub style: Option<Style>,
    pub range: i32,
    pub speed: i32,
    pub weapon: Option<i32>,
    pub spell: Option<i32>,
    pub special: bool,
    pub autocast: bool,
    /// Captured equipment multipliers for spells (damage / accuracy).
    pub spell_damage_multiplier: Option<f64>,
    pub spell_accuracy_multiplier: Option<f64>,
    /// A content effect the roll fired (an ammo proc), carried to the attack's hits.
    pub effect: Option<i32>,
    /// A follow-up hit an effect queued, not an attack of its own.
    pub follow_up: bool,
    /// The weapon held charges as the attack launched (a toxic staff's scales).
    #[cfg_attr(feature = "serde", serde(default))]
    pub charged: bool,
    /// Optional authored NPC maximum for this selected alternative. Player rolls ignore it.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub npc_max_hit: Option<i32>,
}

impl Traits {
    pub fn new(kind: AttackType, style: Option<Style>, range: i32, speed: i32) -> Self {
        Self {
            kind,
            style,
            range,
            speed,
            weapon: None,
            spell: None,
            special: false,
            autocast: false,
            spell_damage_multiplier: None,
            spell_accuracy_multiplier: None,
            effect: None,
            follow_up: false,
            charged: false,
            npc_max_hit: None,
        }
    }
}

/// `Math.floor` of an `f64` that fits in `i64`, without libm.
pub(crate) fn floor(x: f64) -> i64 {
    let t = x as i64;
    if (t as f64) > x { t - 1 } else { t }
}

pub(crate) fn ceil(x: f64) -> i64 {
    let t = x as i64;
    if (t as f64) < x { t + 1 } else { t }
}

/// `Math.round`: half rounds up. `x - floor(x)` is exact, so no double rounding.
pub(crate) fn js_round(x: f64) -> i64 {
    let f = floor(x);
    if x - f as f64 >= 0.5 { f + 1 } else { f }
}
