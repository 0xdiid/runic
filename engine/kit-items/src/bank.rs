//! The bank: storage and settings, adding, taking and moving slots.
//! Clients address slots in tab order (tabs 1-9, then the untabbed items); the server array
//! keeps a tab per entry.

use alloc::collections::BTreeMap;
use alloc::vec;
use alloc::vec::Vec;

use kit_core::CanonicalEncode;

use crate::{ItemState, MAX_STACK, Rules, Slot};

/// Bank size and tab limits.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct BankRules {
    pub default_capacity: i64,
    pub max_capacity: i64,
    pub max_tabs: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct BankSlot {
    pub item: i32,
    pub qty: i64,
    pub placeholder: bool,
    pub filler: bool,
    pub tab: i64,
    pub state: Option<ItemState>,
}

impl BankSlot {
    pub const EMPTY: BankSlot = BankSlot {
        item: -1,
        qty: 0,
        placeholder: false,
        filler: false,
        tab: 0,
        state: None,
    };

    /// Free for a new item: placeholders and fillers reserve their slot.
    fn is_open(&self) -> bool {
        self.item <= 0 && !self.placeholder && !self.filler
    }

    fn counts_in_tab(&self) -> bool {
        self.item > 0 && !self.filler
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Bank {
    /// Not state: the rules the bank was made with.
    pub limits: BankRules,
    pub slots: Vec<BankSlot>,
    pub capacity: i64,
    pub withdraw_notes: bool,
    pub insert_mode: bool,
    pub quantity_mode: i64,
    pub placeholder_mode: bool,
    pub custom_quantity: i64,
    pub current_tab: i64,
    pub tab_display: i64,
}

impl Bank {
    pub fn new(limits: BankRules) -> Self {
        Self {
            limits,
            slots: vec![BankSlot::EMPTY; limits.default_capacity as usize],
            capacity: limits.default_capacity,
            withdraw_notes: false,
            insert_mode: false,
            quantity_mode: 0,
            placeholder_mode: false,
            custom_quantity: 0,
            current_tab: 0,
            tab_display: 1,
        }
    }
}

/// A noted item banks as its unnoted half.
pub fn normalize_item(rules: &Rules, item: i32) -> i32 {
    match rules.items.get(&item) {
        Some(d) if d.noted && d.note_link > 0 => match rules.items.get(&d.note_link) {
            Some(base) if !base.noted => d.note_link,
            _ => item,
        },
        _ => item,
    }
}

impl Bank {
    // --- Storage and settings ---

    pub fn capacity(&self) -> i64 {
        self.capacity.max(1)
    }

    /// Resize to at least one slot and at most the rules' maximum, keeping the leading entries.
    pub fn set_capacity(&mut self, capacity: i64) {
        let n = capacity.min(self.limits.max_capacity).max(1);
        if n == self.capacity && self.slots.len() as i64 == n {
            return;
        }
        let mut next = vec![BankSlot::EMPTY; n as usize];
        for (dst, src) in next.iter_mut().zip(&self.slots) {
            *dst = BankSlot {
                tab: src.tab.max(0),
                ..src.clone()
            };
        }
        self.capacity = n;
        self.slots = next;
    }

    pub fn set_quantity_mode(&mut self, mode: i64) {
        self.quantity_mode = mode.clamp(0, 5);
    }

    pub fn set_custom_quantity(&mut self, amount: i64) {
        self.custom_quantity = amount.clamp(0, MAX_STACK);
    }

    pub fn set_current_tab(&mut self, tab: i64) {
        self.current_tab = tab.clamp(0, 15);
    }

    pub fn set_tab_display(&mut self, mode: i64) {
        self.tab_display = mode.clamp(0, 3);
    }

    pub fn get_current_tab(&self) -> i64 {
        self.current_tab.clamp(0, 15)
    }

    pub fn get_tab_display(&self) -> i64 {
        self.tab_display.clamp(0, 3)
    }

    /// The next tab to create, or -1 when all ten are in use.
    pub fn create_tab(&self) -> i64 {
        let used = self
            .slots
            .iter()
            .filter(|e| e.counts_in_tab() && (1..=self.limits.max_tabs).contains(&e.tab))
            .map(|e| e.tab)
            .max()
            .unwrap_or(0);
        if used + 1 >= 10 { -1 } else { used + 1 }
    }

    pub fn tab_size(&self, tab: i64) -> i64 {
        if !(1..=self.limits.max_tabs).contains(&tab) {
            return 0;
        }
        self.slots
            .iter()
            .filter(|e| e.counts_in_tab() && e.tab == tab)
            .count() as i64
    }

    // --- Slot order ---

    /// Client slot to server index, in tab order and padded with -1 to the capacity.
    pub fn slot_mapping(&self) -> Vec<i64> {
        let mut tabs = vec![Vec::new(); self.limits.max_tabs.max(0) as usize + 1];
        for (i, e) in self.slots.iter().enumerate() {
            if e.item > 0 {
                tabs[e.tab.clamp(0, self.limits.max_tabs) as usize].push(i as i64);
            }
        }
        let mut out: Vec<i64> = tabs[1..]
            .iter()
            .chain(&tabs[..1])
            .flatten()
            .copied()
            .collect();
        out.resize(out.len().max(self.capacity() as usize), -1);
        out
    }

    pub fn client_to_server(&self, client: i64) -> i64 {
        let m = self.slot_mapping();
        usize::try_from(client)
            .ok()
            .and_then(|c| m.get(c).copied())
            .unwrap_or(-1)
    }

    fn clamp_slot(&self, slot: i64) -> usize {
        slot.clamp(0, self.slots.len() as i64 - 1) as usize
    }

    /// Renumber non-empty tabs to 1.. in order; the current tab follows its items.
    fn normalize_tabs(&mut self) {
        let mut remap = BTreeMap::new();
        for tab in 1..=self.limits.max_tabs {
            if self.tab_size(tab) > 0 {
                remap.insert(tab, remap.len() as i64 + 1);
            }
        }
        for e in self.slots.iter_mut().filter(|e| e.counts_in_tab()) {
            let tab = e.tab.clamp(0, self.limits.max_tabs);
            e.tab = if tab <= 0 {
                0
            } else {
                remap.get(&tab).copied().unwrap_or(0)
            };
        }
        let current = self.get_current_tab();
        if (1..=self.limits.max_tabs).contains(&current) {
            let r = remap.get(&current).copied().unwrap_or(0);
            if r != current {
                self.set_current_tab(r);
            }
        }
    }

    // --- Storing and taking (BankingManager) ---

    /// `addItemToBank`: stack onto a matching entry (or placeholder), else take the first open slot.
    pub fn add(
        &mut self,
        rules: &Rules,
        item: i64,
        qty: i64,
        tab: Option<i64>,
        state: Option<ItemState>,
    ) -> bool {
        if !(1..=i64::from(i32::MAX)).contains(&item)
            || !(1..=MAX_STACK).contains(&qty)
            || (state.is_some()
                && qty != 1
                && !rules
                    .items
                    .get(&(item as i32))
                    .is_some_and(|d| d.bank_state_stackable))
        {
            return false;
        }
        let id = normalize_item(rules, item as i32);
        if let Some(e) = self.slots.iter_mut().find(|e| {
            e.item == id
                && !e.filler
                && ((e.state.is_none() && (state.is_none() || e.qty == 0))
                    || (state.is_some()
                        && e.state == state
                        && rules.items.get(&id).is_some_and(|d| d.bank_state_stackable)))
        }) {
            if e.qty > MAX_STACK - qty {
                return false;
            }
            e.qty += qty;
            e.placeholder = false;
            if state.is_some() {
                e.state = state;
            }
            return true;
        }
        let Some(e) = self.slots.iter_mut().find(|e| e.is_open()) else {
            return false;
        };
        *e = BankSlot {
            item: id,
            qty,
            placeholder: false,
            filler: false,
            tab: tab.map_or(0, |t| t.max(0)),
            state,
        };
        true
    }

    /// `removeFromBankSlot`: take up to `qty` (all when `qty <= 0`) from a server slot.
    pub fn take(&mut self, slot: i64, qty: i64, leave_placeholder: bool) -> Option<Slot> {
        if self.slots.is_empty() {
            return None;
        }
        let i = self.clamp_slot(slot);
        let e = &mut self.slots[i];
        if e.item <= 0 || e.qty <= 0 {
            return None;
        }
        let amount = e.qty.min(if qty > 0 { qty } else { e.qty }).max(1);
        let taken = Slot {
            item: e.item,
            qty: amount,
            state: e.state,
        };
        e.qty -= amount;
        if e.qty <= 0 {
            e.state = None;
            e.qty = 0;
            e.filler = false;
            e.placeholder = leave_placeholder;
            if !leave_placeholder {
                e.item = -1;
            }
        }
        Some(taken)
    }

    // --- Arranging ---

    /// `moveBankSlot`: swap (or insert, shifting the rest) between client slots, optionally
    /// retabbing the moved entry.
    pub fn move_slot(
        &mut self,
        from: i64,
        to: i64,
        insert: Option<bool>,
        tab: Option<i64>,
    ) -> bool {
        if self.slots.is_empty() {
            return false;
        }
        let from_server = self.client_to_server(from);
        if from_server < 0 {
            return false;
        }
        let mut to_server = self.client_to_server(to);
        if to_server < 0 {
            to_server = match self.slots.iter().position(|e| e.item <= 0) {
                Some(i) => i as i64,
                None => (self.slots.len() as i64 - 1).min(to),
            };
        }
        let (from, to) = (self.clamp_slot(from_server), self.clamp_slot(to_server));
        let insert = insert.unwrap_or(self.insert_mode);
        let tab = tab.filter(|&t| t >= 0).unwrap_or(self.slots[from].tab);
        if from == to {
            if tab != self.slots[from].tab {
                self.slots[from].tab = tab;
                self.normalize_tabs();
            }
            return true;
        }
        let moved = BankSlot {
            tab,
            ..self.slots[from].clone()
        };
        if insert {
            if from < to {
                self.slots[from..=to].rotate_left(1);
            } else {
                self.slots[to..=from].rotate_right(1);
            }
            self.slots[to] = moved;
        } else {
            self.slots.swap(from, to);
            self.slots[to] = moved;
        }
        self.normalize_tabs();
        true
    }
}

impl CanonicalEncode for BankSlot {
    fn encode(&self, out: &mut Vec<u8>) {
        self.item.encode(out);
        self.qty.encode(out);
        self.placeholder.encode(out);
        self.filler.encode(out);
        self.tab.encode(out);
        self.state.encode(out);
    }
}

impl CanonicalEncode for Bank {
    fn encode(&self, out: &mut Vec<u8>) {
        self.slots.encode(out);
        self.capacity.encode(out);
        self.withdraw_notes.encode(out);
        self.insert_mode.encode(out);
        self.quantity_mode.encode(out);
        self.placeholder_mode.encode(out);
        self.custom_quantity.encode(out);
        self.current_tab.encode(out);
        self.tab_display.encode(out);
    }
}
