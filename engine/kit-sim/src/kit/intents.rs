//! The `drag` and `custom` intents: slot drags (the interface's content binding, else a swap
//! or bank insert inside one container) and content-declared intents checked against the
//! pack's schema (`custom-intents.json`).

use std::collections::BTreeMap;

use kit_core::TickContext;
use kit_protocol::wire::CustomValue;
use serde_json::{Value as Json, json};

use super::KitContent;
use crate::world::World;

/// IF_SETEVENTS drag depth (bits 17-19): the component can be dragged.
const DRAG_SOURCE: i64 = 7 << 17;
/// IF_SETEVENTS bit 20: the component takes drops.
const DRAG_TARGET: i64 = 1 << 20;
/// The longest string a custom intent field may carry.
const MAX_STR: usize = 256;
/// The longest byte log a custom intent field may carry.
const MAX_BYTES: usize = 8192;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Container {
    Inventory,
    Bank,
}

/// The player container a component shows (the ids' inventory and bank containers).
fn container_of(ids: &crate::ids::ComponentIds, widget: i64) -> Option<Container> {
    let c = crate::ids::Component(widget >> 16, widget & 0xffff);
    if ids.inventory_containers.contains(&c) {
        Some(Container::Inventory)
    } else if ids.bank_containers.contains(&c) {
        Some(Container::Bank)
    } else {
        None
    }
}

/// A custom intent's fields by name, each "int", "string", "bool" or "bytes".
pub(super) type IntentSchemas = BTreeMap<String, BTreeMap<String, String>>;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Declared {
    name: String,
    fields: BTreeMap<String, String>,
}

/// `custom-intents.json`: `[{ name, fields: { field: type } }]`; absent means none declared.
pub(super) fn schemas(data: &crate::dispatch::Data) -> Result<IntentSchemas, kit_content::Error> {
    let list: Vec<Declared> = data.file("custom-intents.json")?;
    Ok(list.into_iter().map(|d| (d.name, d.fields)).collect())
}

/// Checks `fields` against a declared schema: every declared field, nothing else, each typed.
fn check(
    schemas: &IntentSchemas,
    name: &str,
    fields: &BTreeMap<String, CustomValue>,
) -> Result<Json, String> {
    let Some(schema) = schemas.get(name) else {
        return Err(format!("no custom intent {name}"));
    };
    if let Some(extra) = fields.keys().find(|k| !schema.contains_key(*k)) {
        return Err(format!("{name}: no field {extra}"));
    }
    let mut out = serde_json::Map::new();
    for (field, ty) in schema {
        let value = match (ty.as_str(), fields.get(field)) {
            ("int", Some(CustomValue::Int(n))) => json!(n),
            ("bool", Some(CustomValue::Bool(b))) => json!(b),
            ("string", Some(CustomValue::Str(s))) if s.len() <= MAX_STR => json!(s),
            ("string", Some(CustomValue::Str(_))) => {
                return Err(format!("{name}: {field} is over {MAX_STR} bytes"));
            }
            ("bytes", Some(CustomValue::Bytes(b))) if b.len() <= MAX_BYTES => json!(b),
            ("bytes", Some(CustomValue::Bytes(_))) => {
                return Err(format!("{name}: {field} is over {MAX_BYTES} bytes"));
            }
            (_, None) => return Err(format!("{name}: missing {field}")),
            _ => return Err(format!("{name}: {field} must be {ty}")),
        };
        out.insert(field.clone(), value);
    }
    Ok(Json::Object(out))
}

impl KitContent {
    /// `custom { name, fields }`: the declared intent's binding with its checked fields.
    pub(super) fn custom(
        &mut self,
        world: &mut World,
        ctx: &TickContext,
        player: u32,
        name: &str,
        fields: &BTreeMap<String, CustomValue>,
    ) -> Result<(), String> {
        let fields = check(&self.intents, name, fields)?;
        let Some(binding) = self.sandbox.registry().find_intent_handler(name) else {
            return Err(format!("no handler for custom intent {name}"));
        };
        let event = Self::event(ctx, player, json!({ "name": name, "fields": fields }));
        self.schedule(world, ctx, player, binding, event);
        Ok(())
    }

    /// `drag`: both interfaces open and taking the drag, then the content binding for either
    /// group, else a swap (or a bank insert, by its insert mode) inside one container.
    pub(super) fn drag(
        &mut self,
        world: &mut World,
        ctx: &TickContext,
        player: u32,
        (widget, from): (i64, i64),
        (to_widget, to): (i64, i64),
    ) -> Result<(), String> {
        let c = &mut world.content;
        for w in [widget, to_widget] {
            if !c.is_open(player, w >> 16) {
                return Err(format!("interface {} is not open", w >> 16));
            }
        }
        if !c.accepts_drag(player, widget, from, DRAG_SOURCE)
            || !c.accepts_drag(player, to_widget, to, DRAG_TARGET)
        {
            return Err(format!(
                "{widget}:{from} does not drag onto {to_widget}:{to}"
            ));
        }
        let reg = self.sandbox.registry();
        let binding = reg
            .find_drag_handler(widget >> 16)
            .or_else(|| reg.find_drag_handler(to_widget >> 16));
        drop(reg);
        if let Some(binding) = binding {
            let event = Self::event(
                ctx,
                player,
                json!({
                    "sourceWidgetId": widget, "sourceSlot": from,
                    "sourceItemId": item_at(world, player, widget, from),
                    "targetWidgetId": to_widget, "targetSlot": to,
                    "targetItemId": item_at(world, player, to_widget, to),
                }),
            );
            self.schedule(world, ctx, player, binding, event);
            return Ok(());
        }
        let refused = || format!("nothing takes a drag from {widget} to {to_widget}");
        let container =
            container_of(&world.rules.ids.components, widget).filter(|_| widget == to_widget);
        let container = container.ok_or_else(refused)?;
        let p = world.players.get_mut(&player).ok_or_else(refused)?;
        match container {
            Container::Inventory => {
                let slots = &mut p.record.inventory.slots;
                let (a, b) = (usize::try_from(from), usize::try_from(to));
                let (Ok(a), Ok(b)) = (a, b) else {
                    return Err("no such slot".into());
                };
                if a >= slots.len() || b >= slots.len() || slots[a].item <= 0 {
                    return Err(format!("nothing in inventory slot {from}"));
                }
                slots.swap(a, b);
                world.content.out(player).inventory = true;
            }
            Container::Bank => {
                let bank = &mut p.record.bank;
                if bank.client_to_server(from) < 0 || to >= bank.capacity() {
                    return Err(format!("bank slot {from} does not move to {to}"));
                }
                bank.move_slot(from, to, None, None);
                world.content.out(player).bank = true;
            }
        }
        Ok(())
    }
}

/// The item a container component shows at `slot`, or -1.
fn item_at(world: &World, player: u32, widget: i64, slot: i64) -> i64 {
    let Some(p) = world.players.get(&player) else {
        return -1;
    };
    let item = match container_of(&world.rules.ids.components, widget) {
        Some(Container::Inventory) => usize::try_from(slot)
            .ok()
            .and_then(|s| p.record.inventory.slots.get(s))
            .map(|s| s.item),
        Some(Container::Bank) => usize::try_from(p.record.bank.client_to_server(slot))
            .ok()
            .and_then(|s| p.record.bank.slots.get(s))
            .map(|s| s.item),
        None => None,
    };
    item.filter(|&i| i > 0).map_or(-1, i64::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_fields_follow_the_declared_schema() {
        let data = crate::dispatch::Data {
            files: BTreeMap::from([(
                "custom-intents.json".to_string(),
                r#"[{ "name": "search", "fields": { "query": "string", "page": "int" } }]"#.into(),
            )]),
            ..Default::default()
        };
        let s = schemas(&data).unwrap();
        let f = |pairs: &[(&str, CustomValue)]| -> BTreeMap<String, CustomValue> {
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.clone()))
                .collect()
        };
        let ok = f(&[
            ("query", CustomValue::Str("rune".into())),
            ("page", CustomValue::Int(2)),
        ]);
        assert_eq!(
            check(&s, "search", &ok),
            Ok(json!({ "query": "rune", "page": 2 }))
        );
        assert_eq!(
            check(&s, "other", &ok),
            Err("no custom intent other".into())
        );
        let typo = f(&[
            ("query", CustomValue::Int(1)),
            ("page", CustomValue::Int(2)),
        ]);
        assert_eq!(
            check(&s, "search", &typo),
            Err("search: query must be string".into())
        );
        let missing = f(&[("query", CustomValue::Str("x".into()))]);
        assert_eq!(
            check(&s, "search", &missing),
            Err("search: missing page".into())
        );
        let extra = f(&[
            ("query", CustomValue::Str("x".into())),
            ("page", CustomValue::Int(1)),
            ("admin", CustomValue::Bool(true)),
        ]);
        assert_eq!(
            check(&s, "search", &extra),
            Err("search: no field admin".into())
        );
    }
}
