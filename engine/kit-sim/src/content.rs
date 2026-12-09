//! The content hooks: every point where the TypeScript server calls the script registry, the
//! gamemode or an interface. [`crate::KitContent`] runs a kit pack here; [`NoContent`] does
//! nothing. Content sends nothing directly: it queues through [`crate::ContentState`], which the
//! broadcast phase flushes.

use kit_core::Lethal;
use kit_core::TickContext;
use kit_protocol::wire::Intent;
use serde_json::Value as Json;

use crate::death::PlayerDeath;
use crate::social::Rank;
use crate::world::World;

// Defensive wire-plan bounds, independent of any game's items or message text.
const MAX_DROP_ALTERNATIVES: usize = 4_096; // format: maximum alternatives in one reward choice
pub(crate) const MAX_PLAN_MESSAGE_UNITS: usize = 1_000; // format: UTF-16 units in a plan's optional message

/// A read-only game plan for one stack from a rolled NPC reward batch.
#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NpcDropChoice {
    pub source: usize,
    pub item_ids: Vec<i32>,
    pub quantity: i64,
}

pub(crate) fn valid_drop_choices(choices: &[NpcDropChoice], drops: &[kit_ground::Drop]) -> bool {
    choices.len() <= drops.len()
        && choices.iter().enumerate().all(|(i, choice)| {
            choice.source < drops.len()
                && (i == 0 || choices[i - 1].source < choice.source)
                && choice.quantity > 0
                && choice.quantity <= drops[choice.source].quantity
                && (1..=MAX_DROP_ALTERNATIVES).contains(&choice.item_ids.len())
                && choice.item_ids.iter().all(|id| *id > 0)
        })
}

#[derive(Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GroundPickupPlan {
    pub limit: i64,
    #[serde(default)]
    pub discard_excess: bool,
    pub discard_message: Option<String>,
    pub storage: Option<crate::pickup_storage::StoragePlan>,
}
impl GroundPickupPlan {
    pub fn valid(&self) -> bool {
        (0..=kit_items::MAX_STACK).contains(&self.limit)
            && self
                .storage
                .as_ref()
                .is_none_or(|s| s.valid() && s.quantity <= self.limit)
            && self.discard_message.as_ref().is_none_or(|text| {
                self.discard_excess
                    && !text.is_empty()
                    && text.encode_utf16().count() <= MAX_PLAN_MESSAGE_UNITS
                    && !text.contains('\0')
            })
    }
}

/// Known applied damage groups stable accounts in first-contribution order.
/// Unattributed entries precede them, without a player or invented style.
#[derive(Clone, Debug, Default)]
pub struct NpcDamageContribution {
    /// Internal stable provenance, never exposed as a connection ID.
    pub account: Option<String>,
    pub player: Option<u32>,
    pub damage: i64,
    /// Damage dealt by melee, ranged and magic attacks, respectively.
    pub attack_damage: [i64; 3],
}

#[derive(Clone, Debug, Default)]
pub struct NpcDeathFacts {
    pub primary_damage_account: Option<String>,
    pub contributions: Vec<NpcDamageContribution>,
    /// Current in-world player of the highest-damage account (first on ties).
    /// Unknown/removed winners remain unbound instead of promoting a runner-up.
    pub primary_damage_player: Option<u32>,
    /// Bound to the account that supplied the recorded fatal damage, not a reused ID.
    pub final_hit_player: Option<u32>,
    pub final_hit_attack_type: Option<kit_core::AttackType>,
}

/// Why an NPC is considering or retaining a player target.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NpcTargetReason {
    Aggression,
    Retaliation,
    Attack,
}
impl NpcTargetReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Aggression => "aggression",
            Self::Retaliation => "retaliation",
            Self::Attack => "attack",
        }
    }
}

/// Called by the pipeline at the content call points. Every method has a no-op
/// default so an engine with no pack runs the content-free game.
pub trait Content {
    /// Adjust a native award before it is committed. Receipted content rewards
    /// must freeze their own policy decision with the earning transaction.
    fn skill_xp_award(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _skill: usize,
        base: f64,
        _source: &str,
    ) -> f64 {
        base
    }
    fn combat_xp_award(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        player: u32,
        skill: usize,
        base: f64,
        _facts: Json,
    ) -> f64 {
        self.skill_xp_award(world, ctx, player, skill, base, "combat")
    }
    /// Read-only incoming-hit policy. Zero leaves ordinary lethal damage intact.
    fn minimum_combat_hitpoints(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
    ) -> i32 {
        0
    }
    /// Freeze a read-only evasion decision for a rolled player-to-NPC attack.
    /// Launch costs remain paid; true clears damage and on-hit successes.
    #[allow(clippy::too_many_arguments)]
    fn npc_attack_evaded(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _npc: u32,
        _kind: kit_core::AttackType,
        _distance: i32,
        _weapon: i32,
    ) -> bool {
        false
    }
    /// Definition caches used by authoritative geometry validation during replication.
    fn location_data(&mut self) -> Option<&mut crate::dispatch::Data> {
        None
    }

    /// Rehydrate host-derived state before inputs, routing or movement read it.
    fn on_prepare_tick(&mut self, _world: &mut World, _ctx: &mut TickContext) {}

    /// Reconcile content-owned NPCs after lifecycle updates, before any NPC walks.
    fn on_before_npc_movement(&mut self, _world: &mut World, _ctx: &mut TickContext) {}

    /// Validate queued content movement after inputs and NPC lifecycle updates.
    fn on_before_movement(&mut self, _world: &mut World, _ctx: &mut TickContext) {}

    /// World entry, after the player exists and its save is applied (`enterWorld`: gamemode
    /// handshake hooks, the login interfaces, varps and varbits, `player:login`).
    fn on_login(&mut self, _world: &mut World, _ctx: &mut TickContext, _player: u32) {}

    /// Connection loss, before lock/combat logout eligibility is evaluated.
    fn on_disconnect(&mut self, _world: &mut World, _ctx: &mut TickContext, _player: u32) {}

    /// Logout or orphan expiry, before the player is removed (`player:logout`).
    fn on_logout(&mut self, _world: &mut World, _ctx: &mut TickContext, _player: u32) {}

    /// A client intent the engine does not handle itself (ops, item use, interface ops,
    /// resumes). `Err` says why it was refused; the envelope's receipt carries it.
    fn on_message(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _intent: &Intent,
    ) -> Result<(), String> {
        Err("no content".into())
    }

    /// A public, friends chat or private line: `Err` refuses it (a mute); `Ok` carries the
    /// line as content rewrote it (a filter), if it did, and the speaker's player type
    /// (`getPlayerTypes`: the last entry; an admin shows the moderator crown).
    fn on_public_chat(
        &mut self,
        world: &mut World,
        _ctx: &mut TickContext,
        player: u32,
        _text: &str,
    ) -> Result<(Option<String>, i64), String> {
        Ok((None, default_player_type(world, player)))
    }

    /// The text of phrase `phrase` with `args` (`resolveChatPhrase`); `None` refuses it.
    fn resolve_chat_phrase(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _phrase: u32,
        _args: &[i32],
    ) -> Option<String> {
        None
    }

    /// The rank a `::` command's binding requires, or `None` when no binding has the name.
    fn command_rank(&mut self, _command: &str) -> Option<Rank> {
        None
    }

    /// Runs a `::` command the player's rank allows.
    fn on_command(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        command: &str,
        _args: &[String],
    ) -> Result<(), String> {
        Err(format!("no command ::{command}"))
    }

    /// A walk click before the engine routes it (`onWalk`); true consumes it, as a boat's
    /// helm turns a sea click into a heading.
    fn on_walk(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _to: (i32, i32),
    ) -> bool {
        false
    }

    /// Player input that interrupts weak scripts: a walk click (`interruptPlayerInput`).
    fn on_interrupt(&mut self, _world: &mut World, _ctx: &mut TickContext, _player: u32) {}

    /// A hit from another player closes the target's interruptible interfaces.
    fn close_interruptible(&mut self, _world: &mut World, _ctx: &mut TickContext, _player: u32) {}

    /// Per player in PID order at the start of its movement step (`processTimersAndQueue`).
    fn on_player_queue(&mut self, _world: &mut World, _ctx: &mut TickContext, _player: u32) {}

    /// The scripts phase (`scriptRuntime.queueTick` and `scriptScheduler.process`).
    fn on_tick(&mut self, _world: &mut World, _ctx: &mut TickContext) {}

    /// The post_scripts and scheduled_scripts phases (`scriptScheduler.process` again).
    fn on_scheduled(&mut self, _world: &mut World, _ctx: &mut TickContext) {}

    /// Per player in post_effects (`gamemode.onPlayerTick`, account summary, play time).
    fn on_player_tick(&mut self, _world: &mut World, _ctx: &mut TickContext, _player: u32) {}

    /// An in-range attack intent before cooldown/payment; may alter the live
    /// encounter. Preparation revalidates the actors after this callback.
    fn on_combat_attempt(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _attack: &kit_combat::Attack,
        _manual: bool,
    ) {
    }

    /// Read-only paid-launch delay policy; the combat host owns all chance draws.
    fn combat_attack_delay_proc(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
    ) -> Option<(f64, u32, i32)> {
        None
    }

    /// Read-only movement-energy drain; the impact host owns the RNG draw.
    fn combat_target_run_energy_drain(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
    ) -> Option<(f64, i64)> {
        None
    }

    /// Read-only target skill drain; the impact host owns the RNG draw.
    fn combat_target_skill_drain(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
    ) -> Option<(f64, usize, i64)> {
        None
    }

    /// Read-only healing declaration; the impact host owns the RNG draw.
    fn combat_life_leech(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
    ) -> Option<(f64, f64)> {
        None
    }

    /// Read-only chance declaration; the rolling host owns the RNG draw.
    fn combat_accuracy_proc(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
    ) -> Option<(f64, kit_combat::Proc)> {
        None
    }

    /// Detached game-owned facts captured once before rolling or payment.
    fn combat_launch_context(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
    ) -> Option<Json> {
        None
    }

    fn combat_damage_bonus_percent(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
    ) -> f64 {
        0.0
    }

    fn adjust_combat_max_hit(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
        max_hit: i64,
    ) -> i64 {
        max_hit
    }

    fn combat_damage_range(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
        min: i64,
        max: i64,
    ) -> (i64, i64) {
        (min, max)
    }

    fn adjust_combat_damage_roll(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
        _damage: &mut i64,
        _max_hit: &mut i64,
    ) {
    }

    fn adjust_combat_attack_roll(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
        roll: i64,
    ) -> i64 {
        roll
    }

    fn adjust_combat_defence_level(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
        level: i32,
    ) -> i32 {
        level
    }

    fn adjust_combat_hit(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _facts: Json,
        _hit: &mut kit_combat::HitEvaluation,
    ) {
    }

    /// An attack passed payment and enqueued its hits this phase. Notification
    /// runs after native effects commit, even when the attack misses.
    fn on_combat_attack(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _attack: &kit_combat::Attack,
    ) {
    }

    /// Applied native hit notification, after HP/death state and presentation commit.
    fn on_combat_hit(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _hit: &kit_combat::AppliedHit,
        _equipment: Json,
    ) {
    }

    /// Map a rolled reward once before persisting the NPC death. The beneficiary
    /// is the bound primary-damage account; quantity and ownership stay native.
    /// None suppresses this reward. Default content preserves all item IDs.
    fn npc_drop_item(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _npc_type: i64,
        item: i32,
        _recipient: Option<u32>,
    ) -> Option<i32> {
        Some(item)
    }

    /// Plan the complete mapped batch before native selection and persistence.
    /// None preserves it; an empty plan suppresses it. Invalid plans refuse it.
    fn npc_drop_choices(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _npc_type: i64,
        _drops: &[kit_ground::Drop],
        _recipient: Option<u32>,
    ) -> Option<Vec<NpcDropChoice>> {
        None
    }

    /// Feedback cannot alter selected loot. Reads include previous pending
    /// deaths, excluding this batch. Delivered once after its persistence.
    fn npc_drop_feedback(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _npc_type: i64,
        _drops: &[kit_ground::Drop],
        _selected: &[kit_ground::Drop],
        _recipient: Option<u32>,
    ) -> Option<String> {
        None
    }

    /// An NPC started dying. Credit facts are captured before the damage ledger
    /// is cleared; callbacks may replace the corpse without changing attribution.
    #[allow(clippy::too_many_arguments)]
    fn on_npc_death(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _npc: u32,
        _final_hit: u32,
        _credited: u32,
        _final_hit_type: Option<kit_core::AttackType>,
        _facts: &NpcDeathFacts,
    ) {
    }

    /// A player's death sequence ended: lost items that go to a grave rather than the ground
    /// (`deathRecovery.addLosses`), then `gamemode.onPlayerRespawn`.
    fn on_player_respawn(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _death: &PlayerDeath,
    ) {
    }

    /// Read-only selection of conditional recovery state before losses leave the
    /// player. Null retains the existing disposition; errors retry the death.
    fn player_death_recovery_plan(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _death: &PlayerDeath,
        _losses: Json,
    ) -> Result<Json, String> {
        Ok(Json::Null)
    }

    /// After movement, per player in PID order (`ZoneTriggerService.processAfterMovement`):
    /// zone and region transitions. `before` is the tile before this tick's movement, `steps`
    /// the tiles stepped through.
    fn on_player_moved(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _before: (i32, i32, i32),
        _steps: &[(i32, i32, i32)],
        _teleported: bool,
    ) {
    }

    /// A lethal hit on an NPC, before it lands (`runNpcPreDeath`). `hit` is the event's `hit`.
    fn on_npc_pre_death(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _npc: u32,
        _killer: Option<u32>,
        _hit: Json,
    ) -> Lethal {
        Lethal::Allow
    }

    /// An NPC's prepared attack on a player (`runNpcAttack`); true drops it.
    fn on_npc_attack(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _npc: u32,
        _target: u32,
        _attack: Json,
    ) -> bool {
        false
    }

    /// An accurate player spell dealt damage to an NPC (`runNpcMagicHit`).
    fn on_npc_magic_hit(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _npc: u32,
        _spell: i32,
        _damage: i64,
    ) {
    }

    /// The rune sources a cast draws on (`getSpellSupplies`, `filterSpellEquipment`,
    /// `getStaffNegatedRunes`); `None` keeps the inventory and the engine's staff table.
    fn spell_sources(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
    ) -> Option<crate::magic::Sources> {
        None
    }

    /// Read-only selection of raw resource costs before allocation.
    fn spell_costs(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _spell: i32,
        costs: &[(i32, i64)],
        _sources: &crate::magic::Sources,
    ) -> Result<Vec<(i32, i64)>, crate::magic::Refusal> {
        Ok(costs.to_vec())
    }

    /// Pays a checked bill through content's declared atomic payment plan: `Some(false)`
    /// refuses the cast, `None` (no plan and no provider) pays it from the inventory.
    /// `validate` re-checks the cast target before the payment is published.
    #[allow(clippy::too_many_arguments)]
    fn pay_spell(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _spell: i32,
        _against_player: bool,
        _bill: &[(i32, i64)],
        _details: Json,
        _validate: &mut dyn FnMut(&mut World) -> bool,
    ) -> Option<bool> {
        None
    }

    /// A powered weapon's built-in spell charge through content's declared payment plan;
    /// anything but `Some(true)` refuses the cast for lack of charges.
    fn pay_powered(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _weapon: i32,
        _validate: &mut dyn FnMut(&mut World) -> bool,
    ) -> Option<bool> {
        None
    }

    /// Content-owned energy change after ordinary movement. None retains the
    /// native ruleset. Implementations return a bounded native-unit delta.
    fn player_movement_energy(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _running_steps: usize,
        _weight_grams: i32,
    ) -> Option<i32> {
        None
    }

    /// Read-only running permission at movement/reservation time. Refusal walks
    /// an existing path without altering the requested run toggle/path intent.
    fn player_run_allowed(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
    ) -> bool {
        true
    }

    /// Read-only NPC/player permission. Refusal excludes acquisition/retaliation,
    /// retires an existing pursuit and prevents a new launch. Already committed
    /// delayed hits retain their captured authority. Native implementations are trusted.
    fn npc_target_allowed(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _npc: u32,
        _player: u32,
        _reason: NpcTargetReason,
    ) -> bool {
        true
    }

    /// Read-only `getNpcAttackFailure` on input and before every new player/NPC
    /// launch. A string refuses (empty is silent); `None` retains native rules.
    fn player_npc_attack_failure(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _player: u32,
        _npc: u32,
        _kind: kit_core::AttackType,
        _spell: Option<i32>,
    ) -> Option<String> {
        None
    }

    /// `gamemode.canAttackPlayer`: a refusal message (empty for a silent one), `None` allows.
    fn player_attack_failure(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _attacker: u32,
        _target: u32,
    ) -> Option<String> {
        None
    }

    /// An engine provider member's (`crate::providers`) return value, or `None` when the pack
    /// has no such member. Pure lookups; runs inside the combat roll too.
    /// Read-only sandbox provider evaluation. Native implementations remain trusted.
    fn policy_provider_call(
        &mut self,
        world: &mut World,
        ctx: &mut TickContext,
        provider: crate::providers::Provider,
        args: &[Json],
    ) -> Option<Json> {
        self.provider_call(world, ctx, provider, args)
    }

    fn provider_call(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _provider: crate::providers::Provider,
        _args: &[Json],
    ) -> Option<Json> {
        None
    }

    /// A gamemode hook's return value (`hooks.gamemode.<hook>(...args)`); `None` when the
    /// gamemode does not define it.
    fn gamemode_call(
        &mut self,
        _world: &mut World,
        _ctx: &mut TickContext,
        _hook: &str,
        _args: &[Json],
    ) -> Option<Json> {
        None
    }

    /// Content-held state the world cannot see, for the state root.
    fn digest(&mut self) -> String {
        String::new()
    }

    /// The sandbox's handle counters (binding, function, script), for a snapshot.
    fn counters(&mut self) -> [u64; 3] {
        [0; 3]
    }

    /// Continues an earlier sandbox's handle counters (a new content epoch).
    fn continue_counters(&mut self, _counters: [u64; 3]) {}

    /// Shared content after snapshot restoration, before any player reattachment.
    fn on_world_reattach(&mut self, _world: &mut World, _ctx: &mut TickContext) {}

    /// A player already in the world when a new content epoch starts: content sees
    /// `player:reattach`, never a second `player:login`.
    fn on_reattach(&mut self, _world: &mut World, _ctx: &mut TickContext, _player: u32) {}

    /// The operator console's shared loc edit, applied through this content's host data.
    fn operator_loc(
        &mut self,
        world: &mut World,
        tick: u64,
        action: &kit_protocol::wire::OperatorAction,
    ) -> Result<Json, String> {
        let mut data = crate::dispatch::Data::default();
        let mut host = crate::dispatch::WorldHost {
            world,
            data: &mut data,
            tick,
            cycling: None,
        };
        host.operator_loc(action)
    }

    /// Drops the operator console's loc edits (a boot: the cache carries them now); how many.
    fn clear_operator_locs(&mut self, world: &mut World, tick: u64) -> usize {
        let mut data = crate::dispatch::Data::default();
        let mut host = crate::dispatch::WorldHost {
            world,
            data: &mut data,
            tick,
            cycling: None,
        };
        host.clear_operator_locs()
    }
}

pub(crate) fn is_admin(world: &World, player: u32) -> bool {
    (world.players.get(&player)).is_some_and(|p| p.rank >= Rank::Admin)
}

/// The rules' admin player type for admins, else 0 (normal).
pub(crate) fn default_player_type(world: &World, player: u32) -> i64 {
    if is_admin(world, player) {
        world.rules.ids.chat.admin_player_type
    } else {
        0
    }
}

pub struct NoContent;

impl Content for NoContent {}

#[cfg(test)]
mod drop_plan_tests {
    use super::*;
    #[test]
    fn native_ground_pickup_plans_validate_discard_contract_and_utf16_bounds() {
        let read = |v| serde_json::from_value::<GroundPickupPlan>(v);
        assert!(read(serde_json::json!({"limit":0})).unwrap().valid());
        assert!(!read(serde_json::json!({"limit":-1})).unwrap().valid());
        assert!(read(serde_json::json!({"limit":2,"owner":1})).is_err());
        assert!(
            !read(serde_json::json!({"limit":2,"discardMessage":"ignored"}))
                .unwrap()
                .valid()
        );
        assert!(read(
            serde_json::json!({"limit":2,"discardExcess":true,"discardMessage":"😀".repeat(500)})
        )
        .unwrap()
        .valid());
        assert!(!read(
            serde_json::json!({"limit":2,"discardExcess":true,"discardMessage":"😀".repeat(501)})
        )
        .unwrap()
        .valid());
    }
    #[test]
    fn native_batch_validation_rejects_quantity_amplification_and_duplicate_sources() {
        let drops = [kit_ground::Drop {
            item_id: 995,
            quantity: 3,
            owner: Some(1),
        }];
        let valid = NpcDropChoice {
            source: 0,
            item_ids: vec![995, 996],
            quantity: 2,
        };
        assert!(valid_drop_choices(std::slice::from_ref(&valid), &drops));
        assert!(valid_drop_choices(&[], &drops));
        for choice in [
            NpcDropChoice {
                source: 1,
                ..valid.clone()
            },
            NpcDropChoice {
                quantity: 4,
                ..valid.clone()
            },
            NpcDropChoice {
                quantity: 0,
                ..valid.clone()
            },
            NpcDropChoice {
                item_ids: vec![],
                ..valid.clone()
            },
            NpcDropChoice {
                item_ids: vec![0],
                ..valid.clone()
            },
            NpcDropChoice {
                item_ids: vec![995; 4097],
                ..valid.clone()
            },
        ] {
            assert!(!valid_drop_choices(&[choice], &drops));
        }
        assert!(!valid_drop_choices(&[valid.clone(), valid], &drops));
    }
}
