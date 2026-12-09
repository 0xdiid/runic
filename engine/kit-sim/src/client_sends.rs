//! The pack files the client is sent on entry.

use kit_protocol::wire::{self, ServerMessage};

/// `custom-items.json`, `custom-widgets.json`, `client-layout.json` and the gamemode's
/// `client-data.json` from the pack data; a missing file sends nothing. Struct params the cache
/// already holds with the same value are left out of the client data.
pub fn client_sends(
    files: Option<&std::collections::BTreeMap<String, String>>,
    defs: Option<&kit_cache::Definitions>,
    gamemode: &str,
) -> Result<Vec<ServerMessage>, String> {
    fn parse<T: serde::de::DeserializeOwned>(
        files: Option<&std::collections::BTreeMap<String, String>>,
        name: &str,
    ) -> Result<Vec<T>, String> {
        let Some(f) = files.and_then(|f| f.get(name)) else {
            return Ok(Vec::new());
        };
        serde_json::from_str(f).map_err(|e| format!("{name}: {e}"))
    }
    let items: Vec<wire::CustomItem> = parse(files, "custom-items.json")?;
    let groups: Vec<wire::CustomWidgetGroup> = parse(files, "custom-widgets.json")?;
    let mut out = Vec::new();
    if !items.is_empty() {
        out.push(ServerMessage::CustomItems { items });
    }
    if !groups.is_empty() {
        out.push(ServerMessage::CustomWidgets { groups });
    }
    if let Some(f) = files.and_then(|f| f.get("client-layout.json")) {
        let msg = serde_json::from_str(f).and_then(|payload: serde_json::Value| {
            serde_json::from_value(
                serde_json::json!({ "type": "client_layout", "payload": payload }),
            )
        });
        out.push(msg.map_err(|e| format!("client-layout.json: {e}"))?);
    }
    // `client-data.json` is keyed by gamemode id.
    let data = (files.and_then(|f| f.get("client-data.json")))
        .map(|f| serde_json::from_str::<serde_json::Value>(f))
        .transpose()
        .map_err(|e| format!("client-data.json: {e}"))?;
    if let Some(mut v) = data.and_then(|mut d| d.get_mut(gamemode).map(serde_json::Value::take)) {
        // Native boot commits these as shared roots. Sending a second static copy
        // would resurrect removed/moved sources when the client rebuilds a map.
        if let Some(object) = v.as_object_mut() {
            object.insert("locSpawns".into(), serde_json::json!([]));
        }
        let msg = serde_json::json!({ "type": "client_data", "payload": v });
        let mut m = serde_json::from_value::<ServerMessage>(msg)
            .map_err(|e| format!("client-data.json {gamemode}: {e}"))?;
        if let (ServerMessage::ClientData { structs, .. }, Some(defs)) = (&mut m, defs) {
            drop_cached_params(structs, defs);
        }
        out.push(m);
    }
    Ok(out)
}

/// Keeps only the struct params that differ from the cache's, and the structs left with any.
fn drop_cached_params(structs: &mut Vec<wire::ClientStruct>, defs: &kit_cache::Definitions) {
    use kit_cache::Param;
    for s in structs.iter_mut() {
        let Some(cached) = u32::try_from(s.id)
            .ok()
            .and_then(|id| defs.struct_type(id).ok().flatten())
        else {
            continue;
        };
        s.params.retain(|p| {
            let have = u32::try_from(p.param)
                .ok()
                .and_then(|k| cached.params.get(&k));
            let same = match (have, p.int, &p.text) {
                (Some(Param::Int(v)), Some(i), None) => i64::from(*v) == i,
                (Some(Param::Str(v)), None, Some(t)) => v == t,
                _ => false,
            };
            !same
        });
    }
    structs.retain(|s| !s.params.is_empty());
}
