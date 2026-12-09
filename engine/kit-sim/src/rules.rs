//! Content data the world is handed: what a fresh player looks like and the NPCs at genesis.
//! Loaded from the pack's rules.json.

use std::collections::BTreeMap;

use kit_combat::{AmmoRule, HitsplatIds, NpcCombatDef, RangedClass, Style, Traits, WeaponDef};
use kit_core::AttackType;
use kit_protocol::actor::ObserverIds;
use kit_protocol::players::{Appearance, AppearanceSchema};
use kit_protocol::wire::AnimSet;
use serde::{Deserialize, Serialize};

/// The (slot, items) pieces of a worn set, and the prayer bonus it adds.
pub type PrayerSet = (Vec<(usize, Vec<i32>)>, i32);

/// The world number players see when none is given: the client's default.
pub const DEFAULT_WORLD: i64 = 301;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SimRules {
    /// The world number players see (`--world`); `None` is [`DEFAULT_WORLD`].
    #[serde(skip)]
    pub world_number: Option<i64>,
    /// Words masked in chat and refused in names (the pack's `bad-words.json`).
    #[serde(skip)]
    pub words: std::sync::Arc<crate::words::Words>,
    /// Where a player without a saved location enters (`getSpawnLocation`).
    pub spawn: Tile,
    /// Item, var and skill rules for the player record.
    #[serde(skip)]
    pub items: kit_items::Rules,
    skills: Option<SkillsJson>,
    equipment: Option<EquipmentJson>,
    /// Melee combat data: hitsplat ids and a fresh player's unarmed attack.
    pub combat: CombatRules,
    /// Per NPC type: combat profile, animations, ops (filled from `npcTypes`).
    #[serde(skip)]
    pub npc_types: BTreeMap<i64, NpcType>,
    /// Authored per-type defaults shared by genesis and scripted NPC spawns.
    #[serde(skip)]
    pub npc_spawn_types: BTreeMap<i64, NpcSpawn>,
    /// Every cache NPC type's ops and transforms, when a cache is loaded (clicks resolve by it).
    #[serde(skip)]
    pub npc_ops: BTreeMap<i64, kit_cache::NpcType>,
    /// The largest NPC footprint in the whole spawn set (widens NPC region searches).
    pub max_npc_size: i32,
    /// A player's appearance before any save or equipment.
    pub appearance: Appearance,
    /// The appearance block's layout; `None` is OSRS and is not sent to clients.
    pub appearance_schema: Option<AppearanceSchema>,
    /// Engine systems the game turns on (`features`); all on by default.
    pub features: Features,
    /// Player sync's view distance and adds per frame; `None` is 15 and 40.
    pub player_sync: Option<kit_protocol::players::SyncLimits>,
    /// NPC sync's view distance and local cap; `None` is 15 and 255.
    pub npc_sync: Option<kit_protocol::npcs::NpcSyncLimits>,
    pub anim: AnimSet,
    pub health_bar_def: i64,
    pub health_bar_width: i64,
    pub hitpoints: i64,
    pub timers: Timers,
    /// Milliseconds per tick a new world starts with (`None` is 600); a running world keeps
    /// the value in its `world_state` row.
    pub tick_ms: Option<u64>,
    /// Tiles per tick walking and running.
    pub movement: kit_world::Speeds,
    /// The sound a wear op plays (`equipSounds`); none without the table.
    pub equip_sounds: EquipSounds,
    /// The text of player op 1 (attack) inside PvP zones (`pvpAttackOp`); none offers no op.
    pub pvp_attack_op: Option<String>,
    /// The ruleset's own data (rules.json `ruleset`), which the engine never reads.
    pub ruleset: serde_json::Value,
    /// Pack files the ruleset reads (`rulesetFiles`), so the pack's data hash covers them.
    #[serde(rename = "rulesetFiles")]
    pub ruleset_file_names: Vec<String>,
    /// Those files, parsed when content loads.
    #[serde(skip)]
    pub ruleset_files: BTreeMap<String, serde_json::Value>,
    /// What the ruleset made of `ruleset` and its files when content loaded
    /// ([`crate::WorldRules::load`]).
    #[serde(skip)]
    pub ruleset_data: Option<std::sync::Arc<dyn std::any::Any + Send + Sync>>,
    /// `[VARP_DEATH_SUPPLY_PILE, DEATH_SUPPLY_PILE_MASK]`: the setting that turns supply
    /// piles off when its bit is set.
    pub death_supply_pile: (u32, i64),
    /// Game ids: skills, slots, vars, interfaces, items (the pack's `ids`).
    pub ids: crate::ids::Ids,
    /// Tunables: container sizes, combat constants, timers and caps (the pack's `constants`).
    pub constants: Constants,
    /// Queued player actions (the pack's `actions`).
    pub actions: ActionRules,
    /// What content resolved per account (keyed by `account_key`) where it differs from the
    /// fresh-player defaults above.
    #[serde(skip)]
    pub accounts: BTreeMap<String, AccountRules>,
    /// Per item: ground and death rules (filled from `items`).
    #[serde(skip)]
    pub item_rules: BTreeMap<i32, ItemRules>,
    /// Resolved NPC drop tables by type (filled from `dropTables`).
    #[serde(skip)]
    pub drop_tables: BTreeMap<i64, kit_ground::Table>,
    /// The nested drop tables (filled from `dropRules`).
    #[serde(skip)]
    pub drop_rules: Option<kit_ground::DropRules>,
    /// Every static ground spawn in registration order (filled from `groundStatics`).
    #[serde(skip)]
    pub ground_statics: Vec<kit_ground::StaticSpawn>,
    /// The pack's spells by id (its `spellData` provider).
    #[serde(skip)]
    pub spells: BTreeMap<i32, crate::magic::Spell>,
    /// Staves and combination runes (its `runeData` provider).
    #[serde(skip)]
    pub runes: crate::magic::RuneRules,
    /// Multi-combat, wilderness and PvP geography (the pack's `areas.json`).
    #[serde(skip)]
    pub areas: crate::pvp::Areas,
    /// Powered staves' built-in spells by weapon (`getAllPoweredStaffSpellData`).
    #[serde(skip)]
    pub powered_staves: BTreeMap<i32, crate::magic::PoweredStaff>,
    /// Weapons' magic bonuses on NPCs in some areas (`getAreaWeaponBonuses`).
    #[serde(skip)]
    pub area_weapon_bonuses: BTreeMap<i32, crate::magic::AreaWeaponBonus>,
    /// A varbit that, while set, multiplies every ammo proc chance (the Kandarin hard diary).
    pub ammo_chance_boost: Option<(u32, f64)>,
    /// Worn items that spend charges while their wearer is in combat, by item.
    pub combat_charge_drains: BTreeMap<i32, ChargeDrain>,
    /// Worn-item costs triggered by positive applied combat damage, by item.
    pub damage_charge_drains: BTreeMap<i32, DamageChargeDrain>,
    /// Weapon combat profiles by item, 0 unarmed (`weaponData.getCombatProfiles`). Empty
    /// keeps each account's resolved `combat` rules.
    #[serde(skip)]
    pub weapon_profiles: BTreeMap<i32, crate::equip::Weapon>,
    /// Bonuses, requirements, speed and range of every wearable cache item.
    #[serde(skip)]
    pub worn: BTreeMap<i32, crate::equip::Worn>,
    /// Prayers by name (`prayers.getAll`).
    #[serde(skip)]
    pub prayers: BTreeMap<String, crate::combat::Prayer>,
    /// Worn sets that add to the prayer bonus (`prayers.getBonusSets`): one of each
    /// (slot, items) worn, and the bonus.
    #[serde(skip)]
    pub prayer_sets: Vec<PrayerSet>,
    /// Special attacks by weapon (`specialAttack.getAll`).
    #[serde(skip)]
    pub specials: BTreeMap<i32, crate::special::Special>,
    /// Hitless specials that act on the bar click, by weapon.
    #[serde(skip)]
    pub click_specials: BTreeMap<i32, crate::special::ClickSpecial>,
    /// Ranged weapons' ammo rules (`ammoData.getAmmoTable`).
    #[serde(skip)]
    pub ammo_weapons: BTreeMap<i32, WeaponJson>,
    /// Ava's devices by cape item: the recovery roll.
    #[serde(skip)]
    pub ammo_devices: BTreeMap<i32, kit_combat::AmmoRecovery>,
    /// The recovery roll with no device worn.
    #[serde(skip)]
    pub ammo_unequipped: kit_combat::AmmoRecovery,
    /// The projectile and launch graphic per ammo or thrown weapon.
    #[serde(skip)]
    pub ammo_projectiles: BTreeMap<i32, AmmoVisual>,
    /// Effects ammo rolls as it is fired (enchanted bolts), by ammo item.
    #[serde(skip)]
    pub ammo_effects: BTreeMap<i32, AmmoEffect>,
}

/// A roll ammo makes as it is fired: `chance` it procs, changing the shot's plan. What a
/// landed proc does is the ruleset's, read from `raw`.
#[derive(Clone, Debug, PartialEq)]
pub struct AmmoEffect {
    pub chance: f64,
    pub guaranteed_hit: bool,
    pub damage_multiplier: f64,
    /// Damage added: this share of the visible Ranged level.
    pub ranged_level_bonus: f64,
    /// The shot deals this share of the target's hitpoints, up to the cap.
    pub target_hitpoints: Option<(f64, i64)>,
    /// The chance against a player, when it differs from `chance`.
    pub pvp_chance: Option<f64>,
    /// NPC species and worn items that stop the proc (dragonfire protection).
    pub immune_species: Vec<String>,
    pub immune_worn: Vec<i32>,
    /// `rangedLevelBonus` in place of the usual against these NPC species (fiery targets).
    pub species_bonus: Option<(Vec<String>, f64)>,
    /// The pack's entry.
    pub raw: serde_json::Value,
}

impl AmmoEffect {
    pub fn from_json(e: &serde_json::Value) -> Self {
        let f = |k: &str| e[k].as_f64().unwrap_or(0.0);
        let strs = |v: &serde_json::Value| -> Vec<String> {
            (v.as_array().into_iter().flatten())
                .filter_map(|s| s.as_str().map(str::to_string))
                .collect()
        };
        Self {
            pvp_chance: e["pvpChance"].as_f64(),
            immune_species: strs(&e["immuneSpecies"]),
            immune_worn: (e["immuneWorn"].as_array().into_iter().flatten())
                .filter_map(|v| v.as_i64().map(|i| i as i32))
                .collect(),
            species_bonus: e["speciesBonus"].as_object().map(|_| {
                let b = &e["speciesBonus"];
                (
                    strs(&b["species"]),
                    b["rangedLevelBonus"].as_f64().unwrap_or(0.0),
                )
            }),
            chance: f("chance"),
            guaranteed_hit: e["guaranteedHit"] == true,
            damage_multiplier: e["damageMultiplier"].as_f64().unwrap_or(1.0),
            ranged_level_bonus: f("rangedLevelBonus"),
            target_hitpoints: e["targetHitpointsFraction"]
                .as_f64()
                .map(|v| (v, e["targetHitpointsCap"].as_i64().unwrap_or(i64::MAX))),
            raw: e.clone(),
        }
    }
}

/// rules.json `actions`.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ActionRules {
    /// Which queued actions player input cancels; none without the block.
    pub interruption: kit_tasks::Interruption,
}

/// The tunables a game sets (rules.json `constants`); a game without the block has none, all zero.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Constants {
    pub containers: kit_items::ContainerRules,
    pub combat: kit_combat::CombatConstants,
    pub ground: kit_ground::GroundRules,
    pub run_energy: kit_world::RunEnergyRules,
    pub attack: AttackConstants,
    pub pvp: PvpConstants,
    pub death: DeathConstants,
    pub social: SocialConstants,
    /// Special attack energy restored per regen interval (`timers.specialRegen`).
    pub special_regen_percent: i64,
    /// Ticks an instant special click stays queued.
    pub instant_special_ticks: u64,
    /// Ticks a trade request stays open.
    pub trade_request_ticks: u64,
}

/// Attack reach and speed defaults.
#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct AttackConstants {
    pub powered_staff_range: i32,
    /// A weapon without a speed.
    pub default_speed: i32,
    /// A ranged or powered staff weapon without a range.
    pub default_ranged_range: i32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct PvpConstants {
    pub skull_ticks: i64,
    /// Recent PvP combat holds an expiring skull this long.
    pub recent_pvp_ticks: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct DeathConstants {
    pub grave_ticks: i64,
    /// Lost items on the ground: private to the owner, then gone.
    pub drop_private_ticks: i64,
    pub drop_ticks: i64,
    /// A supply pile's private and total time.
    pub supply_pile_ticks: i64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct SocialConstants {
    pub max_friends: usize,
    pub max_ignores: usize,
    pub max_channel_members: usize,
    pub max_message_chars: usize,
    /// Public and friends chat lines allowed per window of ticks.
    pub chat_burst: usize,
    pub chat_window: u64,
    pub kick_ban_ticks: u64,
    /// Friendship is mutual: an add is a request the other side accepts by adding back.
    pub mutual_friends: bool,
}

/// A ranged shot's look: projectile, launch graphic (-1 none) and flight.
#[derive(Clone, Debug, PartialEq)]
pub struct AmmoVisual {
    pub projectile: i64,
    pub launch: i64,
    pub flight: crate::magic::Flight,
}

/// Tick counts the engine runs on, and the death animation.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Timers {
    pub death_anim: i64,
    /// Ticks of death animation before the respawn (`DEATH_ANIMATION_TICKS`).
    pub death_ticks: i64,
    /// `ACTIVE_COMBAT_TIMER_TICKS`: logout protection after being hit.
    pub active_combat: i64,
    /// `ORPHAN_MAX_TICKS`.
    pub orphan_max: u64,
    pub hitpoint_regen: i64,
    pub special_regen: i64,
    /// Every this many ticks a drained NPC combat stat regains a level (0: never).
    pub npc_stat_restore: i64,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AccountRules {
    pub appearance: Option<Appearance>,
    pub anim: Option<AnimSet>,
    pub combat: Option<CombatRules>,
    pub respawn: Option<Tile>,
}

/// One item's data-authored equipment, ground and death rules.
#[derive(Clone, Copy, Debug)]
pub struct ItemRules {
    /// Content-owned whole-point replacements for absent/hidden worn stats.
    /// Keys use the framework bonus columns; unlisted cache stats survive.
    pub worn_bonus_overrides: [Option<i32>; kit_core::bonus::COUNT],
    pub bank_state_stackable: bool,
    pub ground: kit_ground::ItemDef,
    pub weight_grams: i64,
    pub death_value: i64,
    pub death_tradeable: bool,
    pub always_kept: bool,
    pub destroyed_on_death: bool,
    pub death_supply: bool,
}

/// One NPC as spawned at genesis.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NpcSpawn {
    pub id: u32,
    pub type_id: i64,
    pub x: i32,
    pub y: i32,
    pub level: i32,
    pub size: i32,
    pub wander_radius: i32,
    pub turn_speed: i32,
    pub rot: i32,
    pub stationary: bool,
    pub aggressive: bool,
    pub hp: i64,
    pub hp_max: i64,
    pub health_bar_def: i64,
    pub health_bar_width: i64,
    pub aggression_search_delay: i64,
    pub respawn_delay: i64,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default)]
pub struct Tile {
    pub x: i32,
    pub y: i32,
    pub level: i32,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct SkillsJson {
    xp_table: Vec<i64>,
    max_real: i64,
    max_virtual: i64,
    max_xp: i64,
    hitpoints_cap: i64,
    min_level: Vec<i64>,
    /// Whole XP.
    initial_xp: Vec<i64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct EquipmentJson {
    slots: usize,
    ammo_slot: usize,
}

impl SimRules {
    pub fn world(&self) -> i64 {
        self.world_number.unwrap_or(DEFAULT_WORLD)
    }

    /// Whether the pack's areas give this world `flag`; false when no world number is set.
    pub fn world_has_flag(&self, flag: &str) -> bool {
        (self.world_number)
            .and_then(|n| self.areas.worlds.get(&n))
            .is_some_and(|flags| flags.iter().any(|f| f == flag))
    }

    /// Parses the rules JSON, building the kit-items rules from its `skills` and `equipment`.
    pub fn from_json(json: &serde_json::Value) -> Result<Self, serde_json::Error> {
        let mut rules: Self = serde_json::from_value(json.clone())?;
        if let Some(s) = rules.skills.take() {
            rules.items.skills = kit_items::SkillRules {
                xp_table: s.xp_table,
                max_real: s.max_real,
                max_virtual: s.max_virtual,
                max_xp: s.max_xp,
                hitpoints: 0,
                hitpoints_cap: s.hitpoints_cap,
                min_level: s.min_level,
                initial_xp: s.initial_xp.into_iter().map(|x| x * 10).collect(),
            };
        }
        if let Some(e) = rules.equipment.take() {
            rules.items.equipment_slots = e.slots;
            rules.items.ammo_slot = e.ammo_slot;
        }
        rules.items.containers = rules.constants.containers;
        let skills = &rules.ids.skills;
        rules.items.skills.hitpoints = skills.hitpoints;
        let count = rules.items.skills.initial_xp.len();
        (skills.check(count, rules.features.combat)).map_err(serde::de::Error::custom)?;
        Ok(rules)
    }
}

/// Engine systems a game may leave out (rules.json `features`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Features {
    /// The combat tick, NPC aggression, the PvP HUD and the combat panel state. Off, a game
    /// needs no combat skills, styles or weapon slot.
    pub combat: bool,
}

impl Default for Features {
    fn default() -> Self {
        Self { combat: true }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CombatRules {
    pub hitsplats: HitsplatJson,
    pub traits: TraitsJson,
    pub attack_anim: i64,
    pub block_anim: i64,
    pub melee_bonus_index: Option<u8>,
    pub auto_retaliate: bool,
    /// `computeEquipmentStatBonuses`: the worn equipment's fourteen bonuses.
    pub bonuses: Vec<i32>,
    /// Signed fractional parts; absent values are zero.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub bonus_milli: Vec<i32>,
    pub weapon: Option<WeaponJson>,
    /// The graphic played on the attacker with each attack.
    pub cast_graphic: Option<Graphic>,
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Graphic {
    pub id: i64,
    pub height: Option<i64>,
}

fn bool_is_false(value: &bool) -> bool {
    !*value
}

/// The wielded weapon's ranged class and ammo rule.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WeaponJson {
    pub id: i32,
    pub ranged_class: Option<String>,
    pub ammo: Option<AmmoJson>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AmmoJson {
    pub thrown: bool,
    pub compatible: Vec<i32>,
    /// 0 reads as 1.
    pub per_shot: u32,
    pub per_special_shot: u32,
    /// Explicit opt-in; otherwise a zero shot count means one.
    #[serde(skip_serializing_if = "bool_is_false")]
    pub special_without_ammo: bool,
    pub breaks: Vec<i32>,
    /// The chance a shot keeps its charge, for a weapon with a store.
    pub charge_keep_chance: Option<f64>,
    /// Ammo and charges the weapon holds itself, instead of a worn slot.
    pub store: Option<AmmoStore>,
    /// The weapon's own item-state charges are its ammo, fired as this item (revenant ether).
    pub charged: Option<i32>,
    /// Replace a state-charged weapon with this item after its final paid shot.
    /// Omitted leaves the original item and its zero-charge state in place.
    #[serde(
        deserialize_with = "depleted_item_id",
        skip_serializing_if = "Option::is_none"
    )]
    pub depleted_item_id: Option<i32>,
    /// Record actual state-backed ammunition spent in the item's lifetime
    /// counter, retaining its state through a configured depleted-item change.
    #[serde(
        deserialize_with = "track_charge_consumption",
        skip_serializing_if = "bool_is_false"
    )]
    pub track_charge_consumption: bool,
    /// Worn equipment can preserve primary ammunition independently of recovery.
    #[serde(
        deserialize_with = "ammo_preservation",
        skip_serializing_if = "Option::is_none"
    )]
    pub preserve: Option<ChargePreservation>,
    /// What an attack with no ammo left says, in place of the quiver message.
    pub no_ammo: Option<String>,
}

// A malformed saving condition must not erase the underlying ammunition bill.
fn ammo_preservation<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<ChargePreservation>, D::Error> {
    Ok(serde_json::from_value(serde_json::Value::deserialize(d)?).ok())
}

// A malformed optional successor must not discard the ammunition bill when
// the provider table is loaded. Retain the original zero-charge item instead.
fn depleted_item_id<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<i32>, D::Error> {
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(value
        .as_i64()
        .and_then(|n| i32::try_from(n).ok())
        .filter(|id| *id > 0))
}

fn track_charge_consumption<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<bool, D::Error> {
    Ok(serde_json::Value::deserialize(deserializer)? == serde_json::Value::Bool(true))
}

/// `charges` spent on entering combat and every `every_ticks` still in it; at none left the
/// item becomes `empty` (when given).
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChargeDrain {
    pub charges: i64,
    pub every_ticks: i64,
    pub empty: Option<i32>,
    /// Omitted drains the weapon slot's instance state.
    pub slot: Option<usize>,
    pub charge_source: ChargeDrainSource,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChargeDrainSource {
    #[default]
    Instance,
    ItemType,
}

/// One charge store billed after positive applied combat damage. Missing slot or
/// nonpositive cost disables the rule; malformed preservation never grants free charges.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DamageChargeDrain {
    pub slot: Option<usize>,
    pub charges: i64,
    pub empty: Option<i32>,
    pub charge_source: ChargeDrainSource,
    pub source: DamageChargeSource,
    pub preserve: Option<ChargePreservation>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DamageChargeSource {
    #[default]
    Any,
    Npc,
    Player,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ChargePreservation {
    pub slot: Option<usize>,
    pub items: Vec<i32>,
    pub chance: f64,
}

/// The toxic blowpipe's darts and scales: a content prop `{ [item]: id, [count]: n,
/// [charges]: n }` and what a shot says when one runs out.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AmmoStore {
    pub prop: String,
    pub item_key: String,
    pub count_key: String,
    pub charge_key: String,
    pub no_ammo: String,
    pub no_charges: String,
}

impl AmmoStore {
    /// (item, count, charges) held.
    pub fn read(&self, props: Option<&BTreeMap<String, serde_json::Value>>) -> (i32, i32, i32) {
        let v = props.and_then(|p| p.get(&self.prop));
        let n = |k: &str| v.and_then(|v| v[k].as_i64()).unwrap_or(0) as i32;
        (n(&self.item_key), n(&self.count_key), n(&self.charge_key))
    }
}

impl WeaponJson {
    pub fn def(&self) -> WeaponDef {
        let ranged_class = self.ranged_class.as_deref().map(|c| match c {
            "light" => RangedClass::Light,
            "heavy" => RangedClass::Heavy,
            _ => RangedClass::Standard,
        });
        let ammo = self.ammo.as_ref().map(|a| AmmoRule {
            thrown: a.thrown,
            compatible: a.compatible.clone(),
            per_shot: a.per_shot.max(1),
            per_special_shot: if a.special_without_ammo {
                0
            } else {
                a.per_special_shot.max(1)
            },
            break_without_roll: a.breaks.clone(),
            charge_keep: a.charge_keep_chance,
        });
        WeaponDef { ranged_class, ammo }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HitsplatJson {
    pub block: i32,
    pub damage: i32,
    pub damage_max: i32,
    pub poison: i32,
    pub poison_max: i32,
    pub venom: i32,
    pub burn: i32,
    /// The ids viewers see per raw hitsplat type, keyed by that type. Unlisted types show as
    /// themselves to everyone.
    pub observer: BTreeMap<i32, ObserverIds>,
}

impl HitsplatJson {
    pub fn observer(&self, style: i64) -> ObserverIds {
        let raw = style as i32;
        self.observer.get(&raw).copied().unwrap_or(ObserverIds {
            mine: raw.into(),
            other: raw.into(),
        })
    }
}

impl HitsplatJson {
    pub fn ids(&self) -> HitsplatIds {
        HitsplatIds {
            block: self.block,
            damage: self.damage,
            damage_max: self.damage_max,
            poison: self.poison,
            poison_max: self.poison_max,
            venom: self.venom,
            burn: self.burn,
        }
    }
}

/// `CombatAttackTraits` as the TypeScript server resolves them.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TraitsJson {
    #[serde(rename = "type")]
    pub kind: String,
    pub style: Option<String>,
    pub range_tiles: i32,
    pub speed_ticks: i32,
    pub weapon_id: Option<i32>,
}

pub(crate) fn attack_type(s: &str) -> AttackType {
    match s {
        "ranged" => AttackType::Ranged,
        "magic" => AttackType::Magic,
        _ => AttackType::Melee,
    }
}

impl TraitsJson {
    pub fn traits(&self) -> Traits {
        let style = self.style.as_deref().and_then(|s| match s {
            "accurate" => Some(Style::Accurate),
            "aggressive" => Some(Style::Aggressive),
            "controlled" => Some(Style::Controlled),
            "defensive" => Some(Style::Defensive),
            "rapid" => Some(Style::Rapid),
            "longrange" => Some(Style::Longrange),
            _ => None,
        });
        let mut t = Traits::new(
            attack_type(&self.kind),
            style,
            self.range_tiles,
            self.speed_ticks,
        );
        t.weapon = self.weapon_id;
        t
    }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NpcAnimations {
    pub attack: Option<i64>,
    pub defence: Option<i64>,
    pub death: Option<i64>,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NpcType {
    /// The `NpcCombatProfile`.
    pub combat: serde_json::Value,
    pub animations: NpcAnimations,
    /// Forced priorities of the animation sequences (attacks win over blocks).
    pub seq_priority: BTreeMap<String, i64>,
    /// The five op labels.
    pub options: Vec<Option<String>>,
    pub attack_speed: i32,
    pub combat_level: i32,
    pub aggression_radius: i32,
    pub aggression_tolerance_ticks: i32,
    /// Ticks from the death animation to the despawn (`estimateNpcDespawnDelayTicksFromSeq`).
    pub death_delay: i64,
    /// Passive health recovery cadence in world ticks; absent or nonpositive disables it.
    pub hitpoint_regen_ticks: Option<i64>,
    /// Drained-stat recovery cadence; absent inherits `timers.npcStatRestore`.
    /// Nonpositive explicitly disables recovery for this type.
    pub stat_restore_ticks: Option<i64>,
}

impl NpcType {
    pub fn seq_priority(&self, seq: i64) -> i64 {
        self.seq_priority
            .get(&seq.to_string())
            .copied()
            .unwrap_or(0)
    }

    pub fn attack_type(&self) -> AttackType {
        attack_type(self.combat["attackType"].as_str().unwrap_or("melee"))
    }

    /// Authored reach for this attack profile. Types without one keep their
    /// per-kind defaults; invalid declarations never turn into unlimited reach.
    pub fn attack_range(&self) -> i32 {
        self.combat["attackRange"]
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .filter(|&n| n > 0)
            .unwrap_or(match self.attack_type() {
                AttackType::Melee => 1,
                AttackType::Magic => 10,
                AttackType::Ranged => 7,
            })
    }

    /// Optional weighted alternatives; malformed entries are ignored. An invalid
    /// total falls back to the single-profile declaration.
    pub fn attack_choices(&self) -> Vec<kit_combat::AttackChoice> {
        let Some(rows) = self.combat["attackChoices"].as_array() else {
            return Vec::new();
        };
        let choices: Vec<_> = rows
            .iter()
            .filter_map(|row| {
                let kind = match row["attackType"].as_str()? {
                    "melee" => AttackType::Melee,
                    "magic" => AttackType::Magic,
                    "ranged" => AttackType::Ranged,
                    _ => return None,
                };
                let range = i32::try_from(row["attackRange"].as_i64()?)
                    .ok()
                    .filter(|&n| n > 0)?;
                let weight = if row.get("weight").is_none() {
                    1
                } else {
                    u32::try_from(row["weight"].as_u64()?)
                        .ok()
                        .filter(|&n| n > 0)?
                };
                let speed = if row.get("attackSpeed").is_none() {
                    self.attack_speed.max(1)
                } else {
                    i32::try_from(row["attackSpeed"].as_i64()?)
                        .ok()
                        .filter(|&n| n > 0)?
                };
                let priority = match row.get("priority") {
                    None => 0,
                    Some(value) => i32::try_from(value.as_i64()?).ok()?,
                };
                let avoid_protected = match row.get("avoidProtected") {
                    None => false,
                    Some(value) => value.as_bool()?,
                };
                let mut traits = kit_combat::Traits::new(kind, None, range, speed);
                if let Some(value) = row.get("maxHit") {
                    traits.npc_max_hit =
                        Some(i32::try_from(value.as_i64()?).ok().filter(|&n| n >= 0)?);
                }
                Some(kit_combat::AttackChoice {
                    traits,
                    weight,
                    priority,
                    avoid_protected,
                    maximum_health_percent: match row.get("maximumHealthPercent") {
                        None => None,
                        Some(value) => {
                            Some(u8::try_from(value.as_u64()?).ok().filter(|n| *n <= 100)?)
                        }
                    },
                    max_uses: match row.get("maxUses") {
                        None => None,
                        Some(value) => {
                            Some(u32::try_from(value.as_u64()?).ok().filter(|n| *n > 0)?)
                        }
                    },
                })
            })
            .collect();
        if choices.iter().map(|c| u64::from(c.weight)).sum::<u64>() > (1u64 << 32) {
            Vec::new()
        } else {
            choices
        }
    }
    /// What it takes of `damage` of type `kind`: npc-types `combat.damageTaken` holds the
    /// share per type (0 immune), floored.
    pub fn damage_taken(&self, kind: AttackType, damage: i64) -> i64 {
        let key = match kind {
            AttackType::Melee => "melee",
            AttackType::Ranged => "ranged",
            AttackType::Magic => "magic",
        };
        match self.combat["damageTaken"][key].as_f64() {
            Some(share) => (damage as f64 * share).floor() as i64,
            None => damage,
        }
    }

    /// The profile as kit-combat reads it, over `DEFAULT_NPC_COMBAT_PROFILE`.
    pub fn combat_def(&self) -> NpcCombatDef {
        let v = &self.combat;
        let g = |k: &str, d: i64| v.get(k).and_then(serde_json::Value::as_i64).unwrap_or(d) as i32;
        let o = |k: &str| {
            v.get(k)
                .and_then(serde_json::Value::as_i64)
                .map(|x| x as i32)
        };
        NpcCombatDef {
            attack_level: g("attackLevel", 1),
            strength_level: g("strengthLevel", 1),
            defence_level: g("defenceLevel", 1),
            magic_level: g("magicLevel", 1),
            ranged_level: g("rangedLevel", 1),
            attack_bonus: g("attackBonus", 0),
            strength_bonus: g("strengthBonus", 0),
            magic_bonus: g("magicBonus", 0),
            ranged_bonus: g("rangedBonus", 0),
            defence_stab: g("defenceStab", 0),
            defence_slash: g("defenceSlash", 0),
            defence_crush: g("defenceCrush", 0),
            defence_magic: g("defenceMagic", 0),
            defence_ranged: g("defenceRanged", 0),
            defence_ranged_light: o("defenceRangedLight"),
            defence_ranged_standard: o("defenceRangedStandard"),
            defence_ranged_heavy: o("defenceRangedHeavy"),
            max_hit: g("maxHit", 1),
            attack_speed: g("attackSpeed", 4),
            attack_style: match v.get("attackStyle").and_then(serde_json::Value::as_str) {
                Some("stab") => Some(0),
                Some("slash") => Some(1),
                Some("crush") => Some(2),
                _ => None,
            },
            flat_armour: g("flatArmour", 0),
        }
    }
}

/// Equip sounds by slot and item name: the first rule whose slot matches, whose every `match`
/// group has a word in the lowercased name and whose `none` words are absent, else `default`.
#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct EquipSounds {
    pub rules: Vec<EquipSoundRule>,
    pub default: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct EquipSoundRule {
    pub slots: Vec<usize>,
    #[serde(rename = "match")]
    pub all: Vec<Vec<String>>,
    pub none: Vec<String>,
    pub sound: i64,
}

impl EquipSounds {
    pub fn pick(&self, slot: usize, name: &str) -> Option<i64> {
        let n = name.to_lowercase();
        let has = |w: &String| n.contains(w.as_str());
        (self.rules.iter())
            .find(|r| {
                r.slots.contains(&slot)
                    && r.all.iter().all(|g| g.iter().any(has))
                    && !r.none.iter().any(has)
            })
            .map(|r| r.sound)
            .or(self.default)
    }
}

#[cfg(test)]
mod special_ammo_tests {
    use super::*;
    #[test]
    fn consumption_tracking_is_an_explicit_flag_and_never_discards_payment() {
        for flag in [
            serde_json::json!(null),
            serde_json::json!("true"),
            serde_json::json!(1),
            serde_json::json!({}),
            serde_json::json!(false),
            serde_json::json!(true),
        ] {
            let ammo: AmmoJson = serde_json::from_value(
                serde_json::json!({"charged":9,"trackChargeConsumption":flag}),
            )
            .unwrap();
            assert_eq!(ammo.charged, Some(9));
            assert_eq!(ammo.track_charge_consumption, flag == true);
        }
    }
    #[test]
    fn invalid_preservation_never_discards_the_ammunition_bill() {
        for value in [
            serde_json::json!(null),
            serde_json::json!(true),
            serde_json::json!("save"),
            serde_json::json!({"slot":"ring","chance":1}),
            serde_json::json!({"chance":"always"}),
        ] {
            let ammo: AmmoJson = serde_json::from_value(serde_json::json!({
                "charged":9,"compatible":[9],"perShot":1,"breaks":[9],"preserve":value
            }))
            .unwrap();
            assert_eq!(ammo.charged, Some(9));
            assert_eq!(ammo.compatible, vec![9]);
            assert!(ammo.preserve.is_none());
        }
    }
    #[test]
    fn invalid_depleted_item_never_discards_the_ammunition_bill() {
        let legacy: AmmoJson = serde_json::from_value(serde_json::json!({"charged":9})).unwrap();
        assert_eq!(legacy.charged, Some(9));
        assert_eq!(legacy.depleted_item_id, None);
        for value in [
            serde_json::json!(null),
            serde_json::json!(-1),
            serde_json::json!(0),
            serde_json::json!(1.5),
            serde_json::json!(2147483648_i64),
            serde_json::json!("2"),
            serde_json::json!({}),
        ] {
            let ammo: AmmoJson = serde_json::from_value(serde_json::json!({
                "compatible":[9],"charged":9,"perShot":1,"breaks":[9],"depletedItemId":value
            }))
            .unwrap();
            assert_eq!(ammo.charged, Some(9));
            assert_eq!(ammo.compatible, vec![9]);
            assert_eq!(ammo.depleted_item_id, None);
        }
        let ammo: AmmoJson =
            serde_json::from_value(serde_json::json!({"charged":9,"depletedItemId":2})).unwrap();
        assert_eq!(ammo.depleted_item_id, Some(2));
    }
    #[test]
    fn ammo_free_special_is_explicit_and_legacy_zero_still_requires_one() {
        for (free, expected) in [(false, 1), (true, 0)] {
            let weapon: WeaponJson = serde_json::from_value(serde_json::json!({
                "id":1,"ammo":{"perShot":1,"perSpecialShot":0,"specialWithoutAmmo":free}
            }))
            .unwrap();
            let encoded = serde_json::to_value(&weapon).unwrap();
            assert_eq!(encoded["ammo"].get("specialWithoutAmmo").is_some(), free);
            let ammo = weapon.def().ammo.unwrap();
            assert_eq!(ammo.per_shot, 1);
            assert_eq!(ammo.per_special_shot, expected);
        }
    }
}

#[cfg(test)]
mod npc_range_tests {
    use super::*;
    #[test]
    fn authored_npc_ranges_preserve_defaults_and_reject_invalid_values() {
        for (kind, legacy) in [("melee", 1), ("magic", 10), ("ranged", 7)] {
            let mut npc = NpcType {
                combat: serde_json::json!({"attackType":kind}),
                ..Default::default()
            };
            assert_eq!(npc.attack_range(), legacy);
            for value in [
                serde_json::json!(null),
                serde_json::json!(0),
                serde_json::json!(-1),
                serde_json::json!(1.5),
                serde_json::json!("2"),
                serde_json::json!(2147483648_i64),
            ] {
                npc.combat["attackRange"] = value;
                assert_eq!(npc.attack_range(), legacy);
            }
            for range in [1, 2, 3, 12] {
                npc.combat["attackRange"] = serde_json::json!(range);
                assert_eq!(npc.attack_range(), range);
            }
        }
    }
}

#[cfg(test)]
mod npc_choice_tests {
    use super::*;
    #[test]
    fn attack_choice_health_and_lifetime_limits_validate_before_selection() {
        let npc = NpcType {
            combat: serde_json::json!({"attackChoices":[
                {"attackType":"magic","attackRange":1,"maximumHealthPercent":20,"maxUses":1},
                {"attackType":"magic","attackRange":1,"maximumHealthPercent":101},
                {"attackType":"magic","attackRange":1,"maximumHealthPercent":20.5},
                {"attackType":"magic","attackRange":1,"maxUses":0},
                {"attackType":"magic","attackRange":1,"maxUses":-1},
                {"attackType":"magic","attackRange":1,"maxUses":4294967296_u64}
            ]}),
            ..Default::default()
        };
        let choices = npc.attack_choices();
        assert_eq!(choices.len(), 1);
        assert_eq!(choices[0].maximum_health_percent, Some(20));
        assert_eq!(choices[0].max_uses, Some(1));
    }
    #[test]
    fn attack_choices_validate_types_ranges_weights_and_inherit_speed() {
        let mut npc = NpcType {
            attack_speed: 6,
            combat: serde_json::json!({"attackChoices":[
                {"attackType":"melee","attackRange":2},
                {"attackType":"magic","attackRange":10,"attackSpeed":4,"weight":3},
                {"attackType":"unknown","attackRange":2},
                {"attackType":"melee","attackRange":0},
                {"attackType":"ranged","attackRange":8,"weight":0},
                {"attackType":"ranged","attackRange":8,"attackSpeed":0},
                {"attackType":"ranged","attackRange":8,"weight":"1"}
            ]}),
            ..Default::default()
        };
        let choices = npc.attack_choices();
        assert_eq!(choices.len(), 2);
        assert_eq!(
            (
                choices[0].traits.kind,
                choices[0].traits.range,
                choices[0].traits.speed,
                choices[0].weight
            ),
            (AttackType::Melee, 2, 6, 1)
        );
        assert_eq!(
            (
                choices[1].traits.kind,
                choices[1].traits.range,
                choices[1].traits.speed,
                choices[1].weight
            ),
            (AttackType::Magic, 10, 4, 3)
        );
        npc.combat["attackChoices"] = serde_json::json!([
            {"attackType":"melee","attackRange":2,"weight":4294967295_u64},
            {"attackType":"magic","attackRange":10,"weight":2}
        ]);
        assert!(npc.attack_choices().is_empty());
        npc.combat = serde_json::json!({"attackChoices":[
            {"attackType":"melee","attackRange":1,"priority":4,"avoidProtected":true,"maxHit":14},
            {"attackType":"magic","attackRange":10,"maxHit":20},
            {"attackType":"melee","attackRange":1,"priority":1.5},
            {"attackType":"melee","attackRange":1,"priority":2147483648_i64},
            {"attackType":"melee","attackRange":1,"avoidProtected":1},
            {"attackType":"melee","attackRange":1,"maxHit":-1},
            {"attackType":"melee","attackRange":1,"maxHit":2147483648_i64},
            {"attackType":"melee","attackRange":1,"maxHit":null}
        ]});
        let choices = npc.attack_choices();
        assert_eq!(choices.len(), 2);
        assert_eq!(
            (
                choices[0].priority,
                choices[0].avoid_protected,
                choices[0].traits.npc_max_hit
            ),
            (4, true, Some(14))
        );
        assert_eq!(
            (
                choices[1].priority,
                choices[1].avoid_protected,
                choices[1].traits.npc_max_hit
            ),
            (0, false, Some(20))
        );
        npc.combat = serde_json::json!({});
        assert!(npc.attack_choices().is_empty());
    }
}
