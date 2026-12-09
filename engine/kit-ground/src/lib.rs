//! Ground items and NPC drops: the `GroundItemManager` world store (stacking, private and
//! public timers, static respawns, chunk capacity, world views, death-pile persistence), the
//! per-player `ground_items` snapshot/delta stream, pickup checks, and the drop roll engine.
//! Content-agnostic: item rules and every drop table, nested ones included, are data.
#![no_std]

extern crate alloc;

mod drops;
mod ground;
#[cfg(feature = "json")]
pub mod json;

pub use drops::{
    Condition, Drop, DropCtx, DropRules, Entry, Nested, PlayerFacts, Pool, Quantity, Recipient,
    Remainder, Slot, SlotTable, TALISMAN, Table, Talisman, roll,
};
pub use ground::{
    Frame, Ground, GroundRules, ItemDef, MAX_QUANTITY, Payload, Persisted, PickupError, Removed,
    SpawnOpts, Stack, StaticSpawn, Tick, Tile, Viewer, Views, pickup_amount,
};
