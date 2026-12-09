//! Worn equipment (`appearance.equip` / `equipQty`) and the equip, unequip and ammo rules.

use alloc::vec;
use alloc::vec::Vec;

use kit_core::CanonicalEncode;

use crate::{Inventory, ItemState, MAX_STACK, Rules, Slot};

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Equipment {
    /// Item per slot, -1 when empty.
    pub items: Vec<i32>,
    pub qty: Vec<i64>,
    pub states: Vec<Option<ItemState>>,
    /// Charges by item id, in insertion order (the save keeps that order).
    pub charges: Vec<(i32, i64)>,
}

impl Equipment {
    /// The item in `slot`, -1 when empty or the game has no such slot.
    pub fn worn(&self, slot: usize) -> i32 {
        self.items.get(slot).copied().unwrap_or(-1)
    }

    pub fn new(slots: usize) -> Self {
        Self {
            items: vec![-1; slots],
            qty: vec![0; slots],
            states: vec![None; slots],
            charges: Vec::new(),
        }
    }

    fn worn_qty(&self, slot: usize) -> i64 {
        self.qty[slot].max(1)
    }

    pub(crate) fn clear_slot(&mut self, slot: usize) {
        self.items[slot] = -1;
        self.qty[slot] = 0;
        self.states[slot] = None;
    }

    /// Wear the item in inventory slot `inv_slot` in `slot`, swapping the
    /// previous item back and moving items it blocks (or that block it) to the inventory.
    pub fn equip(
        &mut self,
        inv: &mut Inventory,
        rules: &Rules,
        inv_slot: usize,
        item: i32,
        slot: usize,
    ) -> bool {
        let Some(src) = inv.slots.get(inv_slot) else {
            return false;
        };
        if src.item != item || src.qty <= 0 || slot >= self.items.len() {
            return false;
        }
        let incoming_state = src.state;
        if incoming_state.is_some() && src.qty != 1 {
            return false;
        }
        let previous = self.items[slot];
        let previous_qty = self.worn_qty(slot);
        let previous_state = self.states[slot];
        let stackable = slot == rules.ammo_slot || rules.stackable(item);
        let incoming_qty = if stackable { src.qty.max(1) } else { 1 };

        if stackable && previous == item && incoming_state.is_none() && previous_state.is_none() {
            let add = incoming_qty.min(MAX_STACK - previous_qty);
            if add <= 0 {
                return false;
            }
            self.qty[slot] = previous_qty + add;
            let src = &mut inv.slots[inv_slot];
            src.qty -= add;
            if src.qty <= 0 {
                src.item = -1;
                src.qty = 0;
            }
            return true;
        }

        let blocks = |id: i32, at: usize| -> Vec<usize> {
            rules.items.get(&id).map_or(Vec::new(), |d| {
                d.blocks
                    .iter()
                    .map(|&b| usize::from(b))
                    .filter(|&b| b != at)
                    .collect()
            })
        };
        let mut conflicts: Vec<usize> = Vec::new();
        let push = |s: usize, conflicts: &mut Vec<usize>| {
            if s != slot && !conflicts.contains(&s) && self.items.get(s).is_some_and(|&i| i > 0) {
                conflicts.push(s);
            }
        };
        for s in blocks(item, slot) {
            push(s, &mut conflicts);
        }
        for (s, &worn) in self.items.iter().enumerate() {
            if s != slot && worn > 0 && blocks(worn, s).contains(&slot) {
                push(s, &mut conflicts);
            }
        }

        let mut dests: Vec<usize> = Vec::new();
        let mut clicked_free = previous <= 0;
        for _ in &conflicts {
            if clicked_free {
                clicked_free = false;
                dests.push(inv_slot);
                continue;
            }
            let free = (0..inv.slots.len())
                .find(|&i| i != inv_slot && !dests.contains(&i) && inv.slots[i].is_free());
            match free {
                Some(i) => dests.push(i),
                None => return false,
            }
        }

        inv.slots[inv_slot] = Slot::EMPTY;
        self.items[slot] = item;
        self.qty[slot] = incoming_qty;
        self.states[slot] = incoming_state;
        for (&c, &dst) in conflicts.iter().zip(&dests) {
            inv.slots[dst] = Slot {
                item: self.items[c],
                qty: self.worn_qty(c),
                state: self.states[c],
            };
            self.clear_slot(c);
        }
        if previous > 0 {
            inv.slots[inv_slot] = Slot {
                item: previous,
                qty: previous_qty,
                state: previous_state,
            };
        }
        true
    }

    /// Move the slot's items into the inventory, all or nothing.
    pub fn unequip(&mut self, inv: &mut Inventory, rules: &Rules, slot: usize) -> bool {
        let Some(&item) = self.items.get(slot) else {
            return false;
        };
        if item <= 0 {
            return false;
        }
        let qty = self.worn_qty(slot);
        let added = inv
            .add(rules, i64::from(item), qty, true, self.states[slot])
            .unwrap_or(0);
        if added <= 0 {
            return false;
        }
        let remaining = (qty - added).max(0);
        self.items[slot] = if remaining > 0 { item } else { -1 };
        self.qty[slot] = remaining;
        if remaining == 0 {
            self.states[slot] = None;
        }
        true
    }

    /// Use `count` (at least one) from the ammo slot.
    pub fn consume_ammo(&mut self, rules: &Rules, count: i64) -> bool {
        let slot = rules.ammo_slot;
        let shots = count.max(1);
        if self.items[slot] <= 0 {
            return false;
        }
        let qty = self.worn_qty(slot);
        if qty < shots {
            return false;
        }
        if qty - shots <= 0 {
            self.items[slot] = -1;
            self.qty[slot] = 0;
        } else {
            self.qty[slot] = qty - shots;
        }
        true
    }

    pub fn charges(&self, item: i32) -> i64 {
        self.charges
            .iter()
            .find(|c| c.0 == item)
            .map_or(0, |c| c.1.max(0))
    }

    /// `setCharges`: zero or less removes the entry; a new item goes last.
    pub fn set_charges(&mut self, item: i32, charges: i64) {
        let at = self.charges.iter().position(|c| c.0 == item);
        match (at, charges > 0) {
            (Some(i), true) => self.charges[i].1 = charges,
            (Some(i), false) => {
                self.charges.remove(i);
            }
            (None, true) => self.charges.push((item, charges)),
            (None, false) => {}
        }
    }
}

impl CanonicalEncode for Equipment {
    fn encode(&self, out: &mut Vec<u8>) {
        self.items.encode(out);
        self.qty.encode(out);
        self.states.encode(out);
        self.charges.encode(out);
    }
}
