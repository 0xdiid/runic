//! The tick pipeline, phase by phase in `TickPhaseOrchestrator` order. Each phase names the
//! TypeScript method it mirrors; content call points go through [`Content`].

use std::collections::{BTreeMap, BTreeSet};

use kit_core::{InputKind, InputRecord, TickContext};
use kit_items::PlayerRecord;
use kit_protocol::actor::{HitsplatEvent, SpotAnimEvent};
use kit_protocol::codec::decode;
use kit_protocol::npcs::{self, NpcFrame, NpcSyncSession, NpcUpdate, NpcViewer};
use kit_protocol::players::{
    self, LivePlayer, PlayerFrame, PlayerSyncSession, PlayerView, SeqUpdate, Step,
};
use kit_protocol::wire::{Actors, Intent, Receipt, ResumeValue, ServerMessage, Target, Upstream};
use kit_world::{Actor, PathRequest, Reservation, StepRecord};
use serde_json::Value;

use crate::content::Content;
use crate::rules::SimRules;
use crate::store::{Store, StoreError};
use crate::world::{Outbox, Player, World, account_key};

pub(crate) const MAX_PATH_STEPS: usize = 128;

/// What the phases build up for the broadcast (`TickFrame`).
#[derive(Default)]
pub struct Frame {
    pub(crate) tick: u64,
    views: BTreeMap<u32, PlayerView>,
    steps: BTreeMap<i64, Vec<Step>>,
    sequences: BTreeMap<i64, SeqUpdate>,
    interactions: BTreeMap<i64, i64>,
    pub(crate) npc_updates: Vec<NpcUpdate>,
    pub hitsplats: Vec<HitsplatEvent>,
    pub spot_animations: Vec<SpotAnimEvent>,
    run_energy: Vec<(u32, ServerMessage)>,
}

impl Frame {
    /// A teleport after movement: the view snaps to the new tile and loses its steps.
    pub(crate) fn teleported(&mut self, p: &Player) {
        if let Some(v) = self.views.get_mut(&p.id) {
            v.x = i64::from(p.actor.sub_x());
            v.y = i64::from(p.actor.sub_y());
            v.level = i64::from(p.actor.level);
            v.snap = true;
        }
        self.steps.remove(&i64::from(p.id));
    }
}

pub(crate) fn run(
    world: &mut World,
    ctx: &mut TickContext,
    records: &[InputRecord],
    store: &mut dyn Store,
    content: &mut dyn Content,
) -> Result<Outbox, StoreError> {
    let mut out = Outbox {
        tick: ctx.tick,
        time: ctx.time,
        inventory_size: world.rules.items.containers.inventory_size as u32,
        ..Outbox::default()
    };
    if world.trace.is_some() {
        world.trace = Some(Vec::new());
    }
    // Account for the completed interval before processing joins and disconnects.
    // Offline and combat-retained disconnected players do not accrue connected time.
    for player in world.players.values_mut().filter(|p| p.connected()) {
        player.online_time_ms = player.online_time_ms.saturating_add(world.tick_ms);
    }
    content.on_prepare_tick(world, ctx);
    mark(world, content, "start");
    client_input(world, ctx, records, store, content, &mut out)?;
    mark(world, content, "client input");
    let mut frame = Frame {
        tick: ctx.tick,
        ..Frame::default()
    };
    pre_movement(world, ctx, &mut frame, &mut out, content);
    content.on_before_movement(world, ctx);
    mark(world, content, "pre-movement");
    movement(world, ctx, &mut frame, &mut out, content);
    let combat = world.rules.features.combat;
    if combat {
        crate::pvp::sync_hud(world);
    }
    mark(world, content, "movement");
    content.on_tick(world, ctx);
    mark(world, content, "scripts");
    // actions: the action scheduler is empty without content.
    if combat {
        crate::combat::combat(world, ctx, &mut frame, content);
    }
    refresh_interactions(world, &mut frame);
    mark(world, content, "combat");
    crate::death::tick(world, ctx, &mut frame, content);
    mark(world, content, "player death");
    content.on_scheduled(world, ctx);
    mark(world, content, "scheduled");
    post_effects(world, ctx, &mut frame, content);
    for id in std::mem::take(&mut world.content.saves) {
        save_player(world, id, store);
    }
    for name in std::mem::take(&mut world.content.group_saves) {
        save_group(world, &name, store);
    }
    if let Err(e) = crate::social::save_offline(world, store) {
        let line = format!("offline friend lists: {e}");
        world.content.logs.push(("warn".into(), line));
    }
    mark(world, content, "post-effects");
    orphaned_players(world, ctx, store, content);
    mark(world, content, "orphans");
    content.on_scheduled(world, ctx);
    mark(world, content, "late scheduled");
    broadcast_phase(world, &mut frame, &mut out, content);
    mark(world, content, "broadcast");
    Ok(out)
}

/// Records the area roots after a phase when the world is tracing.
fn mark(world: &mut World, content: &mut dyn Content, phase: &'static str) {
    if world.trace.is_some() {
        let roots = world.roots(content);
        if let Some(t) = world.trace.as_mut() {
            t.push((phase, roots));
        }
    }
}

/// `ClientInputService.drain` + `execute`: records in journal order. A frame with player id 0
/// belongs to the world entry before it; a session that ended skips its remaining frames.
fn client_input(
    world: &mut World,
    ctx: &mut TickContext,
    records: &[InputRecord],
    store: &mut dyn Store,
    content: &mut dyn Content,
    out: &mut Outbox,
) -> Result<(), StoreError> {
    let mut entered: Option<u32> = None;
    let mut ended: BTreeSet<u32> = BTreeSet::new();
    for r in records {
        let player = if r.player_id == 0 {
            entered
        } else {
            Some(r.player_id)
        };
        match r.kind {
            InputKind::WorldEntry => {
                entered = world_entry(world, ctx, &r.bytes, store, content, out)?;
                if let Some(id) = entered.filter(|&id| crate::operator::banned(world, id, ctx.tick))
                {
                    crate::operator::kick(world, id, Some(crate::operator::BANNED), store, out);
                    ended.insert(id);
                }
            }
            InputKind::Operator => {
                ended.extend(crate::operator::console(
                    world,
                    ctx,
                    &r.bytes,
                    (store, out, content),
                ));
            }
            InputKind::Disconnect => {
                if let Some(id) =
                    player.filter(|id| world.players.get(id).is_some_and(|p| p.connected()))
                {
                    disconnect(world, ctx, id, store, content);
                    ended.insert(id);
                }
            }
            InputKind::ClientPacket => {
                let Some(id) = player.filter(|id| !ended.contains(id)) else {
                    continue;
                };
                if !world.players.get(&id).is_some_and(|p| p.connected()) {
                    continue;
                }
                // Login, hello and a second handshake never run as in-world frames.
                let Ok(Upstream::Envelope(env)) = decode::<Upstream>(&r.bytes) else {
                    continue;
                };
                let p = world.players.get_mut(&id).expect("live player");
                // Seqs only move forward: a replayed or stale envelope never runs. A gap (an
                // envelope dropped at the gateway) is not an error.
                let in_order = env.seq > p.last_seq;
                out.receipts.entry(id).or_default().push(Receipt {
                    seq: env.seq,
                    accepted: in_order,
                    reason: (!in_order).then(|| format!("stale seq, last ran {}", p.last_seq)),
                });
                if in_order {
                    p.last_seq = env.seq;
                }
                if !in_order {
                    continue;
                }
                let mut refused = Vec::new();
                for (i, intent) in env.intents.iter().enumerate() {
                    if matches!(intent, Intent::Logout) {
                        // An accepted logout closes the socket: the rest of the envelope and
                        // the session's later envelopes this drain never run.
                        if logout(world, id, store, out) {
                            ended.insert(id);
                            break;
                        }
                        continue;
                    }
                    if let Intent::Operator { action } = intent {
                        let by = crate::operator::Operator::Player(id);
                        let r = crate::operator::act(world, ctx, by, action, (store, out, content));
                        match r {
                            Ok(kicked) => ended.extend(kicked),
                            Err(why) => refused.push(format!("intent {i}: {why}")),
                        }
                        continue;
                    }
                    crate::social::prefetch(world, store, intent)?;
                    if let Err(why) = client_intent(world, ctx, id, intent, content) {
                        refused.push(format!("intent {i}: {why}"));
                    }
                }
                if !refused.is_empty()
                    && let Some(r) = out.receipts.get_mut(&id).and_then(|r| r.last_mut())
                {
                    r.accepted = false;
                    r.reason = Some(refused.join("; "));
                }
            }
        }
    }
    Ok(())
}

/// `LoginHandshakeService.enterWorld`, engine half: create the player, apply its save, place it.
fn world_entry(
    world: &mut World,
    ctx: &mut TickContext,
    bytes: &[u8],
    store: &mut dyn Store,
    content: &mut dyn Content,
    out: &mut Outbox,
) -> Result<Option<u32>, StoreError> {
    let Some(entry) = crate::social::parse_entry(bytes) else {
        return Ok(None);
    };
    let (rank, guest, name) = (entry.rank, entry.guest, entry.name.clone());
    if !matches!(
        decode::<Upstream>(entry.frame),
        Ok(Upstream::Handshake { .. })
    ) {
        return Ok(None);
    }
    // The account's save key: its id, else (older records) the directory or the name.
    let key = match entry.account {
        Some(id) => crate::world::account_store_key(id),
        None => store
            .account_by_name(&name)?
            .unwrap_or_else(|| account_key(&name)),
    };
    // `reconnectOrphanedPlayer`: the session takes over the orphan as it stands.
    if let Some(p) = world
        .players
        .values_mut()
        .find(|p| !p.connected() && p.account == key)
    {
        let id = p.id;
        p.orphaned_at = None;
        p.last_seq = 0;
        p.rank = rank;
        p.guest = guest;
        // `resetClientBaseline`: the new client has seen nothing yet.
        p.player_sync = PlayerSyncSession::default();
        p.npc_sync = NpcSyncSession::default();
        p.pvp.hud = Default::default();
        out.send(id, "run_energy", &run_energy_message(p));
        p.energy_dirty = false;
        p.snap = true;
        content.on_login(world, ctx, id);
        // The orb and bar read the combat state; an unarmed login changes no weapon to send it.
        crate::services::send_combat_state(world, id);
        crate::social::entered(world, store, id, None, true)?;
        return Ok(Some(id));
    }
    let Some(id) = world.allocate_player_id() else {
        return Ok(None);
    };
    let spawn = world.rules.spawn;
    let mut actor = Actor::new(spawn.x, spawn.y, spawn.level, 1);
    actor.rot = 1024;
    actor.orientation = 1024;
    let account = world
        .rules
        .accounts
        .get(&account_key(&name))
        .cloned()
        .unwrap_or_default();
    let mut player = Player {
        id,
        name: name.clone(),
        account: key.clone(),
        actor,
        record: PlayerRecord::new_account(&world.rules.items),
        online_time_ms: 0,
        appearance: account
            .appearance
            .unwrap_or_else(|| world.rules.appearance.clone()),
        anim: account.anim.unwrap_or_else(|| world.rules.anim.clone()),
        // `new PlayerState`: a random per-session PID priority.
        pid: ctx.rng.random() * 2_147_483_647.0,
        pending_walk: None,
        walk_destination: None,
        walk_repath_after: 0,
        pending_seqs: Vec::new(),
        npc_combat: None,
        interaction: -1,
        interaction_dirty: false,
        energy_dirty: true,
        snap: false,
        appearance_changed: false,
        appearance_snapshot: false,
        player_sync: PlayerSyncSession::default(),
        npc_sync: NpcSyncSession::default(),
        combat_rules: account.combat.unwrap_or_else(|| world.rules.combat.clone()),
        respawn: account.respawn.unwrap_or(world.rules.spawn),
        combat_timer: 0,
        charge_drain_at: 0,
        equipment_charge_drains: Default::default(),
        locked: false,
        aggression: None,
        next_hp_regen: 0,
        hitpoint_regen_token: None,
        hitpoint_regen_sources: Default::default(),
        special_energy: 100,
        next_special_regen: 0,
        orphaned_at: None,
        last_seq: 0,
        rank,
        guest,
        chat_ticks: Vec::new(),
        face_dir: None,
        pvp: Default::default(),
    };
    let save = store.load_player(&key)?;
    if let Some(save) = &save {
        apply_save(&mut player, save, world);
        if let Some(piles) = save
            .get("groundPiles")
            .and_then(|v| serde_json::from_value::<Vec<kit_ground::Persisted>>(v.clone()).ok())
        {
            world.ground.restore_owned_for_account(
                i64::from(id),
                &player.account,
                &piles,
                ctx.tick as i64,
            );
        }
        if let Some(c) = save.get("content") {
            world.content.player(id).load_save(c);
        }
    }
    // enterWorld turns run on for every login.
    set_run_toggle(&mut player, true);
    // sendRunEnergyState: the login burst carries the energy, so it is no longer dirty.
    out.send(id, "run_energy", &run_energy_message(&player));
    player.energy_dirty = false;
    // The login appearance snapshot places the player for every observer.
    player.snap = true;
    world
        .ground
        .bind_reward_owner(&player.account, Some(i64::from(id)));
    world.players.insert(id, player);
    crate::combat::restore_player_status(world, id, save.as_ref());
    content.on_login(world, ctx, id);
    crate::services::send_combat_state(world, id);
    crate::social::entered(world, store, id, save.as_ref(), false)?;
    Ok(Some(id))
}

/// `applyPersistentVars`, the parts the engine owns: location, run energy and toggle, the
/// player record. Account stage, appearance kits and gamemode data are content.
fn apply_save(p: &mut Player, save: &Value, world: &World) {
    // Saves without it have no trustworthy connected-time history.
    p.online_time_ms = save
        .get("onlineTimeMs")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    // restoreSkullTicks always marks the appearance dirty.
    p.appearance_changed = true;
    // Preferences belong to the account; derived combat profiles still come
    // from the game and worn equipment. Missing or unknown data keeps its default.
    if let Some(preferences) = save.get("combatPreferences")
        && preferences.get("version").and_then(Value::as_u64) == Some(1)
        && let Some(enabled) = preferences.get("autoRetaliate").and_then(Value::as_bool)
    {
        p.combat_rules.auto_retaliate = enabled;
    }
    if let Ok(record) = PlayerRecord::from_json(save, &world.rules.items) {
        p.record = record;
    }
    if let Some(loc) = save.get("location") {
        let num = |k: &str| loc.get(k).and_then(Value::as_f64);
        if let (Some(x), Some(y)) = (num("x"), num("y")) {
            let (x, y) = (
                x.floor().clamp(0.0, 32767.0) as i32,
                y.floor().clamp(0.0, 32767.0) as i32,
            );
            let level = num("level").map_or(p.actor.level, |l| l.clamp(0.0, 3.0) as i32);
            let a = &mut p.actor;
            if (a.tile_x, a.tile_y, a.level) != (x, y, level) {
                a.teleport(x, y, Some(level));
            } else {
                a.clear_path();
            }
            if let Some(o) = num("orientation") {
                a.orientation = o as i32 & 2047;
            }
            a.rot = num("rot").map_or(a.orientation, |r| r as i32 & 2047);
            a.forced_orientation = -1;
        }
    }
    if let Some(units) = save.get("runEnergy").and_then(Value::as_f64) {
        let units = units
            .floor()
            .clamp(0.0, f64::from(kit_world::RUN_ENERGY_MAX)) as i32;
        if units != p.actor.run_energy {
            p.energy_dirty = true;
        }
        p.actor.run_energy = units;
    }
    if let Some(on) = save.get("runToggle").and_then(Value::as_bool) {
        set_run_toggle(p, on);
    }
    if let Some(ticks) = save
        .get("skullTicks")
        .and_then(Value::as_i64)
        .filter(|&t| t > 0)
    {
        crate::pvp::skull(p, world.rules.ids.icons, ticks);
    }
}

fn set_run_toggle(p: &mut Player, on: bool) {
    if p.actor.run_toggle != on {
        p.energy_dirty = true;
    }
    p.actor.set_run_toggle(on);
}

/// `logoutHandler` + `completeLogout`: refused while locked or in combat; otherwise the save,
/// the success response and a socket close (the host's), whose disconnect removes the player.
fn logout(world: &mut World, id: u32, store: &mut dyn Store, out: &mut Outbox) -> bool {
    let reason = if world.can_logout(id) {
        // Escrowed trade items go back before the save. The save is a side output: a store
        // failure halts the world after the tick, it never refuses the logout.
        crate::trade::leave(world, id);
        save_player(world, id, store);
        None
    } else if !world.players[&id].locked
        && world
            .content
            .players
            .get(&id)
            .is_none_or(|c| c.lock == kit_tasks::LockState::None)
    {
        Some("You can't log out until 10 seconds after the end of combat.")
    } else {
        Some("You can't log out right now.")
    };
    let msg = ServerMessage::LogoutResponse {
        success: reason.is_none(),
        reason: reason.map(str::to_string),
    };
    out.send(id, "logout_response", &msg);
    if reason.is_none() {
        out.logouts.push(id);
    }
    reason.is_none()
}

/// `LoginHandshakeService.handleDisconnect`: a player who cannot log out (in combat, dying)
/// is orphaned and stays in the world; anyone else is saved and removed.
fn disconnect(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    store: &mut dyn Store,
    content: &mut dyn Content,
) {
    let tick = ctx.tick;
    content.on_disconnect(world, ctx, id);
    world.ground_views.clear(i64::from(id));
    crate::zones::forget(world, id);
    crate::trade::leave(world, id);
    if !world.can_logout(id) {
        let p = world.players.get_mut(&id).expect("live player");
        p.orphaned_at = Some(tick);
        p.pending_walk = None;
        return;
    }
    remove_player(world, ctx, id, store, content);
}

/// Save, then remove (`player:logout` first).
fn remove_player(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    store: &mut dyn Store,
    content: &mut dyn Content,
) {
    crate::trade::leave(world, id);
    crate::zones::forget(world, id);
    world.content.personal_locs.remove(&id);
    content.on_logout(world, ctx, id);
    // Geometry ownership uses a recyclable runtime player ID. Retire every
    // private layer after logout callbacks, before that ID can be allocated again.
    let owner = i64::from(id);
    world.content.personal_locs.remove(&id);
    world.content.temp_locs.retain(|key, _| key.1 != owner);
    world
        .content
        .scoped_temp_loc_stores
        .retain(|key, _| key.1 != owner);
    world.content.loc_anims.retain(|key, _| key.1 != owner);
    world
        .content
        .loc_anim_sources
        .retain(|key, _| key.1 != owner);
    world
        .content
        .named_loc_anims
        .retain(|key, _| key.1 != owner);
    world
        .content
        .pending_named_loc_anims
        .retain(|play| play.viewer != id && play.key.1 != owner);
    world
        .content
        .pending_legacy_loc_anims
        .retain(|play| play.viewer != id && play.key.1 != owner);
    world.content.loc_revisions.retain(|key, _| key.1 != owner);
    world
        .content
        .named_loc_revisions
        .retain(|key, _| key.1 != owner);
    world.collision.scoped.retain(|key, _| key.1 != owner);
    crate::social::left_world(world, id);
    save_player(world, id, store);
    // Saved account piles resume from remaining time on the next login.
    // Ordinary autosaves snapshot them without removing live world objects.
    world.ground.detach_death_piles(i64::from(id));
    {
        let departed = kit_core::EntityRef::Player(id);
        world.combat.players.remove(&id);
        world.combat_routes.remove(&departed);
        for fighter in world
            .combat
            .players
            .values_mut()
            .chain(world.combat.npcs.values_mut())
        {
            if fighter.target == Some(departed) {
                fighter.target = None;
                fighter.manual_spell = None;
                fighter.instant_specials = 0;
            }
        }
    }
    crate::entities::forget(world, id);
    let seen = crate::social::leaving(world, id);
    if let Some(p) = world.players.remove(&id) {
        world
            .content
            .retire_combat_lifetime(kit_core::EntityRef::Player(id));
        world.ground.bind_reward_owner(&p.account, None);
        let generation = world
            .content
            .player_session_generations
            .entry(id)
            .or_default();
        *generation = generation.saturating_add(1);
        world.free_player_ids.push(id);
        crate::social::gone(world, &p.account, &p.name, &seen);
    }
}

/// Writes one group's save; false when the store failed.
pub(crate) fn save_group(world: &World, name: &str, store: &mut dyn Store) -> bool {
    let Some(g) = world.content.groups.get(name) else {
        return false;
    };
    let key = format!("{}{name}", crate::host::GROUP_SAVE_PREFIX);
    store.save_player(&key, &g.to_json()).is_ok()
}

/// Writes one player's save; false when the store failed. The save is a side output that no
/// tick decision reads.
pub(crate) fn save_player(world: &mut World, id: u32, store: &mut dyn Store) -> bool {
    let Some(p) = world.players.get(&id) else {
        return false;
    };
    let offers = world.trades.offers(id);
    let record = if offers.is_empty() {
        std::borrow::Cow::Borrowed(&p.record)
    } else {
        // Mid-trade, the save holds the escrowed items, as a cancel would return them.
        let mut r = p.record.clone();
        for o in offers {
            let (item, rules) = (i64::from(o.item), &world.rules.items);
            if r.inventory.add(rules, item, o.qty, true, o.state) != Ok(o.qty) {
                r.bank.add(rules, item, o.qty, None, o.state);
            }
        }
        std::borrow::Cow::Owned(r)
    };
    let content = world.content.take_save(id);
    let mut save = save_json(p, &record, world);
    if let Some(at) = content.as_ref().and_then(|c| transient_exit(c, p)) {
        save["location"]["x"] = at.0.into();
        save["location"]["y"] = at.1.into();
        save["location"]["level"] = at.2.into();
    }
    if let Some(c) = content {
        save["content"] = c;
    }
    if let Some(social) = crate::social::save_json(world, &p.account) {
        save["social"] = social;
    }
    store.save_player(&p.account, &save).is_ok()
}

/// The save the engine writes: the record plus where the player stands.
fn save_json(p: &Player, record: &PlayerRecord, world: &World) -> Value {
    let mut save = record.to_json(&world.rules.items);
    let a = &p.actor;
    save.insert(
        "location".into(),
        serde_json::json!({
            "x": a.tile_x, "y": a.tile_y, "level": a.level,
            "orientation": a.orientation & 2047, "rot": a.rot & 2047,
        }),
    );
    // The display name, so a rename reaches the account directory with the save.
    save.insert("name".into(), p.name.clone().into());
    save.insert(
        "groundPiles".into(),
        serde_json::to_value(
            world
                .ground
                .snapshot_owned(i64::from(p.id), world.tick as i64)
                .into_iter()
                .filter(|pile| pile.death_pile)
                .collect::<Vec<_>>(),
        )
        .expect("ground piles serialize"),
    );
    save.insert("onlineTimeMs".into(), p.online_time_ms.into());
    save.insert("runEnergy".into(), a.run_energy.into());
    save.insert("runToggle".into(), a.run_toggle.into());
    save.insert(
        "combatPreferences".into(),
        serde_json::json!({
            "version": 1, "autoRetaliate": p.combat_rules.auto_retaliate,
        }),
    );
    if p.pvp.skull_ticks > 0 {
        save.insert("skullTicks".into(), p.pvp.skull_ticks.into());
    }
    if let Some(status) = crate::combat::saved_player_status(world, p.id) {
        save.insert("combatStatus".into(), status);
    }
    Value::Object(save)
}

/// `registerTransientSceneExit`: a player standing on one of its tiles saves at the exit.
pub(crate) fn transient_exit(content: &Value, p: &Player) -> Option<(i64, i64, i64)> {
    use crate::dispatch::num;
    let t = &content["props"][crate::host::TRANSIENT_EXIT];
    let a = &p.actor;
    let actor_level = num(&t["actorLevel"])?;
    let on = (t["tiles"].as_array()?.iter()).any(|v| {
        num(&v["x"]) == Some(i64::from(a.tile_x))
            && num(&v["y"]) == Some(i64::from(a.tile_y))
            && v.get("level").map_or(Some(actor_level), num) == Some(i64::from(a.level))
    });
    if !on {
        return None;
    }
    let e = &t["exit"];
    Some((num(&e["x"])?, num(&e["y"])?, num(&e["level"]).unwrap_or(0)))
}

/// `MessageRouter.dispatch` for one in-world intent; `Err` says why it was refused.
fn client_intent(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    intent: &Intent,
    content: &mut dyn Content,
) -> Result<(), String> {
    match intent {
        Intent::Move { x, y, run } => {
            if content.on_walk(world, ctx, id, (*x, *y)) {
                return Ok(());
            }
            let p = world
                .players
                .get_mut(&id)
                .expect("dispatch to a live player");
            let run = p.resolve_run(run.unwrap_or_else(|| p.wants_to_run()));
            p.pending_walk = Some((*x, *y, run));
            crate::trade::interrupt(world, id);
            content.on_interrupt(world, ctx, id);
            Ok(())
        }
        Intent::Op {
            target: Target::Player { id: target },
            op,
            ..
        } => crate::trade::player_op(world, ctx, content, id, (*target, *op)),
        Intent::Trade {
            action,
            slot,
            amount,
        } => crate::trade::action(world, id, *action, *slot, *amount),
        Intent::Close if world.trades.trading(id) => {
            crate::trade::interrupt(world, id);
            // Content closes whatever else was open; the trade is already declined.
            let _ = content.on_message(world, ctx, id, intent);
            Ok(())
        }
        Intent::Op {
            target: Target::Npc { id: npc },
            op,
            run,
        } => {
            crate::trade::interrupt(world, id);
            npc_op(world, ctx, id, (*npc, *op, *run), intent, content)
        }
        Intent::Chat {
            channel,
            text,
            colour,
            effects,
            pattern,
        } => {
            let style = (*colour, *effects, pattern.as_deref());
            crate::social::chat(world, ctx, id, *channel, text, style, content)
        }
        Intent::FriendsChat { action, name } => {
            crate::social::friends_action(world, ctx.tick, id, *action, name.as_deref())
        }
        Intent::Friend { action, name, rank } => {
            crate::social::friend(world, id, *action, name, *rank)
        }
        Intent::Ignore { action, name } => crate::social::ignore(world, id, *action, name),
        Intent::PrivateMessage { to, text } => {
            crate::social::private_message(world, ctx, id, to, text, content)
        }
        Intent::ChatFilter { private, .. } => crate::social::chat_filter(world, id, *private),
        Intent::PhraseChat {
            channel,
            phrase,
            args,
        } => crate::social::phrase_chat(world, ctx, id, *channel, (*phrase, args), content),
        Intent::Resume {
            value: ResumeValue::Name(name) | ResumeValue::Text(name),
            ..
        } if crate::social::naming(world, id) => {
            crate::social::set_channel_name(world, ctx.tick, id, name)
        }
        Intent::Ui { widget, op, .. }
            if let Some(r) = crate::social::setup_ui(world, id, *widget, *op) =>
        {
            r
        }
        Intent::Face { x, y } => crate::social::face(world, id, *x, *y),
        Intent::Teleport { x, y, level } => {
            crate::social::teleport(world, ctx, id, (*x, *y, *level), content)
        }
        Intent::Op { .. } | Intent::Use { .. } | Intent::Cast { .. } => {
            crate::trade::interrupt(world, id);
            content.on_message(world, ctx, id, intent)
        }
        _ => content.on_message(world, ctx, id, intent),
    }
}

/// `npc_interact`: an attack op (`ids.attackOps`) starts combat; every other op is content.
fn npc_op(
    world: &mut World,
    ctx: &mut TickContext,
    id: u32,
    (npc, op, run): (u32, u8, Option<bool>),
    intent: &Intent,
    content: &mut dyn Content,
) -> Result<(), String> {
    let p = world
        .players
        .get_mut(&id)
        .expect("dispatch to a live player");
    // Starting an interaction consumes any stale queued walk click.
    p.pending_walk = None;
    let Some(meta) = world.npcs.get(&npc) else {
        return Err(format!("no npc {npc}"));
    };
    let option = world.npc_option(id, meta.spawn.type_id, op);
    let Some(option) = option else {
        return Err(format!("npc {npc} has no op {op}"));
    };
    if !crate::ids::has_op(&world.rules.ids.attack_ops, &option) {
        return content.on_message(world, ctx, id, intent);
    }
    {
        content.on_interrupt(world, ctx, id);
        crate::equip::refresh(world, id);
        let mut traits = world.players[&id].combat_rules.traits.traits();
        if let Some((spell, _)) = world
            .content
            .players
            .get(&id)
            .and_then(|f| f.autocast)
            .filter(|(spell, _)| *spell > 0)
        {
            traits.kind = kit_core::AttackType::Magic;
            traits.spell = Some(spell as i32);
        }
        if let Some(text) =
            content.player_npc_attack_failure(world, ctx, id, npc, traits.kind, traits.spell)
        {
            if !text.is_empty() {
                crate::messages::chat(world, id, &text);
            }
            return Ok(());
        }
        let p = &world.players[&id];
        let run = p.resolve_run(run.unwrap_or_else(|| p.wants_to_run()));
        if crate::combat::start_npc_attack(world, id, npc, run) {
            let p = world.players.get_mut(&id).unwrap();
            p.set_interaction(i64::from(npc));
        }
    }
    Ok(())
}

/// `runPreMovementPhase`: PID shuffle, NPC deaths and turns, then the queued walk clicks.
fn pre_movement(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    out: &mut Outbox,
    content: &mut dyn Content,
) {
    shuffle_pids(world, ctx);
    crate::npcs::pre_movement(world, ctx, frame, content);
    flush_walk_commands(world, ctx.tick, out);
    crate::trade::tick(world, ctx, content);
}

/// `PlayerManager.shufflePidsIfDue`.
fn shuffle_pids(world: &mut World, ctx: &mut TickContext) {
    if ctx.tick < world.next_pid_shuffle {
        return;
    }
    world.next_pid_shuffle = ctx.tick + 100 + (ctx.rng.random() * 51.0).floor() as u64;
    for p in world.players.values_mut() {
        p.pid = ctx.rng.random() * 2_147_483_647.0;
    }
}

/// `MovementService.flushPendingWalkCommands` + `routeOrRejectWalkCommand`.
fn flush_walk_commands(world: &mut World, tick: u64, out: &mut Outbox) {
    let ids: Vec<u32> = world
        .players
        .iter()
        .filter(|(_, p)| p.pending_walk.is_some())
        .map(|(&id, _)| id)
        .collect();
    for id in ids {
        let frozen = crate::pvp::frozen(world, id, tick);
        let p = world.players.get_mut(&id).unwrap();
        let (x, y, run) = p.pending_walk.take().unwrap();
        if frozen {
            p.walk_destination = None;
            crate::messages::chat(world, id, "A magical force stops you from moving.");
            continue;
        }
        // closeInterruptibleInterfaces is content (interfaces).
        p.clear_interaction();
        p.stop_animation();
        let dest = crate::entities::with_view(world, id, |w| route_player(w, id, x, y, run, tick));
        let (wx, wy) = dest.unwrap_or((0, 0));
        out.send(
            id,
            "destination_authoritative_walk",
            &ServerMessage::Destination {
                world_x: i64::from(wx),
                world_y: i64::from(wy),
            },
        );
    }
}

fn segment_target(from: (i32, i32), to: (i32, i32)) -> (i32, i32) {
    let max_delta = ((kit_world::DEFAULT_GRAPH_SIZE >> 1) - 3).max(1);
    (
        from.0 + (to.0 - from.0).clamp(-max_delta, max_delta),
        from.1 + (to.1 - from.1).clamp(-max_delta, max_delta),
    )
}

/// `PlayerManager.routePlayer`: a path for one window-sized segment toward the click.
fn route_player(
    world: &mut World,
    id: u32,
    x: i32,
    y: i32,
    run: bool,
    _tick: u64,
) -> Option<(i32, i32)> {
    let p = world.players.get_mut(&id).unwrap();
    let a = &p.actor;
    if (x, y) == (a.tile_x, a.tile_y) {
        p.walk_destination = None;
        p.actor.clear_path();
        return None;
    }
    p.walk_destination = Some((x, y, run));
    let from = (a.tile_x, a.tile_y);
    let level = a.level;
    let seg = segment_target(from, (x, y));
    let req = PathRequest {
        from_x: from.0,
        from_y: from.1,
        plane: level,
        to_x: seg.0,
        to_y: seg.1,
        size: 1,
    };
    let res = world
        .paths
        .find_path_steps(&world.collision, &req, MAX_PATH_STEPS, None);
    let p = world.players.get_mut(&id).unwrap();
    let Some(path) = res.ok().filter(|r| !r.steps.is_empty()) else {
        p.walk_destination = None;
        return None;
    };
    let end = path.end.unwrap_or(*path.steps.last().unwrap());
    if seg == (x, y) && end != seg {
        p.walk_destination = Some((end.0, end.1, run));
    }
    let run = p.resolve_run(run);
    p.actor.set_path(&path.steps, run);
    // handleManualMovement: a walk click replaces the combat intent.
    p.npc_combat = None;
    p.clear_interaction_target();
    if let Some(f) = world.combat.players.get_mut(&id) {
        f.target = None;
    }
    path.steps.last().copied()
}

/// `PlayerManager.continueWalkToDestination`: the next segment of a long walk.
fn continue_walk(world: &mut World, id: u32, tick: u64) -> Option<(i32, i32)> {
    let p = world.players.get_mut(&id).unwrap();
    let (tx, ty, run) = p.walk_destination?;
    let a = &p.actor;
    if (a.tile_x, a.tile_y) == (tx, ty) {
        p.walk_destination = None;
        return None;
    }
    if a.has_path() || tick < p.walk_repath_after {
        return None;
    }
    let from = (a.tile_x, a.tile_y);
    let level = a.level;
    let seg = segment_target(from, (tx, ty));
    if seg == from {
        world.players.get_mut(&id).unwrap().walk_destination = None;
        return None;
    }
    let req = PathRequest {
        from_x: from.0,
        from_y: from.1,
        plane: level,
        to_x: seg.0,
        to_y: seg.1,
        size: 1,
    };
    let res = world
        .paths
        .find_path_steps(&world.collision, &req, MAX_PATH_STEPS, None);
    let p = world.players.get_mut(&id).unwrap();
    let Some(path) = res.ok().filter(|r| !r.steps.is_empty()) else {
        p.walk_repath_after = tick + 1;
        return None;
    };
    let end = path.end.unwrap_or(*path.steps.last().unwrap());
    if seg == (tx, ty) && end != seg {
        p.walk_destination = Some((end.0, end.1, run));
    }
    let run = p.resolve_run(run);
    p.actor.set_path(&path.steps, run);
    path.steps.last().copied()
}

/// `runMovementPhase`: players in PID order walk their paths; run energy and views follow.
fn movement(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    out: &mut Outbox,
    content: &mut dyn Content,
) {
    let tick = ctx.tick;
    let mut order: Vec<u32> = world
        .players
        .values()
        .filter(|p| p.connected())
        .map(|p| p.id)
        .collect();
    order.sort_by(|a, b| world.players[a].pid.total_cmp(&world.players[b].pid));
    // observeBeforeMovement.
    let before: Vec<(i32, i32, i32)> = order
        .iter()
        .map(|id| {
            let a = &world.players[id].actor;
            (a.tile_x, a.tile_y, a.level)
        })
        .collect();
    for &id in &order {
        content.on_player_queue(world, ctx, id);
        let Some(p) = world.players.get_mut(&id) else {
            continue;
        };
        // processTimersAndQueue: the logout timer counts down.
        p.combat_timer = (p.combat_timer - 1).max(0);
        let recent_pvp = world.rules.constants.pvp.recent_pvp_ticks;
        crate::pvp::tick_player(p, world.rules.ids.icons, recent_pvp, tick);
        let walked = crate::entities::with_view(world, id, |w| continue_walk(w, id, tick));
        regenerate_hitpoints(world, id, tick as i64);
        drain_prayer(world, id, tick);
        if let Some((x, y)) = walked {
            out.send(
                id,
                "destination_repath",
                &ServerMessage::Destination {
                    world_x: i64::from(x),
                    world_y: i64::from(y),
                },
            );
        }
    }
    let denied_running: BTreeSet<u32> = order
        .iter()
        .copied()
        .filter(|&id| !content.player_run_allowed(world, ctx, id))
        .collect();
    resolve_move_reservations(world, &denied_running);
    let mut moved = BTreeMap::new();
    for &id in &order {
        let frozen = crate::pvp::frozen(world, id, tick);
        let mut speeds = world.rules.movement;
        if denied_running.contains(&id) {
            speeds.run = speeds.walk;
        }
        let step = crate::entities::with_view(world, id, |w| {
            let p = w.players.get_mut(&id).unwrap();
            if frozen {
                p.actor.clear_path();
            }
            p.actor.process_movement(&w.collision, tick as u32, speeds)
        });
        moved.insert(id, step);
    }
    let mut zone_moves = Vec::with_capacity(order.len());
    let mut spec_regen = Vec::new();
    for (&id, &before) in order.iter().zip(&before) {
        let index = interaction_index(world, &world.players[&id]);
        let p = world.players.get_mut(&id).unwrap();
        let steps = p.actor.drain_steps();
        let tiles: Vec<_> = steps
            .iter()
            .map(|s| (s.x >> 7, s.y >> 7, s.level))
            .collect();
        zone_moves.push((id, before, tiles, p.actor.queue.teleported));
        if !steps.is_empty() {
            frame
                .steps
                .insert(i64::from(id), steps.iter().map(Step::from).collect());
        }
        frame.interactions.insert(i64::from(id), index);
        let weight = carried_grams(p, &world.rules);
        let running_steps = steps.iter().filter(|s| s.running).count();
        let energy_delta = content.player_movement_energy(world, ctx, id, running_steps, weight);
        let p = world.players.get_mut(&id).unwrap();
        update_run_energy(
            p,
            &steps,
            weight,
            &world.rules,
            &*world.ruleset,
            energy_delta,
        );
        if p.energy_dirty {
            frame.run_energy.push((id, run_energy_message(p)));
            p.energy_dirty = false;
        }
        let regen = (
            world.rules.timers.special_regen,
            world.rules.constants.special_regen_percent,
        );
        if regenerate_special(p, tick as i64, regen) {
            spec_regen.push(id);
        }
        let view = player_view(p, &steps, world.rules.health_bar_def);
        frame.views.insert(id, view);
        p.actor.queue.teleported = false;
    }
    for id in spec_regen {
        crate::services::send_combat_state(world, id);
    }
    for (id, before, tiles, teleported) in zone_moves {
        content.on_player_moved(world, ctx, id, before, &tiles, teleported);
    }
}

/// Advance one native recovery clock, without replaying historical healing.
fn advance_health_clock(
    next: &mut i64,
    reset_token: &mut Option<String>,
    profile: &crate::HitpointRegeneration,
    tick: i64,
) -> bool {
    let interval = profile.interval.max(1);
    if *next <= 0 || *reset_token != profile.reset_token {
        *reset_token = profile.reset_token.clone();
        let anchor = profile
            .reset_at
            .and_then(|at| i64::try_from(at).ok())
            .filter(|at| *at <= tick)
            .unwrap_or(tick);
        *next = anchor.saturating_add(interval);
        false
    } else if tick >= *next {
        *next = tick.saturating_add(interval);
        true
    } else {
        false
    }
}

/// Sample game policy and advance each independent health source, even at full HP.
fn regenerate_hitpoints(world: &mut World, id: u32, tick: i64) {
    // A due passive pulse must never revive a queued death or a zero-HP actor.
    if world.player_deaths.iter().any(|(player, _)| *player == id)
        || world
            .players
            .get(&id)
            .is_none_or(|p| p.record.skills.hitpoints <= 0)
    {
        return;
    }
    let profile = world.ruleset.hitpoint_regeneration(world, id);
    let additional = world.ruleset.additional_hitpoint_regeneration(world, id);
    let skills = &world.rules.items.skills;
    let p = world.players.get_mut(&id).unwrap();
    let mut amount = if advance_health_clock(
        &mut p.next_hp_regen,
        &mut p.hitpoint_regen_token,
        &profile,
        tick,
    ) {
        profile.amount.max(0)
    } else {
        0
    };
    p.hitpoint_regen_sources
        .retain(|key, _| additional.contains_key(key));
    for (key, profile) in additional {
        let clock = p.hitpoint_regen_sources.entry(key).or_default();
        if advance_health_clock(&mut clock.next_tick, &mut clock.reset_token, &profile, tick) {
            amount = amount.saturating_add(profile.amount.max(0));
        }
    }
    let base = p.record.skills.hp_base(skills);
    if p.record.skills.hitpoints < base && amount > 0 {
        let hp = p.record.skills.hitpoints.saturating_add(amount).min(base);
        p.record.skills.set_hp(skills, hp);
        world.content.out(id).skills.insert(skills.hitpoints);
    }
}

/// `PrayerDrainProcessor.processPlayer`: the active prayers' drain goes on the counter, and a
/// point goes each time it reaches the ruleset's resistance. A prayer turned on this tick is
/// not charged until the next.
fn drain_prayer(world: &mut World, id: u32, tick: u64) {
    let Some(skill) = world.rules.ids.skills.prayer else {
        return;
    };
    let Some(c) = world
        .content
        .players
        .get(&id)
        .filter(|c| !c.prayers.is_empty())
    else {
        return;
    };
    let rate: i64 = (c.prayers.iter())
        .filter_map(|n| world.rules.prayers.get(n))
        .map(|p| p.drain)
        .sum();
    let activated = c.prayer_activated == tick;
    let p = &world.players[&id];
    let s = p.record.skills.skills[skill];
    let mut points = (s.base + s.boost).max(0);
    if points > 0 && (activated || rate <= 0) {
        return;
    }
    let resistance = crate::combat_rules(&*world.ruleset)
        .status_drain_resistance(p)
        .max(1);
    let c = world.content.player(id);
    c.prayer_drain += rate;
    let before = points;
    while c.prayer_drain >= resistance && points > 0 {
        c.prayer_drain -= resistance;
        points -= 1;
    }
    if points != before {
        let p = world.players.get_mut(&id).unwrap();
        p.record
            .skills
            .set_boost(&world.rules.items.skills, skill, points);
        world.skill_changed(id, skill);
    }
    if points <= 0 {
        let ruleset = world.ruleset.clone();
        crate::combat_rules(&*ruleset).statuses_depleted(world, id);
    }
}

/// `PlayerSpecialEnergyState.tick`: `percent` per interval, on a timer that never resets.
/// True when the energy rose, so the orb needs the new value.
fn regenerate_special(p: &mut Player, tick: i64, (interval, percent): (i64, i64)) -> bool {
    if p.next_special_regen <= 0 {
        p.next_special_regen = tick + interval;
    } else if tick >= p.next_special_regen {
        p.next_special_regen = tick + interval;
        let before = p.special_energy;
        p.special_energy = (p.special_energy + percent).min(100);
        return p.special_energy != before;
    }
    false
}

/// `buildRunEnergyPayload`: the rounded percentage and the run toggle.
fn run_energy_message(p: &Player) -> ServerMessage {
    let units = f64::from(p.actor.run_energy);
    let percent = ((units / f64::from(kit_world::RUN_ENERGY_MAX)) * 100.0 + 0.5).floor() as i64;
    ServerMessage::RunEnergy {
        percent: percent.clamp(0, 100),
        running: p.wants_to_run(),
    }
}

/// `computePlayerWeightKg`: the inventory by quantity, each worn item once.
fn carried_grams(p: &Player, rules: &SimRules) -> i32 {
    let w = |item: i32| rules.item_rules.get(&item).map_or(0, |r| r.weight_grams);
    let rec = &p.record;
    let inv: i64 = rec
        .inventory
        .slots
        .iter()
        .filter(|s| s.item > 0 && s.qty > 0)
        .map(|s| w(s.item) * s.qty)
        .sum();
    let worn: i64 = rec
        .equipment
        .items
        .iter()
        .filter(|&&i| i > 0)
        .map(|&i| w(i))
        .sum();
    (inv + worn).clamp(0, i64::from(i32::MAX)) as i32
}

/// The ruleset's run energy drain or regen; the orb updates when it changed.
fn update_run_energy(
    p: &mut Player,
    steps: &[StepRecord],
    weight_grams: i32,
    rules: &SimRules,
    ruleset: &dyn crate::WorldRules,
    delta: Option<i32>,
) {
    let before = (p.actor.run_energy, p.actor.run_toggle);
    if let Some(delta) = delta {
        p.actor.run_energy = (i64::from(p.actor.run_energy) + i64::from(delta))
            .clamp(0, i64::from(kit_world::RUN_ENERGY_MAX)) as i32;
        if p.actor.run_energy == 0 {
            p.actor.queue.running = false;
            if p.actor.run_toggle {
                p.actor.set_run_toggle(false);
            }
        }
    } else {
        ruleset.movement_energy(p, steps, weight_grams, rules);
    }
    if (p.actor.run_energy, p.actor.run_toggle) != before {
        p.energy_dirty = true;
    }
}

fn player_view(p: &mut Player, steps: &[StepRecord], _bar: i64) -> PlayerView {
    let a = &p.actor;
    let last = steps.last();
    let snap = std::mem::take(&mut p.snap) || a.queue.teleported;
    let dirty = std::mem::take(&mut p.appearance_snapshot) || snap;
    let (x, y, level) = last.map_or((a.sub_x(), a.sub_y(), a.level), |s| (s.x, s.y, s.level));
    PlayerView {
        id: i64::from(p.id),
        x: i64::from(x),
        y: i64::from(y),
        level: i64::from(level),
        running: steps.iter().any(|s| s.running),
        appearance: Some(p.appearance.clone()),
        appearance_dirty: dirty,
        name: Some(p.name.clone()),
        anim: Some(p.anim.clone()),
        interaction_dirty: std::mem::take(&mut p.interaction_dirty),
        snap,
        world_view_id: None,
    }
}

/// `PlayerManager.resolveMoveReservations`: settle swaps, contested tiles and diagonal
/// clipping between players for both sub-steps, as step reservations.
fn resolve_move_reservations(world: &mut World, denied_running: &BTreeSet<u32>) {
    if !world.ruleset.players_block_each_other() {
        // Clear restored or previously planned reservations as well. Static
        // collision and movement locks remain enforced by process_movement.
        for player in world.players.values_mut() {
            player.actor.reservations = [Reservation::Unset; 2];
        }
        return;
    }
    struct Mover {
        id: u32,
        scope: (i64, i32),
        cur: (i32, i32),
        i1: Option<(i32, i32)>,
        i2: Option<(i32, i32)>,
        running: bool,
        pid: f64,
    }
    let movers: Vec<Mover> = world
        .players
        .values()
        .filter(|p| p.connected())
        .map(|p| {
            let q: Vec<(i32, i32)> = p.actor.queue.waypoints().collect();
            let running = p.resolve_run(p.actor.running()) && !denied_running.contains(&p.id);
            Mover {
                id: p.id,
                scope: (world.content.world_view(p.id), p.actor.level),
                cur: (p.actor.tile_x, p.actor.tile_y),
                i1: q.first().copied(),
                i2: if running { q.get(1).copied() } else { None },
                running,
                pid: p.pid,
            }
        })
        .collect();
    let n = movers.len();
    let key = |i: usize, tile: (i32, i32)| (movers[i].scope, tile);
    let by_cur = |pos: &dyn Fn(usize) -> (i32, i32)| {
        #[allow(clippy::type_complexity)]
        let mut m: BTreeMap<((i64, i32), (i32, i32)), usize> = BTreeMap::new();
        for i in 0..n {
            m.insert(key(i, pos(i)), i);
        }
        m
    };
    let order_key = |a: &Mover, b: &Mover, with_run: bool| {
        let run = if with_run {
            b.running.cmp(&a.running)
        } else {
            std::cmp::Ordering::Equal
        };
        run.then(a.pid.total_cmp(&b.pid)).then(a.id.cmp(&b.id))
    };
    // Groups by scene, plane and destination in first-intent order.
    let groups = |intent: &dyn Fn(usize) -> Option<(i32, i32)>| {
        let mut keys: Vec<((i64, i32), (i32, i32))> = Vec::new();
        #[allow(clippy::type_complexity)]
        let mut members: BTreeMap<((i64, i32), (i32, i32)), Vec<usize>> = BTreeMap::new();
        for i in 0..n {
            if let Some(d) = intent(i) {
                let d = key(i, d);
                if !members.contains_key(&d) {
                    keys.push(d);
                }
                members.entry(d).or_default().push(i);
            }
        }
        keys.into_iter()
            .map(|k| members.remove(&k).unwrap())
            .collect::<Vec<_>>()
    };

    // Pass 1.
    let cur1 = by_cur(&|i| movers[i].cur);
    let mut allow1 = vec![false; n];
    let mut block1 = vec![false; n];
    for i in 0..n {
        let Some(d) = movers[i].i1 else { continue };
        if let Some(&j) = cur1.get(&key(i, d))
            && movers[j].i1 == Some(movers[i].cur)
        {
            allow1[i] = true;
            allow1[j] = true;
        }
    }
    for list in groups(&|i| movers[i].i1) {
        let mut rest: Vec<usize> = list.into_iter().filter(|&i| !allow1[i]).collect();
        if rest.is_empty() {
            continue;
        }
        rest.sort_by(|&a, &b| order_key(&movers[a], &movers[b], true));
        allow1[rest[0]] = true;
        for &i in &rest[1..] {
            block1[i] = true;
        }
    }
    for i in 0..n {
        let (Some(d), c) = (movers[i].i1, movers[i].cur) else {
            continue;
        };
        if d.0 == c.0 || d.1 == c.1 {
            continue;
        }
        let blocked = [(c.0, d.1), (d.0, c.1)].iter().any(|side| {
            cur1.get(&key(i, *side)).is_some_and(|&o| {
                o != i && !(allow1[o] && movers[o].i1.is_some_and(|t| t != movers[o].cur))
            })
        });
        if blocked {
            allow1[i] = false;
            block1[i] = true;
        }
    }
    let after1: Vec<(i32, i32)> = (0..n)
        .map(|i| match movers[i].i1 {
            Some(d) if allow1[i] => d,
            _ => movers[i].cur,
        })
        .collect();

    // Pass 2 (runners).
    let cur2 = by_cur(&|i| after1[i]);
    let mut allow2 = vec![false; n];
    let mut block2 = vec![false; n];
    for i in 0..n {
        let Some(d) = movers[i].i2 else { continue };
        if let Some(&j) = cur2.get(&key(i, d))
            && movers[j].i2 == Some(after1[i])
        {
            allow2[i] = true;
            allow2[j] = true;
        }
    }
    for list in groups(&|i| movers[i].i2) {
        if list.len() == 1 && !allow2[list[0]] {
            allow2[list[0]] = true;
            continue;
        }
        let mut rest: Vec<usize> = list.into_iter().filter(|&i| !allow2[i]).collect();
        if rest.is_empty() {
            continue;
        }
        rest.sort_by(|&a, &b| order_key(&movers[a], &movers[b], false));
        allow2[rest[0]] = true;
        for &i in &rest[1..] {
            block2[i] = true;
        }
    }
    let leaves2 =
        |o: usize, allow2: &[bool]| allow2[o] && movers[o].i2.is_some_and(|t| t != after1[o]);
    for i in 0..n {
        let Some(d) = movers[i].i2 else { continue };
        let c = after1[i];
        if d.0 == c.0 || d.1 == c.1 {
            continue;
        }
        let blocked = [(c.0, d.1), (d.0, c.1)].iter().any(|side| {
            cur2.get(&key(i, *side))
                .is_some_and(|&o| o != i && !leaves2(o, &allow2))
        });
        if blocked {
            allow2[i] = false;
            block2[i] = true;
        }
    }
    for i in 0..n {
        let Some(d) = movers[i].i2 else { continue };
        if let Some(&o) = cur2.get(&key(i, d))
            && o != i
            && !leaves2(o, &allow2)
        {
            allow2[i] = false;
            block2[i] = true;
        }
    }

    for (i, m) in movers.iter().enumerate() {
        let r = |intent: Option<(i32, i32)>, allow: bool, block: bool| match intent {
            Some((x, y)) if allow || !block => Reservation::Tile(x, y),
            Some(_) => Reservation::Blocked,
            None => Reservation::Unset,
        };
        let p = world.players.get_mut(&m.id).unwrap();
        p.actor.reservations = [r(m.i1, allow1[i], block1[i]), r(m.i2, allow2[i], block2[i])];
    }
}

/// `deriveInteractionIndex`: a fight faces its NPC; otherwise the player's own index.
fn interaction_index(world: &World, p: &Player) -> i64 {
    match p.npc_combat.and_then(|n| world.npc_world.npcs.get(&n)) {
        Some(n) if n.actor.level == p.actor.level => i64::from(p.npc_combat.unwrap()),
        Some(_) => -1,
        None => p.interaction,
    }
}

/// `refreshInteractionFacing`: interaction indices after combat set its targets.
fn refresh_interactions(world: &World, frame: &mut Frame) {
    for p in world.players.values() {
        frame
            .interactions
            .insert(i64::from(p.id), interaction_index(world, p));
    }
}

/// `runPostEffectsPhase`: per player content, then one pending sequence each.
fn post_effects(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    content: &mut dyn Content,
) {
    world.ground.tick(frame.tick as i64);
    let ids: Vec<u32> = world
        .players
        .values()
        .filter(|p| p.connected())
        .map(|p| p.id)
        .collect();
    for id in ids {
        content.on_player_tick(world, ctx, id);
        let Some(p) = world.players.get_mut(&id) else {
            continue;
        };
        if !p.pending_seqs.is_empty() {
            let seq = p.pending_seqs.remove(0);
            if seq.id >= -1 {
                frame.sequences.insert(
                    i64::from(id),
                    SeqUpdate {
                        seq_id: seq.id,
                        delay: seq.delay.max(0),
                    },
                );
            }
        }
    }
}

/// `runOrphanedPlayersPhase`: orphans leave once they could log out or their time is up.
fn orphaned_players(
    world: &mut World,
    ctx: &mut TickContext,
    store: &mut dyn Store,
    content: &mut dyn Content,
) {
    let tick = ctx.tick;
    let max = world.rules.timers.orphan_max;
    let expired: Vec<u32> = world
        .players
        .values()
        .filter(|p| {
            p.orphaned_at
                .is_some_and(|at| world.can_logout(p.id) || tick - at >= max)
        })
        .map(|p| p.id)
        .collect();
    for id in expired {
        remove_player(world, ctx, id, store, content);
    }
}

/// `runBroadcastPhase`, the engine's domains in TypeScript order: actor sync (player info,
/// NPC info) and run energy.
fn broadcast_phase(
    world: &mut World,
    frame: &mut Frame,
    out: &mut Outbox,
    content: &mut dyn Content,
) {
    let mut fallback = crate::dispatch::Data::default();
    let data = content.location_data().unwrap_or(&mut fallback);
    // Content's queued sends around actor sync, in the TypeScript domain order.
    crate::host::flush_before_sync(world, out);
    actor_sync(world, frame, out);
    crate::host::flush_after_sync(world, out);
    crate::zones::sync(world, out, data);
    crate::entities::sync(world, out, data);
    crate::legacy_animations::flush(world, out, data);
    crate::named_animations::flush(world, out, data);
    for (id, msg) in &frame.run_energy {
        out.send(*id, "run_energy", msg);
    }
    // flushPerPlayerDirtyState: ground items, then a changed appearance goes out with the
    // next frame.
    crate::ground::broadcast(world, frame.tick, out);
    for p in world.players.values_mut() {
        p.appearance_snapshot = std::mem::take(&mut p.appearance_changed);
    }
}

/// The world view of the runtime instance (or owned scene) `id` stands in, if any. Sync treats
/// it as the player's private scene: nobody outside it is seen, and nobody inside sees out.
fn instance_view(content: &crate::host::ContentState, id: u32) -> Option<i64> {
    content.instances.get(&id).map(|i| i.world_view)
}

/// [`instance_view`] while the player is in it (not, say, aboard a ship inside it).
fn private_view(content: &crate::host::ContentState, id: u32) -> Option<i64> {
    instance_view(content, id).filter(|&v| v == content.world_view(id))
}

fn actor_sync(world: &mut World, frame: &mut Frame, out: &mut Outbox) {
    for p in world.players.values_mut() {
        crate::equip::sync_appearance(p);
    }
    // Tick/scheduled content can teleport after movement captured the views.
    // NPC additions use the live player tile as their relative origin, so the
    // player packet must reach that same tile in this frame, not the next one.
    for p in world.players.values() {
        if p.snap || p.actor.queue.teleported {
            frame.teleported(p);
        }
    }
    // Views hold the live appearance (a reference in TypeScript): later changes this tick
    // (worn ammunition) show.
    for (id, v) in frame.views.iter_mut() {
        v.appearance = Some(world.players[id].appearance.clone());
        // Inside a runtime instance the view names its scene, which keeps the player out of
        // every other scene's sync on the same tiles. Other views (the world, a ship) stay
        // unnamed.
        v.world_view_id = private_view(&world.content, *id);
    }
    // What content queued for actors this tick.
    let fx = std::mem::take(&mut world.content.actors);
    frame.spot_animations.extend(fx.spots);
    frame.hitsplats.extend(fx.hitsplats);
    for (npc, seq) in fx.npc_seqs {
        if world.npcs.contains_key(&npc) {
            crate::npcs::npc_sequence(world, frame, npc, seq, false);
        }
    }
    for (npc, at) in fx.npc_faces {
        let id = i64::from(npc);
        match frame.npc_updates.iter_mut().find(|u| u.id == id) {
            Some(u) => u.face_coord = Some(at),
            None => frame.npc_updates.push(NpcUpdate {
                id,
                face_coord: Some(at),
                ..NpcUpdate::default()
            }),
        }
    }
    let face_dirs: BTreeMap<i64, i64> = world
        .players
        .values_mut()
        .filter_map(|p| Some((i64::from(p.id), p.face_dir.take()?)))
        .collect();
    let rules = &world.rules;
    // getAllPlayersForSync: connected players, then orphans.
    let (connected, orphans): (Vec<&Player>, Vec<&Player>) =
        world.players.values().partition(|p| p.connected());
    let live: Vec<LivePlayer> = connected
        .iter()
        .chain(&orphans)
        .map(|p| LivePlayer {
            id: i64::from(p.id),
            x: i64::from(p.actor.sub_x()),
            y: i64::from(p.actor.sub_y()),
            level: i64::from(p.actor.level),
            running: p.actor.running(),
            world_view_id: world.content.world_view(p.id),
            instance_world_view_id: instance_view(&world.content, p.id),
            hp: p.record.skills.hitpoints,
            hp_max: p.record.skills.hp_max(&rules.items.skills),
            health_bar_def: rules.health_bar_def,
            health_bar_width: rules.health_bar_width,
            combat_level: world.combat_level(p),
            skill_total: p.record.skills.total_level(),
            hidden: false,
        })
        .collect();
    let splats = &world.rules.combat.hitsplats;
    for ev in &mut frame.hitsplats {
        ev.observer = ev.style.map(|s| splats.observer(s));
        ev.observer2 = ev.type2.map(|s| splats.observer(s));
    }
    let pframe = PlayerFrame {
        tick: frame.tick as i64,
        tick_ms: world.tick_ms as i64,
        players: live.clone(),
        hitsplats: frame.hitsplats.clone(),
        spot_animations: frame.spot_animations.clone(),
        views: frame.views.values().cloned().collect(),
        steps: frame.steps.clone(),
        pending_sequences: frame.sequences.clone(),
        interaction_indices: frame.interactions.clone(),
        forced_chats: fx.forced_chats,
        forced_movements: fx.forced_movements,
        chat_messages: crate::social::take_public_chat(world),
        pending_face_dirs: face_dirs,
        appearance_schema: world.rules.appearance_schema.clone(),
        limits: world.rules.player_sync,
        ..PlayerFrame::default()
    };
    let mut nframe = NpcFrame {
        limits: world.rules.npc_sync,
        tick: frame.tick as i64,
        tick_ms: world.tick_ms as i64,
        npcs: world
            .npc_world
            .npcs
            .iter()
            .map(|(&id, n)| {
                let s = &world.npcs[&id];
                let c = world.content.npcs.get(&id);
                npcs::Npc {
                    id: i64::from(id),
                    type_id: s.spawn.type_id,
                    tile_x: i64::from(n.actor.tile_x),
                    tile_y: i64::from(n.actor.tile_y),
                    level: i64::from(n.actor.level),
                    rot: i64::from(n.actor.rot),
                    size: i64::from(n.actor.size),
                    world_view_id: c.map_or(-1, |c| c.world_view),
                    owner_player_id: c.and_then(|c| c.owner).map(i64::from),
                    interaction_index: s.interaction,
                    pending_say: fx.npc_say.get(&id).cloned(),
                    hp: world.npc_hp(id),
                    hp_max: s.spawn.hp_max,
                    health_bar_def: s.spawn.health_bar_def,
                    health_bar_width: s.spawn.health_bar_width,
                }
            })
            .collect(),
        updates: std::mem::take(&mut frame.npc_updates),
        hitsplats: std::mem::take(&mut frame.hitsplats),
        spot_animations: std::mem::take(&mut frame.spot_animations),
        ..NpcFrame::default()
    };
    let (table, ruleset) = (world.chat_huffman.clone(), world.ruleset.clone());
    let huffman = table.as_deref().or_else(|| ruleset.chat_huffman());
    for (live_p, p) in live
        .iter()
        .zip(world.players.values_mut().filter(|p| p.connected()))
    {
        let r = players::encode(&mut p.player_sync, live_p, &pframe, huffman);
        let viewer = NpcViewer {
            id: i64::from(p.id),
            tile_x: i64::from(p.actor.tile_x),
            tile_y: i64::from(p.actor.tile_y),
            level: i64::from(p.actor.level),
            world_view_id: world.content.world_view(p.id),
            instance_world_view_id: instance_view(&world.content, p.id),
            ..NpcViewer::default()
        };
        let n = npcs::encode(&mut p.npc_sync, &viewer, &mut nframe);
        out.actors.insert(
            p.id,
            Actors {
                base_x: r.base_tile_x as i32,
                base_y: r.base_tile_y as i32,
                local_index: p.id,
                players: r.bytes,
                npcs: n.packet,
                npcs_large: n.large,
            },
        );
    }
}
