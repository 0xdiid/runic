//! The engine proper: one [`World`] owning players, NPCs, collision and schedulers, and the
//! tick pipeline that runs it phase by phase like `TickPhaseOrchestrator`. No I/O inside the
//! world: saves and the journal come through the [`Store`] port, content through [`Content`].

mod client_sends;
mod combat;
mod content;
mod damage_charges;
mod death;
mod death_receipts;
mod dispatch;
mod entities;
mod equip;
mod events;
mod frame;
mod ground;
mod host;
pub mod ids;
mod interact;
mod kit;
mod legacy_animations;
mod locations;
mod magic;
mod messages;
mod minimap;
mod named_animations;
mod npcs;
mod operator;
mod payment;
mod pickup_storage;
mod static_locations;
pub use operator::{BANNED_UNTIL, MUTED_UNTIL, console_record};
mod phases;
pub mod providers;
mod pvp;
pub mod replay;
pub mod root;
mod rules;
mod ruleset;
mod services;
mod skills;
mod snapshot;
pub use entities::WorldEntity;
pub use snapshot::snapshot_saves;
mod resource_plan;
pub mod save;
mod social;
mod special;
mod store;
mod trade;
mod travel;
mod views;
pub mod words;
mod world;
mod zones;

pub use client_sends::client_sends;
pub use combat::Prayer;
pub use content::{
    Content, NoContent, NpcDamageContribution, NpcDeathFacts, NpcDropChoice, NpcTargetReason,
};
pub use death::{DeathItem, DeathKind, ItemSource, PlayerDeath};
pub use dispatch::{Data, Minigames, WorldHost, num as json_int};
pub use equip::{Weapon, WeaponStyle, Worn, weapon_speed};
pub use host::{
    ContentPlayer, ContentState, Continue, Dialog, Group, HeldLosses, Job, SceneOwner, WidgetEntry,
};
pub use kit::KitContent;
pub use magic::{
    AreaWeaponBonus, On as SpellOn, PoweredStaff, Refusal as SpellRefusal, Spell, StaffMaxHit,
};
pub use messages::chat;
pub use phases::Frame;
pub use pvp::{Areas, Place, PvpState, Zone, player_tile};
pub use rules::{
    AmmoEffect, ChargeDrain, ChargeDrainSource, ChargePreservation, Constants, DEFAULT_WORLD,
    DamageChargeDrain, DamageChargeSource, ItemRules, NpcSpawn, SimRules, Tile,
};
pub use ruleset::{
    CombatRules, HitHost, NeutralCombat, PlayerStatusHitPolicy, SpellRoll, combat_rules,
};
pub use ruleset::{DefaultRules, HitpointRegeneration, SharedRuleset, WorldRules, default_rules};
pub use services::{play_sound, send_combat_state};
pub use social::{Entry, Rank, entry_record, parse_entry};
pub use special::{Bleed, BuffNearby, ClickSpecial, FollowUp, Special, Weaken};
pub use store::{MemStore, Store, StoreError, WorldState};
pub use views::damage_player;
pub use world::{
    HitpointRecoveryClock, Message, Npc, Outbox, Player, World, account_key, account_store_key,
};

pub use death::{DeathGroundPolicy, DeathOutput, DeathRecoveryPolicy, DeathSourceRoute};
