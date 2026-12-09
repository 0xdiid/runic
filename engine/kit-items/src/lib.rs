//! The player state model: inventory, equipment, bank, vars and skills.
//!
//! Content-agnostic: item definitions, varbit layouts, persistence lists, the skill list and
//! the XP table all arrive in [`Rules`]. Item ids are `i32` with `-1` for an empty slot, as in
//! the server; quantities are `i64` and XP is kept in tenths.
#![no_std]

extern crate alloc;
#[cfg(feature = "json")]
extern crate std;

pub mod bank;
pub mod equipment;
pub mod inventory;
#[cfg(feature = "json")]
pub mod json;
pub mod skills;
pub mod vars;

use alloc::collections::BTreeMap;
use alloc::vec::Vec;

use kit_core::CanonicalEncode;

pub use bank::{Bank, BankRules, BankSlot};
pub use equipment::Equipment;
pub use inventory::Inventory;
pub use skills::{Skill, SkillRules, Skills};
pub use vars::{Migration, VarRules, VarbitDef, Vars};

/// The largest stack: a signed 32-bit int.
pub const MAX_STACK: i64 = 2_147_483_647;

/// What the item rules need to know about one item.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ItemDef {
    pub stackable: bool,
    /// Opt in to banking identical full instance metadata together. Inventory
    /// entries remain singletons; different metadata never shares a bank slot.
    pub bank_state_stackable: bool,
    /// The noted (cert) half of a noted pair.
    pub noted: bool,
    /// The other half of the pair, or -1.
    pub note_link: i32,
    pub equip_slot: Option<u8>,
    /// Equipment slots this item empties when worn (a two-hander's shield slot).
    pub blocks: Vec<u8>,
}

/// All content data the state model reads.
#[derive(Clone, Debug, Default)]
pub struct Rules {
    pub items: BTreeMap<i32, ItemDef>,
    pub varbits: BTreeMap<u32, VarbitDef>,
    pub vars: VarRules,
    pub skills: SkillRules,
    pub equipment_slots: usize,
    /// The slot that always keeps a quantity (ammunition).
    pub ammo_slot: usize,
    pub containers: ContainerRules,
}

/// Inventory and bank sizes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct ContainerRules {
    pub inventory_size: usize,
    pub bank: BankRules,
}

impl Rules {
    fn stackable(&self, item: i32) -> bool {
        self.items.get(&item).is_some_and(|d| d.stackable)
    }
}

/// Server-only state of one physical item (save format version 1).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ItemState {
    /// Opaque content-owned instance/association identity. No game authority is
    /// inferred from it; related items may intentionally carry the same value.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub instance_id: Option<[u8; 16]>,
    /// 0..=`MAX_STACK`.
    pub charges: i64,
    /// A content-defined tag, saved as `compostType` (vanilla: the compost type, 1..=3).
    pub tag: Option<u8>,
    /// Lifetime resource use, recorded only by an opted-in consumption policy.
    /// Optional presence is preserved, including an explicitly stored zero.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub consumed_charges: Option<i64>,
}

/// A stateful item is always a single physical item.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StatefulStack;

/// An inventory or equipment-style slot.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Slot {
    pub item: i32,
    pub qty: i64,
    pub state: Option<ItemState>,
}

impl Slot {
    pub const EMPTY: Slot = Slot {
        item: -1,
        qty: 0,
        state: None,
    };

    /// The server's "free slot" test.
    pub fn is_free(&self) -> bool {
        self.item <= 0 || self.qty <= 0
    }
}

/// The durable player state; [`json`] converts it to and from the server's save format.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct PlayerRecord {
    pub inventory: Inventory,
    pub equipment: Equipment,
    pub bank: Bank,
    pub vars: Vars,
    pub skills: Skills,
}

impl PlayerRecord {
    /// A player before any save is applied.
    pub fn new(rules: &Rules) -> Self {
        Self {
            inventory: Inventory::new(rules.containers.inventory_size),
            equipment: Equipment::new(rules.equipment_slots),
            bank: Bank::new(rules.containers.bank),
            vars: Vars::default(),
            skills: Skills::new(&rules.skills),
        }
    }

    /// A new account, which has no save.
    pub fn new_account(rules: &Rules) -> Self {
        let mut r = Self::new(rules);
        r.vars.load(rules, None);
        r
    }
}

impl CanonicalEncode for ItemState {
    fn encode(&self, out: &mut Vec<u8>) {
        self.charges.encode(out);
        self.tag.encode(out);
        self.consumed_charges.encode(out);
        self.instance_id.map(|id| kit_core::hex(&id)).encode(out);
    }
}

/// The SDK representation is exactly 32 lowercase hexadecimal characters.
pub fn parse_instance_id(value: &str) -> Option<[u8; 16]> {
    if value.len() != 32 {
        return None;
    }
    let mut id = [0; 16];
    fn digit(c: u8) -> Option<u8> {
        match c {
            b'0'..=b'9' => Some(c - b'0'),
            b'a'..=b'f' => Some(c - b'a' + 10),
            _ => None,
        }
    }
    for (i, pair) in value.as_bytes().as_chunks::<2>().0.iter().enumerate() {
        id[i] = digit(pair[0])? * 16 + digit(pair[1])?;
    }
    Some(id)
}

impl CanonicalEncode for Slot {
    fn encode(&self, out: &mut Vec<u8>) {
        self.item.encode(out);
        self.qty.encode(out);
        self.state.encode(out);
    }
}

impl CanonicalEncode for PlayerRecord {
    fn encode(&self, out: &mut Vec<u8>) {
        self.inventory.slots.encode(out);
        self.equipment.encode(out);
        self.bank.encode(out);
        self.vars.varps.encode(out);
        self.vars.varbits.encode(out);
        self.skills.encode(out);
    }
}
