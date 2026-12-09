//! The off-world operator console: `kit-server operator <action> <account> [args]` queues a
//! journaled operator record in the world's database; the running world takes it on its next
//! tick (or the next boot), and the validator replays it like any input. `erase` is the one
//! storage action: it destroys the account's journal key (DETERMINISM.md section 8).

use std::path::Path;

use kit_protocol::wire::OperatorAction;
use kit_sim::Rank;

use crate::store::SqliteStore;

/// `mute|unmute|kick|ban <account> [ticks]` (ticks 0 or absent: until lifted),
/// `restore <account> <item> <quantity>`, `rollback <account> <tick>`, `rename <account> <new name>`,
/// `announce <text>`.
pub fn action(words: &[String]) -> Result<OperatorAction, String> {
    let usage = || {
        "operator actions: mute|ban <account> [ticks], unmute|kick <account>, \
         restore <account> <item> <quantity>, rollback <account> <tick>, erase <account>, \
         rename <account> <name>, announce <text>, loc <x> <y> <level> <old id> <old shape> \
         <old rotation> <new id> <new shape> <new rotation>, loc clear <x> <y> <level> <old id> <old shape>"
            .to_string()
    };
    match words.first().map(String::as_str) {
        Some("loc") => return loc_action(&words[1..]).ok_or_else(usage),
        Some("announce") if words.len() > 1 => {
            return Ok(OperatorAction::Announce {
                text: words[1..].join(" "),
            });
        }
        _ => {}
    }
    let arg = |i: usize| -> Result<i64, String> {
        words.get(i).and_then(|w| w.parse().ok()).ok_or_else(usage)
    };
    let (verb, target) = match words {
        [v, t, ..] => (v.as_str(), t.clone()),
        _ => return Err(usage()),
    };
    if verb == "rename" {
        let name = words.get(2).ok_or_else(usage)?.clone();
        return Ok(OperatorAction::Rename { target, name });
    }
    let ticks = match (verb, words.get(2)) {
        ("mute" | "ban", Some(t)) => t.parse().map_err(|_| usage())?,
        _ => 0,
    };
    Ok(match verb {
        "mute" => OperatorAction::Mute { target, ticks },
        "unmute" => OperatorAction::Unmute { target },
        "kick" => OperatorAction::Kick { target },
        "ban" => OperatorAction::Ban { target, ticks },
        "restore" => OperatorAction::RestoreItem {
            target,
            item: i32::try_from(arg(2)?).map_err(|_| usage())?,
            quantity: arg(3)?,
        },
        "rollback" => OperatorAction::Rollback {
            target,
            tick: u64::try_from(arg(2)?).map_err(|_| usage())?,
        },
        _ => return Err(usage()),
    })
}

/// `loc <x> <y> <level> <old id> <old shape> <old rotation> <new id> <new shape> <new rotation>`
/// or `loc clear <x> <y> <level> <old id> <old shape>`: a shared loc edit for in-world building.
fn loc_action(words: &[String]) -> Option<OperatorAction> {
    let clear = words.first().map(String::as_str) == Some("clear");
    let w = if clear { &words[1..] } else { words };
    let n = |i: usize| w.get(i)?.parse::<i64>().ok();
    Some(if clear {
        if w.len() != 5 {
            return None;
        }
        OperatorAction::LocClear {
            x: n(0)?,
            y: n(1)?,
            level: n(2)?,
            old_id: n(3)?,
            old_shape: n(4)?,
        }
    } else {
        if w.len() != 9 {
            return None;
        }
        OperatorAction::Loc {
            x: n(0)?,
            y: n(1)?,
            level: n(2)?,
            old_id: n(3)?,
            old_shape: n(4)?,
            old_rotation: n(5)?,
            new_id: n(6)?,
            new_shape: n(7)?,
            new_rotation: n(8)?,
        }
    })
}

/// Queues `action` by console operator `name` (admin rank) for `world`. A rollback carries the
/// account's latest validated save at or before its tick: from the save history, else from the
/// latest snapshot at or before it.
pub fn queue(db: &Path, world: &str, name: &str, action: &OperatorAction) -> Result<(), String> {
    let mut store = SqliteStore::open(db).map_err(|e| e.to_string())?;
    let save = match action {
        OperatorAction::Rollback { target, tick } => {
            let key = account(db, target)?;
            let snapshot = |store: &mut SqliteStore| -> Result<(u64, serde_json::Value), String> {
                let (at, snapshot) = (store.snapshots_until(world, *tick))
                    .map_err(|e| e.to_string())?
                    .pop()
                    .ok_or_else(|| format!("no snapshot at or before tick {tick}"))?;
                let save = (kit_sim::snapshot_saves(&snapshot)?.remove(&key))
                    .ok_or_else(|| format!("{target} has no save at tick {at}"))?;
                Ok((at, save))
            };
            let (at, save) = match store
                .save_at(world, &key, *tick)
                .map_err(|e| e.to_string())?
            {
                Some(s) => s,
                None => snapshot(&mut store)?,
            };
            eprintln!("kit-server: rollback of {target} to its save at tick {at}");
            Some(save)
        }
        _ => None,
    };
    let record = kit_sim::console_record(name, Rank::Admin, action, save.as_ref());
    store
        .queue_operator(world, &record)
        .map_err(|e| e.to_string())
}

/// Destroys `account`'s journal key: its sealed records can never be read again. Refused while
/// the key sealed a record after the latest snapshot (retry after the next checkpoint).
pub fn erase(db: &Path, world: &str, account: &str) -> Result<(), String> {
    let mut store = SqliteStore::open(db).map_err(|e| e.to_string())?;
    let account = self::account(db, account)?;
    match store.erase_account(world, &account) {
        Ok(true) => Ok(()),
        Ok(false) => Err(format!(
            "{account} sealed records after the latest snapshot; retry after the next checkpoint"
        )),
        Err(e) => Err(e.to_string()),
    }
}

/// The save key of the account named `name`: `#<id>` from the accounts table, else its name
/// key (a world whose saves are keyed by name, as the engine's tests are).
fn account(db: &Path, name: &str) -> Result<String, String> {
    let directory = crate::auth::Accounts::open(db)
        .and_then(|a| a.directory())
        .map_err(|e| format!("{}: {e}", db.display()))?;
    let key = kit_sim::account_key(name);
    Ok(directory.get(&key).cloned().unwrap_or(key))
}

/// `operator upgrade <pack.js>`: stores the pack and asks the running world to switch to it on
/// behalf of operator `name`.
pub fn upgrade(db: &Path, world: &str, name: &str, bundle_path: &Path) -> Result<String, String> {
    let pack = crate::pack::PackFiles::beside(bundle_path)?.stored()?;
    let mut store = SqliteStore::open(db).map_err(|e| e.to_string())?;
    store.put_pack(&pack).map_err(|e| e.to_string())?;
    store
        .queue_upgrade(world, &pack.id, name)
        .map_err(|e| e.to_string())?;
    Ok(pack.id)
}
