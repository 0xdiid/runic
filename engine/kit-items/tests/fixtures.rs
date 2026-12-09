//! Saves from `fixtures/items.json`, dumped from the TypeScript server, must load to the same
//! state (compared by hash) and round-trip to the same JSON.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use kit_items::{
    BankRules, ContainerRules, ItemDef, ItemState, Migration, PlayerRecord, Rules, SkillRules,
    VarRules, VarbitDef,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn fixture() -> Value {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures/items.json");
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

fn ints(v: &Value) -> Vec<i64> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|x| x.as_i64().unwrap())
        .collect()
}

fn ids(v: &Value) -> BTreeSet<u32> {
    ints(v).into_iter().map(|x| x as u32).collect()
}

fn pairs(v: &Value) -> Vec<(u32, i64)> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|p| (p[0].as_u64().unwrap() as u32, p[1].as_i64().unwrap()))
        .collect()
}

fn rules(f: &Value) -> Rules {
    let c = &f["content"];
    let s = &c["skills"];
    let v = &c["vars"];
    Rules {
        items: f["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| {
                let def = ItemDef {
                    bank_state_stackable: false,
                    stackable: d["stackable"].as_bool().unwrap(),
                    noted: d["noted"].as_bool().unwrap(),
                    note_link: d["noteLink"].as_i64().unwrap() as i32,
                    equip_slot: d["equipSlot"].as_u64().map(|s| s as u8),
                    blocks: ints(&d["blocks"]).into_iter().map(|b| b as u8).collect(),
                };
                (d["id"].as_i64().unwrap() as i32, def)
            })
            .collect(),
        varbits: f["varbits"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| {
                let def = VarbitDef {
                    base: d["baseVar"].as_u64().unwrap() as u32,
                    lsb: d["startBit"].as_u64().unwrap() as u8,
                    msb: d["endBit"].as_u64().unwrap() as u8,
                };
                (d["id"].as_u64().unwrap() as u32, def)
            })
            .collect(),
        vars: VarRules {
            session_varps: ids(&v["sessionVarps"]),
            session_varbits: ids(&v["sessionVarbits"]),
            zero_varps: ids(&v["zeroVarps"]),
            zero_varbits: ids(&v["zeroVarbits"]),
            migrations: v["migrations"]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| Migration {
                    varbit: m[0].as_u64().unwrap() as u32,
                    from: m[1].as_u64().map(|p| p as u32),
                    shift: m[2].as_u64().unwrap() as u8,
                    absent: m[3].as_i64().unwrap(),
                })
                .collect(),
            fresh_varps: pairs(&v["freshVarps"]),
            fresh_varbits: pairs(&v["freshVarbits"]),
        },
        skills: SkillRules {
            xp_table: ints(&s["xpTable"]),
            max_real: s["maxReal"].as_i64().unwrap(),
            max_virtual: s["maxVirtual"].as_i64().unwrap(),
            max_xp: s["maxXp"].as_i64().unwrap(),
            hitpoints: s["hitpoints"].as_u64().unwrap() as usize,
            hitpoints_cap: s["hitpointsCap"].as_i64().unwrap(),
            min_level: ints(&s["minLevel"]),
            initial_xp: ints(&s["initialXp"]).into_iter().map(|x| x * 10).collect(),
        },
        equipment_slots: c["equipment"]["slots"].as_u64().unwrap() as usize,
        ammo_slot: c["equipment"]["ammoSlot"].as_u64().unwrap() as usize,
        containers: ContainerRules {
            inventory_size: 28,
            bank: BankRules {
                default_capacity: 800,
                max_capacity: 1410,
                max_tabs: 9,
            },
        },
    }
}

fn st(s: &Option<ItemState>) -> [i64; 2] {
    s.map_or([-1, -1], |s| [s.charges, s.tag.map_or(-1, i64::from)])
}

/// The same dump as the generator's `dump`.
fn dump(p: &PlayerRecord, result: Value) -> Value {
    let inv: Vec<Value> = p
        .inventory
        .slots
        .iter()
        .enumerate()
        .filter(|(_, e)| e.item != -1 || e.qty != 0 || e.state.is_some())
        .map(|(i, e)| {
            let [c, t] = st(&e.state);
            json!([i, e.item, e.qty, c, t])
        })
        .collect();
    let bank: Vec<Value> = p
        .bank
        .slots
        .iter()
        .enumerate()
        .filter(|(_, e)| {
            e.item != -1
                || e.qty != 0
                || e.placeholder
                || e.filler
                || e.tab != 0
                || e.state.is_some()
        })
        .map(|(i, e)| {
            let [c, t] = st(&e.state);
            json!([
                i,
                e.item,
                e.qty,
                e.placeholder as u8,
                e.filler as u8,
                e.tab,
                c,
                t
            ])
        })
        .collect();
    let b = &p.bank;
    let meta = json!([
        b.capacity(),
        b.slots.len(),
        b.withdraw_notes as u8,
        b.insert_mode as u8,
        b.quantity_mode,
        b.placeholder_mode as u8,
        b.custom_quantity,
        b.current_tab,
        b.tab_display
    ]);
    let e = &p.equipment;
    let eq: Vec<Value> = (0..e.items.len())
        .filter(|&s| e.items[s] != -1 || e.qty[s] != 0 || e.states[s].is_some())
        .map(|s| {
            let [c, t] = st(&e.states[s]);
            json!([s, e.items[s], e.qty[s], c, t])
        })
        .collect();
    let skills: Vec<Value> = p
        .skills
        .skills
        .iter()
        .map(|s| json!([s.xp, s.base, s.virtual_level, s.boost]))
        .collect();
    let sorted = |m: &BTreeMap<u32, i64>| m.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>();
    json!([
        inv,
        bank,
        meta,
        eq,
        e.charges,
        sorted(&p.vars.varps),
        sorted(&p.vars.varbits),
        skills,
        p.skills.hitpoints,
        result
    ])
}

fn hash(v: &Value) -> String {
    let d = Sha256::digest(serde_json::to_string(v).unwrap());
    d.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

#[test]
fn saves_round_trip() {
    let f = fixture();
    let rules = rules(&f);
    for s in f["saves"].as_array().unwrap() {
        let name = &s["name"];
        let p = PlayerRecord::from_json(&s["input"], &rules).unwrap();
        assert_eq!(hash(&dump(&p, Value::Null)), s["h"], "state of {name}");
        assert_eq!(Value::Object(p.to_json(&rules)), s["output"], "save {name}");
        let again = PlayerRecord::from_json(&s["output"], &rules).unwrap();
        assert_eq!(
            hash(&dump(&again, Value::Null)),
            s["reloadedH"],
            "reloaded state of {name}"
        );
        assert_eq!(
            Value::Object(again.to_json(&rules)),
            s["reloaded"],
            "reload {name}"
        );
    }
}

#[test]
fn state_root_tracks_state() {
    let f = fixture();
    let rules = rules(&f);
    let a = PlayerRecord::new_account(&rules);
    let mut b = a.clone();
    assert_eq!(kit_core::state_root(&a), kit_core::state_root(&b));
    b.inventory.add(&rules, 995, 1, true, None).unwrap();
    assert_ne!(kit_core::state_root(&a), kit_core::state_root(&b));
}

/// PAR-35: a duplicate bank slot in a save replaces the earlier entry, its item state too.
#[test]
fn a_duplicate_bank_slot_takes_the_later_entrys_state() {
    let f = fixture();
    let rules = rules(&f);
    let save = serde_json::json!({ "bank": [
        { "slot": 0, "itemId": 11905, "quantity": 1, "state": { "version": 1, "charges": 9 } },
        { "slot": 0, "itemId": 995, "quantity": 5 },
    ]});
    let p = PlayerRecord::from_json(&save, &rules).unwrap();
    let s = &p.bank.slots[0];
    assert_eq!((s.item, s.qty, s.state), (995, 5, None));
}
