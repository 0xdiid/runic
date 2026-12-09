//! Opaque game storage edits committed with a ground transfer. No item rules live here.
use crate::{
    content::MAX_PLAN_MESSAGE_UNITS,
    dispatch::state_of,
    payment::{StateEdit, StateValue},
    world::World,
};
use kit_items::{MAX_STACK, Slot};
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;
use std::collections::BTreeSet;

const MAX_STORAGE_INVENTORY_EDITS: usize = 4_096; // format: maximum inventory witnesses/edits in one storage plan

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StoragePlan {
    pub quantity: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub inventory: Vec<Json>,
    pub state: Vec<StateEdit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}
fn number(v: &Json, low: i64, high: i64) -> Option<i64> {
    v.as_i64().filter(|n| (low..=high).contains(n))
}
fn guard(v: &Json) -> Option<(usize, Slot)> {
    let o = v.as_object()?;
    if o.keys()
        .any(|k| !matches!(k.as_str(), "slot" | "itemId" | "quantity" | "state"))
    {
        return None;
    }
    let slot = number(&v["slot"], 0, 65535)? as usize;
    let item = number(&v["itemId"], -1, i64::from(i32::MAX))? as i32;
    let qty = number(&v["quantity"], 0, MAX_STACK)?;
    let state = if let Some(value) = o.get("state") {
        let s = value.as_object()?;
        if qty != 1
            || s.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "version" | "charges" | "compostType" | "consumedCharges" | "instanceId"
                )
            })
            || value["version"] != 1
        {
            return None;
        }
        if s.get("charges")
            .is_some_and(|n| number(n, 0, MAX_STACK).is_none())
            || s.get("consumedCharges")
                .is_some_and(|n| number(n, 0, MAX_STACK).is_none())
            || s.get("compostType")
                .is_some_and(|n| number(n, 1, 3).is_none())
        {
            return None;
        }
        Some(state_of(value).ok()??)
    } else {
        None
    };
    if item == -1 {
        if qty != 0 || state.is_some() {
            return None;
        }
    } else if item <= 0 || qty <= 0 {
        return None;
    }
    Some((slot, Slot { item, qty, state }))
}
impl StoragePlan {
    pub fn valid(&self) -> bool {
        if !(1..=MAX_STACK).contains(&self.quantity)
            || self.inventory.len() > MAX_STORAGE_INVENTORY_EDITS
            || self.state.is_empty()
            || self.state.len() > 64
            || self
                .message
                .as_ref()
                .is_some_and(|s| !kit_core::bounded_text(s, MAX_PLAN_MESSAGE_UNITS))
            || !self.state.iter().any(|s| s.next.is_some())
        {
            return false;
        }
        let mut slots = BTreeSet::new();
        for value in &self.inventory {
            let Some((slot, _)) = guard(value) else {
                return false;
            };
            if !slots.insert(slot) {
                return false;
            }
        }
        let mut keys = BTreeSet::new();
        self.state
            .iter()
            .all(|s| kit_core::bounded_key(&s.key) && keys.insert(&s.key))
    }
    pub fn matches(&self, world: &World, player: u32) -> bool {
        if !self.valid() {
            return false;
        }
        let Some(p) = world.players.get(&player).filter(|p| p.connected()) else {
            return false;
        };
        if self.inventory.iter().any(|v| {
            guard(v).is_none_or(|(slot, expected)| {
                p.record.inventory.slots.get(slot) != Some(&expected)
            })
        }) {
            return false;
        }
        self.state.iter().all(|e| {
            world
                .content
                .players
                .get(&player)
                .and_then(|p| p.state.get(&e.key))
                == e.expected.value()
        })
    }
    /// Call only after all preconditions and ground removal succeed. No callbacks
    /// or fallible parsing remain between publication of inventory and storage.
    pub fn commit(self, world: &mut World, player: u32) {
        let state = &mut world.content.player(player).state;
        for e in self.state {
            if let Some(next) = e.next {
                match next {
                    StateValue::Missing => {
                        state.remove(&e.key);
                    }
                    StateValue::Value { value } => {
                        state.insert(e.key, value);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn guards_validate_instance_metadata_without_game_item_assumptions() {
        assert!(guard(&json!({"slot":100,"itemId":123,"quantity":1,"state":{"version":1,"instanceId":"a".repeat(32)}})).is_some());
        for value in [
            json!({"slot":0,"itemId":0,"quantity":1}),
            json!({"slot":0,"itemId":1,"quantity":2,"state":{"version":1}}),
            json!({"slot":0,"itemId":1,"quantity":1,"state":null}),
            json!({"slot":0,"itemId":1,"quantity":1,"state":{"version":2}}),
            json!({"slot":0,"itemId":1,"quantity":1,"state":{"version":1,"charges":-1}}),
        ] {
            assert!(guard(&value).is_none());
        }
    }
}
