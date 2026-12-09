//! Roll profiles and the rolled hit, with item rules behind hooks.

use alloc::vec::Vec;
use kit_core::Mulberry32;

use crate::engine::{CombatConstants, CombatHooks, Fighter, Rules};
use crate::formula::{
    HIT_CHANCE_SCALE, attack_roll, defence_roll, hit_chance, melee_max_hit, ranged_max_hit,
    roll_accuracy,
};
use crate::{AttackType, RangedClass, Style, Traits, ceil, floor, js_round};

use bonus::*;
/// Columns of the fourteen-bonus equipment array (the cache's bonus layout).
pub use kit_core::bonus;

/// One active prayer's combat multipliers; 0 means "no effect on this stat".
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct PrayerBonus {
    pub attack: f64,
    pub strength: f64,
    pub defence: f64,
    pub ranged: f64,
    pub ranged_strength: f64,
    pub magic: f64,
    pub magic_damage: f64,
}

#[cfg(feature = "serde")]
fn zero_bonus_milli(values: &[i32; 14]) -> bool {
    values.iter().all(|&v| v == 0)
}

/// A player's combat inputs: visible (boosted) levels, active prayers, equipment bonuses.
#[derive(Clone, Debug, Default, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct PlayerCombat {
    pub attack: i32,
    pub strength: i32,
    pub defence: i32,
    pub ranged: i32,
    pub magic: i32,
    pub prayers: Vec<PrayerBonus>,
    pub bonuses: [i32; 14],
    /// Signed fractional parts in `bonus::SUBUNITS_PER_POINT` units.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "zero_bonus_milli")
    )]
    pub bonus_milli: [i32; 14],
    /// Stab/slash/crush column of the current style; `None` picks the best attack bonus.
    pub melee_bonus_index: Option<u8>,
    /// The player's own style and attack type, for the defensive stance bonus.
    pub defence_style: Option<Style>,
    pub defence_attack_type: Option<AttackType>,
}

/// NPC combat definition.
#[derive(Clone, Debug, Default, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct NpcCombatDef {
    pub attack_level: i32,
    pub strength_level: i32,
    pub defence_level: i32,
    pub magic_level: i32,
    pub ranged_level: i32,
    pub attack_bonus: i32,
    pub strength_bonus: i32,
    pub magic_bonus: i32,
    pub ranged_bonus: i32,
    pub defence_stab: i32,
    pub defence_slash: i32,
    pub defence_crush: i32,
    pub defence_magic: i32,
    pub defence_ranged: i32,
    pub defence_ranged_light: Option<i32>,
    pub defence_ranged_standard: Option<i32>,
    pub defence_ranged_heavy: Option<i32>,
    pub max_hit: i32,
    pub attack_speed: i32,
    /// Melee column: 0 stab, 1 slash, 2 crush.
    pub attack_style: Option<u8>,
    /// Flat per-hit physical damage reduction against players.
    pub flat_armour: i32,
}

#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Stats {
    Player(PlayerCombat),
    Npc(NpcCombatDef),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaxHitSource {
    PhysicalMelee,
    PhysicalRanged,
    Magic,
    /// Visible-level scaled magic base (`visibleMagicMaximumHit`).
    VisibleMagic(i64),
}

/// Physical damage's level and equipment bonus, independent of accuracy, stance and prayers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PhysicalDamageStat {
    Strength,
    Ranged,
}

/// A bounded retry of failed accuracy, retaining the original attack roll and max hit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AccuracyMissFallback {
    pub defence_type: AttackType,
    pub damage_type: AttackType,
    pub ignore_protection: bool,
}

/// A roll plan (a special attack's roll fields); `RollPlan::default()` is a normal attack.
#[derive(Clone, Debug, PartialEq)]
pub struct RollPlan {
    /// Override the base Magic XP of one paid primary launch; zero suppresses the default.
    pub base_cast_xp: Option<f64>,
    pub hit_count: u32,
    pub accuracy_multiplier: f64,
    pub damage_multiplier: f64,
    pub accuracy_stages: Vec<f64>,
    /// Each stage with `true` rounds up.
    pub damage_stages: Vec<(f64, bool)>,
    pub defence_roll_multiplier: f64,
    pub roll_attack_type: Option<AttackType>,
    pub defence_roll_attack_type: Option<AttackType>,
    pub damage_type: Option<AttackType>,
    pub melee_attack_index: Option<u8>,
    pub melee_defence_index: Option<u8>,
    pub attack_level_multiplier: f64,
    pub strength_level_multiplier: f64,
    pub max_hit_source: Option<MaxHitSource>,
    pub physical_damage_stat: Option<PhysicalDamageStat>,
    /// Remove the primary target’s periodic burn only after this attack pays successfully.
    pub consume_burn: bool,
    pub max_hit_override: Option<i64>,
    pub max_hit_split: u32,
    pub fixed_accuracy_at_or_below_max: Option<f64>,
    pub guaranteed_hit: bool,
    pub guaranteed_first_roll: bool,
    /// The hit whose roll `guaranteed_first_roll` forces (the claws': the second).
    pub guaranteed_roll_hit: u32,
    pub accuracy_rolls: u32,
    pub shared_accuracy_across_hits: bool,
    /// A later hit cannot roll accuracy or damage after its predecessor misses.
    pub accuracy_requires_previous_hit: bool,
    /// If all primary accuracy rolls fail, retry once against another defence.
    /// Accurate zero damage (including protection) never triggers the retry.
    pub accuracy_miss_fallback: Option<AccuracyMissFallback>,
    /// (min, max) damage multipliers per number of successful accuracy rolls.
    pub damage_ranges: Vec<(f64, f64)>,
    pub min_damage_multiplier: f64,
    pub max_damage_multiplier: f64,
    pub min_damage_bonus: i64,
    pub max_damage_bonus: i64,
    pub max_damage_cap: Option<i64>,
    pub full_accuracy_max_reduction: i64,
    pub ignore_protection: bool,
    pub hit_delays: Vec<i64>,
    /// Accuracy multipliers per hitsplat, on top of `accuracy_multiplier`.
    pub hit_accuracy: Vec<f64>,
    /// Ticks added to this swing's attack delay.
    pub attack_speed_delta: i32,
    /// Additional cycle delta if any primary hit passes accuracy, including accurate zeros.
    pub attack_speed_delta_on_hit: i32,
    /// Nonlethal fraction (numerator, denominator) of current health, floored once
    /// after other launch payments. Requires numerator < denominator and denominator > 0.
    pub current_health_cost: Option<(u32, u32)>,
    /// Other targets the attack also rolls one hit against (an area sweep).
    pub extra_targets: Vec<crate::EntityRef>,
    /// Copied to the attack's `Traits::effect`.
    pub effect: Option<i32>,
}

impl Default for RollPlan {
    fn default() -> Self {
        Self {
            base_cast_xp: None,
            hit_count: 1,
            accuracy_multiplier: 1.0,
            damage_multiplier: 1.0,
            accuracy_stages: Vec::new(),
            damage_stages: Vec::new(),
            defence_roll_multiplier: 1.0,
            roll_attack_type: None,
            defence_roll_attack_type: None,
            damage_type: None,
            melee_attack_index: None,
            melee_defence_index: None,
            attack_level_multiplier: 1.0,
            strength_level_multiplier: 1.0,
            max_hit_source: None,
            physical_damage_stat: None,
            consume_burn: false,
            max_hit_override: None,
            max_hit_split: 1,
            fixed_accuracy_at_or_below_max: None,
            guaranteed_hit: false,
            guaranteed_first_roll: false,
            guaranteed_roll_hit: 0,
            accuracy_rolls: 1,
            shared_accuracy_across_hits: false,
            accuracy_requires_previous_hit: false,
            accuracy_miss_fallback: None,
            damage_ranges: Vec::new(),
            min_damage_multiplier: 0.0,
            max_damage_multiplier: 1.0,
            min_damage_bonus: 0,
            max_damage_bonus: 0,
            max_damage_cap: None,
            full_accuracy_max_reduction: 0,
            ignore_protection: false,
            hit_delays: Vec::new(),
            hit_accuracy: Vec::new(),
            attack_speed_delta: 0,
            attack_speed_delta_on_hit: 0,
            current_health_cost: None,
            extra_targets: Vec::new(),
            effect: None,
        }
    }
}

/// A pre-accuracy proc decided by content, drawn from the stream in order.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Proc {
    pub guaranteed: bool,
    pub ignore_protection: bool,
    /// Added to both damage bounds against NPCs.
    pub npc_bonus: i64,
    /// Roll the maximum instead of a random damage.
    pub max_damage: bool,
    /// Clip both RNG bounds on activation, before the damage-range hook.
    pub max_hit_cap: Option<i64>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct RollProfile {
    pub effective_attack: i64,
    pub attack_bonus: i64,
    pub effective_defence: i64,
    pub defence_bonus: i64,
    pub max_hit: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HitEvaluation {
    /// A per-hit damage category selected by an accuracy fallback, even on a miss.
    pub damage_type: Option<AttackType>,
    pub attack_roll: i64,
    pub defence_roll: i64,
    pub hit_chance: i64,
    pub max_hit: i64,
    pub landed: bool,
    pub successful_rolls: u32,
    pub pre_protection: i64,
    pub damage: i64,
    /// The strength of the burn stack it inflicts when applied, 0 for none; the rules decide
    /// which targets resist which strengths.
    pub burn: u8,
}

/// What a roll hook sees: the attack as rolled (roll type applied) and both sides.
pub struct RollCtx<'a> {
    pub traits: &'a Traits,
    pub attack_clock: i64,
    pub attacker: &'a Fighter,
    pub target: &'a Fighter,
    /// Identity of this roll's actual opponent, including area-attack secondary targets.
    pub target_ref: crate::EntityRef,
    pub plan: &'a RollPlan,
}

struct Stance {
    accuracy: i64,
    strength: i64,
    defence: i64,
}

fn stance(style: Option<Style>, kind: AttackType) -> Stance {
    let s = |accuracy, strength, defence| Stance {
        accuracy,
        strength,
        defence,
    };
    match style {
        Some(Style::Accurate) => s(3, if kind == AttackType::Ranged { 3 } else { 0 }, 0),
        Some(Style::Aggressive) => s(0, 3, 0),
        Some(Style::Controlled) => s(1, 1, 1),
        Some(Style::Defensive) => s(0, 0, 3),
        Some(Style::Longrange) => {
            let offensive = i64::from(kind == AttackType::Magic);
            s(offensive, offensive, 3)
        }
        _ => s(0, 0, 0),
    }
}

fn clamp_bonus(v: i32) -> i64 {
    i64::from(v).max(-64)
}

fn effective(level: i64, prayer: f64, stance: i64, bonus: i64) -> i64 {
    floor(level.max(0) as f64 * prayer.max(0.0)) + stance + bonus
}

impl PlayerCombat {
    fn bonus(&self, i: usize) -> i64 {
        let scale = i64::from(bonus::SUBUNITS_PER_POINT);
        (i64::from(self.bonuses[i]) * scale + i64::from(self.bonus_milli[i]))
            .div_euclid(scale)
            .max(-64)
    }

    fn prayer(&self, pick: fn(&PrayerBonus) -> f64) -> f64 {
        self.prayers
            .iter()
            .map(pick)
            .fold(1.0, |m, v| if v > m { v } else { m })
    }

    fn melee_index(&self) -> usize {
        if let Some(i @ 0..=2) = self.melee_bonus_index {
            return usize::from(i);
        }
        (0..3).fold(0, |best, i| {
            if self.bonus(i) > self.bonus(best) {
                i
            } else {
                best
            }
        })
    }

    /// Equipment magic damage % and prayer % on the base.
    fn magic_damage(&self, base: i64, additive: f64) -> i64 {
        let scale = i64::from(bonus::SUBUNITS_PER_POINT);
        let equipment = (i64::from(self.bonuses[MAGIC_DAMAGE]) * scale
            + i64::from(self.bonus_milli[MAGIC_DAMAGE]))
        .max(0);
        // Normalize declared percentages to the same fixed precision. Integer
        // arithmetic avoids losing a hit to values such as 200 * 1.005.
        let subunits = |value: f64| {
            let value = value * scale as f64;
            if value >= i64::MAX as f64 {
                i64::MAX
            } else if value <= i64::MIN as f64 {
                i64::MIN
            } else {
                js_round(value)
            }
        };
        let prayer = subunits(((self.prayer(|p| p.magic_damage) - 1.0) * 100.0).max(0.0));
        let extra = subunits(additive);
        let percent = (100 * i128::from(scale)
            + i128::from(equipment)
            + i128::from(prayer)
            + i128::from(extra))
        .max(0);
        (i128::from(base.max(0)).saturating_mul(percent) / (100 * i128::from(scale)))
            .min(i128::from(i64::MAX)) as i64
    }
}

struct AttackProfile {
    effective: i64,
    bonus: i64,
    max_hit: i64,
    melee_index: usize,
}

fn attack_profile<H: CombatHooks>(
    ctx: &RollCtx,
    kind: AttackType,
    rules: &Rules,
    hooks: &mut H,
) -> AttackProfile {
    let plan = ctx.plan;
    let (pb, nb) = (
        rules.constants.player_level_bonus,
        rules.constants.npc_level_bonus,
    );
    match &ctx.attacker.stats {
        Stats::Npc(n) => {
            let (level, bonus, melee_index) = match kind {
                AttackType::Ranged => (n.ranged_level, n.ranged_bonus, 1),
                AttackType::Magic => (n.magic_level, n.magic_bonus, 1),
                AttackType::Melee => (
                    n.attack_level,
                    n.attack_bonus,
                    usize::from(n.attack_style.unwrap_or(1).min(2)),
                ),
            };
            AttackProfile {
                effective: i64::from(level.max(0)) + nb,
                bonus: clamp_bonus(bonus),
                max_hit: i64::from(ctx.traits.npc_max_hit.unwrap_or(n.max_hit).max(0)),
                melee_index,
            }
        }
        Stats::Player(p) => {
            let st = stance(ctx.traits.style, kind);
            let melee_index = plan
                .melee_attack_index
                .map_or_else(|| p.melee_index(), usize::from);
            let damage_stat = plan
                .physical_damage_stat
                .unwrap_or(if kind == AttackType::Ranged {
                    PhysicalDamageStat::Ranged
                } else {
                    PhysicalDamageStat::Strength
                });
            let (damage_level, damage_bonus) = match damage_stat {
                PhysicalDamageStat::Strength => (p.strength, p.bonus(MELEE_STRENGTH)),
                PhysicalDamageStat::Ranged => (p.ranged, p.bonus(RANGED_STRENGTH)),
            };
            match kind {
                AttackType::Ranged => AttackProfile {
                    effective: effective(p.ranged.into(), p.prayer(|b| b.ranged), st.accuracy, pb),
                    bonus: p.bonus(RANGED_ATTACK),
                    max_hit: ranged_max_hit(
                        effective(
                            damage_level.into(),
                            p.prayer(|b| b.ranged_strength),
                            st.strength,
                            pb,
                        ),
                        damage_bonus,
                    ),
                    melee_index,
                },
                AttackType::Magic => {
                    let eff = |stance| effective(p.magic.into(), p.prayer(|b| b.magic), stance, pb);
                    // A spell rolls without a stance; a powered staff's style adds its own
                    // (Accurate 3, Longrange 1).
                    let powered = ctx.traits.spell.is_none_or(|s| s <= 0);
                    AttackProfile {
                        effective: eff(if powered { st.accuracy } else { 0 }),
                        bonus: p.bonus(MAGIC_ATTACK),
                        max_hit: magic_max_hit(ctx, p, eff(0), rules, hooks),
                        melee_index,
                    }
                }
                AttackType::Melee => {
                    let attack = floor(f64::from(p.attack) * plan.attack_level_multiplier);
                    let strength = floor(f64::from(damage_level) * plan.strength_level_multiplier);
                    AttackProfile {
                        effective: effective(attack, p.prayer(|b| b.attack), st.accuracy, pb),
                        bonus: p.bonus(melee_index),
                        max_hit: melee_max_hit(
                            effective(strength, p.prayer(|b| b.strength), st.strength, pb),
                            damage_bonus,
                        ),
                        melee_index,
                    }
                }
            }
        }
    }
}

fn magic_max_hit<H: CombatHooks>(
    ctx: &RollCtx,
    p: &PlayerCombat,
    effective_magic: i64,
    rules: &Rules,
    hooks: &mut H,
) -> i64 {
    let spell = ctx
        .traits
        .spell
        .filter(|&s| s > 0)
        .and_then(|s| rules.spells.get(&s));
    let base = match spell {
        Some(def) => hooks.spell_base_max_hit(ctx, def),
        None => hooks
            .powered_max_hit(ctx)
            .unwrap_or((effective_magic / 3).max(0)),
    };
    let geared = p.magic_damage(base, hooks.magic_damage_bonus_percent(ctx, base));
    let geared = hooks.magic_max_hit(ctx, base, geared);
    floor(geared as f64 * ctx.traits.spell_damage_multiplier.unwrap_or(1.0))
}

fn magic_defence(base: i64, drain: i32) -> i64 {
    let drain = i64::from(drain.max(0));
    if drain > 0 {
        (base - drain).max(0)
    } else {
        base
    }
}

fn defence_profile<H: CombatHooks>(
    ctx: &RollCtx,
    kind: AttackType,
    weapon_class: Option<RangedClass>,
    target: &Fighter,
    melee_index: usize,
    c: &CombatConstants,
    hooks: &mut H,
) -> (i64, i64) {
    match &target.stats {
        Stats::Npc(n) => {
            let defence = hooks.defence_level(ctx, n.defence_level).max(0);
            let eff = if kind == AttackType::Magic {
                floor(f64::from(n.magic_level.max(0)) * 0.7 + f64::from(defence) * 0.3)
                    + c.npc_level_bonus
            } else {
                i64::from(defence) + c.npc_level_bonus
            };
            let ranged = match weapon_class {
                Some(RangedClass::Light) => n.defence_ranged_light,
                Some(RangedClass::Heavy) => n.defence_ranged_heavy,
                _ => n.defence_ranged_standard,
            };
            let bonus = match kind {
                AttackType::Magic => {
                    return (
                        eff,
                        magic_defence(clamp_bonus(n.defence_magic), target.magic_defence_drain),
                    );
                }
                AttackType::Ranged => ranged.unwrap_or(n.defence_ranged),
                AttackType::Melee => match melee_index {
                    0 => n.defence_stab,
                    2 => n.defence_crush,
                    _ => n.defence_slash,
                },
            };
            (eff, clamp_bonus(bonus))
        }
        Stats::Player(p) => {
            let defence = hooks.defence_level(ctx, p.defence);
            let st = stance(
                p.defence_style,
                p.defence_attack_type.unwrap_or(AttackType::Melee),
            );
            if kind == AttackType::Magic {
                let def = floor(f64::from(defence.max(0)) * p.prayer(|b| b.defence));
                let magic = floor(f64::from(p.magic.max(0)) * p.prayer(|b| b.magic));
                let eff = floor(magic as f64 * 0.7 + (def + st.defence) as f64 * 0.3)
                    + c.player_level_bonus;
                return (
                    eff,
                    magic_defence(p.bonus(MAGIC_DEFENCE), target.magic_defence_drain),
                );
            }
            let index = if kind == AttackType::Ranged {
                RANGED_DEFENCE
            } else {
                STAB_DEFENCE + melee_index.min(2)
            };
            (
                effective(
                    defence.into(),
                    p.prayer(|b| b.defence),
                    st.defence,
                    c.player_level_bonus,
                ),
                p.bonus(index),
            )
        }
    }
}

fn with_kind<'a>(ctx: &RollCtx<'a>, traits: &'a Traits) -> RollCtx<'a> {
    RollCtx { traits, ..*ctx }
}

/// The roll profile for the attack type in `ctx.traits`.
pub fn roll_profile<H: CombatHooks>(ctx: &RollCtx, rules: &Rules, hooks: &mut H) -> RollProfile {
    let plan = ctx.plan;
    let attack_traits = plan.defence_roll_attack_type.map(|kind| Traits {
        kind,
        ..ctx.traits.clone()
    });
    let actx = attack_traits
        .as_ref()
        .map_or_else(|| with_kind(ctx, ctx.traits), |t| with_kind(ctx, t));
    let a = attack_profile(&actx, actx.traits.kind, rules, hooks);
    let class = ctx
        .traits
        .weapon
        .and_then(|w| rules.weapons.get(&w))
        .and_then(|w| w.ranged_class);
    let melee_index = plan.melee_defence_index.map_or(a.melee_index, usize::from);
    let (effective_defence, defence_bonus) = defence_profile(
        ctx,
        ctx.traits.kind,
        class,
        ctx.target,
        melee_index,
        &rules.constants,
        hooks,
    );
    RollProfile {
        effective_attack: a.effective,
        attack_bonus: a.bonus,
        effective_defence,
        defence_bonus,
        max_hit: a.max_hit,
    }
}

fn protect(
    damage: i64,
    kind: AttackType,
    attacker: &Fighter,
    target: &Fighter,
    ignore: bool,
    c: &CombatConstants,
) -> i64 {
    if damage <= 0 {
        return 0;
    }
    if ignore || target.overhead != Some(kind) {
        return damage;
    }
    let through = if matches!(attacker.stats, Stats::Npc(_)) {
        c.protection_from_npc
    } else {
        c.protection_from_player
    };
    floor(damage as f64 * through)
}

fn split(total: i64, count: u32, index: u32) -> i64 {
    if count <= 1 {
        return total;
    }
    let (c, i) = (i64::from(count), i64::from(index.min(count - 1)));
    ((total * (i + 1)).div_euclid(c) - (total * i).div_euclid(c)).max(0)
}

/// One hitsplat of `plan`.
fn evaluate_roll<H: CombatHooks>(
    ctx: &RollCtx,
    hit_index: u32,
    forced_hit: Option<&HitEvaluation>,
    blocked_by_previous_hit: bool,
    rules: &Rules,
    rng: &mut Mulberry32,
    hooks: &mut H,
) -> HitEvaluation {
    let plan = ctx.plan;
    let roll_traits = plan.roll_attack_type.map(|kind| Traits {
        kind,
        ..ctx.traits.clone()
    });
    let rctx = roll_traits
        .as_ref()
        .map_or_else(|| with_kind(ctx, ctx.traits), |t| with_kind(ctx, t));
    let kind = rctx.traits.kind;
    let mut damage_type = plan.damage_type.unwrap_or(kind);
    let rolls = roll_profile(&rctx, rules, hooks);

    let ordinary = hooks.attack_roll(
        &rctx,
        attack_roll(rolls.effective_attack, rolls.attack_bonus),
    );
    let per_hit = plan
        .hit_accuracy
        .get(hit_index as usize)
        .copied()
        .unwrap_or(1.0);
    let base_roll = if plan.accuracy_stages.is_empty() {
        floor(ordinary as f64 * plan.accuracy_multiplier * per_hit)
    } else {
        plan.accuracy_stages
            .iter()
            .fold(ordinary, |r, m| floor(r as f64 * m))
    };
    let player = matches!(ctx.attacker.stats, Stats::Player(_));
    let spell_accuracy = if ctx.traits.kind == AttackType::Magic && player {
        ctx.traits.spell_accuracy_multiplier.unwrap_or(1.0)
    } else {
        1.0
    };
    let attack = floor(base_roll as f64 * spell_accuracy);
    let mut defence = floor(
        defence_roll(rolls.effective_defence, rolls.defence_bonus) as f64
            * plan.defence_roll_multiplier,
    );

    let sourced = match plan.max_hit_source {
        Some(MaxHitSource::PhysicalMelee) => {
            let t = Traits {
                kind: AttackType::Melee,
                ..ctx.traits.clone()
            };
            attack_profile(&with_kind(ctx, &t), AttackType::Melee, rules, hooks).max_hit
        }
        Some(MaxHitSource::PhysicalRanged) => {
            let t = Traits {
                kind: AttackType::Ranged,
                ..ctx.traits.clone()
            };
            attack_profile(&with_kind(ctx, &t), AttackType::Ranged, rules, hooks).max_hit
        }
        Some(MaxHitSource::Magic) => {
            let t = Traits {
                kind: AttackType::Magic,
                ..ctx.traits.clone()
            };
            attack_profile(&with_kind(ctx, &t), AttackType::Magic, rules, hooks).max_hit
        }
        Some(MaxHitSource::VisibleMagic(base)) => match &ctx.attacker.stats {
            Stats::Player(p) if base > 0 => p.magic_damage(
                base.min((base * i64::from(p.magic)).div_euclid(99) + 1),
                0.0,
            ),
            _ => 0,
        },
        None => rolls.max_hit,
    };
    let base_max = match plan.max_hit_override {
        Some(m) => m,
        None => hooks.max_hit(&rctx, sourced),
    };
    let scaled = if plan.damage_stages.is_empty() {
        floor(base_max as f64 * plan.damage_multiplier)
    } else {
        plan.damage_stages.iter().fold(base_max, |m, &(mult, up)| {
            let v = m as f64 * mult;
            if up { ceil(v) } else { floor(v) }
        })
    }
    .max(0);
    let hit_max = split(scaled, plan.max_hit_split, hit_index);
    let fixed = plan
        .fixed_accuracy_at_or_below_max
        .filter(|_| i64::from(ctx.target.hp) <= hit_max);
    let resolved_attack = fixed.map_or(attack, |m| floor(attack as f64 * m));
    let proc = if blocked_by_previous_hit {
        Proc::default()
    } else {
        hooks.accuracy_proc(&rctx, rng)
    };
    let guaranteed = !blocked_by_previous_hit && (plan.guaranteed_hit || proc.guaranteed);
    let mut chance = if blocked_by_previous_hit {
        0
    } else if guaranteed {
        HIT_CHANCE_SCALE
    } else if fixed.is_some() {
        let (a, d) = (resolved_attack.max(0), defence.max(0));
        if a >= d {
            HIT_CHANCE_SCALE
        } else {
            js_round((a + 1) as f64 / (d + 1) as f64 * HIT_CHANCE_SCALE as f64)
        }
    } else {
        hit_chance(attack, defence)
    };
    let roll_count = plan.accuracy_rolls.max(1);
    let forced_hits = if guaranteed {
        roll_count
    } else {
        u32::from(plan.guaranteed_first_roll && hit_index == plan.guaranteed_roll_hit)
    };
    let mut successes = match forced_hit.map(|h| h.successful_rolls) {
        _ if blocked_by_previous_hit => 0,
        _ if guaranteed => roll_count,
        Some(n) => n.min(roll_count),
        None => {
            forced_hits
                + (forced_hits..roll_count)
                    .filter(|_| roll_accuracy(chance, rng))
                    .count() as u32
        }
    };
    let fallback = plan.accuracy_miss_fallback.filter(|_| {
        !blocked_by_previous_hit && forced_hit.map_or(successes == 0, |h| h.damage_type.is_some())
    });
    if let Some(fallback) = fallback {
        let class = ctx
            .traits
            .weapon
            .and_then(|id| rules.weapons.get(&id))
            .and_then(|w| w.ranged_class);
        let melee_index = plan.melee_defence_index.map_or(1, usize::from);
        let (level, bonus) = defence_profile(
            &rctx,
            fallback.defence_type,
            class,
            ctx.target,
            melee_index,
            &rules.constants,
            hooks,
        );
        defence = floor(defence_roll(level, bonus) as f64 * plan.defence_roll_multiplier);
        chance = hit_chance(resolved_attack, defence);
        if forced_hit.is_none() {
            successes = (0..roll_count)
                .filter(|_| roll_accuracy(chance, rng))
                .count() as u32;
        }
        damage_type = fallback.damage_type;
    }
    let range = (successes > 0)
        .then(|| plan.damage_ranges.get(successes as usize - 1))
        .flatten();
    let (min_mult, max_mult) = range
        .copied()
        .unwrap_or((plan.min_damage_multiplier, plan.max_damage_multiplier));
    let mut min = floor(hit_max as f64 * min_mult) + plan.min_damage_bonus;
    let mut max = floor(hit_max as f64 * max_mult) + plan.max_damage_bonus;
    if let Some(cap) = plan.max_damage_cap {
        max = max.min(cap);
        min = min.min(max);
    }
    if successes == roll_count {
        max = (max - plan.full_accuracy_max_reduction).max(0);
        min = min.min(max);
    }
    if matches!(ctx.target.stats, Stats::Npc(_)) {
        min += proc.npc_bonus;
        max += proc.npc_bonus;
    }
    if let Some(cap) = proc.max_hit_cap {
        max = max.min(cap.max(0));
        min = min.min(max);
    }
    let (min, max) = hooks.damage_range(&rctx, sourced, min, max);
    let mut max_hit = max.max(0);
    let landed = successes > 0;
    let mut rolled = if proc.max_damage {
        max
    } else if landed {
        min + floor(rng.random() * (max - min + 1) as f64)
    } else {
        0
    };
    if !blocked_by_previous_hit {
        let fallback_traits = fallback.map(|f| Traits {
            kind: f.damage_type,
            ..rctx.traits.clone()
        });
        let damage_ctx = fallback_traits
            .as_ref()
            .map_or_else(|| with_kind(&rctx, rctx.traits), |t| with_kind(&rctx, t));
        hooks.transform_roll(&damage_ctx, landed, &mut rolled, &mut max_hit, rng);
    }
    let damage = protect(
        rolled,
        damage_type,
        ctx.attacker,
        ctx.target,
        plan.ignore_protection
            || proc.ignore_protection
            || fallback.is_some_and(|f| f.ignore_protection),
        &rules.constants,
    );
    HitEvaluation {
        damage_type: fallback.map(|f| f.damage_type),
        attack_roll: resolved_attack,
        defence_roll: defence,
        hit_chance: chance,
        max_hit,
        landed,
        successful_rolls: successes,
        pre_protection: rolled,
        damage,
        burn: 0,
    }
}

/// Flat armour, once per successful physical hitsplat of a player on an NPC.
fn flat_armour(hit: HitEvaluation, damage_type: AttackType, ctx: &RollCtx) -> HitEvaluation {
    let damage_type = hit.damage_type.unwrap_or(damage_type);
    let armour = match (&ctx.attacker.stats, &ctx.target.stats) {
        (Stats::Player(_), Stats::Npc(n)) if damage_type != AttackType::Magic => {
            i64::from(n.flat_armour)
        }
        _ => 0,
    };
    if hit.successful_rolls == 0 || armour == 0 {
        return hit;
    }
    let cut = |v: i64| if hit.landed { (v - armour).max(0) } else { 0 };
    HitEvaluation {
        max_hit: (hit.max_hit - armour).max(0),
        pre_protection: cut(hit.pre_protection),
        damage: cut(hit.damage),
        ..hit
    }
}

/// An ordinary attack.
pub fn evaluate<H: CombatHooks>(
    ctx: &RollCtx,
    rules: &Rules,
    rng: &mut Mulberry32,
    hooks: &mut H,
) -> HitEvaluation {
    let hit = evaluate_roll(ctx, 0, None, false, rules, rng, hooks);
    flat_armour(hit, ctx.traits.kind, ctx)
}

/// Every hitsplat of a roll plan.
pub fn evaluate_plan<H: CombatHooks>(
    ctx: &RollCtx,
    rules: &Rules,
    rng: &mut Mulberry32,
    hooks: &mut H,
) -> Vec<HitEvaluation> {
    let mut out: Vec<HitEvaluation> = Vec::new();
    for i in 0..ctx.plan.hit_count.max(1) {
        let forced = (ctx.plan.shared_accuracy_across_hits && i > 0).then(|| &out[0]);
        let blocked =
            ctx.plan.accuracy_requires_previous_hit && out.last().is_some_and(|h| !h.landed);
        out.push(evaluate_roll(ctx, i, forced, blocked, rules, rng, hooks));
    }
    let damage_type = ctx.plan.damage_type.unwrap_or(ctx.traits.kind);
    out.into_iter()
        .map(|h| flat_armour(h, damage_type, ctx))
        .collect()
}
