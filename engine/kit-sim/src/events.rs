//! Deferred content events share ordering across host calls and native systems.
use crate::World;
use serde_json::{Value as Json, json};

pub(crate) fn emit(world: &mut World, tick: u64, event: &str, payload: Json) {
    let mut subs: Vec<_> = world
        .content
        .subscriptions
        .iter()
        .filter(|s| s.event == event)
        .cloned()
        .collect();
    subs.sort_by_key(|s| -s.priority);
    let mut payload = match payload {
        Json::Object(o) => Json::Object(o),
        _ => json!({}),
    };
    payload["name"] = json!(event);
    payload["tick"] = json!(tick);
    payload["handled"] = json!(false);
    for s in subs {
        world.content.defer(s.handler, vec![payload.clone()]);
    }
}
