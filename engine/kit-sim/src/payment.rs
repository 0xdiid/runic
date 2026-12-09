//! Atomic declared payments: validate every owned field before publishing any write.
use serde::{Deserialize, Serialize};
use serde_json::Value as Json;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum StateValue {
    Missing,
    Value { value: Json },
}
impl StateValue {
    pub(crate) fn value(&self) -> Option<&Json> {
        match self {
            Self::Missing => None,
            Self::Value { value } => Some(value),
        }
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct StateEdit {
    pub key: String,
    pub expected: StateValue,
    pub next: Option<StateValue>,
}
pub(crate) use costs::snapshot;
pub(crate) use costs::{Plan, apply};

mod costs {
    use super::{Json, StateEdit, StateValue};
    use crate::world::World;
    use kit_items::{ItemState, MAX_STACK, Slot};
    use serde::{Deserialize, Serialize};
    use serde_json::json;
    use std::collections::BTreeSet;

    #[derive(Clone, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Item {
        item_id: i32,
        quantity: i64,
        state: Option<Metadata>,
    }
    #[derive(Clone, Deserialize, Serialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Metadata {
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            deserialize_with = "present_identity"
        )]
        instance_id: Option<String>,
        charges: i64,
        compost_type: Option<u8>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        consumed_charges: Option<i64>,
    }
    fn present_identity<'de, D: serde::Deserializer<'de>>(
        decoder: D,
    ) -> Result<Option<String>, D::Error> {
        String::deserialize(decoder).map(Some)
    }
    impl Item {
        fn from_slot(slot: &Slot) -> Self {
            Self {
                item_id: slot.item,
                quantity: slot.qty,
                state: slot.state.map(|s| Metadata {
                    instance_id: s.instance_id.map(|id| kit_core::hex(&id)),
                    charges: s.charges,
                    compost_type: s.tag,
                    consumed_charges: s.consumed_charges,
                }),
            }
        }
        fn slot(&self) -> Option<Slot> {
            if self.item_id == -1 && self.quantity == 0 && self.state.is_none() {
                return Some(Slot::EMPTY);
            }
            if self.item_id <= 0
                || !(1..=MAX_STACK).contains(&self.quantity)
                || self.state.as_ref().is_some_and(|s| {
                    self.quantity != 1
                        || s.instance_id
                            .as_deref()
                            .is_some_and(|id| kit_items::parse_instance_id(id).is_none())
                        || !(0..=MAX_STACK).contains(&s.charges)
                        || s.consumed_charges
                            .is_some_and(|n| !(0..=MAX_STACK).contains(&n))
                })
            {
                return None;
            }
            Some(Slot {
                item: self.item_id,
                qty: self.quantity,
                state: self.state.as_ref().map(|s| ItemState {
                    instance_id: s
                        .instance_id
                        .as_deref()
                        .and_then(kit_items::parse_instance_id),
                    consumed_charges: s.consumed_charges,
                    charges: s.charges,
                    tag: s.compost_type,
                }),
            })
        }
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct SlotEdit {
        slot: usize,
        expected: Item,
        next: Item,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct BankDebit {
        slot: usize,
        expected: Json,
        quantity: i64,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct BankEdit {
        slot: usize,
        expected: Json,
        #[serde(default, deserialize_with = "bank_next")]
        next: Option<Json>,
    }
    fn bank_next<'de, D: serde::Deserializer<'de>>(decoder: D) -> Result<Option<Json>, D::Error> {
        let value = Json::deserialize(decoder)?;
        if value.is_null() {
            return Err(serde::de::Error::custom("bank replacement cannot be null"));
        }
        Ok(Some(value))
    }
    fn bank_json(slot: &kit_items::BankSlot) -> Json {
        let mut row = serde_json::json!({"itemId":slot.item,"quantity":slot.qty,"tab":slot.tab,
            "placeholder":slot.placeholder,"filler":slot.filler});
        if let Some(state) = crate::dispatch::state_json(&slot.state) {
            row["state"] = state;
        }
        row
    }
    fn bank_slot(value: &Json, world: &World, max_tabs: i64) -> Option<kit_items::BankSlot> {
        let item = i32::try_from(value["itemId"].as_i64()?).ok()?;
        let qty = value["quantity"].as_i64()?;
        let tab = value["tab"].as_i64()?;
        let placeholder = value["placeholder"].as_bool()?;
        let filler = value["filler"].as_bool()?;
        let state = crate::dispatch::state_of(&value["state"]).ok()?;
        if !(0..=MAX_STACK).contains(&qty)
            || !(0..=max_tabs).contains(&tab)
            || item < -1
            || item == 0
            || placeholder && filler
            || (item == -1 && (qty != 0 || placeholder || filler || state.is_some()))
            || (item > 0 && (placeholder != (qty == 0)))
            || state.is_some_and(|s| {
                placeholder
                    || filler
                    || !(0..=MAX_STACK).contains(&s.charges)
                    || s.tag.is_some_and(|n| !(1..=3).contains(&n))
                    || qty != 1
                        && !world
                            .rules
                            .items
                            .items
                            .get(&item)
                            .is_some_and(|d| d.bank_state_stackable)
            })
        {
            return None;
        }
        let slot = kit_items::BankSlot {
            item,
            qty,
            tab,
            placeholder,
            filler,
            state,
        };
        (bank_json(&slot) == *value).then_some(slot)
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct ChargeEdit {
        item_id: i32,
        expected: i64,
        next: i64,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct VarbitProjection {
        id: u32,
        value: i32,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct HeldEdit {
        #[serde(deserialize_with = "Json::deserialize")]
        expected: Json,
        #[serde(deserialize_with = "Json::deserialize")]
        next: Json,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct HeldRecord {
        location: HeldLocation,
        ticks: i64,
        items: Vec<Json>,
    }
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct HeldLocation {
        x: i32,
        y: i32,
        level: i32,
    }
    fn held_json(record: Option<&crate::host::HeldLosses>) -> Json {
        record.map_or(Json::Null, |r| json!({"location":{"x":r.tile.0,"y":r.tile.1,"level":r.tile.2},"ticks":r.ticks,"items":r.items}))
    }
    #[derive(Default, Deserialize)]
    #[serde(deny_unknown_fields)]
    pub(crate) struct Plan {
        #[serde(default, rename = "heldLosses")]
        held_losses: Option<HeldEdit>,
        #[serde(default)]
        bank: Vec<BankDebit>,
        #[serde(default, rename = "bankSlots")]
        bank_slots: Vec<BankEdit>,
        #[serde(default, rename = "bankLength")]
        bank_length: Option<usize>,
        #[serde(default)]
        varbits: Vec<VarbitProjection>,
        #[serde(default)]
        inventory: Vec<SlotEdit>,
        #[serde(default)]
        equipment: Vec<SlotEdit>,
        #[serde(default)]
        charges: Vec<ChargeEdit>,
        #[serde(default)]
        state: Vec<StateEdit>,
    }

    /// Detached planning input, not a live Player handle. The callback needs no host writes.
    pub(crate) fn snapshot(world: &World, player: u32) -> Option<serde_json::Value> {
        let p = world.players.get(&player).filter(|p| p.connected())?;
        let e = &p.record.equipment;
        Some(json!({"playerId":player,
            "inventory":p.record.inventory.slots.iter().map(Item::from_slot).collect::<Vec<_>>(),
            "equipment":e.items.iter().enumerate().map(|(i,&item)|Item::from_slot(&Slot {item,qty:e.qty[i],state:e.states[i]})).collect::<Vec<_>>(),
            "charges":e.charges.iter().map(|&(item_id,quantity)|json!({"itemId":item_id,"quantity":quantity})).collect::<Vec<_>>(),
            "state":world.content.players.get(&player).map(|p|json!(p.state)).unwrap_or_else(||json!({}))
        }))
    }

    pub(crate) fn apply(world: &mut World, player: u32, plan: Plan) -> bool {
        let Some(p) = world.players.get(&player).filter(|p| p.connected()) else {
            return false;
        };
        let held = if let Some(edit) = &plan.held_losses {
            if held_json(
                world
                    .content
                    .players
                    .get(&player)
                    .and_then(|p| p.held_losses.as_ref()),
            ) != edit.expected
            {
                return false;
            }
            let next = if edit.next.is_null() {
                None
            } else {
                let Ok(record) = serde_json::from_value::<HeldRecord>(edit.next.clone()) else {
                    return false;
                };
                if record.ticks < 0 || record.ticks > kit_core::MAX_SAFE_INTEGER {
                    return false;
                }
                Some(crate::host::HeldLosses {
                    tile: (
                        i64::from(record.location.x),
                        i64::from(record.location.y),
                        i64::from(record.location.level),
                    ),
                    ticks: record.ticks,
                    items: record.items,
                })
            };
            Some(next)
        } else {
            None
        };
        let e = &p.record.equipment;
        if plan
            .bank_length
            .is_some_and(|length| length != p.record.bank.slots.len())
        {
            return false;
        }
        let mut bank = (!plan.bank.is_empty() || plan.bank_slots.iter().any(|e| e.next.is_some()))
            .then(|| p.record.bank.clone());
        let mut seen = BTreeSet::new();
        for debit in &plan.bank {
            let bank = bank.as_mut().unwrap();
            let Some(slot) = bank.slots.get(debit.slot) else {
                return false;
            };
            let actual = bank_json(slot);
            if !seen.insert(debit.slot)
                || slot.item <= 0
                || slot.placeholder
                || slot.filler
                || debit.quantity <= 0
                || debit.quantity > slot.qty
                || actual != debit.expected
            {
                return false;
            }
            bank.take(debit.slot as i64, debit.quantity, false);
        }
        for edit in &plan.bank_slots {
            let Some(actual) = p.record.bank.slots.get(edit.slot) else {
                return false;
            };
            if !seen.insert(edit.slot) || bank_json(actual) != edit.expected {
                return false;
            }
            if let Some(next) = &edit.next {
                let Some(slot) = bank_slot(next, world, p.record.bank.limits.max_tabs) else {
                    return false;
                };
                bank.as_mut().unwrap().slots[edit.slot] = slot;
            }
        }
        for (edits, inventory) in [(&plan.inventory, true), (&plan.equipment, false)] {
            let mut seen = BTreeSet::new();
            for edit in edits {
                let actual = if inventory {
                    p.record.inventory.slots.get(edit.slot).cloned()
                } else {
                    e.items.get(edit.slot).map(|&item| Slot {
                        item,
                        qty: e.qty[edit.slot],
                        state: e.states[edit.slot],
                    })
                };
                if !seen.insert(edit.slot)
                    || actual.is_none()
                    || actual != edit.expected.slot()
                    || edit.next.slot().is_none()
                {
                    return false;
                }
            }
        }
        let mut seen = BTreeSet::new();
        for edit in &plan.charges {
            if edit.item_id <= 0
                || !seen.insert(edit.item_id)
                || !(0..=MAX_STACK).contains(&edit.expected)
                || !(0..=MAX_STACK).contains(&edit.next)
                || e.charges(edit.item_id) != edit.expected
            {
                return false;
            }
        }
        let mut seen = BTreeSet::new();
        for edit in &plan.state {
            let actual = world
                .content
                .players
                .get(&player)
                .and_then(|p| p.state.get(&edit.key));
            if !seen.insert(&edit.key) || actual != edit.expected.value() {
                return false;
            }
        }
        // Stage derived presentation before debiting. Reject truncation and conflicting
        // aliases rather than letting the client see values different from the server.
        let mut vars = p.record.vars.clone();
        let mut seen = BTreeSet::new();
        for projection in &plan.varbits {
            if projection.value < 0 || !seen.insert(projection.id) {
                return false;
            }
            vars.set_varbit(
                &world.rules.items,
                projection.id,
                i64::from(projection.value),
            );
        }
        if plan.varbits.iter().any(|projection| {
            vars.varbit(&world.rules.items, projection.id) != i64::from(projection.value)
        }) {
            return false;
        }
        // All checks are complete; publication below cannot call content or fail.
        let p = world.players.get_mut(&player).unwrap();
        if let Some(bank) = bank {
            p.record.bank = bank;
        }
        if !plan.varbits.is_empty() {
            p.record.vars = vars;
        }
        for edit in &plan.inventory {
            p.record.inventory.slots[edit.slot] = edit.next.slot().unwrap();
        }
        for edit in &plan.equipment {
            let slot = edit.next.slot().unwrap();
            p.record.equipment.items[edit.slot] = slot.item;
            p.record.equipment.qty[edit.slot] = slot.qty;
            p.record.equipment.states[edit.slot] = slot.state;
        }
        for edit in &plan.charges {
            p.record.equipment.set_charges(edit.item_id, edit.next);
        }
        if let Some(edit) = plan
            .equipment
            .iter()
            .find(|edit| edit.slot == world.rules.ids.slots.weapon)
        {
            world
                .content
                .player(player)
                .props
                .insert("combat.weaponItemId".into(), json!(edit.next.item_id));
        }
        if let Some(held) = held {
            world.content.player(player).held_losses = held;
        }
        for edit in plan.state {
            if let Some(next) = edit.next {
                let state = &mut world.content.player(player).state;
                match next {
                    StateValue::Missing => {
                        state.remove(&edit.key);
                    }
                    StateValue::Value { value } => {
                        state.insert(edit.key, value);
                    }
                }
            }
        }
        for projection in plan.varbits {
            world
                .content
                .out(player)
                .vars
                .push(kit_protocol::wire::ServerMessage::Varbit {
                    varbit_id: i64::from(projection.id),
                    value: i64::from(projection.value),
                });
        }
        if !plan.inventory.is_empty() {
            world.content.out(player).inventory = true;
        }
        if !plan.bank.is_empty() || plan.bank_slots.iter().any(|e| e.next.is_some()) {
            world.content.out(player).bank = true;
        }
        if !plan.equipment.is_empty() || !plan.charges.is_empty() {
            world.players.get_mut(&player).unwrap().appearance_changed = true;
        }
        true
    }
    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn consumption_history_survives_payment_snapshots_and_validates_bounds() {
            for consumed_charges in [None, Some(0), Some(7), Some(MAX_STACK)] {
                let slot = Slot {
                    item: 1,
                    qty: 1,
                    state: Some(ItemState {
                        instance_id: None,
                        charges: 3,
                        tag: None,
                        consumed_charges,
                    }),
                };
                let encoded = serde_json::to_value(Item::from_slot(&slot)).unwrap();
                let decoded: Item = serde_json::from_value(encoded).unwrap();
                assert_eq!(decoded.slot(), Some(slot));
            }
            for value in [-1, MAX_STACK + 1] {
                let item: Item = serde_json::from_value(json!({"itemId":1,"quantity":1,"state":{
                    "charges":3,"compostType":null,"consumedCharges":value}}))
                .unwrap();
                assert!(item.slot().is_none());
            }
        }
        #[test]
        fn instance_identity_survives_payment_snapshots_and_rejects_malformed_values() {
            let id = "0123456789abcdef0123456789abcdef";
            assert!(
                serde_json::from_value::<Item>(
                    json!({"itemId":1,"quantity":1,"state":{"charges":0,"instanceId":null}})
                )
                .is_err()
            );
            let slot = Slot {
                item: 1,
                qty: 1,
                state: Some(ItemState {
                    instance_id: kit_items::parse_instance_id(id),
                    ..ItemState::default()
                }),
            };
            let value = serde_json::to_value(Item::from_slot(&slot)).unwrap();
            assert_eq!(value["state"]["instanceId"], id);
            assert_eq!(
                serde_json::from_value::<Item>(value).unwrap().slot(),
                Some(slot)
            );
            for bad in ["", "not-an-identity", "0123456789ABCDEF0123456789ABCDEF"] {
                let value = json!({"itemId":1,"quantity":1,"state":{"charges":0,"instanceId":bad}});
                assert!(
                    serde_json::from_value::<Item>(value)
                        .unwrap()
                        .slot()
                        .is_none()
                );
            }
        }
    }
}
