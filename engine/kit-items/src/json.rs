//! The server's save JSON for the keys [`PlayerRecord`] owns. Other keys of a save belong
//! to other systems and are left alone.
//!
//! Loading follows the server's normalization (clamps, defaults, JavaScript truthiness).
//! Numbers must be integers except where the server floors them (vars, settings,
//! hitpoints) and skill XP, which is rounded to tenths.

use alloc::collections::BTreeMap;
use alloc::string::{String, ToString};
use alloc::vec::Vec;

use serde_json::{Map, Number, Value, json};

use crate::bank::BankSlot;
use crate::{Equipment, Inventory, ItemState, MAX_STACK, PlayerRecord, Rules, Slot};

/// A save the server would reject (it throws while applying it).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JsonError(pub String);

fn err<T>(msg: &str) -> Result<T, JsonError> {
    Err(JsonError(msg.to_string()))
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(Value::as_f64)
}

/// A number the server stores as is: it must be an integer here.
fn int(v: Option<&Value>, what: &str) -> Result<i64, JsonError> {
    match v {
        Some(Value::Number(n)) => match n.as_i64() {
            Some(i) => Ok(i),
            None => match n.as_f64() {
                Some(f) if f.fract() == 0.0 && f.abs() < 9.007_199_254_740_992e15 => Ok(f as i64),
                _ => err(what),
            },
        },
        _ => err(what),
    }
}

fn item_id(v: Option<&Value>) -> Result<i32, JsonError> {
    i32::try_from(int(v, "itemId")?).or_else(|_| err("itemId out of range"))
}

/// Keys parse as integers; values floor, and anything but a number is 0.
fn var_map(v: Option<&Value>) -> BTreeMap<u32, i64> {
    let Some(Value::Object(m)) = v else {
        return BTreeMap::new();
    };
    m.iter()
        .filter_map(|(k, v)| {
            Some((
                k.parse().ok()?,
                num(Some(v)).map_or(0, |f| f.floor() as i64),
            ))
        })
        .collect()
}

/// `copyItemInstanceState`: absent is none; anything else must be a valid version-1 state.
fn item_state(v: Option<&Value>) -> Result<Option<ItemState>, JsonError> {
    let Some(v) = v else { return Ok(None) };
    let valid = v.get("version").and_then(Value::as_i64) == Some(1);
    let charges = v
        .get("charges")
        .and_then(Value::as_i64)
        .filter(|c| (0..=MAX_STACK).contains(c));
    let compost = match v.get("compostType") {
        None => Some(None),
        Some(c) => c
            .as_u64()
            .filter(|c| (1..=3).contains(c))
            .map(|c| Some(c as u8)),
    };
    let consumed = match v.get("consumedCharges") {
        None => Some(None),
        Some(value) => value
            .as_i64()
            .filter(|n| (0..=MAX_STACK).contains(n))
            .map(Some),
    };
    let instance = match v.get("instanceId") {
        None => Some(None),
        Some(value) => value.as_str().and_then(crate::parse_instance_id).map(Some),
    };
    match (valid, charges, compost, consumed, instance) {
        (true, Some(charges), Some(compost_type), Some(consumed_charges), Some(instance_id)) => {
            Ok(Some(ItemState {
                instance_id,
                consumed_charges,
                charges,
                tag: compost_type,
            }))
        }
        _ => err("invalid item instance state"),
    }
}

fn state_json(s: &ItemState) -> Value {
    let mut v = json!({"version": 1, "charges": s.charges});
    if let Some(id) = s.instance_id {
        v["instanceId"] = kit_core::hex(&id).into();
    }
    if let Some(c) = s.tag {
        v["compostType"] = c.into();
    }
    if let Some(consumed) = s.consumed_charges {
        v["consumedCharges"] = consumed.into();
    }
    v
}

fn entries(v: Option<&Value>) -> &[Value] {
    v.and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// Integral slot numbers, as the server only reads those.
fn slot_of(e: &Value) -> Option<i64> {
    e.get("slot").and_then(|s| int(Some(s), "slot").ok())
}

/// XP rounded to tenths.
fn xp_tenths(xp: f64, max_xp: i64) -> i64 {
    (xp.clamp(0.0, max_xp as f64) * 10.0).round() as i64
}

fn xp_json(tenths: i64) -> Value {
    if tenths % 10 == 0 {
        Value::from(tenths / 10)
    } else {
        Number::from_f64(tenths as f64 / 10.0).map_or(Value::Null, Value::Number)
    }
}

fn var_json(m: &BTreeMap<u32, i64>) -> Value {
    Value::Object(
        m.iter()
            .map(|(k, v)| (k.to_string(), Value::from(*v)))
            .collect(),
    )
}

impl PlayerRecord {
    /// Apply a save to a new player. `null` is a new account.
    pub fn from_json(save: &Value, rules: &Rules) -> Result<Self, JsonError> {
        if save.is_null() {
            return Ok(Self::new_account(rules));
        }
        let mut r = Self::new(rules);
        let get = |k: &str| save.get(k);

        let (varps, varbits) = (var_map(get("varps")), var_map(get("varbits")));
        r.vars.load(rules, Some((&varps, &varbits)));

        if let Some(c) = num(get("bankCapacity")).filter(|&c| c > 0.0) {
            r.bank.set_capacity(c.floor() as i64);
        }
        if let Some(v) = get("bankPlaceholders") {
            r.bank.placeholder_mode = truthy(v);
        }
        if let Some(Value::Array(bank)) = get("bank") {
            r.load_bank(bank, rules)?;
        }
        if let Some(v) = get("bankQuantityCustom") {
            r.bank
                .set_custom_quantity(num(Some(v)).map_or(0, |f| f.floor() as i64));
        }
        if let Some(m) = num(get("bankQuantityMode")) {
            r.bank.set_quantity_mode(m.floor() as i64);
        }
        if let Some(v) = get("bankWithdrawNotes") {
            r.bank.withdraw_notes = truthy(v);
        }
        if let Some(v) = get("bankInsertMode") {
            r.bank.insert_mode = truthy(v);
        }
        if let Some(t) = num(get("bankCurrentTab")) {
            r.bank.set_current_tab(t.trunc() as i64);
        }
        if let Some(t) = num(get("bankTabDisplayMode")) {
            r.bank.set_tab_display(t.trunc() as i64);
        }
        if get("inventory").is_some_and(truthy) {
            r.load_inventory(entries(get("inventory")))?;
        }
        if get("equipment").is_some_and(truthy) {
            r.load_equipment(rules, entries(get("equipment")))?;
        }
        if get("skills").is_some_and(truthy) {
            r.load_skills(rules, entries(get("skills")));
        }
        match get("hitpoints") {
            Some(Value::Null) => r.skills.set_hp(&rules.skills, 0),
            Some(v) => {
                if let Some(hp) = v.as_f64() {
                    r.skills.set_hp(&rules.skills, hp.floor() as i64);
                }
            }
            None => {}
        }
        for e in entries(get("equipmentCharges")) {
            let (item, charges) = (e.get("itemId"), e.get("charges"));
            if num(item).is_some_and(|i| i > 0.0) && num(charges).is_some_and(|c| c > 0.0) {
                r.equipment
                    .set_charges(item_id(item)?, int(charges, "charges")?);
            }
        }
        Ok(r)
    }

    /// Validate every entry first, then clear and place them.
    fn load_bank(&mut self, list: &[Value], rules: &Rules) -> Result<(), JsonError> {
        let mut states = Vec::new();
        for e in list {
            let state = item_state(e.get("state"))?;
            let item = item_id(e.get("itemId"))?;
            let qty = int(e.get("quantity"), "quantity")?;
            if state.is_some()
                && (!(1..=MAX_STACK).contains(&qty)
                    || item <= 0
                    || (qty != 1
                        && !rules
                            .items
                            .get(&item)
                            .is_some_and(|d| d.bank_state_stackable))
                    || e.get("placeholder").is_some_and(truthy)
                    || e.get("filler").is_some_and(truthy))
            {
                return err("invalid stateful bank entry");
            }
            states.push(state);
        }
        let bank = &mut self.bank;
        bank.slots.fill(BankSlot::EMPTY);
        let last = bank.slots.len() as i64 - 1;
        for (e, state) in list.iter().zip(states) {
            let slot = int(e.get("slot"), "bank slot")?.clamp(0, last) as usize;
            let item = item_id(e.get("itemId"))?;
            let qty = int(e.get("quantity"), "quantity")?.max(0);
            let placeholder = e.get("placeholder").is_some_and(truthy);
            let filler = e.get("filler").is_some_and(truthy);
            let tab = match e.get("tab") {
                None | Some(Value::Null) => 0,
                t => int(t, "tab")?.max(0),
            };
            let has_item = item > 0 && qty > 0;
            let s = &mut bank.slots[slot];
            s.item = if has_item || placeholder || filler {
                item
            } else {
                -1
            };
            s.qty = if has_item { qty } else { 0 };
            s.placeholder = placeholder && item > 0;
            s.filler = filler && item > 0;
            s.tab = tab;
            // A later duplicate replaces the whole slot, state included.
            s.state = state;
        }
        Ok(())
    }

    fn load_inventory(&mut self, list: &[Value]) -> Result<(), JsonError> {
        let mut states = Vec::new();
        for e in list {
            let state = item_state(e.get("state"))?;
            if state.is_some() && num(e.get("quantity")) != Some(1.0) {
                return err("stateful inventory stack");
            }
            states.push(state);
        }
        let size = self.inventory.slots.len();
        self.inventory = Inventory::new(size);
        for (e, state) in list.iter().zip(states) {
            let Some(slot) = slot_of(e).filter(|s| (0..size as i64).contains(s)) else {
                continue;
            };
            if !num(e.get("itemId")).is_some_and(|i| i > 0.0)
                || !num(e.get("quantity")).is_some_and(|q| q > 0.0)
            {
                continue;
            }
            self.inventory.slots[slot as usize] = Slot {
                item: item_id(e.get("itemId"))?,
                qty: int(e.get("quantity"), "quantity")?.max(1),
                state,
            };
        }
        Ok(())
    }

    fn load_equipment(&mut self, rules: &Rules, list: &[Value]) -> Result<(), JsonError> {
        let qty_of = |e: &Value| match e.get("quantity") {
            None | Some(Value::Null) => Ok(1),
            q => int(q, "quantity"),
        };
        let mut states = Vec::new();
        for e in list {
            let state = item_state(e.get("state"))?;
            if state.is_some() && qty_of(e)? != 1 {
                return err("stateful equipment stack");
            }
            states.push(state);
        }
        self.equipment = Equipment::new(rules.equipment_slots);
        let eq = &mut self.equipment;
        for (e, state) in list.iter().zip(states) {
            let Some(slot) = slot_of(e).filter(|&s| (0..eq.items.len() as i64).contains(&s)) else {
                continue;
            };
            if !num(e.get("itemId")).is_some_and(|i| i > 0.0) {
                continue;
            }
            let slot = slot as usize;
            eq.items[slot] = item_id(e.get("itemId"))?;
            eq.qty[slot] = qty_of(e)?.max(1);
            eq.states[slot] = state;
        }
        Ok(())
    }

    /// Known skill ids with a numeric XP; the boost is kept relative.
    fn load_skills(&mut self, rules: &Rules, list: &[Value]) {
        let sr = &rules.skills;
        for e in list {
            let Some(id) = e.get("id").and_then(Value::as_f64) else {
                continue;
            };
            let Some(xp) = e.get("xp").and_then(Value::as_f64) else {
                continue;
            };
            if id.fract() != 0.0 || id < 0.0 || id >= sr.initial_xp.len() as f64 {
                continue;
            }
            let id = id as usize;
            self.skills.set_xp(sr, id, xp_tenths(xp, sr.max_xp));
            let boost = num(e.get("boost")).map_or(0, |b| b.floor() as i64);
            let base = self.skills.skills[id].base;
            self.skills.set_boost(sr, id, base + boost);
        }
    }

    /// The owned keys, in the order the save writes them.
    pub fn to_json(&self, rules: &Rules) -> Map<String, Value> {
        let mut out = Map::new();
        let (varps, varbits) = self.vars.save(rules);
        if !varps.is_empty() {
            out.insert("varps".into(), var_json(&varps));
        }
        if !varbits.is_empty() {
            out.insert("varbits".into(), var_json(&varbits));
        }

        let b = &self.bank;
        let bank: Vec<Value> = b
            .slots
            .iter()
            .enumerate()
            .filter(|(_, e)| e.item > 0 && (e.qty > 0 || e.placeholder || e.filler))
            .map(|(slot, e)| {
                let mut v = json!({"slot": slot, "itemId": e.item, "quantity": e.qty.max(0),
                    "placeholder": e.placeholder, "filler": e.filler, "tab": e.tab.max(0)});
                if let Some(s) = &e.state {
                    v["state"] = state_json(s);
                }
                v
            })
            .collect();
        let has_bank = !bank.is_empty();
        if has_bank {
            out.insert("bank".into(), bank.into());
        }
        if b.capacity() != b.limits.default_capacity || has_bank {
            out.insert("bankCapacity".into(), b.capacity().into());
        }
        if b.custom_quantity.max(0) > 0 {
            out.insert("bankQuantityCustom".into(), b.custom_quantity.max(0).into());
        }
        out.insert("bankInsertMode".into(), b.insert_mode.into());
        out.insert("bankWithdrawNotes".into(), b.withdraw_notes.into());
        out.insert("bankQuantityMode".into(), b.quantity_mode.into());
        out.insert("bankPlaceholders".into(), b.placeholder_mode.into());
        if b.get_current_tab() > 0 {
            out.insert("bankCurrentTab".into(), b.get_current_tab().into());
        }
        if b.get_tab_display() != 1 {
            out.insert("bankTabDisplayMode".into(), b.get_tab_display().into());
        }

        let with_state = |mut v: Value, s: &Option<ItemState>| {
            if let Some(s) = s {
                v["state"] = state_json(s);
            }
            v
        };
        let inventory: Vec<Value> = self
            .inventory
            .slots
            .iter()
            .enumerate()
            .filter(|(_, e)| e.item > 0 && e.qty > 0)
            .map(|(slot, e)| {
                with_state(
                    json!({"slot": slot, "itemId": e.item, "quantity": e.qty}),
                    &e.state,
                )
            })
            .collect();
        out.insert("inventory".into(), inventory.into());

        let eq = &self.equipment;
        let equipment: Vec<Value> = (0..eq.items.len())
            .filter(|&s| eq.items[s] > 0)
            .map(|s| {
                let v = if s == rules.ammo_slot || eq.qty[s] > 1 {
                    json!({"slot": s, "itemId": eq.items[s], "quantity": eq.qty[s].max(1)})
                } else {
                    json!({"slot": s, "itemId": eq.items[s]})
                };
                with_state(v, &eq.states[s])
            })
            .collect();
        out.insert("equipment".into(), equipment.into());

        let skills: Vec<Value> = self
            .skills
            .skills
            .iter()
            .enumerate()
            .map(|(id, s)| json!({"id": id, "xp": xp_json(s.xp), "boost": s.boost}))
            .collect();
        out.insert("skills".into(), skills.into());
        out.insert("hitpoints".into(), self.skills.hitpoints.into());

        let charges: Vec<Value> = eq
            .charges
            .iter()
            .filter(|c| c.1 > 0)
            .map(|&(item, charges)| json!({"itemId": item, "charges": charges}))
            .collect();
        if !charges.is_empty() {
            out.insert("equipmentCharges".into(), charges.into());
        }
        out
    }
}

#[cfg(test)]
mod consumption_tests {
    use super::*;
    use kit_core::CanonicalEncode;
    #[test]
    fn instance_identity_survives_saves_and_changes_canonical_state() {
        let mut bytes = Vec::new();
        for id in [
            "0123456789abcdef0123456789abcdef",
            "fedcba9876543210fedcba9876543210",
        ] {
            let value = json!({"version":1,"charges":0,"instanceId":id});
            let state = item_state(Some(&value)).unwrap().unwrap();
            assert_eq!(state_json(&state), value);
            let mut encoded = Vec::new();
            state.encode(&mut encoded);
            assert!(!bytes.contains(&encoded));
            bytes.push(encoded);
            let rules = Rules {
                containers: crate::ContainerRules {
                    inventory_size: 28,
                    ..Default::default()
                },
                ..Rules::default()
            };
            let mut record = PlayerRecord::new(&rules);
            record.inventory.slots[0] = Slot {
                item: 1,
                qty: 1,
                state: Some(state),
            };
            let save = Value::Object(record.to_json(&rules));
            assert_eq!(
                PlayerRecord::from_json(&save, &rules).unwrap().inventory,
                record.inventory
            );
        }
        for id in [
            json!(null),
            json!(7),
            json!(""),
            json!("0".repeat(31)),
            json!("0".repeat(33)),
            json!("A".repeat(32)),
            json!("g".repeat(32)),
        ] {
            assert!(item_state(Some(&json!({"version":1,"charges":0,"instanceId":id}))).is_err());
        }
        assert!(
            state_json(&ItemState::default())
                .get("instanceId")
                .is_none()
        );
    }
    #[test]
    fn consumption_metadata_round_trips_without_adding_fields_to_legacy_states() {
        for counter in [None, Some(0), Some(17), Some(MAX_STACK)] {
            let mut value = json!({"version":1,"charges":3,"compostType":2});
            if let Some(counter) = counter {
                value["consumedCharges"] = json!(counter);
            }
            let state = item_state(Some(&value)).unwrap().unwrap();
            assert_eq!(state.consumed_charges, counter);
            assert_eq!(state_json(&state), value);
        }
        for counter in [
            json!(-1),
            json!(1.5),
            json!(MAX_STACK + 1),
            json!("1"),
            json!(null),
        ] {
            assert!(
                item_state(Some(
                    &json!({"version":1,"charges":3,"consumedCharges":counter})
                ))
                .is_err()
            );
        }
    }
    #[test]
    fn consumption_metadata_is_part_of_the_canonical_state() {
        let mut encodings = Vec::new();
        for consumed_charges in [None, Some(0), Some(1), Some(2)] {
            let mut bytes = Vec::new();
            ItemState {
                instance_id: None,
                charges: 3,
                tag: None,
                consumed_charges,
            }
            .encode(&mut bytes);
            assert!(!encodings.contains(&bytes));
            encodings.push(bytes);
        }
    }
}
