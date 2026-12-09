//! Loading a world to replay from a fixture JSON (journal + saves + content data). This is the
//! I/O edge.

use std::collections::BTreeMap;
use std::path::Path;

use kit_core::JournalEntry;
use kit_core::journal::decode_records;
use kit_world::{CollisionSquare, CollisionWorld};
use serde_json::Value;

use crate::rules::{ItemRules, NpcSpawn, SimRules};
use crate::store::{MemStore, WorldState};
use crate::world::World;

pub struct Replay {
    pub world: World,
    pub store: MemStore,
    pub journal: Vec<JournalEntry>,
}

/// Every `{mx}_{my}.bin` precomputed collision square in `dir`.
pub fn load_collision(dir: &Path) -> std::io::Result<CollisionWorld> {
    let mut world = CollisionWorld::new();
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        let Some((mx, my)) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.split_once('_'))
            .and_then(|(x, y)| Some((x.parse().ok()?, y.parse().ok()?)))
        else {
            continue;
        };
        if let Some(square) = CollisionSquare::decode(&std::fs::read(&path)?) {
            world.insert(mx, my, square);
        }
    }
    Ok(world)
}

/// The content data in a fixture or content JSON: `rules`, `npcTypes`, `accounts`, `items`,
/// `dropTables`, `dropRules`, `groundStatics` and `npcs`.
pub fn content_of(json: &Value) -> Result<(SimRules, Vec<NpcSpawn>), String> {
    let mut rules = SimRules::from_json(&json["rules"]).map_err(|e| format!("rules: {e}"))?;
    rules.words = std::sync::Arc::new(crate::words::Words::from_files(json["files"].as_object())?);
    if let Some(types) = json["npcTypes"].as_object() {
        for (k, v) in types {
            let id = k.parse().map_err(|_| format!("npc type id {k}"))?;
            let t = serde_json::from_value(v.clone()).map_err(|e| format!("npc type {k}: {e}"))?;
            rules.npc_types.insert(id, t);
        }
    }
    if !json["npcSpawnTypes"].is_null() {
        let types = json["npcSpawnTypes"]
            .as_object()
            .ok_or("npcSpawnTypes must be an object")?;
        for (key, value) in types {
            let id = key
                .parse()
                .map_err(|_| format!("NPC spawn type id {key}"))?;
            let defaults: NpcSpawn = serde_json::from_value(value.clone())
                .map_err(|e| format!("NPC spawn type {key}: {e}"))?;
            if defaults.size < 1
                || defaults.hp < 1
                || defaults.hp_max < defaults.hp
                || defaults.hp_max > i64::from(i32::MAX)
            {
                return Err(format!("invalid NPC spawn type {key}: size/health"));
            }
            rules.max_npc_size = rules.max_npc_size.max(defaults.size);
            rules.npc_spawn_types.insert(id, defaults);
        }
    }
    if let Some(accounts) = json["accounts"].as_object() {
        for (k, v) in accounts {
            let a = serde_json::from_value(v.clone()).map_err(|e| format!("account {k}: {e}"))?;
            rules.accounts.insert(k.clone(), a);
        }
    }
    if let Some(items) = json["items"].as_object() {
        for (k, v) in items {
            let id = k.parse().map_err(|_| format!("item id {k}"))?;
            let ground = kit_ground::json::item_def(v).ok_or(format!("item {k}"))?;
            let flag = |f: &str| v[f].as_bool().unwrap_or(false);
            rules.item_rules.insert(
                id,
                ItemRules {
                    worn_bonus_overrides: match v.get("wornBonusOverrides") {
                        None => [None; kit_core::bonus::COUNT],
                        Some(Value::Object(entries)) => {
                            let mut bonuses = [None; kit_core::bonus::COUNT];
                            for (column, value) in entries {
                                let index = column
                                    .parse::<usize>()
                                    .ok()
                                    .filter(|&i| i < kit_core::bonus::COUNT)
                                    .ok_or_else(|| {
                                        format!("item {k}: invalid worn bonus column {column}")
                                    })?;
                                let points = value
                                    .as_i64()
                                    .and_then(|v| i32::try_from(v).ok())
                                    .ok_or_else(|| {
                                        format!("item {k}: worn bonus {column} must be an i32")
                                    })?;
                                bonuses[index] = Some(points);
                            }
                            bonuses
                        }
                        Some(_) => {
                            return Err(format!("item {k}: wornBonusOverrides must be an object"));
                        }
                    },
                    bank_state_stackable: match v.get("bankStateStackable") {
                        None => false,
                        Some(Value::Bool(value)) => *value,
                        Some(_) => {
                            return Err(format!("item {k}: bankStateStackable must be boolean"));
                        }
                    },
                    ground,
                    weight_grams: v["weightGrams"].as_i64().unwrap_or(0),
                    death_value: v["deathValue"].as_i64().unwrap_or(0),
                    death_tradeable: flag("deathTradeable"),
                    always_kept: flag("alwaysKept"),
                    destroyed_on_death: flag("destroyedOnDeath"),
                    death_supply: flag("deathSupply"),
                },
            );
        }
    }
    if let Some(tables) = json["dropTables"].as_object() {
        for (k, v) in tables {
            let id = k.parse().map_err(|_| format!("drop table {k}"))?;
            let t = kit_ground::json::table(v).ok_or(format!("drop table {k}"))?;
            rules.drop_tables.insert(id, t);
        }
    }
    // build-pack writes `{}` for a game without the table.
    let drop_rules = &json["dropRules"];
    if !drop_rules.is_null() && drop_rules.as_object().is_none_or(|o| !o.is_empty()) {
        rules.drop_rules = Some(kit_ground::json::drop_rules(drop_rules).ok_or("dropRules")?);
    }
    if let Some(statics) = json["groundStatics"].as_array() {
        rules.ground_statics = statics
            .iter()
            .map(kit_ground::json::static_spawn)
            .collect::<Option<_>>()
            .ok_or("groundStatics")?;
    }
    let npcs = serde_json::from_value(json["npcs"].clone()).map_err(|e| format!("npcs: {e}"))?;
    Ok((rules, npcs))
}

/// The pack files in a content JSON (`files`, by name), as text.
pub fn files_of(json: &Value) -> Result<BTreeMap<String, String>, String> {
    (json["files"].as_object().into_iter().flatten())
        .map(|(k, v)| match v.as_str() {
            Some(text) => Ok((k.clone(), text.to_string())),
            None => Err(format!("pack file {k} is not text")),
        })
        .collect()
}

fn hex(s: &str) -> Result<Vec<u8>, String> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(s.get(i..i + 2).unwrap_or("x"), 16).map_err(|e| e.to_string()))
        .collect()
}

/// A fixture JSON: `world`, `genesisMs`, `secret` (hex), `saves`, `rules`, `npcs`, the
/// `files` the ruleset reads and `journal: [{tick, payload (hex)}]`.
pub fn from_json(
    json: &Value,
    collision: CollisionWorld,
    ruleset: crate::SharedRuleset,
) -> Result<Replay, String> {
    let (rules, npcs) = content_of(json)?;
    let id = json["world"].as_str().ok_or("world")?.to_string();
    let genesis_ms = json["genesisMs"].as_u64().ok_or("genesisMs")?;
    let tick_ms = json["tickMs"]
        .as_u64()
        .unwrap_or(rules.tick_ms.unwrap_or(kit_core::DEFAULT_TICK_MS));
    let secret: [u8; 32] = hex(json["secret"].as_str().ok_or("secret")?)?
        .try_into()
        .map_err(|_| "secret is not 32 bytes")?;
    let mut store = MemStore::default();
    if let Some(saves) = json["saves"].as_object() {
        for (k, v) in saves {
            store.players.insert(k.clone(), v.clone());
        }
    }
    let journal = json["journal"]
        .as_array()
        .ok_or("journal")?
        .iter()
        .map(|e| {
            let tick = e["tick"].as_u64().ok_or("tick")?;
            let records = decode_records(&hex(e["payload"].as_str().ok_or("payload")?)?)
                .map_err(|e| e.to_string())?;
            Ok(JournalEntry::new(id.clone(), tick, records))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let start = journal.first().map_or(0, |e| e.tick.saturating_sub(1));
    store.worlds.insert(
        id.clone(),
        WorldState {
            world: id.clone(),
            tick: start,
            genesis_ms,
            tick_ms,
            secret,
        },
    );
    let mut world = World::new(
        id, genesis_ms, secret, start, rules, collision, npcs, ruleset,
    );
    world.tick_ms = tick_ms;
    world.load_ruleset(&files_of(json)?)?;
    Ok(Replay {
        world,
        store,
        journal,
    })
}
