//! The inventory, sized by [`crate::ContainerRules`].

use alloc::vec;
use alloc::vec::Vec;

use crate::{ItemState, MAX_STACK, Rules, Slot, StatefulStack};

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Inventory {
    pub slots: Vec<Slot>,
}

impl Inventory {
    pub fn new(size: usize) -> Self {
        Self {
            slots: vec![Slot::EMPTY; size],
        }
    }

    fn size(&self) -> usize {
        self.slots.len()
    }

    fn first_free(&self) -> Option<usize> {
        self.slots.iter().position(Slot::is_free)
    }

    fn stack_of(&self, item: i32) -> Option<usize> {
        self.slots
            .iter()
            .position(|e| e.item == item && e.qty > 0 && e.state.is_none())
    }

    /// Whether one `item` fits without changing anything.
    pub fn can_store(&self, rules: &Rules, item: i32) -> bool {
        if item <= 0 {
            return false;
        }
        if rules.stackable(item)
            && let Some(i) = self.stack_of(item)
        {
            return self.slots[i].qty < MAX_STACK;
        }
        self.first_free().is_some()
    }

    /// `setInventorySlot`: invalid arguments are ignored; a zero quantity empties the slot.
    pub fn set(
        &mut self,
        slot: i64,
        item: i64,
        qty: i64,
        state: Option<ItemState>,
    ) -> Result<(), StatefulStack> {
        if !(0..self.size() as i64).contains(&slot)
            || !(-1..=i64::from(i32::MAX)).contains(&item)
            || !(0..=MAX_STACK).contains(&qty)
        {
            return Ok(());
        }
        if state.is_some() && (item <= 0 || qty != 1) {
            return Err(StatefulStack);
        }
        let item = if qty > 0 { item as i32 } else { -1 };
        let qty = if item > 0 { qty } else { 0 };
        self.slots[slot as usize] = Slot { item, qty, state };
        Ok(())
    }

    /// `addItem`: returns the amount added. With `assure_full`, all or nothing.
    pub fn add(
        &mut self,
        rules: &Rules,
        item: i64,
        amount: i64,
        assure_full: bool,
        state: Option<ItemState>,
    ) -> Result<i64, StatefulStack> {
        if state.is_some() && amount != 1 {
            return Err(StatefulStack);
        }
        if amount <= 0 || !(1..=i64::from(i32::MAX)).contains(&item) {
            return Ok(0);
        }
        let item = item as i32;
        if state.is_none() && rules.stackable(item) {
            if let Some(i) = self.stack_of(item) {
                let current = self.slots[i].qty;
                let add = if current > MAX_STACK - amount {
                    if assure_full {
                        return Ok(0);
                    }
                    MAX_STACK - current
                } else {
                    amount
                };
                if add <= 0 {
                    return Ok(0);
                }
                self.slots[i].qty = current + add;
                return Ok(add);
            }
            let Some(i) = self.first_free() else {
                return Ok(0);
            };
            if assure_full && amount > MAX_STACK {
                return Ok(0);
            }
            let qty = amount.min(MAX_STACK);
            self.slots[i] = Slot {
                item,
                qty,
                state: None,
            };
            return Ok(qty);
        }
        let free: Vec<usize> = (0..self.size())
            .filter(|&i| self.slots[i].is_free())
            .take(amount.min(self.size() as i64) as usize)
            .collect();
        if free.is_empty() || (assure_full && (free.len() as i64) < amount) {
            return Ok(0);
        }
        for &i in &free {
            self.slots[i] = Slot {
                item,
                qty: 1,
                state,
            };
        }
        Ok(free.len() as i64)
    }

    /// `removeItem`: removes from `begin` to the end, then from the start. Returns the amount removed.
    pub fn remove(&mut self, item: i32, amount: i64, assure_full: bool, begin: i64) -> i64 {
        if amount <= 0 || item <= 0 || !(0..self.size() as i64).contains(&begin) {
            return 0;
        }
        let held = self.count(item);
        if (assure_full && held < amount) || held == 0 {
            return 0;
        }
        let begin = begin as usize;
        let mut removed = 0;
        for i in (begin..self.size()).chain(0..begin) {
            if removed >= amount {
                break;
            }
            let e = &self.slots[i];
            if e.item != item || e.qty <= 0 {
                continue;
            }
            let n = e.qty.min(amount - removed);
            removed += n;
            let left = e.qty - n;
            let _ = if left <= 0 {
                self.set(i as i64, -1, 0, None)
            } else {
                self.set(i as i64, i64::from(item), left, None)
            };
        }
        removed
    }

    pub fn count(&self, item: i32) -> i64 {
        self.slots
            .iter()
            .filter(|e| e.item == item && e.qty > 0)
            .map(|e| e.qty)
            .sum()
    }

    pub fn has(&self, item: i32, amount: i64) -> bool {
        let n = self.count(item);
        n > 0 && n >= amount
    }

    pub fn free_slots(&self) -> usize {
        self.slots.iter().filter(|e| e.is_free()).count()
    }

    pub fn clear(&mut self) {
        for e in &mut self.slots {
            if !(e.item <= 0 && e.qty == 0) {
                *e = Slot::EMPTY;
            }
        }
    }

    /// The inventory move action: slots are clamped; moves the whole entry, swapping.
    pub fn move_slot(&mut self, from: i64, to: i64) -> bool {
        let last = self.size() as i64 - 1;
        let clamp = |s: i64| s.clamp(0, last) as usize;
        let (from, to) = (clamp(from), clamp(to));
        if from == to || self.slots[from].is_free() {
            return false;
        }
        self.slots.swap(from, to);
        true
    }
}
