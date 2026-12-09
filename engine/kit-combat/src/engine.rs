//! The combat tick: interactions and prepared attacks, rolls, ammo, spells, deferred hits
//! and retaliation.

use alloc::collections::BTreeMap;
use alloc::vec::Vec;
use kit_core::Mulberry32;

use crate::eval::{HitEvaluation, RollCtx, RollPlan, Stats, evaluate, evaluate_plan};
use crate::formula::{CombatSkill, combat_xp};
use crate::poison::StatusEffects;
use crate::{AttackType, EntityRef, Proc, RangedClass, Style, Traits};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HitsplatIds {
    pub block: i32,
    pub damage: i32,
    pub damage_max: i32,
    pub poison: i32,
    pub poison_max: i32,
    pub venom: i32,
    pub burn: i32,
}

impl HitsplatIds {
    /// The hitsplat a status hit shows.
    pub fn status(&self, kind: crate::poison::StatusKind) -> i32 {
        use crate::poison::StatusKind::*;
        match kind {
            Poison => self.poison,
            Venom => self.venom,
            Burn => self.burn,
            Damage => self.damage,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct SpellDef {
    pub base_max_hit: i64,
    /// XP awarded on a successful cast.
    pub base_xp: f64,
}

/// How a ranged weapon draws ammunition.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AmmoRule {
    /// Fires its own stack (darts, knives): running out also ends combat.
    pub thrown: bool,
    pub compatible: Vec<i32>,
    pub per_shot: u32,
    pub per_special_shot: u32,
    /// Ammo that always breaks without a recovery roll (chinchompas, bolt racks).
    pub break_without_roll: Vec<i32>,
    /// Each shot also spends one of the fighter's `charges`, kept at this chance (the
    /// blowpipe's scales).
    pub charge_keep: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct WeaponDef {
    pub ranged_class: Option<RangedClass>,
    pub ammo: Option<AmmoRule>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Rules {
    pub weapons: BTreeMap<i32, WeaponDef>,
    pub spells: BTreeMap<i32, SpellDef>,
    pub hitsplats: HitsplatIds,
    pub constants: CombatConstants,
}

/// The formula constants and timers a game tunes.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct CombatConstants {
    /// Added to a player's effective level (`+ 8`).
    pub player_level_bonus: i64,
    /// Added to an NPC's effective level (`+ 9`).
    pub npc_level_bonus: i64,
    /// The share of a hit a matching protection prayer lets through, from an NPC and from
    /// a player.
    pub protection_from_npc: f64,
    pub protection_from_player: f64,
    pub xp: crate::formula::XpRates,
    pub aggression: crate::aggression::AggressionRules,
    pub poison: crate::poison::PoisonRules,
    pub burn: crate::poison::BurnRules,
    /// An NPC never aggros a player this far from its spawn, and gives up a target this far
    /// from its spawn (or `npc_chase_range` from itself).
    pub npc_retreat_range: i32,
    pub npc_chase_range: i32,
    /// A spell's reach, and the attack speed of a cast spell.
    pub spell_range: i32,
    pub autocast_speed: i32,
}

/// One recovery roll per shot: below `save` the ammo is kept, below `drop` it lands
/// under the target, otherwise it breaks.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct AmmoRecovery {
    pub save: f64,
    pub drop: f64,
}

/// A game-authored alternative for a due NPC attack. Only alternatives whose
/// native reach check succeeds participate in the weighted draw.
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct AttackChoice {
    pub traits: Traits,
    pub weight: u32,
    /// Only the greatest priority among currently eligible alternatives is drawn.
    #[cfg_attr(feature = "serde", serde(default))]
    pub priority: i32,
    /// Skip this alternative when the target protects against its damage category.
    #[cfg_attr(feature = "serde", serde(default))]
    pub avoid_protected: bool,
    /// Inclusive attacker health threshold. No game-selected default.
    #[cfg_attr(feature = "serde", serde(default))]
    pub maximum_health_percent: Option<u8>,
    /// Limit successful preparations over this fighter's life. Misses and
    /// protection still spend a prepared use; rejected preparation spends none.
    #[cfg_attr(feature = "serde", serde(default))]
    pub max_uses: Option<u32>,
}

impl AttackChoice {
    fn eligible(&self, attacker: &Fighter, target: &Fighter, uses: u32) -> bool {
        self.weight > 0
            && self.traits.range > 0
            && self.traits.speed > 0
            && !(self.avoid_protected && target.overhead == Some(self.traits.kind))
            && self.max_uses.is_none_or(|limit| uses < limit)
            && self.maximum_health_percent.is_none_or(|percent| {
                percent <= 100
                    && attacker.hp_max > 0
                    && i64::from(attacker.hp) * 100
                        <= i64::from(attacker.hp_max) * i64::from(percent)
            })
    }
}

#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Fighter {
    pub stats: Stats,
    pub x: i32,
    pub y: i32,
    pub level: i32,
    pub size: i32,
    pub hp: i32,
    pub hp_max: i32,
    /// Players act in PID order.
    pub pid: u32,
    /// The attack cycle content resolved for this tick; `None` leaves the fighter unavailable.
    pub traits: Option<Traits>,
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Vec::is_empty")
    )]
    pub attack_choices: Vec<AttackChoice>,
    /// Counts correspond to the stable authored choice order; unlimited choices
    /// need no counter. Hosts reset these when replacing the choice declaration.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Vec::is_empty")
    )]
    pub attack_choice_uses: Vec<u32>,
    pub target: Option<EntityRef>,
    pub attack_delay: i64,
    pub last_attack_clock: i64,
    pub last_combat_clock: i64,
    pub stun_until: i64,
    pub freeze_until: i64,
    pub overhead: Option<AttackType>,
    pub auto_retaliate: bool,
    /// The host has a walk queued (players keep it over retaliation).
    pub moving: bool,
    /// Autocast spell and whether it is the defensive variant.
    pub autocast: Option<(i32, bool)>,
    /// Optional cycle length for autocasts only; manual casts use the rules constant.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub autocast_speed: Option<i32>,
    /// A manually cast spell: the next attack casts it, then the interaction ends.
    pub manual_spell: Option<i32>,
    /// (item, quantity) of the stack ranged attacks draw from.
    pub ammo: Option<(i32, i32)>,
    /// Charges a weapon with `AmmoRule::charge_keep` spends per shot.
    pub charges: Option<i32>,
    pub ammo_recovery: AmmoRecovery,
    /// Instant specials clicked this cycle (granite maul): each fires beside a due normal
    /// attack, bypassing and keeping the attack delay. Zeroed once fired.
    pub instant_specials: u32,
    /// The armed special is instant: it fires without waiting for the attack delay.
    pub instant_armed: bool,
    pub magic_defence_drain: i32,
    /// NPC home tile for the retreat interaction range.
    pub spawn: Option<(i32, i32)>,
    pub status: StatusEffects,
}

impl Fighter {
    pub fn new(stats: Stats, x: i32, y: i32, level: i32, hp: i32) -> Self {
        let spawn = matches!(stats, Stats::Npc(_)).then_some((x, y));
        Self {
            stats,
            x,
            y,
            level,
            size: 1,
            hp,
            hp_max: hp,
            pid: 0,
            traits: None,
            attack_choices: Vec::new(),
            attack_choice_uses: Vec::new(),
            target: None,
            attack_delay: -1,
            last_attack_clock: -1,
            last_combat_clock: -1,
            stun_until: 0,
            freeze_until: 0,
            overhead: None,
            auto_retaliate: true,
            moving: false,
            autocast: None,
            autocast_speed: None,
            manual_spell: None,
            ammo: None,
            charges: None,
            ammo_recovery: AmmoRecovery::default(),
            instant_specials: 0,
            instant_armed: false,
            magic_defence_drain: 0,
            spawn,
            status: StatusEffects::default(),
        }
    }

    pub fn is_player(&self) -> bool {
        matches!(self.stats, Stats::Player(_))
    }

    fn alive(&self) -> bool {
        self.hp > 0
    }

    fn bounds(&self) -> (i32, i32, i32, i32) {
        let s = self.size.max(1);
        (self.x, self.y, self.x + s - 1, self.y + s - 1)
    }
}

/// A prepared attack cycle.
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Attack {
    /// Host-owned, handle-free launch facts, carried unchanged through queued hits.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Vec::is_empty")
    )]
    pub launch_data: Vec<u8>,
    /// Host-defined origin identity, retained by delayed and follow-up hits.
    #[cfg_attr(feature = "serde", serde(default))]
    pub origin: Option<u64>,
    /// Host lifetimes of attacker and target at launch.
    #[cfg_attr(feature = "serde", serde(default))]
    pub lifetimes: Option<[u64; 2]>,
    pub attacker: EntityRef,
    pub target: EntityRef,
    pub clock: i64,
    pub traits: Traits,
}

#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct PendingHit {
    pub id: u32,
    pub attack: Attack,
    pub damage: i64,
    pub max_hit: i64,
    pub landed: bool,
    pub attack_type: AttackType,
    pub reveal: i64,
    /// The hit is dropped when the target is farther than this from the attacker by then.
    pub escape_distance: Option<i32>,
    #[cfg_attr(feature = "serde", serde(default, skip_serializing_if = "is_zero"))]
    pub burn: u8,
}

#[cfg(feature = "serde")]
fn is_zero(v: &u8) -> bool {
    *v == 0
}

/// Deferred hits ordered by (reveal clock, enqueue id).
#[derive(Clone, Debug, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct HitQueue {
    hits: Vec<PendingHit>,
    next_id: u32,
}

impl HitQueue {
    pub fn enqueue(
        &mut self,
        attack: Attack,
        eval: &HitEvaluation,
        attack_type: AttackType,
        reveal: i64,
    ) -> u32 {
        self.next_id += 1;
        let hit = PendingHit {
            id: self.next_id,
            attack,
            damage: eval.damage.max(0),
            max_hit: eval.max_hit.max(0),
            landed: eval.landed,
            attack_type: eval.damage_type.unwrap_or(attack_type),
            reveal,
            escape_distance: None,
            burn: eval.burn,
        };
        self.insert(hit)
    }

    /// A follow-up hit an effect queues: always lands for `damage`, unless the target is
    /// farther than `escape` from the attacker when it is due.
    pub fn enqueue_follow_up(
        &mut self,
        attack: Attack,
        damage: i64,
        attack_type: AttackType,
        reveal: i64,
        escape: Option<i32>,
    ) -> u32 {
        self.next_id += 1;
        let damage = damage.max(0);
        self.insert(PendingHit {
            id: self.next_id,
            attack: Attack {
                traits: Traits {
                    kind: attack_type,
                    special: false,
                    effect: None,
                    follow_up: true,
                    ..attack.traits
                },
                ..attack
            },
            damage,
            max_hit: damage,
            landed: true,
            attack_type,
            reveal,
            escape_distance: escape,
            burn: 0,
        })
    }

    fn insert(&mut self, hit: PendingHit) -> u32 {
        let (at, id) = (
            self.hits
                .partition_point(|h| (h.reveal, h.id) < (hit.reveal, hit.id)),
            hit.id,
        );
        self.hits.insert(at, hit);
        id
    }

    pub fn len(&self) -> usize {
        self.hits.len()
    }

    /// The queued hits in reveal order.
    pub fn iter(&self) -> impl Iterator<Item = &PendingHit> {
        self.hits.iter()
    }

    pub fn is_empty(&self) -> bool {
        self.hits.is_empty()
    }

    fn take_due(&mut self, clock: i64) -> Vec<PendingHit> {
        let n = self.hits.partition_point(|h| h.reveal <= clock);
        self.hits.drain(..n).collect()
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct AppliedHit {
    pub pending: PendingHit,
    pub amount: i64,
    pub style: i32,
    pub hp: i32,
    pub hp_max: i32,
    pub clock: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hitsplat {
    /// Captured launch classification, for impact presentation after swaps or depletion.
    pub special: bool,
    /// Weapon captured when the attack launched, retained across depletion and swaps.
    pub weapon: Option<i32>,
    pub target: EntityRef,
    pub source: EntityRef,
    /// The damage type of the hit.
    pub kind: AttackType,
    pub damage: i64,
    pub style: i32,
    pub hp: i32,
    pub hp_max: i32,
    /// The spell that dealt it, and whether it landed (impact or splash graphic).
    pub spell: Option<(i32, bool)>,
    /// The accuracy roll succeeded.
    pub landed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct XpDrop {
    pub player: u32,
    pub skill: CombatSkill,
    pub xp: f64,
    pub context: XpContext,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum XpPhase {
    Cast,
    Damage,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct XpContext {
    pub target: EntityRef,
    pub target_type: Option<i64>,
    pub target_combat_level: Option<i64>,
    pub lifetimes: Option<[u64; 2]>,
    pub attack_type: AttackType,
    pub spell: Option<i32>,
    pub phase: XpPhase,
    pub tick: i64,
    pub launch_tick: i64,
}

fn xp_context<H: CombatHooks>(attack: &Attack, phase: XpPhase, tick: i64, hooks: &H) -> XpContext {
    XpContext {
        target: attack.target,
        target_type: hooks.actor_type(attack.target),
        target_combat_level: hooks.actor_combat_level(attack.target),
        lifetimes: attack.lifetimes,
        attack_type: attack.traits.kind,
        spell: attack.traits.spell,
        phase,
        tick,
        launch_tick: attack.clock,
    }
}

/// A death for the death crate: NPCs die the tick after their lethal hit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeathEvent {
    pub target: EntityRef,
    pub killer: Option<EntityRef>,
    pub at: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AmmoDrop {
    pub owner: u32,
    pub item: i32,
    pub quantity: i32,
    pub x: i32,
    pub y: i32,
    pub level: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rejection {
    /// The host's current launch policy refused this prepared attack.
    Policy,
    NoAmmo,
    IncompatibleAmmo,
    /// A weapon that spends charges per shot has none.
    NoCharges,
    /// Content refused the spell (runes, staff...), with its reason code.
    Spell(u32),
    NoSpecial,
    /// Malformed launch plan; rejected before rolls and payment.
    InvalidPlan,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Status {
    Ready,
    Moving,
    Unreachable,
    Ended,
    Unavailable,
    Waiting,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct TickOutput {
    pub prepared: Vec<Attack>,
    /// Accepted attacks enqueued after the source payment, including independent
    /// secondary opponents and misses. A multi-target cast still pays only once.
    pub launched: Vec<Attack>,
    pub statuses: BTreeMap<Status, u32>,
    pub processed: u32,
    pub queued: u32,
    pub rejected: u32,
    pub rejections: Vec<(EntityRef, Rejection)>,
    pub hitsplats: Vec<Hitsplat>,
    pub xp: Vec<XpDrop>,
    pub deaths: Vec<DeathEvent>,
    pub ammo_drops: Vec<AmmoDrop>,
    /// Every interaction evaluated this tick, in order, retaliations included. The host
    /// applies the path side effects: `Ready`, `Ended` and a stun or freeze clear the path.
    pub interactions: Vec<(EntityRef, Status)>,
}

/// An attack as hooks see it, before or after rolling.
pub struct AttackCtx<'a> {
    pub attack: &'a Attack,
    pub attacker: &'a Fighter,
    pub target: &'a Fighter,
    pub distance: i32,
}

pub use kit_core::Lethal;

/// Collision queries and routing, supplied by the host (kit-world).
pub trait Reach {
    /// Whether a wall stands between two adjacent tiles.
    fn edge_blocked(&self, who: EntityRef, from: (i32, i32), to: (i32, i32), level: i32) -> bool;
    /// `projectileRaycast(...).clear`.
    fn projectile_clear(
        &self,
        who: EntityRef,
        from: (i32, i32),
        to: (i32, i32),
        level: i32,
    ) -> bool;
    /// Queue a path toward the target; false when unreachable.
    fn route(
        &mut self,
        who: EntityRef,
        attacker: &Fighter,
        target: &Fighter,
        traits: &Traits,
    ) -> bool;
}

/// Where item and boss behaviour plugs in. Every hook defaults to the plain rules, and
/// any random draw a hook makes lands in the stream at the same point as in TypeScript.
#[allow(unused_variables)]
pub trait CombatHooks {
    /// Final permission after attempt listeners and fresh reach/trait resolution,
    /// before clocks, manual casts, queued specials, payment or rolls are consumed.
    /// Refusal does not invalidate hits that were already committed.
    fn can_prepare_attack(&mut self, combat: &mut CombatWorld, attack: &Attack) -> bool {
        true
    }
    /// Recheck each prepared launch before payment/rolls. Earlier committed
    /// attacks may have changed eligibility since the preparation pass.
    fn can_launch_attack(&mut self, combat: &mut CombatWorld, attack: &Attack) -> bool {
        true
    }
    /// Host-authored actor type at the earning boundary, before effect callbacks.
    fn actor_type(&self, who: EntityRef) -> Option<i64> {
        None
    }
    /// Host-defined actor level captured when this XP is earned. Unknown
    /// levels stay absent; the game decides whether/how they affect awards.
    fn actor_combat_level(&self, who: EntityRef) -> Option<i64> {
        None
    }
    /// An in-range interaction before the cooldown/payment check. Runs once per
    /// combatant per tick, including waiting ticks; not proof of a paid attack.
    fn attack_attempt(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        attack: &Attack,
        manual: bool,
    ) {
    }
    /// Capture the host context before attack scripts run.
    fn attack_origin(&self, attacker: EntityRef) -> Option<u64> {
        None
    }
    fn attack_lifetimes(&self, attacker: EntityRef, target: EntityRef) -> Option<[u64; 2]> {
        None
    }
    /// Reject stale delayed hits before damage, effects, retaliation or XP.
    fn allow_hit(&self, hit: &PendingHit) -> bool {
        true
    }
    /// Before the roll.
    fn on_attack(&mut self, ctx: &AttackCtx) {}
    /// Capture detached host facts before rolls/payment; no live handles belong here.
    fn capture_launch_data(&mut self, ctx: &AttackCtx) -> Vec<u8> {
        Vec::new()
    }
    /// Chance to preserve each ammunition unit, captured before rolls and payment.
    /// Zero/invalid probabilities draw nothing; one always preserves. This is
    /// independent of projectile recovery and any secondary charge store.
    fn ammo_preservation(&mut self, ctx: &AttackCtx) -> f64 {
        0.0
    }
    /// `None` rejects a special attack.
    fn special_attack(&mut self, ctx: &AttackCtx) -> Option<RollPlan> {
        None
    }
    /// An effect rolled as the attack fires (an ammo proc): it may change or make the plan.
    fn attack_effect(
        &mut self,
        ctx: &AttackCtx,
        plan: Option<RollPlan>,
        rng: &mut Mulberry32,
    ) -> Option<RollPlan> {
        plan
    }
    /// A custom plan for an ordinary attack.
    fn normal_attack(&mut self, ctx: &AttackCtx) -> Option<RollPlan> {
        None
    }
    /// Additional opponents selected from the current live combat state. They share
    /// this attack's payment and launch facts, but roll independently.
    fn additional_targets(&mut self, ctx: &AttackCtx, combat: &CombatWorld) -> Vec<EntityRef> {
        Vec::new()
    }
    /// Attack roll modifiers before the plan's accuracy (target factors, slayer, salve...).
    fn attack_roll(&mut self, ctx: &RollCtx, roll: i64) -> i64 {
        roll
    }
    /// Defender's current Defence level before prayer, stance and formula
    /// constants. The source fighter is never mutated by this per-roll policy.
    fn defence_level(&mut self, ctx: &RollCtx, level: i32) -> i32 {
        level
    }
    /// Max hit modifiers before the plan's damage multipliers.
    fn max_hit(&mut self, ctx: &RollCtx, max_hit: i64) -> i64 {
        max_hit
    }
    /// Inclusive damage RNG bounds after plan scaling/caps and accuracy procs.
    /// `base_max` is the sourced formula maximum before max-hit policy/plan scaling.
    fn damage_range(&mut self, ctx: &RollCtx, base_max: i64, min: i64, max: i64) -> (i64, i64) {
        (min, max)
    }
    /// Spell base max hit (elemental level scaling, charge, ...).
    fn spell_base_max_hit(&mut self, ctx: &RollCtx, spell: &SpellDef) -> i64 {
        spell.base_max_hit
    }
    /// Base max hit of a powered staff's built-in spell, for a magic attack with no spell.
    fn powered_max_hit(&mut self, ctx: &RollCtx) -> Option<i64> {
        None
    }
    /// Additional percentage points combined with magic equipment/prayer before flooring.
    fn magic_damage_bonus_percent(&mut self, ctx: &RollCtx, base: i64) -> f64 {
        0.0
    }
    /// Magic max hit after gear and prayer, before the spell multiplier.
    fn magic_max_hit(&mut self, ctx: &RollCtx, base: i64, geared: i64) -> i64 {
        geared
    }
    /// A pre-accuracy chance effect.
    fn accuracy_proc(&mut self, ctx: &RollCtx, rng: &mut Mulberry32) -> Proc {
        Proc::default()
    }
    /// Rolled damage transforms (Dharok, Ahrim, Mark of Darkness).
    fn transform_roll(
        &mut self,
        ctx: &RollCtx,
        landed: bool,
        damage: &mut i64,
        max_hit: &mut i64,
        rng: &mut Mulberry32,
    ) {
    }
    fn transform_hit(&mut self, ctx: &AttackCtx, hit: &mut HitEvaluation) {}
    /// Every hitsplat of one attack together (a special's damage cascade).
    fn transform_hits(
        &mut self,
        ctx: &AttackCtx,
        hits: &mut [HitEvaluation],
        rng: &mut Mulberry32,
    ) {
    }
    /// Final rolled-hit policy, including independently rolled sweep targets.
    fn finalize_hits(&mut self, ctx: &AttackCtx, hits: &mut [HitEvaluation]) {}

    /// A custom projectile travel time.
    fn travel_delay(&mut self, ctx: &AttackCtx) -> Option<i64> {
        None
    }
    /// Validate and pay for a combat spell at launch, spell 0 for a powered staff's own
    /// spell; `Err` rejects with a reason.
    fn cast_spell(&mut self, ctx: &AttackCtx, spell: i32, rng: &mut Mulberry32) -> Result<(), u32> {
        Ok(())
    }
    /// Once per accepted primary attack after payment, before hits are enqueued.
    /// Refused payments and independently rolled secondary targets do not call this.
    fn on_attack_committed(&mut self, attack: &Attack) {}
    /// Once per paid primary launch, after rolling, before hits are queued.
    /// Added to the plan's speed delta; the resulting cycle is at least one tick.
    /// Only changes the regular cooldown owned by this launch.
    fn attack_delay_adjustment(
        &mut self,
        ctx: &AttackCtx,
        hits: &[HitEvaluation],
        rng: &mut Mulberry32,
    ) -> i32 {
        0
    }
    /// After the hit is queued.
    fn on_hit_evaluated(&mut self, ctx: &AttackCtx, hit: &HitEvaluation) {}
    /// Defender-side damage transforms when a hit lands (walls, damage reduction).
    fn incoming_damage(&mut self, hit: &PendingHit, target: &Fighter, damage: i64) -> i64 {
        damage
    }
    /// NPC pre-death scripts. The script hooks get this world and the
    /// tick's random stream lent for the call, so content sees and changes live state.
    fn npc_lethal(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        hit: &PendingHit,
        npc: u32,
        hp: i32,
        damage: i64,
    ) -> Lethal {
        Lethal::Allow
    }
    /// True drops an NPC's prepared attack on a player before visuals or damage.
    fn npc_attack(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        attack: &Attack,
    ) -> bool {
        false
    }
    /// An accurate player spell deals `damage` to an NPC.
    fn npc_magic_hit(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        hit: &PendingHit,
        npc: u32,
        damage: i64,
    ) {
    }
    /// The floor a player's hitpoints cannot be taken below.
    fn minimum_hitpoints(&mut self, player: u32) -> i32 {
        0
    }
    /// On-hit effects (venom, recoil, bolt effects); companion hits can be queued.
    fn on_hit_applied(&mut self, hit: &AppliedHit, queue: &mut HitQueue) {}
    /// Side effects of an applied hit on both combatants (special effects, recoil, vengeance,
    /// prayers); reflected damage goes through [`CombatWorld::reflect`].
    fn hit_effects(
        &mut self,
        combat: &mut CombatWorld,
        rng: &mut Mulberry32,
        hit: &AppliedHit,
        out: &mut TickOutput,
    ) {
    }
    fn can_npc_retaliate(&mut self, combat: &mut CombatWorld, npc: u32, player: u32) -> bool {
        true
    }
}

/// Plain rules with no item behaviour.
pub struct NoHooks;
impl CombatHooks for NoHooks {}

#[derive(Clone, Debug, Default)]
pub struct CombatWorld {
    pub players: BTreeMap<u32, Fighter>,
    pub npcs: BTreeMap<u32, Fighter>,
    pub queue: HitQueue,
    pub rules: Rules,
    /// This tick's interaction log, moved into `TickOutput::interactions`.
    pub interactions: Vec<(EntityRef, Status)>,
}

fn lookup<'a>(
    players: &'a BTreeMap<u32, Fighter>,
    npcs: &'a BTreeMap<u32, Fighter>,
    r: EntityRef,
) -> Option<&'a Fighter> {
    match r {
        EntityRef::Player(id) => players.get(&id),
        EntityRef::Npc(id) => npcs.get(&id),
    }
}

fn distance(a: &Fighter, b: &Fighter) -> i32 {
    let (a0, a1, a2, a3) = a.bounds();
    let (b0, b1, b2, b3) = b.bounds();
    let dx = (b0 - a2).max(a0 - b2).max(0);
    let dy = (b1 - a3).max(a1 - b3).max(0);
    dx.max(dy)
}

fn overlaps(a: &Fighter, b: &Fighter) -> bool {
    let (a0, a1, a2, a3) = a.bounds();
    let (b0, b1, b2, b3) = b.bounds();
    a0 <= b2 && b0 <= a2 && a1 <= b3 && b1 <= a3
}

fn nearest(min: i32, max: i32, other_min: i32, other_max: i32) -> i32 {
    if max < other_min {
        max
    } else if min > other_max {
        min
    } else {
        min.max(other_min)
    }
}

fn los_coord(min: i32, other_min: i32, max: i32) -> i32 {
    if min >= other_min {
        min
    } else if max <= other_min {
        max
    } else {
        other_min
    }
}

/// In range, not overlapping, with melee reach or LoS.
fn in_range<R: Reach>(
    who: EntityRef,
    a: &Fighter,
    t: &Fighter,
    traits: &Traits,
    reach: &R,
) -> bool {
    let range = traits.range.max(1);
    if a.level != t.level || overlaps(a, t) || distance(a, t) > range {
        return false;
    }
    let (a0, a1, a2, a3) = a.bounds();
    let (t0, t1, t2, t3) = t.bounds();
    let level = a.level;
    if traits.kind != AttackType::Melee {
        let from = (los_coord(a0, t0, a2), los_coord(a1, t1, a3));
        let to = (los_coord(t0, a0, t2), los_coord(t1, a1, t3));
        return reach.projectile_clear(who, from, to, level);
    }
    if range <= 1 {
        // An open shared edge.
        if a2 + 1 == t0 || t2 + 1 == a0 {
            let (ax, tx) = if a2 + 1 == t0 { (a2, t0) } else { (a0, t2) };
            return (a1.max(t1)..=a3.min(t3))
                .any(|y| !reach.edge_blocked(who, (ax, y), (tx, y), level));
        }
        if a3 + 1 == t1 || t3 + 1 == a1 {
            let (ay, ty) = if a3 + 1 == t1 { (a3, t1) } else { (a1, t3) };
            return (a0.max(t0)..=a2.min(t2))
                .any(|x| !reach.edge_blocked(who, (x, ay), (x, ty), level));
        }
        return false;
    }
    let (sx, sy) = (nearest(a0, a2, t0, t2), nearest(a1, a3, t1, t3));
    let to = (nearest(t0, t2, sx, sx), nearest(t1, t3, sy, sy));
    reach_walk_clear((sx, sy), to, |p, q| !reach.edge_blocked(who, p, q, level))
}

/// Melee beyond one tile (a halberd): a direct diagonal-then-straight walk from `from` to `to`
/// crosses no wall; a diagonal step may go either way round.
pub fn reach_walk_clear(
    from: (i32, i32),
    to: (i32, i32),
    open: impl Fn((i32, i32), (i32, i32)) -> bool,
) -> bool {
    let (mut x, mut y) = from;
    while (x, y) != to {
        let (nx, ny) = (x + (to.0 - x).signum(), y + (to.1 - y).signum());
        if nx != x && ny != y {
            let h = open((x, y), (nx, y)) && open((nx, y), (nx, ny));
            let v = open((x, y), (x, ny)) && open((x, ny), (nx, ny));
            if !h && !v {
                return false;
            }
        } else if !open((x, y), (nx, ny)) {
            return false;
        }
        (x, y) = (nx, ny);
    }
    true
}

fn travel_delay(attacker: &Fighter, kind: AttackType, distance: i32) -> i64 {
    let d = i64::from(distance.max(0));
    match kind {
        AttackType::Magic => 1 + (1 + d) / 3,
        AttackType::Ranged => 1 + (3 + d) / 6,
        AttackType::Melee => i64::from(attacker.is_player()),
    }
}

fn damage_style(ids: &HitsplatIds, dealt: i64, max_hit: i64) -> i32 {
    if max_hit > 0 && dealt >= max_hit {
        ids.damage_max
    } else {
        ids.damage
    }
}

impl CombatWorld {
    pub fn get(&self, r: EntityRef) -> Option<&Fighter> {
        lookup(&self.players, &self.npcs, r)
    }

    pub fn get_mut(&mut self, r: EntityRef) -> Option<&mut Fighter> {
        match r {
            EntityRef::Player(id) => self.players.get_mut(&id),
            EntityRef::Npc(id) => self.npcs.get_mut(&id),
        }
    }

    /// Players by PID, then NPCs by id.
    pub fn combatants(&self) -> Vec<EntityRef> {
        let mut players: Vec<(u32, u32)> =
            self.players.iter().map(|(&id, f)| (f.pid, id)).collect();
        players.sort_unstable();
        players
            .into_iter()
            .map(|(_, id)| EntityRef::Player(id))
            .chain(self.npcs.keys().map(|&id| EntityRef::Npc(id)))
            .collect()
    }

    /// One combat phase: interactions and prepared attacks, rolls, then due hits.
    pub fn tick<H: CombatHooks, R: Reach>(
        &mut self,
        clock: i64,
        rng: &mut Mulberry32,
        hooks: &mut H,
        reach: &mut R,
    ) -> TickOutput {
        let mut out = TickOutput::default();
        self.interactions.clear();
        for who in self.combatants() {
            let mut selected_choice = None;
            if self.get(who).is_none_or(|f| f.target.is_none()) {
                continue;
            }
            let (mut status, mut traits) = self.interaction(who, clock, reach);
            if let (Status::Ready, Some(t), Some(a)) = (status, traits.as_ref(), self.get(who)) {
                let target = a.target.expect("ready interaction has a target");
                let manual = a.manual_spell.is_some();
                let mut attempt_traits = t.clone();
                attempt_traits.autocast = !manual && a.autocast.is_some();
                let origin = hooks.attack_origin(who);
                let lifetimes = hooks.attack_lifetimes(who, target);
                let attempt = Attack {
                    launch_data: Vec::new(),
                    attacker: who,
                    target,
                    clock,
                    traits: attempt_traits,
                    origin,
                    lifetimes,
                };
                hooks.attack_attempt(self, rng, &attempt, manual);
                // A listener may relocate, remove, replace or retarget an actor.
                // Revalidate before preparation and never adopt a reused identity.
                if hooks.attack_lifetimes(who, target) != lifetimes
                    || hooks.attack_origin(who) != origin
                    || self.get(who).is_none_or(|a| a.target != Some(target))
                {
                    continue;
                }
                self.interactions.pop();
                (status, traits) = self.interaction(who, clock, reach);
                if let (Status::Ready, Some(t)) = (status, traits.as_ref()) {
                    let mut current = t.clone();
                    if let Some(a) = self.get(who) {
                        current.autocast = a.manual_spell.is_none() && a.autocast.is_some();
                    }
                    if matches!(who, EntityRef::Npc(_))
                        && self.get(who).is_some_and(|a| {
                            !a.attack_choices.is_empty() && clock >= a.attack_delay
                        })
                    {
                        let Some((index, selected)) = self.select_attack_choice(who, rng, reach)
                        else {
                            continue;
                        };
                        current = selected;
                        selected_choice = Some(index);
                        traits = Some(current.clone());
                    }
                    let launch = Attack {
                        traits: current,
                        ..attempt
                    };
                    if !hooks.can_prepare_attack(self, &launch)
                        || selected_choice.is_some_and(|index| {
                            !self.choice_is_current(who, target, index, &launch.traits)
                        })
                        || hooks.attack_lifetimes(who, target) != lifetimes
                        || hooks.attack_origin(who) != origin
                        || self.get(who).is_none_or(|a| a.target != Some(target))
                        || !self.get(who).zip(self.get(target)).is_some_and(|(a, t)| {
                            a.alive() && t.alive() && in_range(who, a, t, &launch.traits, reach)
                        })
                    {
                        continue;
                    }
                }
            }
            let (queued, armed) = self
                .get(who)
                .map_or((0, false), |f| (f.instant_specials, f.instant_armed));
            let status = match (status, traits) {
                // Queued instant specials: a due normal attack keeps its hit.
                (Status::Ready, Some(traits)) if queued > 0 || (armed && traits.special) => {
                    if queued > 0 {
                        let normal = Traits {
                            special: false,
                            ..traits.clone()
                        };
                        out.prepared.extend(self.prepare(who, normal, clock, false));
                    }
                    for _ in 0..queued.max(1) {
                        let special = Traits {
                            special: true,
                            ..traits.clone()
                        };
                        out.prepared.extend(self.prepare(who, special, clock, true));
                    }
                    if let Some(f) = self.get_mut(who) {
                        f.instant_specials = 0;
                    }
                    Status::Ready
                }
                (Status::Ready, Some(traits)) => match self.prepare(who, traits, clock, false) {
                    Some(attack) => {
                        if let Some(index) = selected_choice {
                            let f = self.get_mut(who).expect("prepared fighter");
                            if f.attack_choices
                                .get(index)
                                .is_some_and(|choice| choice.max_uses.is_some())
                            {
                                f.attack_choice_uses.resize(f.attack_choices.len(), 0);
                                f.attack_choice_uses[index] =
                                    f.attack_choice_uses[index].saturating_add(1);
                            }
                        }
                        out.prepared.push(attack);
                        Status::Ready
                    }
                    None => Status::Waiting,
                },
                (s, _) => s,
            };
            *out.statuses.entry(status).or_default() += 1;
        }
        let mut attacks = core::mem::take(&mut out.prepared);
        // NPC attack scripts filter the prepared NPC-on-player attacks.
        let mut kept = Vec::with_capacity(attacks.len());
        for mut attack in attacks.drain(..) {
            attack.origin = hooks.attack_origin(attack.attacker);
            attack.lifetimes = hooks.attack_lifetimes(attack.attacker, attack.target);
            let scripted = matches!(
                (attack.attacker, attack.target),
                (EntityRef::Npc(_), EntityRef::Player(_))
            );
            if !(scripted && hooks.npc_attack(self, rng, &attack)) {
                kept.push(attack);
            }
        }
        let attacks = kept;
        self.process_attacks(&attacks, clock, rng, hooks, &mut out);
        out.prepared = attacks;
        self.process_hits(clock, rng, hooks, reach, &mut out);
        out.interactions = core::mem::take(&mut self.interactions);
        out
    }

    fn end_interaction(&mut self, who: EntityRef) {
        if let Some(f) = self.get_mut(who) {
            f.target = None;
            f.moving = false;
        }
    }

    /// One interaction, logged with its path effect on `moving`.
    fn interaction<R: Reach>(
        &mut self,
        who: EntityRef,
        clock: i64,
        reach: &mut R,
    ) -> (Status, Option<Traits>) {
        let (status, traits) = self.evaluate_interaction(who, clock, reach);
        if let Some(f) = self.get_mut(who) {
            match status {
                Status::Moving => f.moving = true,
                Status::Ready => f.moving = false,
                Status::Unavailable if traits.is_some() || clock < f.stun_until => f.moving = false,
                _ => {}
            }
        }
        self.interactions.push((who, status));
        (status, traits)
    }

    /// Validity, traits, range, then routing.
    fn evaluate_interaction<R: Reach>(
        &mut self,
        who: EntityRef,
        clock: i64,
        reach: &mut R,
    ) -> (Status, Option<Traits>) {
        let c = self.rules.constants;
        let Some(a) = self.get(who) else {
            return (Status::Ended, None);
        };
        let Some(target_ref) = a.target else {
            return (Status::Ended, None);
        };
        if clock < a.stun_until {
            return (Status::Unavailable, None);
        }
        let valid = a.alive()
            && target_ref != who
            && self.get(target_ref).is_some_and(|t| {
                t.alive()
                    && t.level == a.level
                    && match (who, target_ref) {
                        (EntityRef::Npc(_), EntityRef::Player(_)) => {
                            let spawn = a.spawn.unwrap_or((a.x, a.y));
                            let home = (t.x - spawn.0).abs().max((t.y - spawn.1).abs());
                            let here = (t.x - a.x).abs().max((t.y - a.y).abs());
                            home <= c.npc_retreat_range && here <= c.npc_chase_range
                        }
                        _ => true,
                    }
            });
        if !valid {
            self.end_interaction(who);
            return (Status::Ended, None);
        }
        let Some(mut traits) = a.traits.clone() else {
            return (Status::Unavailable, None);
        };
        if a.is_player() {
            let spell = a
                .manual_spell
                .or(a.autocast.map(|(s, _)| s).filter(|&s| s > 0))
                .or(traits
                    .spell
                    .filter(|&s| s > 0 && traits.kind == AttackType::Magic));
            if let Some(spell) = spell {
                traits.kind = AttackType::Magic;
                traits.range = c.spell_range;
                traits.spell = Some(spell);
            }
        }
        let t = self.get(target_ref).expect("validated above");
        if !a.is_player() && !a.attack_choices.is_empty() {
            let choices = || {
                a.attack_choices
                    .iter()
                    .enumerate()
                    .filter(|(index, c)| {
                        c.eligible(a, t, a.attack_choice_uses.get(*index).copied().unwrap_or(0))
                    })
                    .map(|(_, c)| c)
            };
            if let Some(choice) = choices().find(|c| in_range(who, a, t, &c.traits, reach)) {
                return (Status::Ready, Some(choice.traits.clone()));
            }
            let Some(route) = choices().max_by_key(|c| c.traits.range) else {
                return (Status::Unavailable, None);
            };
            traits = route.traits.clone();
        }
        if (a.is_player() || a.attack_choices.is_empty()) && in_range(who, a, t, &traits, reach) {
            return (Status::Ready, Some(traits));
        }
        if clock < a.freeze_until.max(a.stun_until) {
            return (Status::Unavailable, Some(traits));
        }
        // An NPC under a player who is busy fighting does not compete for the tile.
        let busy_under = !a.is_player() && t.is_player() && t.target.is_some() && overlaps(a, t);
        let moving = !busy_under && reach.route(who, a, t, &traits);
        (
            if moving {
                Status::Moving
            } else {
                Status::Unreachable
            },
            Some(traits),
        )
    }

    fn choice_is_current(
        &self,
        who: EntityRef,
        target: EntityRef,
        index: usize,
        traits: &Traits,
    ) -> bool {
        self.get(who).zip(self.get(target)).is_some_and(|(a, t)| {
            a.attack_choices.get(index).is_some_and(|choice| {
                choice.traits == *traits
                    && choice.eligible(a, t, a.attack_choice_uses.get(index).copied().unwrap_or(0))
            })
        })
    }

    fn select_attack_choice<R: Reach>(
        &self,
        who: EntityRef,
        rng: &mut Mulberry32,
        reach: &R,
    ) -> Option<(usize, Traits)> {
        let a = self.get(who)?;
        let t = self.get(a.target?)?;
        let choices: Vec<_> = a
            .attack_choices
            .iter()
            .enumerate()
            .filter(|(index, c)| {
                c.eligible(a, t, a.attack_choice_uses.get(*index).copied().unwrap_or(0))
                    && in_range(who, a, t, &c.traits, reach)
            })
            .collect();
        let priority = choices.iter().map(|(_, c)| c.priority).max()?;
        let choices: Vec<_> = choices
            .into_iter()
            .filter(|(_, c)| c.priority == priority)
            .collect();
        if choices.len() == 1 {
            return Some((choices[0].0, choices[0].1.traits.clone()));
        }
        let total = choices
            .iter()
            .try_fold(0u64, |sum, c| sum.checked_add(u64::from(c.1.weight)))?;
        if total == 0 || total > (1u64 << 32) {
            return None;
        }
        let mut draw = u64::from(rng.int(total));
        for (index, choice) in choices {
            if draw < u64::from(choice.weight) {
                return Some((index, choice.traits.clone()));
            }
            draw -= u64::from(choice.weight);
        }
        None
    }

    /// Prepares an attack, with autocast trait resolution. An `instant`
    /// special bypasses the attack delay and leaves it as it was.
    fn prepare(
        &mut self,
        who: EntityRef,
        mut traits: Traits,
        clock: i64,
        instant: bool,
    ) -> Option<Attack> {
        let c = self.rules.constants;
        let a = self.get_mut(who)?;
        if clock < a.attack_delay && !instant {
            return None;
        }
        let manual = a.manual_spell.take().filter(|_| a.is_player());
        if let Some(spell) = manual {
            traits.kind = AttackType::Magic;
            traits.style = Some(Style::Accurate);
            traits.range = traits.range.max(c.spell_range);
            traits.speed = c.autocast_speed;
            traits.spell = Some(spell);
            traits.autocast = false;
        } else if let (true, Some((spell, defensive))) =
            (a.is_player(), a.autocast.filter(|&(s, _)| s > 0))
        {
            traits.kind = AttackType::Magic;
            traits.style = Some(if defensive {
                Style::Defensive
            } else {
                Style::Accurate
            });
            traits.range = traits.range.max(c.spell_range);
            traits.speed = a
                .autocast_speed
                .filter(|speed| *speed > 0)
                .unwrap_or(c.autocast_speed);
            traits.spell = Some(spell);
            traits.autocast = true;
        }
        traits.speed = traits.speed.max(1);
        if !instant {
            a.attack_delay = clock + i64::from(traits.speed);
        }
        a.last_attack_clock = clock;
        a.last_combat_clock = clock;
        let target = a.target?;
        if manual.is_some() {
            a.target = None;
        }
        if let Some(t) = self.get_mut(target) {
            t.last_combat_clock = clock;
        }
        Some(Attack {
            launch_data: Vec::new(),
            origin: None,
            lifetimes: None,
            attacker: who,
            target,
            clock,
            traits,
        })
    }

    fn process_attacks<H: CombatHooks>(
        &mut self,
        attacks: &[Attack],
        clock: i64,
        rng: &mut Mulberry32,
        hooks: &mut H,
        out: &mut TickOutput,
    ) {
        for attack in attacks {
            let reject = |world: &mut Self, out: &mut TickOutput, why: Option<Rejection>| {
                out.rejected += 1;
                if let Some(why) = why {
                    world.end_interaction(attack.attacker);
                    out.rejections.push((attack.attacker, why));
                }
            };
            if !hooks.can_launch_attack(self, attack) {
                // The host owns retiring the original interaction; it must not
                // accidentally end a replacement or independently retargeted actor.
                out.rejected += 1;
                out.rejections.push((attack.attacker, Rejection::Policy));
                continue;
            }
            let (Some(a), Some(t)) = (self.get(attack.attacker), self.get(attack.target)) else {
                reject(self, out, None);
                continue;
            };
            if !a.alive() || !t.alive() || a.level != t.level {
                reject(self, out, None);
                continue;
            }
            // Spells never spend the weapon's ammo; a melee weapon can (charged ether).
            let rule = (attack.traits.kind != AttackType::Magic)
                .then(|| {
                    attack
                        .traits
                        .weapon
                        .and_then(|w| self.rules.weapons.get(&w))
                        .and_then(|w| w.ammo.clone())
                })
                .flatten()
                .filter(|_| a.is_player());
            let required = rule.as_ref().map_or(0, |r| {
                if attack.traits.special {
                    r.per_special_shot
                } else {
                    r.per_shot
                }
            });
            if let Some(r) = rule.as_ref().filter(|_| required > 0) {
                let (item, qty) = a.ammo.unwrap_or((-1, 0));
                let why = if r.charge_keep.is_some() && a.charges.unwrap_or(0) <= 0 {
                    Some(Rejection::NoCharges)
                } else if qty < required as i32 {
                    Some(Rejection::NoAmmo)
                } else if !r.compatible.contains(&item) {
                    Some(Rejection::IncompatibleAmmo)
                } else {
                    None
                };
                if why.is_some() {
                    reject(self, out, why);
                    continue;
                }
            }
            let ctx = AttackCtx {
                attack,
                attacker: a,
                target: t,
                distance: distance(a, t),
            };
            hooks.on_attack(&ctx);
            let launch_data = hooks.capture_launch_data(&ctx);
            let preservation = if required > 0 {
                hooks.ammo_preservation(&ctx)
            } else {
                0.0
            };
            let plan = if attack.traits.special {
                hooks.special_attack(&ctx)
            } else {
                hooks.normal_attack(&ctx)
            };
            if attack.traits.special && plan.is_none() {
                reject(self, out, Some(Rejection::NoSpecial));
                continue;
            }
            let mut plan = hooks.attack_effect(&ctx, plan, rng);
            if plan
                .as_ref()
                .is_some_and(|p| p.current_health_cost.is_some_and(|(n, d)| d == 0 || n >= d))
            {
                reject(self, out, Some(Rejection::InvalidPlan));
                continue;
            }
            let extra = hooks.additional_targets(&ctx, self);
            if !extra.is_empty() {
                let p = plan.get_or_insert_with(RollPlan::default);
                for target in extra {
                    if !p.extra_targets.contains(&target) {
                        p.extra_targets.push(target);
                    }
                }
            }
            let normal = RollPlan::default();
            let roll = RollCtx {
                traits: &attack.traits,
                attack_clock: attack.clock,
                attacker: a,
                target: t,
                target_ref: attack.target,
                plan: plan.as_ref().unwrap_or(&normal),
            };
            let mut hits = match &plan {
                Some(_) => evaluate_plan(&roll, &self.rules, rng, hooks),
                None => alloc::vec![evaluate(&roll, &self.rules, rng, hooks)],
            };
            for h in &mut hits {
                hooks.transform_hit(&ctx, h);
            }
            hooks.transform_hits(&ctx, &mut hits, rng);
            hooks.finalize_hits(&ctx, &mut hits);
            for h in &mut hits {
                h.max_hit = h.max_hit.max(0);
                h.damage = if h.landed {
                    h.damage.max(0).min(h.max_hit)
                } else {
                    0
                };
            }
            let travel = hooks.travel_delay(&ctx).map_or_else(
                || travel_delay(a, attack.traits.kind, ctx.distance),
                |d| d.max(0),
            );
            let damage_type = plan
                .as_ref()
                .and_then(|p| p.damage_type)
                .unwrap_or(attack.traits.kind);
            let spell = attack
                .traits
                .spell
                .filter(|&s| s > 0 && attack.traits.kind == AttackType::Magic && a.is_player());
            // A powered staff's built-in spell pays as spell 0.
            let powered =
                attack.traits.kind == AttackType::Magic && a.is_player() && spell.is_none();
            let paid = spell
                .or(powered.then_some(0))
                .map(|s| hooks.cast_spell(&ctx, s, rng));
            let (target_tile, recovery) = ((t.x, t.y, t.level), a.ammo_recovery);

            if let Some(r) = rule.filter(|_| required > 0) {
                self.consume_ammo(
                    attack.attacker,
                    &r,
                    required,
                    recovery,
                    preservation,
                    target_tile,
                    rng,
                    out,
                );
            }
            if let Some(Err(code)) = paid {
                reject(self, out, Some(Rejection::Spell(code)));
                continue;
            }
            if let Some((numerator, denominator)) =
                plan.as_ref().and_then(|p| p.current_health_cost)
                && let Some(source) = self.get_mut(attack.attacker)
            {
                let cost =
                    i64::from(source.hp.max(0)) * i64::from(numerator) / i64::from(denominator);
                source.hp -= cost as i32;
            }
            if let EntityRef::Player(id) = attack.attacker
                && attack.traits.kind == AttackType::Magic
            {
                let xp = plan
                    .as_ref()
                    .and_then(|p| p.base_cast_xp)
                    .filter(|xp| xp.is_finite() && *xp >= 0.0)
                    .unwrap_or_else(|| {
                        spell
                            .and_then(|spell| self.rules.spells.get(&spell))
                            .map_or(0.0, |s| s.base_xp)
                    });
                if xp > 0.0 {
                    out.xp.push(XpDrop {
                        player: id,
                        skill: CombatSkill::Magic,
                        xp,
                        context: xp_context(attack, XpPhase::Cast, clock, hooks),
                    });
                }
            }
            if plan.as_ref().is_some_and(|p| p.consume_burn)
                && let Some(target) = self.get_mut(attack.target)
            {
                target.status.burn = None;
            }
            let delays = plan
                .as_ref()
                .map(|p| p.hit_delays.as_slice())
                .unwrap_or(&[]);
            let mut fired = attack.clone();
            fired.launch_data = launch_data;
            fired.traits.effect = plan.as_ref().and_then(|p| p.effect);
            hooks.on_attack_committed(&fired);
            let delay_delta = match (self.get(attack.attacker), self.get(attack.target)) {
                (Some(a), Some(t)) => hooks.attack_delay_adjustment(
                    &AttackCtx {
                        attack: &fired,
                        attacker: a,
                        target: t,
                        distance: distance(a, t),
                    },
                    &hits,
                    rng,
                ),
                _ => 0,
            };
            for (i, h) in hits.iter().enumerate() {
                let extra = delays.get(i).copied().unwrap_or(0).max(0);
                self.queue
                    .enqueue(fired.clone(), h, damage_type, clock + travel + extra);
            }
            out.launched.push(fired.clone());
            if let Some(p) = &plan {
                self.sweep(&fired, p, clock + travel, rng, hooks, out);
            }
            let delta = i64::from(delay_delta)
                + plan.as_ref().map_or(0, |p| {
                    i64::from(p.attack_speed_delta)
                        + if hits.iter().any(|h| h.landed) {
                            i64::from(p.attack_speed_delta_on_hit)
                        } else {
                            0
                        }
                });
            if let Some(a) = self.get_mut(attack.attacker).filter(|_| delta != 0)
                && a.attack_delay == attack.clock + i64::from(attack.traits.speed)
            {
                a.attack_delay = a.attack_delay.saturating_add(delta).max(attack.clock + 1);
            }
            let (Some(a), Some(t)) = (self.get(attack.attacker), self.get(attack.target)) else {
                continue;
            };
            let ctx = AttackCtx {
                attack,
                attacker: a,
                target: t,
                distance: distance(a, t),
            };
            for h in &hits {
                hooks.on_hit_evaluated(&ctx, h);
            }
            out.processed += 1;
            out.queued += hits.len() as u32;
        }
    }

    /// One hit of `plan` on each live extra target on the attacker's level.
    fn sweep<H: CombatHooks>(
        &mut self,
        attack: &Attack,
        plan: &RollPlan,
        reveal: i64,
        rng: &mut Mulberry32,
        hooks: &mut H,
        out: &mut TickOutput,
    ) {
        let single = RollPlan {
            hit_count: 1,
            extra_targets: Vec::new(),
            ..plan.clone()
        };
        let damage_type = plan.damage_type.unwrap_or(attack.traits.kind);
        for &target in &plan.extra_targets {
            let (Some(a), Some(t)) = (self.get(attack.attacker), self.get(target)) else {
                continue;
            };
            if target == attack.target || !a.alive() || !t.alive() || a.level != t.level {
                continue;
            }
            let roll = RollCtx {
                traits: &attack.traits,
                attack_clock: attack.clock,
                attacker: a,
                target: t,
                target_ref: target,
                plan: &single,
            };
            let mut hits = evaluate_plan(&roll, &self.rules, rng, hooks);
            let swept = Attack {
                target,
                // Preserve the source's launch lifetime, but each secondary
                // target has its own lifetime rather than the primary's.
                lifetimes: attack
                    .lifetimes
                    .zip(hooks.attack_lifetimes(attack.attacker, target))
                    .map(|(launch, current)| [launch[0], current[1]]),
                ..attack.clone()
            };
            let ctx = AttackCtx {
                attack: &swept,
                attacker: a,
                target: t,
                distance: distance(a, t),
            };
            hooks.finalize_hits(&ctx, &mut hits);
            out.launched.push(swept.clone());
            for mut h in hits {
                h.damage = if h.landed {
                    h.damage.max(0).min(h.max_hit.max(0))
                } else {
                    0
                };
                self.queue.enqueue(swept.clone(), &h, damage_type, reveal);
                out.queued += 1;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn consume_ammo(
        &mut self,
        who: EntityRef,
        rule: &AmmoRule,
        shots: u32,
        recovery: AmmoRecovery,
        preservation: f64,
        tile: (i32, i32, i32),
        rng: &mut Mulberry32,
        out: &mut TickOutput,
    ) {
        let Some(a) = self.get_mut(who) else { return };
        let Some((item, qty)) = a.ammo else { return };
        let (mut used, mut dropped) = (0, 0);
        for _ in 0..shots {
            let preserved = preservation.is_finite()
                && preservation > 0.0
                && preservation <= 1.0
                && (preservation == 1.0 || rng.random() < preservation);
            if preserved {
                // Preserved ammunition never drops or breaks. Secondary resource
                // costs below still belong to this launched shot.
            } else if rule.break_without_roll.contains(&item) {
                used += 1;
            } else {
                let r = rng.random();
                if r >= recovery.save {
                    used += 1;
                    dropped += i32::from(r < recovery.drop);
                }
            }
            if let (Some(keep), Some(c)) = (rule.charge_keep, a.charges.as_mut())
                && rng.random() >= keep
            {
                *c = (*c - 1).max(0);
            }
        }
        let left = qty - used;
        a.ammo = (left > 0).then_some((item, left));
        if left <= 0 && rule.thrown {
            a.target = None;
        }
        if let (EntityRef::Player(owner), true) = (who, dropped > 0) {
            out.ammo_drops.push(AmmoDrop {
                owner,
                item,
                quantity: dropped,
                x: tile.0,
                y: tile.1,
                level: tile.2,
            });
        }
    }

    fn process_hits<H: CombatHooks, R: Reach>(
        &mut self,
        clock: i64,
        rng: &mut Mulberry32,
        hooks: &mut H,
        reach: &mut R,
        out: &mut TickOutput,
    ) {
        loop {
            let due = self.queue.take_due(clock);
            if due.is_empty() {
                return;
            }
            for pending in due {
                if !hooks.allow_hit(&pending) {
                    continue;
                }
                if let Some(hit) = self.apply(pending, clock, rng, hooks, out) {
                    let xp = xp_context(&hit.pending.attack, XpPhase::Damage, clock, hooks);
                    hooks.on_hit_applied(&hit, &mut self.queue);
                    hooks.hit_effects(self, rng, &hit, out);
                    self.retaliate(
                        hit.pending.attack.target,
                        hit.pending.attack.attacker,
                        clock,
                        hooks,
                        reach,
                    );
                    self.award_xp(&hit, xp, out);
                    self.death(&hit, out);
                }
            }
        }
    }

    fn apply<H: CombatHooks>(
        &mut self,
        pending: PendingHit,
        clock: i64,
        rng: &mut Mulberry32,
        hooks: &mut H,
        out: &mut TickOutput,
    ) -> Option<AppliedHit> {
        let target_ref = pending.attack.target;
        let ids = self.rules.hitsplats;
        let t = self.get(target_ref).filter(|t| t.alive())?;
        if let Some(max) = pending.escape_distance {
            let a = self.get(pending.attack.attacker)?;
            if a.level != t.level || distance(a, t) > max {
                return None;
            }
        }
        let mut damage = if pending.landed {
            hooks.incoming_damage(&pending, t, pending.damage).max(0)
        } else {
            0
        };
        let spell = pending.attack.traits.spell.is_some_and(|s| s > 0);
        if let (EntityRef::Player(_), EntityRef::Npc(id), true) = (
            pending.attack.attacker,
            target_ref,
            pending.landed && damage > 0 && spell,
        ) {
            hooks.npc_magic_hit(self, rng, &pending, id, damage);
        }
        // The magic-hit script can change the target.
        let t = self.get(target_ref).filter(|t| t.alive())?;
        let hp = t.hp;
        let player_floor = match target_ref {
            EntityRef::Player(id) => Some(hooks.minimum_hitpoints(id).max(0)),
            EntityRef::Npc(id) => {
                if hp > 0 && damage >= i64::from(hp) {
                    match hooks.npc_lethal(self, rng, &pending, id, hp, damage) {
                        Lethal::PreventAll => damage = 0,
                        Lethal::Survive => damage = i64::from(hp - 1).max(0),
                        Lethal::Allow => {}
                    }
                }
                None
            }
        };
        let t = self.get_mut(target_ref)?;
        let before = i64::from(t.hp);
        let taken = player_floor.map_or(damage, |f| damage.min((before - i64::from(f)).max(0)));
        if taken > 0 {
            t.hp = (before - taken).max(0) as i32;
        }
        let dealt = before - i64::from(t.hp);
        let style = if damage <= 0 || dealt <= 0 {
            ids.block
        } else {
            damage_style(&ids, dealt, pending.max_hit)
        };
        let amount = if style == ids.block { 0 } else { dealt };
        out.hitsplats.push(Hitsplat {
            special: pending.attack.traits.special,
            weapon: pending.attack.traits.weapon,
            target: target_ref,
            source: pending.attack.attacker,
            kind: pending.attack_type,
            damage: amount,
            style,
            hp: t.hp,
            hp_max: t.hp_max,
            spell: pending
                .attack
                .traits
                .spell
                .filter(|&s| s > 0 && pending.attack_type == AttackType::Magic)
                .map(|s| (s, pending.landed)),
            landed: pending.landed,
        });
        Some(AppliedHit {
            amount,
            style,
            hp: t.hp,
            hp_max: t.hp_max,
            clock,
            pending,
        })
    }

    /// Damage dealt straight to `target` on behalf of `source` (recoil, Vengeance): no roll,
    /// XP, retaliation or hit effects. Returns the damage taken.
    pub fn reflect(
        &mut self,
        source: EntityRef,
        target: EntityRef,
        damage: i64,
        clock: i64,
        out: &mut TickOutput,
    ) -> i64 {
        let ids = self.rules.hitsplats;
        let Some(t) = self.get_mut(target).filter(|t| t.alive()) else {
            return 0;
        };
        let before = i64::from(t.hp);
        let taken = damage.clamp(0, before);
        t.hp = (before - taken) as i32;
        out.hitsplats.push(Hitsplat {
            special: false,
            weapon: None,
            target,
            source,
            kind: AttackType::Melee,
            damage: taken,
            style: if taken > 0 { ids.damage } else { ids.block },
            hp: t.hp,
            hp_max: t.hp_max,
            spell: None,
            landed: true,
        });
        if t.hp == 0 && taken > 0 {
            let killer = matches!(source, EntityRef::Player(_)).then_some(source);
            let at = if matches!(target, EntityRef::Npc(_)) {
                clock + 1
            } else {
                clock
            };
            if killer.is_some() || matches!(target, EntityRef::Player(_)) {
                out.deaths.push(DeathEvent { target, killer, at });
            }
        }
        taken
    }

    /// An idle defender takes up its attacker.
    fn retaliate<H: CombatHooks, R: Reach>(
        &mut self,
        defender: EntityRef,
        attacker: EntityRef,
        clock: i64,
        hooks: &mut H,
        reach: &mut R,
    ) {
        let Some(d) = self.get(defender) else { return };
        if d.target.is_some() || (d.is_player() && (!d.auto_retaliate || d.moving)) {
            return;
        }
        if let (EntityRef::Npc(npc), EntityRef::Player(player)) = (defender, attacker)
            && !hooks.can_npc_retaliate(self, npc, player)
        {
            return;
        }
        self.get_mut(defender).expect("checked").target = Some(attacker);
        match self.interaction(defender, clock, reach).0 {
            Status::Ready | Status::Moving => {
                let d = self.get_mut(defender).expect("checked");
                if let Stats::Npc(n) = &d.stats {
                    let delay = i64::from(n.attack_speed.max(1) / 2);
                    d.attack_delay = d.attack_delay.max(clock + delay);
                }
            }
            _ => self.end_interaction(defender),
        }
    }

    fn award_xp(&mut self, hit: &AppliedHit, context: XpContext, out: &mut TickOutput) {
        let EntityRef::Player(player) = hit.pending.attack.attacker else {
            return;
        };
        if hit.amount <= 0 {
            return;
        }
        let traits = &hit.pending.attack.traits;
        // Spell base XP was paid at cast; the hit adds only per-damage XP.
        for (skill, xp) in combat_xp(
            hit.amount,
            traits.kind,
            Some(traits.style.unwrap_or(Style::Accurate)),
            0.0,
            &self.rules.constants.xp,
        ) {
            out.xp.push(XpDrop {
                player,
                skill,
                xp,
                context,
            });
        }
    }

    fn death(&mut self, hit: &AppliedHit, out: &mut TickOutput) {
        if hit.hp > 0 {
            return;
        }
        let (target, source) = (hit.pending.attack.target, hit.pending.attack.attacker);
        let killer = matches!(source, EntityRef::Player(_)).then_some(source);
        match target {
            EntityRef::Npc(_) if killer.is_some() => out.deaths.push(DeathEvent {
                target,
                killer,
                at: hit.clock + 1,
            }),
            EntityRef::Npc(_) => {}
            EntityRef::Player(_) => out.deaths.push(DeathEvent {
                target,
                killer,
                at: hit.clock,
            }),
        }
    }
}
