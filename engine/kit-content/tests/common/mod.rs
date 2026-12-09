#![allow(dead_code)]

use std::collections::BTreeMap;

use kit_content::{Host, HostResult, Limits, Manifest, Sandbox};
use kit_core::TickContext;
use serde_json::{Value as Json, json};

/// An in-memory world serving the few kit methods the test packs call.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct FakeHost {
    pub players: Vec<u32>,
    pub varps: BTreeMap<(u32, u32), i64>,
    /// (player, slot) -> (item, quantity)
    pub inv: BTreeMap<(u32, i64), (i64, i64)>,
    pub messages: Vec<(u32, String)>,
    pub logs: Vec<(String, String)>,
}

impl FakeHost {
    pub fn with_players(ids: &[u32]) -> Self {
        Self {
            players: ids.to_vec(),
            ..Self::default()
        }
    }

    fn player(&self, v: Option<&Json>) -> HostResult<u32> {
        let id = v
            .and_then(|v| v.get("$player").unwrap_or(v).as_u64())
            .ok_or("player argument")? as u32;
        if self.players.contains(&id) {
            Ok(id)
        } else {
            Err(format!("no player {id}"))
        }
    }
}

fn int(args: &[Json], i: usize) -> i64 {
    args.get(i).and_then(Json::as_i64).unwrap_or(0)
}

impl Host for FakeHost {
    fn call(&mut self, method: &str, args: &[Json]) -> HostResult<Json> {
        let p = self.player(args.first());
        Ok(match method {
            "world.players" => json!(
                self.players
                    .iter()
                    .map(|id| json!({ "$player": id }))
                    .collect::<Vec<_>>()
            ),
            "player.vars.getVarp" => json!(
                self.varps
                    .get(&(p?, int(args, 1) as u32))
                    .copied()
                    .unwrap_or(0)
            ),
            "player.vars.setVarp" => {
                self.varps.insert((p?, int(args, 1) as u32), int(args, 2));
                Json::Null
            }
            "player.inventory.setSlot" => {
                self.inv
                    .insert((p?, int(args, 1)), (int(args, 2), int(args, 3)));
                Json::Null
            }
            "messages.game" => {
                let text = args.get(1).and_then(Json::as_str).unwrap_or_default();
                self.messages.push((p?, text.to_string()));
                Json::Null
            }
            _ => return Err(format!("not implemented: {method}")),
        })
    }
    fn log(&mut self, level: &str, text: &str) {
        self.logs.push((level.to_string(), text.to_string()));
    }
}

pub fn tick(n: u64) -> TickContext {
    TickContext::new(1_700_000_000_000, n, &[7; 32], &[0; 32])
}

/// The sandbox test pack (engine/fixtures/content/sandbox-pack.ts).
pub const PACK: &str = include_str!("../../../fixtures/content/sandbox-pack.js");

/// A sandbox with `bundle` loaded (manifest computed from the bundle).
pub fn load(bundle: &str, host: &mut FakeHost) -> Sandbox {
    load_with(bundle, host, Limits::default())
}

pub fn load_with(bundle: &str, host: &mut FakeHost, limits: Limits) -> Sandbox {
    let mut sandbox = Sandbox::new(limits).unwrap();
    sandbox
        .load(
            bundle,
            &Manifest::for_bundle(bundle, "default"),
            host,
            &mut tick(0),
        )
        .unwrap();
    sandbox
}

/// A kit handler event: the player ref plus `$event` so the kit adds `services`.
pub fn event(player: u32, fields: Json) -> Json {
    let mut e = json!({ "$event": 1, "player": { "$player": player }, "tick": 0 });
    for (k, v) in fields.as_object().unwrap() {
        e[k] = v.clone();
    }
    e
}
