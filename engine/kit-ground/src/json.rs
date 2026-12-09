//! Content data from JSON: resolved drop tables, the nested-table rules, item rules and
//! static spawns. Malformed data is `None`.

use alloc::string::String;
use alloc::vec::Vec;

use serde_json::Value;

use crate::{
    Condition, DropRules, Entry, ItemDef, Nested, Pool, Quantity, Remainder, Slot, SlotTable,
    StaticSpawn, Table, Talisman, Tile,
};

fn int(v: &Value) -> Option<i64> {
    v.as_i64()
}

fn flag(v: &Value) -> bool {
    v.as_bool().unwrap_or(false)
}

fn ids(v: &Value) -> Option<Vec<i32>> {
    match v.as_array() {
        Some(a) => a.iter().map(|x| int(x).map(|i| i as i32)).collect(),
        None => Some(Vec::new()),
    }
}

fn list<T>(v: &Value, f: impl Fn(&Value) -> Option<T>) -> Option<Vec<T>> {
    match v.as_array() {
        Some(a) => a.iter().map(f).collect(),
        None => Some(Vec::new()),
    }
}

fn quantity(v: &Value) -> Option<Quantity> {
    Some(Quantity {
        min: int(&v["min"])?,
        max: int(&v["max"])?,
        step: int(&v["step"]),
    })
}

/// `None` inside: malformed; outer `None`: absent.
fn condition(v: &Value) -> Option<Option<Condition>> {
    if !v.is_object() {
        return Some(None);
    }
    let k = &v["priorNpcKills"];
    let prior_kills = match k.is_object() {
        true => Some((
            int(&k["npcTypeId"])? as u32,
            int(&k["min"])?,
            int(&k["max"])?,
        )),
        false => None,
    };
    Some(Some(Condition {
        prior_kills,
        varps: match v.get("varps") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(rows)) => rows
                .iter()
                .map(|r| {
                    let id = u32::try_from(int(&r["id"])?).ok()?;
                    let (min, max) = (int(&r["min"])?, int(&r["max"])?);
                    (min <= max).then_some((id, min, max))
                })
                .collect::<Option<Vec<_>>>()?,
            Some(_) => return None,
        },
        varbits: list(&v["varbits"], |r| {
            Some((int(&r["id"])? as u32, int(&r["min"])?, int(&r["max"])?))
        })?,
        pvp_only: flag(&v["pvpOnly"]),
        excluded_owned: ids(&v["excludedOwnedItemIds"])?,
        min_quest_points: int(&v["minimumQuestPoints"]),
        required_equipped: ids(&v["requiredAnyEquippedItemIds"])?,
    }))
}

fn entry(v: &Value) -> Option<Entry> {
    let alt = &v["alternateReward"];
    let alternate = match alt.is_object() {
        true => Some((
            int(&alt["itemId"])? as i32,
            quantity(&alt["quantity"])?,
            condition(&alt["condition"])?.unwrap_or_default(),
        )),
        false => None,
    };
    Some(Entry {
        item_id: int(&v["itemId"])? as i32,
        quantity: quantity(&v["quantity"])?,
        probability: v["probability"].as_f64(),
        alt_probability: v["altProbability"].as_f64(),
        condition: condition(&v["condition"])?,
        alt_condition: condition(&v["altCondition"])?,
        boost: flag(&v["dropBoostEligible"]),
        alternate,
    })
}

fn nested(v: &Value) -> Option<Nested> {
    match v.as_str()? {
        "gem" => Some(Nested::Gem),
        "rare" => Some(Nested::Rare),
        "herb" => Some(Nested::Herb),
        "tree-herb-seed" => Some(Nested::Seed),
        _ => None,
    }
}

fn pool(v: &Value) -> Option<Pool> {
    let remainder_tables = match v["remainderTables"].as_array() {
        Some(a) => Some(
            a.iter()
                .map(|r| {
                    Some(Remainder {
                        table: nested(&r["table"])?,
                        rolls: int(&r["rolls"])? as u32,
                        probability: r["probability"].as_f64()?,
                    })
                })
                .collect::<Option<Vec<_>>>()?,
        ),
        None => None,
    };
    let remainder_table = match v["remainderTable"].is_string() {
        true => Some(nested(&v["remainderTable"])?),
        false => None,
    };
    Some(Pool {
        weighted: v["kind"] == "weighted",
        tertiary: v["category"] == "tertiary",
        rolls: int(&v["rolls"])? as u32,
        entries: list(&v["entries"], entry)?,
        nothing: v["nothingProbability"].as_f64()?,
        remainder_tables,
        remainder_table,
        remainder_table_probability: v["remainderTableProbability"].as_f64(),
    })
}

/// A resolved NPC drop table.
pub fn table(v: &Value) -> Option<Table> {
    Some(Table {
        always: list(&v["always"], entry)?,
        pre_roll: list(&v["preRoll"], entry)?,
        pre_roll_pools: list(&v["preRollPools"], pool)?,
        pools: list(&v["pools"], pool)?,
    })
}

fn slot_table(v: &Value) -> Option<SlotTable> {
    Some(SlotTable {
        size: int(&v["size"])? as u32,
        wealth_size: int(&v["wealthSize"])? as u32,
        empty: int(&v["empty"])? as u32,
        slots: list(&v["slots"], |s| {
            Some(Slot {
                item: int(&s["item"])? as i32,
                weight: int(&s["weight"])? as u32,
                quantity: int(&s["quantity"])?,
            })
        })?,
    })
}

/// The nested tables and the facts they read.
pub fn drop_rules(v: &Value) -> Option<DropRules> {
    let t = &v["talisman"];
    Some(DropRules {
        quest_points_varp: int(&v["questPointsVarp"])? as u32,
        legends_varp: int(&v["legendsVarp"])? as u32,
        legends_min: int(&v["legendsMin"])?,
        ring_slot: int(&v["ringSlot"])? as u32,
        wealth_rings: ids(&v["wealthRings"])?,
        talisman: Talisman {
            x0: int(&t["x0"])? as i32,
            x1: int(&t["x1"])? as i32,
            y0: int(&t["y0"])? as i32,
            y1: int(&t["y1"])? as i32,
            inside: int(&t["inside"])? as i32,
            outside: int(&t["outside"])? as i32,
        },
        rare: slot_table(&v["rare"])?,
        rare_gem_slots: int(&v["rareGemSlots"])? as u32,
        gem: slot_table(&v["gem"])?,
        mega: slot_table(&v["mega"])?,
        herb: slot_table(&v["herb"])?,
        seed: slot_table(&v["seed"])?,
        kill_count_state: v["killCountState"].as_str().map(String::from),
    })
}

/// `{stackable, tradeable, poweredUntradeable, value}`.
pub fn item_def(v: &Value) -> Option<ItemDef> {
    Some(ItemDef {
        stackable: flag(&v["stackable"]),
        tradeable: flag(&v["tradeable"]),
        powered_untradeable: flag(&v["poweredUntradeable"]),
        value: v["value"].as_u64()?,
    })
}

pub fn tile(v: &Value) -> Option<Tile> {
    Some(Tile {
        x: int(&v["x"])? as i32,
        y: int(&v["y"])? as i32,
        level: int(&v["level"])? as i32,
    })
}

/// `StaticGroundItemSpawn`.
pub fn static_spawn(v: &Value) -> Option<StaticSpawn> {
    Some(StaticSpawn {
        key: v["key"].as_str().map(String::from),
        item_id: int(&v["itemId"])? as i32,
        quantity: int(&v["quantity"])?,
        tile: tile(&v["tile"])?,
        respawn_ticks: int(&v["respawnTicks"])?,
        world_view: int(&v["worldViewId"]).unwrap_or(-1) as i32,
    })
}
