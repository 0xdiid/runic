//! Differential tests against `fixtures/ground.json`, dumped from `GroundItemManager`,
//! `GroundItemHandler` and `DropRollService` by `fixtures/generate-ground.ts`.

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::OnceLock;

use kit_core::Mulberry32;
use kit_ground::*;
use kit_items::ItemState;
use serde_json::{Value, json};

/// The OSRS ground timers the fixture was recorded with.
const OSRS: GroundRules = GroundRules {
    private_ticks: 100,
    tradeable_ticks: 300,
    untradeable_ticks: 300,
    monster_drop_ticks: 200,
    pvp_consumable_ticks: 25,
    max_stacks_per_chunk: 129,
};

fn data() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/ground.json");
        serde_json::from_slice(&std::fs::read(path).expect("run fixtures/generate-ground.ts"))
            .unwrap()
    })
}

fn int(v: &Value) -> i64 {
    v.as_i64().unwrap_or_else(|| panic!("not an integer: {v}"))
}

fn opt_int(v: &Value) -> Option<i64> {
    v.as_i64()
}

fn flag(v: &Value) -> bool {
    v.as_bool().unwrap_or(false)
}

fn rules() -> DropRules {
    json::drop_rules(&data()["nested"]).unwrap()
}

fn tables() -> BTreeMap<u32, Table> {
    data()["tables"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.parse().unwrap(), json::table(v).unwrap()))
        .collect()
}

/// The facts the fixture's stand-in PlayerState exposes.
struct Facts(Value);

impl PlayerFacts for Facts {
    fn kill_count(&self, npc: u32) -> i64 {
        self.0["kills"][npc.to_string()].as_i64().unwrap_or(0)
    }
    fn varbit(&self, id: u32) -> Option<i64> {
        Some(self.0["varbits"][id.to_string()].as_i64().unwrap_or(0))
    }
    fn varp(&self, id: u32) -> i64 {
        self.0["varps"][id.to_string()].as_i64().unwrap_or(0)
    }
    fn owns_any(&self, items: &[i32]) -> bool {
        self.0["owned"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| int(&e[1]) > 0 && items.contains(&(int(&e[0]) as i32)))
    }
    fn equipped_any(&self, items: &[i32]) -> bool {
        self.0["equipment"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| items.contains(&(int(&e[1]) as i32)))
    }
    fn equipped(&self, slot: u32) -> Option<(i32, i64)> {
        self.0["equipment"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| int(&e[0]) == i64::from(slot))
            .map(|e| (int(&e[1]) as i32, int(&e[2])))
    }
    fn tile(&self) -> (i32, i32) {
        (
            int(&self.0["tile"][0]) as i32,
            int(&self.0["tile"][1]) as i32,
        )
    }
}

fn roll_json(
    tables: &BTreeMap<u32, Table>,
    rules: &DropRules,
    npc: &Value,
    tile: (i32, i32),
    pvp: bool,
    recipients: &Value,
    rng: &mut Mulberry32,
) -> Vec<Drop> {
    let facts: Vec<Option<Facts>> = recipients
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["facts"].is_object().then(|| Facts(r["facts"].clone())))
        .collect();
    let rs: Vec<Recipient> = recipients
        .as_array()
        .unwrap()
        .iter()
        .zip(&facts)
        .map(|(r, f)| Recipient {
            owner: opt_int(&r["ownerId"]),
            player: f.as_ref().map(|f| f as &dyn PlayerFacts),
            multiplier: r["multiplier"].as_f64().unwrap(),
        })
        .collect();
    let npc = int(npc) as u32;
    let ctx = DropCtx { npc, tile, pvp };
    roll(&tables[&npc], rules, ctx, &rs, rng)
}

#[test]
fn drop_rolls() {
    let (tables, rules) = (tables(), rules());
    let mut rng = Mulberry32::new(int(&data()["rollSeed"]) as u32);
    let rolls = data()["rolls"].as_array().unwrap();
    for (i, r) in rolls.iter().enumerate() {
        let tile = (int(&r["tile"][0]) as i32, int(&r["tile"][1]) as i32);
        let drops = roll_json(
            &tables,
            &rules,
            &r["npc"],
            tile,
            flag(&r["isWilderness"]),
            &r["recipients"],
            &mut rng,
        );
        let got: Vec<Value> = drops
            .iter()
            .map(|d| json!([d.item_id, d.quantity, d.owner]))
            .collect();
        assert_eq!(Value::from(got), r["drops"], "roll {i} npc {}", r["npc"]);
        assert_eq!(i64::from(rng.state()), int(&r["state"]), "roll {i} draws");
    }
    assert!(rolls.len() > 1000);
}

// ---------------------------------------------------------------- ground scenario

fn items() -> BTreeMap<i32, ItemDef> {
    data()["items"]
        .as_object()
        .unwrap()
        .iter()
        .map(|(k, v)| (k.parse().unwrap(), json::item_def(v).unwrap()))
        .collect()
}

fn tile(v: &Value) -> Tile {
    json::tile(v).unwrap()
}

fn state(v: &Value) -> Option<ItemState> {
    v.is_object().then(|| ItemState {
        instance_id: v
            .get("instanceId")
            .map(|id| kit_items::parse_instance_id(id.as_str().unwrap()).unwrap()),
        consumed_charges: v.get("consumedCharges").and_then(Value::as_i64),
        charges: int(&v["charges"]),
        tag: opt_int(&v["compostType"]).map(|c| c as u8),
    })
}

fn spawn_opts(v: &Value) -> SpawnOpts {
    SpawnOpts {
        owner: opt_int(&v["ownerId"]),
        reward_owner: None,
        private_ticks: opt_int(&v["privateTicks"]),
        duration_ticks: opt_int(&v["durationTicks"]),
        monster_drop: flag(&v["isMonsterDrop"]),
        pvp: flag(&v["isWilderness"]),
        consumable: flag(&v["isConsumable"]),
        static_key: None,
        death_pile: flag(&v["persistentDeathPile"]),
        skip_log: flag(&v["skipCollectionLog"]),
        state: state(&v["state"]),
    }
}

fn persisted(v: &Value) -> Persisted {
    Persisted {
        item_id: int(&v["itemId"]) as i32,
        quantity: int(&v["quantity"]),
        tile: tile(&v["tile"]),
        remaining_ticks: int(&v["remainingTicks"]),
        death_pile: flag(&v["persistentDeathPile"]),
        skip_log: flag(&v["skipCollectionLog"]),
        state: state(&v["state"]),
    }
}

fn persisted_json(p: &Persisted) -> Value {
    let mut v = json!({
        "itemId": p.item_id, "quantity": p.quantity, "remainingTicks": p.remaining_ticks,
        "tile": {"x": p.tile.x, "y": p.tile.y, "level": p.tile.level},
    });
    if p.death_pile {
        v["persistentDeathPile"] = json!(true);
    }
    if p.skip_log {
        v["skipCollectionLog"] = json!(true);
    }
    if let Some(s) = p.state {
        v["state"] = state_json(s);
    }
    v
}

fn state_json(s: ItemState) -> Value {
    let mut v = json!({"version": 1, "charges": s.charges});
    if let Some(c) = s.tag {
        v["compostType"] = json!(c);
    }
    if let Some(id) = s.instance_id {
        v["instanceId"] = json!(kit_core::hex(&id));
    }
    v
}

fn stack_row(s: &Stack) -> Value {
    json!([
        s.id,
        s.item_id,
        s.quantity,
        s.tile.x,
        s.tile.y,
        s.tile.level,
        s.world_view,
        s.created_tick,
        s.owner,
        s.private_until,
        s.expires,
        s.static_key,
        u8::from(s.death_pile),
        u8::from(s.skip_log),
        s.state.map(|st| json!([st.charges, st.tag]))
    ])
}

fn payload_json(p: &Payload) -> Value {
    let mut v = json!({
        "id": p.id, "itemId": p.item_id, "quantity": p.quantity,
        "tile": {"x": p.tile.x, "y": p.tile.y, "level": p.tile.level},
        "createdTick": p.created_tick, "isPrivate": p.is_private, "ownership": p.ownership,
    });
    if let Some(t) = p.private_until {
        v["privateUntilTick"] = json!(t);
    }
    if let Some(t) = p.expires {
        v["expiresTick"] = json!(t);
    }
    if let Some(o) = p.owner {
        v["ownerId"] = json!(o);
    }
    v
}

fn frame_json(f: &Option<Frame>) -> Value {
    let list = |ps: &[Payload]| Value::from(ps.iter().map(payload_json).collect::<Vec<_>>());
    match f {
        None => Value::Null,
        Some(Frame::Snapshot { serial, stacks }) => {
            json!({"kind": "snapshot", "serial": serial, "stacks": list(stacks)})
        }
        Some(Frame::Delta {
            serial,
            upserts,
            removes,
        }) => {
            json!({"kind": "delta", "serial": serial, "upserts": list(upserts), "removes": removes})
        }
    }
}

fn pickup_message(e: PickupError) -> Option<&'static str> {
    Some(match e {
        PickupError::CantReach => "You can't reach that.",
        PickupError::TooFar => "You are too far away to pick that up.",
        PickupError::Invalid => return None,
        PickupError::Gone => "Too late - it's gone!",
        PickupError::AlreadyHave => "You already have one of those.",
        PickupError::InventoryFull => "Your inventory is too full to pick that up.",
    })
}

#[test]
fn ground_scenario() {
    let d = data();
    let (tables, rules) = (tables(), rules());
    let mut ground = Ground::new(items());
    ground.rules = OSRS;
    let mut views = Views::default();
    let mut rng = Mulberry32::new(int(&d["groundSeed"]) as u32);
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();

    for t in d["ticks"].as_array().unwrap() {
        let tick = int(&t["tick"]);
        for (i, op) in t["ops"].as_array().unwrap().iter().enumerate() {
            let kind = op["op"].as_str().unwrap();
            let at = format!("tick {tick} op {i} {kind}");
            *counts.entry(kind.into()).or_default() += 1;
            let mut messages: Vec<String> = Vec::new();
            let result: Value = match kind {
                "static" => {
                    let s = &op["spawn"];
                    let spawn = StaticSpawn {
                        key: s["key"].as_str().map(String::from),
                        item_id: int(&s["itemId"]) as i32,
                        quantity: int(&s["quantity"]),
                        tile: tile(&s["tile"]),
                        respawn_ticks: int(&s["respawnTicks"]),
                        world_view: opt_int(&s["worldViewId"]).unwrap_or(-1) as i32,
                    };
                    json!(ground.register_static(&spawn, tick))
                }
                "spawn" => json!(ground.spawn(
                    int(&op["itemId"]) as i32,
                    int(&op["quantity"]),
                    tile(&op["tile"]),
                    tick,
                    &spawn_opts(&op["opts"]),
                    int(&op["worldViewId"]) as i32,
                )),
                "kill" => {
                    let at = tile(&op["tile"]);
                    let drops = roll_json(
                        &tables,
                        &rules,
                        &op["npc"],
                        (at.x, at.y),
                        flag(&op["isWilderness"]),
                        &op["recipients"],
                        &mut rng,
                    );
                    for drop in &drops {
                        let opts = SpawnOpts {
                            owner: drop.owner,
                            monster_drop: true,
                            ..SpawnOpts::default()
                        };
                        ground.spawn(drop.item_id, drop.quantity, at, tick, &opts, -1);
                    }
                    json!(drops.len())
                }
                "pickup" => {
                    let pid = int(&op["player"]);
                    let pos = &op["pos"];
                    let viewer = Viewer {
                        id: pid,
                        tile: Tile {
                            x: int(&pos[0]) as i32,
                            y: int(&pos[1]) as i32,
                            level: int(&pos[2]) as i32,
                        },
                        world_view: int(&pos[3]) as i32,
                    };
                    // Non-integer requests are rejected like non-positive ones.
                    let requested = match &op["requested"] {
                        Value::Null => None,
                        v => Some(v.as_i64().unwrap_or(0)),
                    };
                    let target = ground.pickup_target(
                        &viewer,
                        tile(&op["tile"]),
                        int(&op["itemId"]) as i32,
                        int(&op["stackId"]) as u32,
                        requested,
                        tick,
                    );
                    let taken = target.and_then(|(s, quantity)| {
                        let capacity = if s.state.is_some() {
                            int(&op["freeSlots"])
                        } else {
                            int(&op["capacity"])
                        };
                        let limit = opt_int(&op["limit"]).unwrap_or(MAX_QUANTITY);
                        let take = pickup_amount(quantity, limit, s.quantity, capacity)?;
                        Ok((s.id, s.item_id, s.skip_log, take))
                    });
                    match taken {
                        Err(e) => messages.extend(pickup_message(e).map(String::from)),
                        Ok((id, item, skip_log, take)) => {
                            if ground.remove(id, take, tick, Some(pid)).is_none() {
                                messages.push("Too late - it's gone!".into());
                            } else {
                                views.force_snapshot(pid);
                                if !skip_log {
                                    messages.push(format!("log:{item}"));
                                }
                            }
                        }
                    }
                    Value::Null
                }
                "remove" => {
                    let r = ground.remove(
                        int(&op["id"]) as u32,
                        op["quantity"].as_f64().unwrap() as i64,
                        tick,
                        opt_int(&op["requester"]),
                    );
                    r.map_or(Value::Null, |r| {
                        json!([r.removed, r.remaining, r.static_key])
                    })
                }
                "logout" => {
                    let pid = int(&op["player"]);
                    let saved = ground.snapshot_owned(pid, tick);
                    ground.detach_owned(pid);
                    views.clear(pid);
                    Value::from(saved.iter().map(persisted_json).collect::<Vec<_>>())
                }
                "login" => {
                    let entries: Vec<Persisted> = op["entries"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(persisted)
                        .collect();
                    ground.restore_owned(int(&op["player"]), &entries, tick);
                    Value::Null
                }
                "removeOwned" => json!(ground.remove_owned_by(
                    int(&op["player"]),
                    opt_int(&op["worldViewId"]).map(|w| w as i32)
                )),
                "removeWorldView" => {
                    json!(ground.remove_world_view(int(&op["worldViewId"]) as i32))
                }
                "restoreStatic" => {
                    json!(ground.restore_static_now(op["key"].as_str().unwrap(), tick))
                }
                k => panic!("op {k}"),
            };
            assert_eq!(result, op["result"], "{at} result");
            assert_eq!(json!(messages), op["messages"], "{at} messages");
        }

        ground.tick(tick);
        assert_eq!(
            i64::try_from(ground.serial()).unwrap(),
            int(&t["serial"]),
            "tick {tick} serial"
        );
        if !t["stacks"].is_null() {
            let rows: Vec<Value> = ground.stacks().map(stack_row).collect();
            assert_eq!(Value::from(rows), t["stacks"], "tick {tick} stacks");
        }
        for p in t["pos"].as_array().unwrap() {
            let viewer = Viewer {
                id: int(&p[0]),
                tile: Tile {
                    x: int(&p[1]) as i32,
                    y: int(&p[2]) as i32,
                    level: int(&p[3]) as i32,
                },
                world_view: int(&p[4]) as i32,
            };
            let frame = views.frame(&ground, &viewer, tick);
            assert_eq!(
                frame_json(&frame),
                t["frames"][viewer.id.to_string()],
                "tick {tick} player {} frame",
                viewer.id
            );
        }
    }
    assert!(
        counts["pickup"] > 100 && counts["kill"] > 50 && counts["login"] > 10,
        "{counts:?}"
    );
}

/// ENG-41: a PvP-only entry drops only for a kill in a PvP zone.
#[test]
fn pvp_only_entries_need_a_pvp_kill() {
    let entry = json!({ "itemId": 995, "probability": 1, "quantity": { "min": 1, "max": 1 },
        "condition": { "pvpOnly": true } });
    let pool = json!({ "category": "tertiary", "kind": "independent", "rolls": 1,
        "nothingProbability": 0, "entries": [entry] });
    let table = json::table(&json!({ "always": [], "pools": [pool], "preRoll": [],
        "preRollPools": [] }))
    .unwrap();
    let roll_at = |pvp| {
        let ctx = DropCtx {
            npc: 1,
            tile: (0, 0),
            pvp,
        };
        kit_ground::roll(&table, &rules(), ctx, &[], &mut Mulberry32::new(1)).len()
    };
    assert_eq!((roll_at(false), roll_at(true)), (0, 1));
}

#[test]
fn public_piles_preserve_stable_beneficiaries_across_merge_and_rebind() {
    let mut ground = Ground::new(BTreeMap::from([(
        77,
        ItemDef {
            stackable: true,
            tradeable: true,
            powered_untradeable: false,
            value: 1,
        },
    )]));
    ground.rules = OSRS;
    let at = Tile {
        x: 10,
        y: 10,
        level: 0,
    };
    let mut first = SpawnOpts {
        owner: Some(1),
        reward_owner: Some("first".into()),
        private_ticks: Some(0),
        duration_ticks: Some(300),
        ..Default::default()
    };
    let id = ground.spawn(77, 2, at, 0, &first, -1).unwrap();
    assert_eq!(ground.spawn(77, 3, at, 1, &first, -1), Some(id));
    let second = SpawnOpts {
        owner: Some(2),
        reward_owner: Some("second".into()),
        ..first.clone()
    };
    let other = ground.spawn(77, 4, at, 2, &second, -1).unwrap();
    assert_ne!(id, other, "public visibility cannot mix beneficiaries");
    ground.bind_reward_owner("first", None);
    ground.bind_reward_owner("first", Some(9));
    assert_eq!(ground.get(id).unwrap().owner, Some(9));
    assert_eq!(ground.get(id).unwrap().quantity, 5);
    assert_eq!(ground.get(other).unwrap().owner, Some(2));
    first.owner = Some(9);
    assert_eq!(ground.spawn(77, 1, at, 3, &first, -1), Some(id));
    assert_eq!(ground.get(id).unwrap().quantity, 6);
}

#[test]
fn guaranteed_rewards_apply_recipient_variable_ranges_without_rng_draws() {
    let table=json::table(&json!({"always":[
        {"itemId":33,"quantity":{"min":1,"max":1}},
        {"itemId":77,"quantity":{"min":1,"max":1},"condition":{"varps":[{"id":70,"min":3,"max":3},{"id":72,"min":4,"max":6}],"varbits":[{"id":17,"min":1,"max":1}]}}
    ]})).unwrap();
    for (first, second, bit, eligible) in [
        (2, 4, 1, false),
        (3, 3, 1, false),
        (3, 4, 0, false),
        (3, 4, 1, true),
        (3, 6, 1, true),
        (3, 7, 1, false),
        (4, 4, 1, false),
    ] {
        let facts = Facts(
            json!({"varps":{"70":first,"72":second},"varbits":{"17":bit},"owned":[],"equipment":[],"tile":[0,0]}),
        );
        let recipient = Recipient {
            owner: Some(9),
            player: Some(&facts),
            multiplier: 1.0,
        };
        let mut rng = Mulberry32::new(42);
        let mut untouched = Mulberry32::new(42);
        let drops = roll(
            &table,
            &rules(),
            DropCtx {
                npc: 1,
                tile: (0, 0),
                pvp: false,
            },
            &[recipient],
            &mut rng,
        );
        assert_eq!(drops.iter().any(|d| d.item_id == 77), eligible);
        assert_eq!(
            drops.iter().find(|d| d.item_id == 33).unwrap().owner,
            Some(9)
        );
        assert_eq!(
            rng.random(),
            untouched.random(),
            "eligibility and fixed guaranteed quantities do not draw RNG"
        );
    }
    for recipients in [
        vec![],
        vec![Recipient {
            owner: Some(9),
            player: None,
            multiplier: 1.0,
        }],
    ] {
        let drops = roll(
            &table,
            &rules(),
            DropCtx {
                npc: 1,
                tile: (0, 0),
                pvp: false,
            },
            &recipients,
            &mut Mulberry32::new(42),
        );
        assert_eq!(
            drops.iter().map(|d| d.item_id).collect::<Vec<_>>(),
            vec![33]
        );
    }
}

#[test]
fn variable_range_conditions_apply_to_pre_rolls_pools_and_alternate_rewards() {
    let condition = json!({"varps":[{"id":70,"min":3,"max":3}]});
    let entry =
        json!({"itemId":77,"quantity":{"min":1,"max":1},"probability":1,"condition":condition});
    let pool = json!({"kind":"independent","category":"main","rolls":1,"nothingProbability":0,"entries":[entry]});
    for field in ["preRoll", "preRollPools", "pools"] {
        let mut raw = json!({});
        raw[field] = if field == "preRoll" {
            json!([entry])
        } else {
            json!([pool])
        };
        let table = json::table(&raw).unwrap();
        for stage in [2, 3, 4] {
            let facts = Facts(json!({"varps":{"70":stage},"owned":[],"equipment":[],"tile":[0,0]}));
            let drops = roll(
                &table,
                &rules(),
                DropCtx {
                    npc: 1,
                    tile: (0, 0),
                    pvp: false,
                },
                &[Recipient {
                    owner: Some(9),
                    player: Some(&facts),
                    multiplier: 1.0,
                }],
                &mut Mulberry32::new(42),
            );
            assert_eq!(
                drops.iter().any(|d| d.item_id == 77),
                stage == 3,
                "{field}, stage {stage}"
            );
        }
    }
    let table=json::table(&json!({"always":[{"itemId":77,"quantity":{"min":1,"max":1},"alternateReward":{"itemId":88,"quantity":{"min":1,"max":1},"condition":condition}}]})).unwrap();
    for stage in [2, 3] {
        let facts = Facts(json!({"varps":{"70":stage},"owned":[],"equipment":[],"tile":[0,0]}));
        let drops = roll(
            &table,
            &rules(),
            DropCtx {
                npc: 1,
                tile: (0, 0),
                pvp: false,
            },
            &[Recipient {
                owner: Some(9),
                player: Some(&facts),
                multiplier: 1.0,
            }],
            &mut Mulberry32::new(42),
        );
        assert_eq!(drops[0].item_id, if stage == 3 { 88 } else { 77 });
    }
}

#[test]
fn malformed_variable_ranges_cannot_turn_into_unconditional_rewards() {
    for ranges in [
        json!("invalid"),
        json!({}),
        json!([{"id":-1,"min":0,"max":1}]),
        json!([{"id":4294967296_u64,"min":0,"max":1}]),
        json!([{"id":1,"min":2,"max":1}]),
        json!([{"id":1,"min":0.5,"max":1}]),
        json!([{"id":1,"min":0}]),
    ] {
        assert!(json::table(&json!({"always":[{"itemId":77,"quantity":{"min":1,"max":1},"condition":{"varps":ranges}}]})).is_none());
    }
    // Variable values are signed; ids and ranges are generic game data.
    assert!(json::table(&json!({"always":[{"itemId":77,"quantity":{"min":1,"max":1},"condition":{"varps":[{"id":1,"min":-3,"max":-1}]}}]})).is_some());
}

#[test]
fn guaranteed_variable_gates_are_recipient_scoped_even_for_a_zero_stage() {
    let table=json::table(&json!({"always":[{"itemId":77,"quantity":{"min":1,"max":1},"condition":{"varps":[{"id":70,"min":0,"max":0}]}}]})).unwrap();
    let zero = Facts(json!({"varps":{},"owned":[],"equipment":[],"tile":[0,0]}));
    let one = Facts(json!({"varps":{"70":1},"owned":[],"equipment":[],"tile":[0,0]}));
    let recipients = [
        Recipient {
            owner: Some(2),
            player: Some(&one),
            multiplier: 1.0,
        },
        Recipient {
            owner: Some(3),
            player: Some(&zero),
            multiplier: 1.0,
        },
        Recipient {
            owner: Some(4),
            player: None,
            multiplier: 1.0,
        },
    ];
    let drops = roll(
        &table,
        &rules(),
        DropCtx {
            npc: 1,
            tile: (0, 0),
            pvp: false,
        },
        &recipients,
        &mut Mulberry32::new(42),
    );
    assert_eq!(
        drops,
        vec![Drop {
            item_id: 77,
            quantity: 1,
            owner: Some(3)
        }]
    );
}
