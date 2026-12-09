//! Operator actions (ARCHITECTURE 3.5): mute, kick, ban, teleport-to, item restores and
//! rollbacks as journaled inputs,
//! from a player's intent or from the off-world console (`InputKind::Operator`, queued by
//! `kit-server operator`). The rank authorizes each one inside the sim, so the validator
//! replays the same decision. Sanctions live in the target's persisted props: a player in the
//! world is changed in place, an offline account through its save.

use kit_core::TickContext;
use kit_protocol::wire::{OperatorAction, ServerMessage};

use serde_json::{Value as Json, json};

use crate::content::Content;
use crate::social::Rank;
use crate::store::Store;
use crate::world::{Outbox, World, account_key};

/// Player props holding a sanction's until-tick (`u64::MAX` until lifted).
pub const MUTED_UNTIL: &str = "operator.mutedUntil";
pub const BANNED_UNTIL: &str = "operator.bannedUntil";

/// The rank an action needs.
fn needs(action: &OperatorAction) -> Rank {
    match action {
        OperatorAction::Ban { .. }
        | OperatorAction::RestoreItem { .. }
        | OperatorAction::Rollback { .. }
        | OperatorAction::Rename { .. }
        | OperatorAction::Loc { .. }
        | OperatorAction::LocClear { .. }
        | OperatorAction::Announce { .. } => Rank::Admin,
        _ => Rank::Moderator,
    }
}

/// Until-tick of a sanction, `u64::MAX` when `ticks` is 0.
fn until(tick: u64, ticks: u64) -> u64 {
    if ticks == 0 { u64::MAX } else { tick + ticks }
}

fn sanctioned(world: &World, id: u32, key: &str, tick: u64) -> bool {
    (world.content.players.get(&id))
        .and_then(|c| c.props.get(key)?.as_u64())
        .is_some_and(|u| tick < u)
}

pub(crate) fn muted(world: &World, id: u32, tick: u64) -> bool {
    sanctioned(world, id, MUTED_UNTIL, tick)
}

pub(crate) fn banned(world: &World, id: u32, tick: u64) -> bool {
    sanctioned(world, id, BANNED_UNTIL, tick)
}

pub(crate) const BANNED: &str = "Your account is banned.";

/// Saves the player and closes their socket; the disconnect that follows removes them. The client
/// shows `reason` on the login screen it returns to.
pub(crate) fn kick(
    world: &mut World,
    id: u32,
    reason: Option<&str>,
    store: &mut dyn Store,
    out: &mut Outbox,
) {
    crate::trade::leave(world, id);
    crate::phases::save_player(world, id, store);
    let msg = ServerMessage::LogoutResponse {
        success: true,
        reason: reason.map(str::to_string),
    };
    out.send(id, "logout_response", &msg);
    out.logouts.push(id);
}

/// Who runs an action: a player in the world, or the console under a name.
#[derive(Clone, Copy)]
pub(crate) enum Operator<'a> {
    Player(u32),
    Console {
        name: &'a str,
        rank: Rank,
        /// The save a rollback writes.
        save: Option<&'a Json>,
    },
}

/// An off-world operator record: `{ operator, rank, action, save }`. `save` is the save a
/// rollback writes, looked up by the console when it queues the record.
pub fn console_record(
    name: &str,
    rank: Rank,
    action: &OperatorAction,
    save: Option<&Json>,
) -> Vec<u8> {
    let mut r = json!({ "operator": name, "rank": rank.as_str(), "action": action });
    if let Some(save) = save {
        r["save"] = save.clone();
    }
    r.to_string().into_bytes()
}

/// Runs an off-world operator record; the outcome goes to the log.
pub(crate) fn console(
    world: &mut World,
    ctx: &mut TickContext,
    bytes: &[u8],
    io: (&mut dyn Store, &mut Outbox, &mut dyn Content),
) -> Vec<u32> {
    let parsed = serde_json::from_slice::<Json>(bytes).ok().and_then(|v| {
        let rank = Rank::parse(v["rank"].as_str()?)?;
        let action: OperatorAction = serde_json::from_value(v["action"].clone()).ok()?;
        Some((
            v["operator"].as_str()?.to_string(),
            rank,
            action,
            v.get("save").cloned(),
        ))
    });
    let Some((name, rank, action, save)) = parsed else {
        world
            .content
            .logs
            .push(("warn".into(), "operator console: unreadable record".into()));
        return Vec::new();
    };
    match act(
        world,
        ctx,
        Operator::Console {
            name: &name,
            rank,
            save: save.as_ref(),
        },
        &action,
        io,
    ) {
        Ok(kicked) => kicked,
        Err(why) => {
            world
                .content
                .logs
                .push(("warn".into(), format!("operator {name}: {why}")));
            Vec::new()
        }
    }
}

/// Sets or clears a sanction key in an offline account's save, found by its display name.
fn sanction_offline(
    store: &mut dyn Store,
    account: &str,
    key: &str,
    value: Option<u64>,
) -> Result<(), String> {
    let account = offline_key(store, account)?;
    let mut save = (store.load_player(&account).map_err(|e| e.to_string())?)
        .ok_or_else(|| format!("no account {account}"))?;
    if !save["content"].is_object() {
        save["content"] = json!({});
    }
    if !save["content"]["props"].is_object() {
        save["content"]["props"] = json!({});
    }
    let props = save["content"]["props"]
        .as_object_mut()
        .expect("props object");
    match value {
        Some(v) => props.insert(key.into(), v.into()),
        None => props.remove(key),
    };
    store
        .save_player(&account, &save)
        .map_err(|e| e.to_string())
}

/// The save key of the offline account named `name`: its id through the store's directory,
/// else (an account without one) its name key.
pub(crate) fn offline_key(store: &mut dyn Store, name: &str) -> Result<String, String> {
    Ok((store.account_by_name(name).map_err(|e| e.to_string())?)
        .unwrap_or_else(|| account_key(name)))
}

fn restore_offline(
    world: &World,
    store: &mut dyn Store,
    account: &str,
    item: i32,
    quantity: i64,
) -> Result<(), String> {
    let account = offline_key(store, account)?;
    let mut save = (store.load_player(&account).map_err(|e| e.to_string())?)
        .ok_or_else(|| format!("no account {account}"))?;
    let rules = &world.rules.items;
    let mut record =
        kit_items::PlayerRecord::from_json(&save, rules).map_err(|e| format!("{e:?}"))?;
    if !record
        .bank
        .add(rules, i64::from(item), quantity, None, None)
    {
        return Err(format!("{account}'s bank has no room for {item}"));
    }
    if let Json::Object(o) = &mut save {
        o.extend(record.to_json(rules));
    }
    store
        .save_player(&account, &save)
        .map_err(|e| e.to_string())
}

/// Runs `action` from operator `by`. Returns the players it kicked.
pub(crate) fn act(
    world: &mut World,
    ctx: &mut TickContext,
    by: Operator<'_>,
    action: &OperatorAction,
    (store, out, content): (&mut dyn Store, &mut Outbox, &mut dyn Content),
) -> Result<Vec<u32>, String> {
    let (rank, name) = match by {
        Operator::Player(id) => (world.players[&id].rank, world.players[&id].name.clone()),
        Operator::Console { name, rank, .. } => (rank, format!("console {name}")),
    };
    if rank < needs(action) {
        return Err(format!("operator action needs {}", needs(action).as_str()));
    }
    if let OperatorAction::Announce { text } = action {
        let text = text.trim();
        if text.is_empty() {
            return Err("an announcement needs text".into());
        }
        // A game message, not chat: no speaker, no word filter, no rate limit.
        for id in world.connected_players() {
            crate::messages::chat(world, id, text);
        }
        report(world, by, &name, &format!("Announced: {text}"));
        return Ok(Vec::new());
    }
    let (OperatorAction::Mute { target, .. }
    | OperatorAction::Unmute { target }
    | OperatorAction::Kick { target }
    | OperatorAction::Ban { target, .. }
    | OperatorAction::TeleportTo { target }
    | OperatorAction::RestoreItem { target, .. }
    | OperatorAction::Rollback { target, .. }
    | OperatorAction::Rename { target, .. }) = action
    else {
        // World geometry, not an account: the host applies it for everyone in the scene.
        content.operator_loc(world, ctx.tick, action)?;
        return Ok(Vec::new());
    };
    let tick = ctx.tick;
    let in_world = world.player_by_name(target).map(|p| (p.id, p.connected()));
    let Some((t, online)) = in_world else {
        // An offline account: its save carries the sanction to the next world entry.
        let said = match action {
            OperatorAction::Mute { ticks, .. } => {
                sanction_offline(store, target, MUTED_UNTIL, Some(until(tick, *ticks)))?;
                format!("Muted {target} (offline).")
            }
            OperatorAction::Unmute { .. } => {
                sanction_offline(store, target, MUTED_UNTIL, None)?;
                format!("Unmuted {target} (offline).")
            }
            OperatorAction::Ban { ticks, .. } => {
                sanction_offline(store, target, BANNED_UNTIL, Some(until(tick, *ticks)))?;
                format!("Banned {target} (offline).")
            }
            OperatorAction::RestoreItem { item, quantity, .. } => {
                restore_offline(world, store, target, *item, *quantity)?;
                format!("Restored {quantity} x {item} to {target}'s bank (offline).")
            }
            OperatorAction::Rollback { tick: to, .. } => {
                let Operator::Console {
                    save: Some(save), ..
                } = by
                else {
                    return Err("a rollback is queued from the console".into());
                };
                let account = offline_key(store, target)?;
                (store.save_player(&account, save)).map_err(|e| e.to_string())?;
                format!("Rolled {target} back to tick {to}.")
            }
            OperatorAction::Rename { name, .. } => {
                crate::social::rename_offline(world, store, target, name)?;
                format!("Renamed {target} to {name} (offline).")
            }
            _ => return Err(format!("{target} is not online")),
        };
        report(world, by, &name, &said);
        return Ok(Vec::new());
    };
    fn props(w: &mut World, t: u32) -> &mut std::collections::BTreeMap<String, serde_json::Value> {
        &mut w.content.player(t).props
    }
    let (said, kicked) = match action {
        OperatorAction::Mute { ticks, .. } => {
            props(world, t).insert(MUTED_UNTIL.into(), until(tick, *ticks).into());
            (format!("Muted {target}."), None)
        }
        OperatorAction::Unmute { .. } => {
            props(world, t).remove(MUTED_UNTIL);
            (format!("Unmuted {target}."), None)
        }
        OperatorAction::Kick { .. } if online => (format!("Kicked {target}."), Some(t)),
        OperatorAction::Ban { ticks, .. } => {
            props(world, t).insert(BANNED_UNTIL.into(), until(tick, *ticks).into());
            (format!("Banned {target}."), online.then_some(t))
        }
        OperatorAction::RestoreItem { item, quantity, .. } => {
            let rules = &world.rules.items;
            let bank = &mut world.players.get_mut(&t).expect("in world").record.bank;
            if !bank.add(rules, i64::from(*item), *quantity, None, None) {
                return Err(format!("{target}'s bank has no room for {item}"));
            }
            world.content.out(t).bank = true;
            (
                format!("Restored {quantity} x {item} to {target}'s bank."),
                None,
            )
        }
        OperatorAction::Rollback { .. } => {
            return Err(format!("{target} is in the world: kick them first"));
        }
        OperatorAction::Rename { name, .. } => {
            let old = crate::social::rename(world, store, t, name)?;
            (format!("Renamed {old} to {name}."), None)
        }
        OperatorAction::TeleportTo { .. } if online => {
            let Operator::Player(id) = by else {
                return Err("teleport-to needs an operator in the world".into());
            };
            let a = &world.players[&t].actor;
            let to = (a.tile_x, a.tile_y, a.level);
            let view = world.content.player(t).world_view;
            world.content.set_world_view(id, view);
            crate::social::move_player(world, ctx, id, to, content);
            (format!("Teleported to {target}."), None)
        }
        _ => return Err(format!("{target} is not online")),
    };
    report(world, by, &name, &said);
    if let Some(t) = kicked {
        let reason = matches!(action, OperatorAction::Ban { .. }).then_some(BANNED);
        kick(world, t, reason, store, out);
    }
    Ok(kicked.into_iter().collect())
}

fn report(world: &mut World, by: Operator<'_>, name: &str, said: &str) {
    if let Operator::Player(id) = by {
        crate::messages::chat(world, id, said);
    }
    world
        .content
        .logs
        .push(("info".into(), format!("operator {name}: {said}")));
}
