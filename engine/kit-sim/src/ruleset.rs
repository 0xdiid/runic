//! The game rules kit-sim calls out to: the policy a game sets on top of the engine's
//! mechanics. Every method has a neutral default, so `impl WorldRules for Mine {}` boots.
//! [`WorldRules`] is what every game has; [`CombatRules`] only matters to a game with combat
//! and is reached through [`WorldRules::combat`].

use std::cell::Ref;
use std::sync::Arc;

use kit_combat::{AppliedHit, CombatWorld, HitEvaluation, TickOutput};
use kit_core::EntityRef;
use kit_core::Mulberry32;
use kit_core::TickContext;
use kit_items::Skills;
use kit_world::StepRecord;

use crate::content::Content;
use crate::death::{DeathItem, PlayerDeath};
use crate::equip::{Weapon, WeaponStyle, Worn};
use crate::ids::SkillIds;
use crate::magic::{On, PoweredStaff, Refusal, Spell};
use crate::phases::Frame;
use crate::rules::SimRules;
use crate::special::Special;
use crate::world::{Player, World};

/// What a hit effect may touch besides the fighters.
pub type HitHost<'a> = (&'a mut World, &'a mut dyn Content, &'a mut TickContext);

/// Policy for the native health-recovery clock. Names and equipment rules belong
/// to the game; changing the reset token restarts the interval, even at full HP.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HitpointRegeneration {
    pub interval: i64,
    pub amount: i64,
    pub reset_token: Option<String>,
    /// Tick of the reset event when observed later; absent anchors to this tick.
    pub reset_at: Option<u64>,
}

/// The rules every game sets: movement energy, combat level, death policy.
pub trait WorldRules: Send + Sync {
    /// Reads the pack's `ruleset` block and `rulesetFiles` when content loads, keeping what it
    /// needs in [`SimRules::ruleset_data`]. An error fails the load or upgrade.
    fn load(&self, _rules: &mut SimRules) -> Result<(), String> {
        Ok(())
    }

    /// The chat Huffman table when the cache has none; `None` sends chat uncompressed.
    fn chat_huffman(&self) -> Option<&kit_protocol::huffman::Huffman> {
        None
    }

    /// The combat rules, for a game with combat. `None` plays combat by [`NeutralCombat`].
    fn combat(&self) -> Option<&dyn CombatRules> {
        None
    }

    /// The level shown in sync and read by aggression and PvP, from base levels. 0: none.
    fn combat_level(&self, _skills: &Skills, _ids: &SkillIds) -> i64 {
        0
    }

    /// One tick of movement energy for a player: drain by the run steps taken, else regen.
    /// The default leaves energy alone, so running is free.
    fn movement_energy(
        &self,
        _p: &mut Player,
        _steps: &[StepRecord],
        _weight_grams: i32,
        _rules: &SimRules,
    ) {
    }

    /// Recovery rate/amount, sampled before advancing the native health clock.
    /// Zero amount advances the clock without healing. Nonpositive intervals
    /// use a one-tick minimum.
    fn hitpoint_regeneration(&self, world: &World, _id: u32) -> HitpointRegeneration {
        HitpointRegeneration {
            interval: world.rules.timers.hitpoint_regen,
            amount: 1,
            reset_token: None,
            reset_at: None,
        }
    }

    /// Independent recovery clocks, keyed by game-owned source identity.
    /// Keep a zero-amount source present to advance its phase while suppressed;
    /// removing a source retires its clock. Iteration is deterministic by key.
    fn additional_hitpoint_regeneration(
        &self,
        _world: &World,
        _id: u32,
    ) -> std::collections::BTreeMap<String, HitpointRegeneration> {
        std::collections::BTreeMap::new()
    }

    /// Drops statuses (prayers) content may not turn on for the player right now.
    fn filter_active_statuses(&self, _world: &World, _id: u32, _next: &mut Vec<String>) {}

    /// Something keeps the player from teleporting besides their locks.
    fn teleport_blocked(&self, _world: &World, _id: u32) -> bool {
        false
    }

    /// Whether player steps reserve space against other players. Games that
    /// permit stacking can opt out; map collision still validates every step.
    fn players_block_each_other(&self) -> bool {
        true
    }

    /// Normalize owned resources once before unsafe-death item snapshots.
    /// The death classification and location are already fixed; default is inert.
    fn prepare_death(&self, _world: &mut World, _id: u32, _kind: crate::DeathKind) {}

    /// A dying player's (kept, lost) items, fixed at the fatal hit of an unsafe death with its
    /// classification. The default loses nothing.
    fn kept_items_for_death(
        &self,
        _world: &World,
        _id: u32,
        _kind: crate::death::DeathKind,
    ) -> (Vec<DeathItem>, Vec<DeathItem>) {
        (Vec::new(), Vec::new())
    }

    /// Stable beneficiary of an unsafe player death. None denotes natural causes.
    /// Games may resolve historical contributions without trusting a recycled ID.
    fn death_beneficiary(
        &self,
        world: &World,
        _id: u32,
        direct_killer: Option<u32>,
        _tick: u64,
    ) -> Option<String> {
        direct_killer
            .and_then(|id| world.players.get(&id))
            .map(|p| p.account.clone())
    }

    /// Whether an unsafe death's losses are held for the player to reclaim (a grave) rather
    /// than dropped on the ground.
    fn death_holds_losses(&self, _death: &PlayerDeath) -> bool {
        false
    }

    /// Capture game-owned recovery routing at the fatal hit, before item removal.
    /// The default holds or drops by [`WorldRules::death_holds_losses`].
    fn death_recovery_policy(
        &self,
        _world: &World,
        _id: u32,
        death: &PlayerDeath,
    ) -> crate::death::DeathRecoveryPolicy {
        crate::death::DeathRecoveryPolicy {
            hold_losses: self.death_holds_losses(death),
            held_location: None,
            held_sources: Vec::new(),
            source_routes: Vec::new(),
            kept_source_routes: Vec::new(),
            ground: None,
            discard: Vec::new(),
        }
    }

    /// What a lost item drops as: (item, quantity).
    fn lost_item_drop(&self, _world: &World, _death: &PlayerDeath, item: &DeathItem) -> (i32, i64) {
        (item.item, item.qty)
    }

    /// What a player's death sets off as the death animation starts (Retribution).
    fn death_effects(
        &self,
        _world: &mut World,
        _rng: &mut Mulberry32,
        _frame: &mut Frame,
        _id: u32,
        _killer: Option<EntityRef>,
        _tick: u64,
    ) {
    }
}

/// Game-selected response after a player's periodic status damage is applied.
/// Only queued actions matching this filter are removed; earned cooldowns and
/// unrelated work remain. The neutral default leaves all work running.
#[derive(Clone, Debug, Default)]
pub struct PlayerStatusHitPolicy {
    pub interrupt_weak_tasks: bool,
    pub actions: Option<kit_tasks::Interruption>,
}

/// The rules a game with combat sets: PvP policy, hit shaping and effects, active statuses
/// (prayers), weapon traits and spell formulas.
pub trait CombatRules: Send + Sync {
    /// A read-only game decision before a weapon change preserves or parks the saved spell.
    /// False clears both active and parked autocast selection; the neutral default retains it.
    fn retain_autocast_on_weapon_change(
        &self,
        _world: &World,
        _player: u32,
        _previous: Option<i32>,
        _next: Option<i32>,
    ) -> bool {
        true
    }

    /// Read-only game policy for advancing a player's periodic status clocks.
    fn player_status_tick_policy(
        &self,
        _world: &World,
        _player: u32,
    ) -> kit_combat::StatusTickPolicy {
        kit_combat::StatusTickPolicy::default()
    }

    /// Response to an applied periodic status hit, after the actions phase. The
    /// hit carries actual damage and remaining HP. This does not reset combat,
    /// movement, interfaces or the player's input clock.
    fn player_status_hit_policy(
        &self,
        _world: &World,
        _player: u32,
        _hit: &kit_combat::StatusHit,
    ) -> PlayerStatusHitPolicy {
        PlayerStatusHitPolicy::default()
    }

    /// Current resistance to new poison and venom applications. Existing statuses
    /// keep ticking; games decide resistance from actor data, equipment or other rules.
    fn poison_immunity(
        &self,
        _world: &World,
        _target: EntityRef,
    ) -> (bool, kit_combat::VenomImmunity) {
        (false, kit_combat::VenomImmunity::None)
    }

    /// Why `a` may not fight `b` where they stand (areas, level range); checked on the click
    /// and every tick of a running fight. The default reads the pack's zones.
    fn pvp_area_refusal(&self, world: &World, a: &Player, b: &Player) -> Option<&'static str> {
        crate::pvp::zone_refusal(world, a, b)
    }

    /// Why `a` may not start a fight with `b` (single-way combat, aggressor marks).
    fn pvp_initiation_refusal(
        &self,
        _world: &World,
        _a: &Player,
        _b: &Player,
        _tick: u64,
    ) -> Option<String> {
        None
    }

    /// Whether an attack from `a` on `b` marks `a` as the aggressor (and lets `b` hit back
    /// unmarked).
    fn pvp_marks_aggressor(&self, _world: &World, _a: &Player, _b: &Player, _tick: u64) -> bool {
        false
    }

    /// Named specials' rules on rolled hitsplats (cascades, per-hit minimums and caps, and
    /// which hits burn).
    fn shape_special_hits(
        &self,
        _special: &Special,
        _ammo: Option<i32>,
        _hits: &mut [HitEvaluation],
        _rng: &mut Mulberry32,
    ) {
    }

    /// The drain counter total that costs a player one point of the status skill.
    fn status_drain_resistance(&self, _p: &Player) -> i64 {
        // The base resistance with no gear.
        60
    }

    /// A player's status points ran out with statuses on: they all go off.
    fn statuses_depleted(&self, world: &mut World, id: u32) {
        let tick = world.tick;
        let c = world.content.player(id);
        c.prayer_drain = 0;
        if !c.prayers.is_empty() || c.quick_prayers_enabled {
            c.set_active_statuses(Vec::new(), tick);
            c.quick_prayers_enabled = false;
            crate::services::send_combat_state(world, id);
        }
    }

    /// The (speed, range) of the worn weapon's profile in style `slot`.
    fn equip_traits(
        &self,
        rules: &SimRules,
        profile: &Weapon,
        style: &WeaponStyle,
        _slot: usize,
        worn: Option<&Worn>,
    ) -> (i32, i32) {
        crate::equip::default_traits(rules, profile, style, worn)
    }

    /// A combat spell's base max hit before gear.
    fn spell_max_hit(&self, _roll: &dyn SpellRoll, _spell: i32, _magic: i64, base: i64) -> i64 {
        base
    }

    /// Why `spell` may not target `on` (checked before levels and runes).
    fn spell_target_refusal(
        &self,
        _world: &World,
        _player: u32,
        _spell: &Spell,
        _on: On,
    ) -> Option<Refusal> {
        None
    }

    /// Why `spell` is still locked for `player` on `on`, past the pack's unlock requirements.
    fn spell_unlock_refusal(
        &self,
        _world: &World,
        _player: u32,
        _spell: &Spell,
        _on: On,
    ) -> Option<Refusal> {
        None
    }

    /// A spell was cast and paid for.
    fn spell_cast(&self, _world: &mut World, _player: u32, _spell: i32, _on: On) {}

    /// A weapon's built-in spell max hit at a Magic level: its formula, else a third of Magic.
    fn builtin_spell_max_hit(&self, staff: &PoweredStaff, magic: i64) -> i64 {
        let level = magic.max(1);
        staff.max_hit.map_or(level / 3, |f| f.at(level))
    }

    /// The caster's animation for a spell, with or without a staff (or its autocast attack).
    fn cast_anim(
        &self,
        _rules: &SimRules,
        spell: &Spell,
        magic_weapon: bool,
        autocast_attack: Option<i64>,
    ) -> i64 {
        let own = spell.cast_anim.filter(|&a| a >= 0);
        let staff = spell.staff_cast_anim.filter(|_| magic_weapon);
        staff.or(own).or(autocast_attack).unwrap_or(-1)
    }

    /// An accepted attack was launched. Games may capture immutable attribution
    /// or engagement state before later impacts and actor retirement.
    fn attack_launched(&self, _world: &mut World, _attack: &kit_combat::Attack, _tick: u64) {}

    /// A spell without a hit is still cast through combat at a player (its pack entry, `raw`).
    fn player_utility_spell(&self, _raw: &serde_json::Value) -> bool {
        false
    }

    /// `caster`'s spell `spell` landed on player `target`, after the tick's hits.
    fn player_spell_landed(&self, _world: &mut World, _caster: u32, _target: u32, _spell: i32) {}

    /// What an applied hit does besides the damage, through kit-combat's hit effects hook.
    fn hit_effects(
        &self,
        _host: HitHost<'_>,
        _combat: &mut CombatWorld,
        _rng: &mut Mulberry32,
        _hit: &AppliedHit,
        _out: &mut TickOutput,
    ) {
    }
}

/// The combat rules of a game that sets none.
#[derive(Clone, Copy, Debug, Default)]
pub struct NeutralCombat;
impl CombatRules for NeutralCombat {}

/// The rules of a game that sets none: any pack boots with them.
#[derive(Clone, Copy, Debug, Default)]
pub struct DefaultRules;
impl WorldRules for DefaultRules {}

/// The default rules, shared.
pub fn default_rules() -> SharedRuleset {
    Arc::new(DefaultRules)
}

/// The combat rules a game plays by.
pub fn combat_rules(r: &dyn WorldRules) -> &dyn CombatRules {
    r.combat().unwrap_or(&NeutralCombat)
}

/// What a spell formula may read mid-roll: the world, pack providers, the caster and the NPC
/// target. Holding `world()` across `provider()` panics.
pub trait SpellRoll {
    fn world(&self) -> Ref<'_, World>;
    fn provider(
        &self,
        provider: crate::providers::Provider,
        args: &[serde_json::Value],
    ) -> Option<serde_json::Value>;
    fn attacker(&self) -> Option<u32>;
    fn npc_target(&self) -> Option<u32>;
}

pub type SharedRuleset = Arc<dyn WorldRules>;
