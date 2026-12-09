//! The wire (protocol v2): the schema in [`wire`], its generated binary codecs in [`codec`]
//! (the TypeScript side is generated from the same schema), and the player/NPC info
//! bitstreams the frames carry as opaque bytes.

pub mod actor;
pub mod buf;
pub mod codec;
pub mod huffman;
pub mod npcs;
pub mod players;
pub mod wire;

pub use wire::{BANK, INVENTORY};

const _: () = assert!(wire::RUN_ENERGY_MAX == kit_world::RUN_ENERGY_MAX);
