//! Pack-declared server-to-client messages (`custom-messages.json`, written by build-pack from
//! the pack's `customMessages()`): `encode` checks a payload against its schema and builds the
//! `ServerMessage::Custom` the client routes by name.
//!
//! A schema type is `"int"`, `"string"`, `"bool"`, `{ "list": T }`, `{ "record": { field: T } }`,
//! or, on a record field, `{ "optional": T }`. A record carries every required field and no
//! undeclared one; null counts as absent.

use std::collections::BTreeMap;

use kit_protocol::wire::{CustomData, ServerMessage};
use serde_json::{Map, Value as Json};

/// Each declared message's record schema, by name.
pub type MessageSchemas = BTreeMap<String, Map<String, Json>>;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Declared {
    name: String,
    fields: Map<String, Json>,
}

/// `custom-messages.json`: `[{ name, fields }]`; absent means none declared.
pub(crate) fn schemas(data: &crate::dispatch::Data) -> Result<MessageSchemas, kit_content::Error> {
    let list: Vec<Declared> = data.file("custom-messages.json")?;
    Ok(list.into_iter().map(|d| (d.name, d.fields)).collect())
}

/// `fields` as the declared message `name`, or why it does not match.
pub fn encode(
    schemas: &MessageSchemas,
    name: &str,
    fields: &Json,
) -> Result<ServerMessage, String> {
    let schema = schemas
        .get(name)
        .ok_or_else(|| format!("no custom message {name}"))?;
    Ok(ServerMessage::Custom {
        name: name.to_string(),
        fields: record(schema, fields, name)?,
    })
}

fn record(
    schema: &Map<String, Json>,
    v: &Json,
    path: &str,
) -> Result<BTreeMap<String, CustomData>, String> {
    let obj = v
        .as_object()
        .ok_or_else(|| format!("{path}: not a record"))?;
    if let Some((extra, _)) = obj
        .iter()
        .find(|(k, v)| !v.is_null() && !schema.contains_key(*k))
    {
        return Err(format!("{path}: no field {extra}"));
    }
    let mut out = BTreeMap::new();
    for (field, ty) in schema {
        let (ty, optional) = match ty.get("optional") {
            Some(t) => (t, true),
            None => (ty, false),
        };
        match obj.get(field).filter(|v| !v.is_null()) {
            None if optional => {}
            None => return Err(format!("{path}.{field}: required")),
            Some(x) => {
                out.insert(field.clone(), value(ty, x, &format!("{path}.{field}"))?);
            }
        }
    }
    Ok(out)
}

fn value(ty: &Json, v: &Json, path: &str) -> Result<CustomData, String> {
    let wrong = || format!("{path}: not {ty}");
    match ty {
        Json::String(t) => match (t.as_str(), v) {
            ("int", _) => v.as_i64().map(CustomData::Int).ok_or_else(wrong),
            ("bool", Json::Bool(b)) => Ok(CustomData::Bool(*b)),
            ("string", Json::String(s)) => Ok(CustomData::Str(s.clone())),
            _ => Err(wrong()),
        },
        Json::Object(o) => {
            if let Some(item) = o.get("list") {
                let items = v.as_array().ok_or_else(wrong)?;
                (items.iter().enumerate())
                    .map(|(i, x)| value(item, x, &format!("{path}[{i}]")))
                    .collect::<Result<_, _>>()
                    .map(CustomData::List)
            } else if let Some(fields) = o.get("record").and_then(Json::as_object) {
                record(fields, v, path).map(CustomData::Record)
            } else {
                Err(format!("{path}: bad schema {ty}"))
            }
        }
        _ => Err(format!("{path}: bad schema {ty}")),
    }
}

/// A game message in `player`'s chat box.
pub fn chat(world: &mut crate::World, player: u32, text: &str) {
    world
        .content
        .out(player)
        .chat
        .push(kit_protocol::wire::ServerMessage::Chat {
            message_type: "game".into(),
            text: text.into(),
            from: None,
            prefix: None,
            player_id: None,
            chat_type: None,
            player_type: None,
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fields_follow_the_declared_schema() {
        let data = crate::dispatch::Data {
        files: BTreeMap::from([(
            "custom-messages.json".to_string(),
            json!([{ "name": "shop", "fields": {
                "kind": "string",
                "open": { "optional": "bool" },
                "stock": { "optional": { "list": { "record": { "slot": "int", "price": { "optional": "int" } } } } }
            } }])
            .to_string(),
        )]),
        ..Default::default()
        };
        let s = schemas(&data).unwrap();
        let msg = encode(
            &s,
            "shop",
            &json!({ "kind": "open", "stock": [{ "slot": 1 }], "open": null }),
        )
        .unwrap();
        let ServerMessage::Custom { name, fields } = msg else {
            panic!("custom")
        };
        assert_eq!(name, "shop");
        assert_eq!(
            serde_json::to_value(&fields).unwrap(),
            json!({ "kind": "open", "stock": [{ "slot": 1 }] })
        );
        assert_eq!(
            encode(&s, "bank", &json!({})).unwrap_err(),
            "no custom message bank"
        );
        assert_eq!(
            encode(&s, "shop", &json!({})).unwrap_err(),
            "shop.kind: required"
        );
        assert_eq!(
            encode(&s, "shop", &json!({ "kind": "x", "extra": 1 })).unwrap_err(),
            "shop: no field extra"
        );
        assert_eq!(
            encode(
                &s,
                "shop",
                &json!({ "kind": "x", "stock": [{ "slot": "a" }] })
            )
            .unwrap_err(),
            "shop.stock[0].slot: not \"int\""
        );
    }
}
