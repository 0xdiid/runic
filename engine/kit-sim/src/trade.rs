//! Player trading (`TradeManager`, `TradeInventoryCapacity`) and walk-follow. World state,
//! changed only inside the tick from journaled intents, so replays and the validator cover it.
//! Offered items leave the inventory for the session (escrow) and come back on any cancel; the
//! final swap runs in one call.

use std::collections::BTreeMap;

use kit_core::TickContext;
use kit_items::{Inventory, MAX_STACK, Slot};
use kit_protocol::wire::{
    ItemSlot, PLAYER_OP_ATTACK, PLAYER_OP_FOLLOW, PLAYER_OP_TRADE, ServerMessage,
    TRADE_REQUEST_TEXT, Trade, TradeAction, TradeParty, TradeStage,
};
use kit_world::{PathRequest, can_actor_step};
use serde_json::{Value as Json, json};

use crate::content::Content;
use crate::host::OpenOptions;
use crate::world::{PLAYER_INDEX_OFFSET, World};

const EXAMINE_FLAGS: i64 = 1 << 10;
const FOLLOW_PATH_STEPS: usize = 32;

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Party {
    id: u32,
    offers: Vec<Slot>,
    accepted: bool,
    confirmed: bool,
    /// The inventory as the trade last left it; any other change but a rearrange cancels the trade.
    inventory: Inventory,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Session {
    id: String,
    stage: TradeStage,
    parties: [Party; 2],
}

#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Trades {
    /// (from, to): the tick the request was sent.
    #[serde(with = "kit_core::pairs")]
    requests: BTreeMap<(u32, u32), u64>,
    sessions: BTreeMap<u64, Session>,
    by_player: BTreeMap<u32, u64>,
    next: u64,
    /// Follower: the player followed, and whether reaching them requests a trade.
    follows: BTreeMap<u32, (u32, bool)>,
}

impl Trades {
    /// What `id` has offered in an open trade (saves put it back in the inventory).
    pub(crate) fn offers(&self, id: u32) -> &[Slot] {
        self.by_player
            .get(&id)
            .and_then(|s| self.sessions.get(s))
            .and_then(|s| s.parties.iter().find(|p| p.id == id))
            .map_or(&[], |p| p.offers.as_slice())
    }

    pub fn trading(&self, id: u32) -> bool {
        self.by_player.contains_key(&id)
    }
}

fn game(world: &mut World, id: u32, text: &str) {
    world.content.out(id).chat.push(ServerMessage::Chat {
        message_type: "game".into(),
        text: text.into(),
        from: None,
        prefix: None,
        player_id: None,
        chat_type: None,
        player_type: None,
    });
}

fn send(world: &mut World, id: u32, t: Trade) {
    world
        .content
        .out(id)
        .misc
        .push(("trade", ServerMessage::Trade(t)));
}

fn locked(world: &World, id: u32) -> bool {
    world.players.get(&id).is_none_or(|p| p.locked)
        || world
            .content
            .players
            .get(&id)
            .is_some_and(|c| c.lock != kit_tasks::LockState::None)
}

fn open(world: &World, id: u32, group: i64) -> bool {
    world
        .content
        .players
        .get(&id)
        .is_some_and(|c| c.widgets.iter().any(|e| e.group == group))
}

fn has_modal(world: &World, id: u32) -> bool {
    world
        .content
        .players
        .get(&id)
        .is_some_and(|c| c.widgets.iter().any(|e| e.modal))
}

fn separated(world: &World, a: u32, b: u32) -> bool {
    let (Some(pa), Some(pb)) = (world.players.get(&a), world.players.get(&b)) else {
        return true;
    };
    let (pa, pb) = (&pa.actor, &pb.actor);
    world.content.world_view(a) != world.content.world_view(b)
        || pa.level != pb.level
        || (pa.tile_x - pb.tile_x)
            .abs()
            .max((pa.tile_y - pb.tile_y).abs())
            > 1
}

/// The same items regardless of slot order, so a rearrange doesn't cancel a trade.
fn same_contents(a: &Inventory, b: &Inventory) -> bool {
    let mut rest: Vec<&Slot> = b.slots.iter().filter(|s| !s.is_free()).collect();
    for s in a.slots.iter().filter(|s| !s.is_free()) {
        let Some(i) = rest.iter().position(|r| *r == s) else {
            return false;
        };
        rest.swap_remove(i);
    }
    rest.is_empty()
}

fn tradeable(world: &World, item: i32) -> bool {
    // The ground flag carries the powered-weapon overrides (PoweredWeaponTradeability).
    world
        .rules
        .item_rules
        .get(&item)
        .is_some_and(|r| r.ground.tradeable)
}

fn name(world: &World, id: u32) -> String {
    world
        .players
        .get(&id)
        .map(|p| p.name.clone())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| format!("Player {id}"))
}

fn stop_follow(world: &mut World, id: u32) {
    if world.trades.follows.remove(&id).is_some()
        && let Some(p) = world.players.get_mut(&id)
    {
        p.clear_interaction_target();
    }
}

/// Input that moves the player elsewhere: following stops and an open trade is declined.
pub(crate) fn interrupt(world: &mut World, id: u32) {
    stop_follow(world, id);
    if let Some(&sid) = world.trades.by_player.get(&id) {
        decline(world, sid, id);
    }
}

// ---------------------------------------------------------------- player ops

/// A player op: Trade and Follow walk to the target; Attack is PvP.
pub(crate) fn player_op(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    id: u32,
    (target, op): (u32, u8),
) -> Result<(), String> {
    let trade = match op {
        PLAYER_OP_TRADE => true,
        PLAYER_OP_FOLLOW => false,
        PLAYER_OP_ATTACK => return crate::pvp::attack(world, ctx, content, id, target),
        _ => return Err(format!("no player op {op}")),
    };
    if target == id {
        return Err("that is you".into());
    }
    let Some(t) = world.players.get(&target).filter(|t| t.connected()) else {
        return Err(format!("no player {target}"));
    };
    let level = t.actor.level;
    interrupt(world, id);
    content.on_interrupt(world, ctx, id);
    let same_scene = world.content.world_view(id) == world.content.world_view(target);
    let p = world.players.get_mut(&id).expect("live player");
    p.pending_walk = None;
    p.walk_destination = None;
    p.npc_combat = None;
    p.actor.clear_path();
    if !same_scene || p.actor.level != level {
        return Err("the player is not reachable".into());
    }
    p.set_interaction(PLAYER_INDEX_OFFSET + i64::from(target));
    world.trades.follows.insert(id, (target, trade));
    Ok(())
}

/// `FollowingHandler.updateFollowing`, before movement: followers path to the tile their target
/// left; a trade approach that reaches its target sends the request.
fn follows(world: &mut World, ctx: &mut TickContext, content: &mut dyn Content) {
    let list: Vec<(u32, (u32, bool))> =
        world.trades.follows.iter().map(|(&k, &v)| (k, v)).collect();
    for (id, (target, trade)) in list {
        crate::entities::with_view(world, id, |w| follow(w, ctx, content, id, target, trade));
    }
}

fn follow(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    id: u32,
    target: u32,
    trade: bool,
) {
    let (Some(me), Some(t)) = (world.players.get(&id), world.players.get(&target)) else {
        stop_follow(world, id);
        return;
    };
    if world.content.world_view(id) != world.content.world_view(target)
        || me.actor.level != t.actor.level
        || !t.connected()
        || !me.connected()
    {
        stop_follow(world, id);
        world.players.get_mut(&id).unwrap().actor.clear_path();
        return;
    }
    let (px, py) = (me.actor.tile_x, me.actor.tile_y);
    let (tx, ty) = (t.actor.tile_x, t.actor.tile_y);
    let d = (tx - px).abs().max((ty - py).abs());
    // A trade needs a clear edge between the two (no wall or blocked corner), else it
    // keeps pathing around. A follower on its target's tile stays put.
    let edge = d <= 1 && can_actor_step(&world.collision, px, py, tx, ty, me.actor.level, 1);
    if trade && edge {
        stop_follow(world, id);
        request(world, ctx, content, id, target);
        return;
    }
    if d <= 1 && !trade {
        return;
    }
    // The tile the target just left, while it is still beside them.
    let last = (t.actor.last_tile_x, t.actor.last_tile_y);
    let behind = !trade && last != (tx, ty) && (last.0 - tx).abs().max((last.1 - ty).abs()) == 1;
    let dest = if behind { last } else { (tx, ty) };
    let req = PathRequest {
        from_x: px,
        from_y: py,
        plane: me.actor.level,
        to_x: dest.0,
        to_y: dest.1,
        size: 1,
    };
    let run = me.resolve_run(me.wants_to_run());
    let Ok(path) = world
        .paths
        .find_path_steps(&world.collision, &req, FOLLOW_PATH_STEPS, None)
    else {
        return;
    };
    let mut steps = path.steps;
    if steps.last() == Some(&(tx, ty)) {
        steps.pop();
    }
    if !steps.is_empty() {
        world
            .players
            .get_mut(&id)
            .expect("live player")
            .actor
            .set_path(&steps, run);
    }
}

// ---------------------------------------------------------------- requests and sessions

/// `requestTrade`: a matching request from the target opens the session.
fn request(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    from: u32,
    to: u32,
) {
    let (Some(a), Some(b)) = (world.players.get(&from), world.players.get(&to)) else {
        return;
    };
    let refusal = if a.account == b.account {
        Some("You can't trade with yourself.")
    } else if world.trades.trading(from) {
        Some("You are already in a trade.")
    } else if locked(world, from) {
        Some("You can't do that right now.")
    } else if world.trades.trading(to) || locked(world, to) || has_modal(world, to) {
        Some("Other player is busy at the moment.")
    } else if separated(world, from, to) {
        Some("You can't reach that player.")
    } else {
        None
    };
    if let Some(r) = refusal {
        game(world, from, r);
        return;
    }
    if let Some(at) = world.trades.requests.remove(&(to, from)) {
        if ctx.tick.saturating_sub(at) > world.rules.constants.trade_request_ticks {
            game(world, from, "Other player's trade request has expired.");
        } else {
            start(world, ctx, content, from, to);
        }
        return;
    }
    world.trades.requests.insert((from, to), ctx.tick);
    let from_name = name(world, from);
    game(world, from, "Sending trade offer...");
    // The trade request chat type's scripts combine the text with `from`.
    let chat_type = world.rules.ids.chat.trade_request;
    world.content.out(to).chat.push(ServerMessage::Chat {
        message_type: "trade".into(),
        text: TRADE_REQUEST_TEXT.into(),
        from: Some(from_name.clone()),
        prefix: None,
        player_id: Some(i64::from(from)),
        chat_type: Some(chat_type),
        player_type: None,
    });
    send(
        world,
        to,
        Trade::Request {
            from_id: i64::from(from),
            from_name: Some(from_name),
        },
    );
}

fn clear_requests(world: &mut World, id: u32) {
    world
        .trades
        .requests
        .retain(|&(a, b), _| a != id && b != id);
}

fn start(world: &mut World, ctx: &mut TickContext, content: &mut dyn Content, a: u32, b: u32) {
    clear_requests(world, a);
    clear_requests(world, b);
    for id in [a, b] {
        stop_follow(world, id);
        content.on_interrupt(world, ctx, id);
        if let Some(p) = world.players.get_mut(&id) {
            p.pending_walk = None;
            p.walk_destination = None;
            p.npc_combat = None;
            p.actor.clear_path();
            p.clear_interaction();
        }
    }
    let party = |world: &World, id: u32| Party {
        id,
        offers: Vec::new(),
        accepted: false,
        confirmed: false,
        inventory: world.players[&id].record.inventory.clone(),
    };
    world.trades.next += 1;
    let sid = world.trades.next;
    let session = Session {
        id: format!("trade:{}:{sid}", ctx.tick),
        stage: TradeStage::Offer,
        parties: [party(world, a), party(world, b)],
    };
    world.trades.sessions.insert(sid, session);
    world.trades.by_player.insert(a, sid);
    world.trades.by_player.insert(b, sid);
    for id in [a, b] {
        open_offer(world, id);
    }
    broadcast(world, sid, true);
}

fn open_offer(world: &mut World, id: u32) {
    let ids = &world.rules.ids;
    let (g, flags) = (ids.groups, ids.flags.inventory);
    let script = ids.scripts.trade_inventory_init;
    let last = world.rules.items.containers.inventory_size as i64 - 1;
    let c = &mut world.content;
    c.open_modal(id, g.trade_offer, Json::Null, OpenOptions::default());
    let mode = c.player(id).display_mode;
    let side = OpenOptions {
        target: Some(ids.gameframe.uid("sidemodal", mode)),
        kind: Some(3),
        modal: Some(false),
        scope: Some("side_panel".into()),
        ..Default::default()
    };
    c.open(id, g.trade_inventory, side);
    c.widget(
        id,
        json!({ "action": "run_script", "scriptId": script, "args": [g.trade_inventory << 16] }),
    );
    for (uid, flags) in [
        (g.trade_inventory << 16, flags),
        ((g.trade_offer << 16) | 25, flags),
        ((g.trade_offer << 16) | 28, EXAMINE_FLAGS),
    ] {
        c.widget(
            id,
            json!({ "action": "set_flags_range", "uid": uid, "fromSlot": 0, "toSlot": last, "flags": flags }),
        );
    }
}

fn close_side_panel(world: &mut World, id: u32) {
    let group = world.rules.ids.groups.trade_inventory;
    world.content.close_where(id, false, |e| {
        e.group == group && e.scope.as_deref() == Some("side_panel")
    });
}

fn close_widgets(world: &mut World, id: u32) {
    let g = world.rules.ids.groups;
    let c = &mut world.content;
    if c.by_scope(id, "modal")
        .is_some_and(|e| e.group == g.trade_offer || e.group == g.trade_confirm)
    {
        c.close_modal(id, false);
    }
    close_side_panel(world, id);
}

/// Puts an item back: the inventory, else the bank, else the ground under the player.
fn refund(world: &mut World, tick: u64, id: u32, o: &Slot) {
    let Some(p) = world.players.get_mut(&id) else {
        return;
    };
    let rules = &world.rules.items;
    let mut inv = p.record.inventory.clone();
    if inv.add(rules, i64::from(o.item), o.qty, true, o.state) == Ok(o.qty) {
        p.record.inventory = inv;
        world.content.out(id).inventory = true;
        return;
    }
    if p.record
        .bank
        .add(rules, i64::from(o.item), o.qty, None, o.state)
    {
        world.content.out(id).bank = true;
        game(world, id, "A returned trade item was sent to your bank.");
        return;
    }
    let t = kit_ground::Tile {
        x: p.actor.tile_x,
        y: p.actor.tile_y,
        level: p.actor.level,
    };
    let opts = kit_ground::SpawnOpts {
        owner: Some(i64::from(id)),
        reward_owner: Some(p.account.clone()),
        state: o.state,
        ..Default::default()
    };
    let view = world.content.world_view(id) as i32;
    world
        .ground
        .spawn(o.item, o.qty, t, tick as i64, &opts, view);
    game(world, id, "A returned trade item was dropped at your feet.");
}

/// Ends a session without a swap: offers go back, the screens close.
fn close(world: &mut World, sid: u64, reason: impl Fn(u32) -> &'static str) {
    let Some(s) = world.trades.sessions.get(&sid).cloned() else {
        return;
    };
    let tick = world.tick;
    for p in &s.parties {
        for o in &p.offers {
            refund(world, tick, p.id, o);
        }
    }
    finish(world, &s, sid, reason);
}

fn finish(world: &mut World, s: &Session, sid: u64, reason: impl Fn(u32) -> &'static str) {
    world.trades.sessions.remove(&sid);
    for p in &s.parties {
        world.trades.by_player.remove(&p.id);
    }
    for p in &s.parties {
        if !world.players.contains_key(&p.id) {
            continue;
        }
        close_widgets(world, p.id);
        world.content.out(p.id).inventory = true;
        send(
            world,
            p.id,
            Trade::Close {
                reason: Some(reason(p.id).into()),
            },
        );
    }
}

fn other_of(s: &Session, id: u32) -> u32 {
    s.parties.iter().find(|p| p.id != id).map_or(id, |p| p.id)
}

fn decline(world: &mut World, sid: u64, by: u32) {
    let Some(other) = world.trades.sessions.get(&sid).map(|s| other_of(s, by)) else {
        return;
    };
    close(world, sid, |p| {
        if p == by {
            "You decline the trade."
        } else {
            "Other player declined trade."
        }
    });
    game(world, other, "Other player declined trade.");
}

/// Logout, disconnect or removal: the session ends and the items go back first.
pub(crate) fn leave(world: &mut World, id: u32) {
    stop_follow(world, id);
    world.trades.follows.retain(|_, (t, _)| *t != id);
    clear_requests(world, id);
    let Some(&sid) = world.trades.by_player.get(&id) else {
        return;
    };
    let other = other_of(&world.trades.sessions[&sid], id);
    close(world, sid, |_| "Other player declined the trade.");
    game(world, other, "Other player declined the trade.");
}

/// `TradeManager.tick`: expired requests, then sessions a party left (screen closed, inventory
/// changed by something else) or walked away from; then followers.
pub(crate) fn tick(world: &mut World, ctx: &mut TickContext, content: &mut dyn Content) {
    let now = ctx.tick;
    let timeout = world.rules.constants.trade_request_ticks;
    let expired: Vec<(u32, u32)> = world
        .trades
        .requests
        .iter()
        .filter(|&(_, &at)| now.saturating_sub(at) > timeout)
        .map(|(&k, _)| k)
        .collect();
    for (from, to) in expired {
        world.trades.requests.remove(&(from, to));
        if world.players.contains_key(&from) {
            game(world, from, "Your trade offer has expired.");
        }
    }
    let sids: Vec<u64> = world.trades.sessions.keys().copied().collect();
    for sid in sids {
        check(world, sid);
    }
    follows(world, ctx, content);
}

/// Closes `sid` if a party was interrupted or the two are apart; true when it closed.
fn check(world: &mut World, sid: u64) -> bool {
    let Some(s) = world.trades.sessions.get(&sid) else {
        return true;
    };
    let g = world.rules.ids.groups;
    let modal = match s.stage {
        TradeStage::Offer => g.trade_offer,
        TradeStage::Confirm => g.trade_confirm,
    };
    let interrupted = s
        .parties
        .iter()
        .find(|p| {
            world.players.get(&p.id).is_none_or(|pl| {
                !pl.connected() || !same_contents(&pl.record.inventory, &p.inventory)
            }) || !open(world, p.id, modal)
                || (s.stage == TradeStage::Offer && !open(world, p.id, g.trade_inventory))
        })
        .map(|p| p.id);
    let ids = [s.parties[0].id, s.parties[1].id];
    if interrupted.is_none() && !separated(world, ids[0], ids[1]) {
        return false;
    }
    let reason = |p: u32| {
        if interrupted.is_none_or(|i| i == p) {
            "Trade declined."
        } else {
            "Other player declined trade."
        }
    };
    close(world, sid, reason);
    for p in ids {
        if world.players.contains_key(&p) {
            game(world, p, reason(p));
        }
    }
    true
}

// ---------------------------------------------------------------- the trade intent

/// `handleAction`: one trade screen action, applied now.
pub(crate) fn action(
    world: &mut World,
    id: u32,
    action: TradeAction,
    slot: Option<u16>,
    amount: Option<i64>,
) -> Result<(), String> {
    let Some(&sid) = world.trades.by_player.get(&id) else {
        game(world, id, "You're not currently trading.");
        return Ok(());
    };
    if check(world, sid) {
        return Ok(());
    }
    let stage = world.trades.sessions[&sid].stage;
    let amount = amount.unwrap_or(1);
    let moves = matches!(action, TradeAction::Offer | TradeAction::Remove);
    if moves && !(1..=MAX_STACK).contains(&amount) {
        return Err(format!("bad amount {amount}"));
    }
    if moves && stage != TradeStage::Offer {
        return Err("the offer screen is closed".into());
    }
    let slot = slot.map(usize::from);
    match action {
        TradeAction::Offer => offer(world, sid, id, slot.ok_or("offer needs a slot")?, amount),
        TradeAction::Remove => remove(world, sid, id, slot.ok_or("remove needs a slot")?, amount),
        TradeAction::Accept => {
            accept(world, sid, id);
            Ok(())
        }
        TradeAction::Decline => {
            decline(world, sid, id);
            Ok(())
        }
    }
}

fn party(world: &mut World, sid: u64, id: u32) -> &mut Party {
    let s = world.trades.sessions.get_mut(&sid).expect("open session");
    s.parties.iter_mut().find(|p| p.id == id).expect("a party")
}

/// An offer changed: both accepts reset and both screens update.
fn changed(world: &mut World, sid: u64, id: u32) {
    let inv = world.players[&id].record.inventory.clone();
    party(world, sid, id).inventory = inv;
    reset_accepts(world, sid);
    world.content.out(id).inventory = true;
    broadcast(world, sid, false);
}

fn add_offer(offers: &mut Vec<Slot>, o: Slot) {
    let merge = offers.iter_mut().find(|e| {
        o.state.is_none() && e.state.is_none() && e.item == o.item && e.qty <= MAX_STACK - o.qty
    });
    match merge {
        Some(e) => e.qty += o.qty,
        None => offers.push(o),
    }
}

fn offer(world: &mut World, sid: u64, id: u32, slot: usize, amount: i64) -> Result<(), String> {
    let inv = &world.players[&id].record.inventory;
    let Some(entry) = inv.slots.get(slot).filter(|s| !s.is_free()).cloned() else {
        game(world, id, "That item is no longer in your inventory.");
        return Ok(());
    };
    if !tradeable(world, entry.item) {
        game(world, id, "That item isn't tradeable.");
        return Ok(());
    }
    let mut left = inv.count(entry.item).min(amount);
    let order: Vec<usize> = std::iter::once(slot)
        .chain((0..inv.slots.len()).filter(|&i| i != slot))
        .collect();
    let mut taken = Vec::new();
    let slots = &mut world
        .players
        .get_mut(&id)
        .expect("live player")
        .record
        .inventory
        .slots;
    for i in order {
        let s = &mut slots[i];
        if left == 0 || s.item != entry.item || s.qty <= 0 {
            continue;
        }
        let n = s.qty.min(left);
        taken.push(Slot {
            item: s.item,
            qty: n,
            state: s.state,
        });
        s.qty -= n;
        if s.qty == 0 {
            *s = Slot::EMPTY;
        }
        left -= n;
    }
    let p = party(world, sid, id);
    for o in taken {
        add_offer(&mut p.offers, o);
    }
    changed(world, sid, id);
    Ok(())
}

fn remove(world: &mut World, sid: u64, id: u32, slot: usize, amount: i64) -> Result<(), String> {
    let Some(o) = party(world, sid, id).offers.get(slot).cloned() else {
        return Err(format!("no offer in slot {slot}"));
    };
    let n = o.qty.min(amount);
    let p = world.players.get_mut(&id).expect("live player");
    let added = p
        .record
        .inventory
        .add(&world.rules.items, i64::from(o.item), n, true, o.state);
    if added != Ok(n) {
        game(world, id, "You don't have enough space in your inventory.");
        return Ok(());
    }
    let offers = &mut party(world, sid, id).offers;
    offers[slot].qty -= n;
    if offers[slot].qty == 0 {
        offers.remove(slot);
    }
    changed(world, sid, id);
    Ok(())
}

/// `inv` with every offer added whole, or `None` (`canInventoryReceiveTradeOffers`).
fn receive(world: &World, inv: &Inventory, offers: &[Slot]) -> Option<Inventory> {
    let mut inv = inv.clone();
    offers
        .iter()
        .all(|o| inv.add(&world.rules.items, i64::from(o.item), o.qty, true, o.state) == Ok(o.qty))
        .then_some(inv)
}

/// Both inventories after the swap; when either side lacks space, both sides are told.
fn swapped(world: &mut World, sid: u64) -> Option<(Inventory, Inventory)> {
    let [a, b] = world.trades.sessions[&sid].parties.clone();
    let inv = |id: u32| &world.players[&id].record.inventory;
    let ia = receive(world, inv(a.id), &b.offers);
    let ib = receive(world, inv(b.id), &a.offers);
    for (ok, giver, taker) in [(ib.is_some(), a.id, b.id), (ia.is_some(), b.id, a.id)] {
        if !ok {
            game(world, giver, "Other player doesn't have enough space.");
            game(
                world,
                taker,
                "You don't have enough space in your inventory.",
            );
        }
    }
    ia.zip(ib)
}

fn reset_accepts(world: &mut World, sid: u64) {
    for p in &mut world
        .trades
        .sessions
        .get_mut(&sid)
        .expect("open session")
        .parties
    {
        p.accepted = false;
        p.confirmed = false;
    }
}

fn accept(world: &mut World, sid: u64, id: u32) {
    let stage = world.trades.sessions[&sid].stage;
    let p = party(world, sid, id);
    match stage {
        TradeStage::Offer => p.accepted = true,
        TradeStage::Confirm => p.confirmed = true,
    }
    let s = &world.trades.sessions[&sid];
    let ids = [s.parties[0].id, s.parties[1].id];
    let both = s.parties.iter().all(|p| match stage {
        TradeStage::Offer => p.accepted,
        TradeStage::Confirm => p.confirmed,
    });
    if !both {
        broadcast(world, sid, false);
        return;
    }
    let Some((ia, ib)) = swapped(world, sid) else {
        if stage == TradeStage::Confirm {
            to_offer_stage(world, sid);
        } else {
            reset_accepts(world, sid);
            broadcast(world, sid, false);
        }
        return;
    };
    if stage == TradeStage::Offer {
        world
            .trades
            .sessions
            .get_mut(&sid)
            .expect("open session")
            .stage = TradeStage::Confirm;
        reset_accepts(world, sid);
        let confirm = world.rules.ids.groups.trade_confirm;
        for p in ids {
            close_side_panel(world, p);
            world
                .content
                .open_modal(p, confirm, Json::Null, OpenOptions::default());
        }
        broadcast(world, sid, false);
        return;
    }
    // `finalizeTrade`: both offers change hands here, in one step.
    let s = world.trades.sessions[&sid].clone();
    world
        .players
        .get_mut(&ids[0])
        .expect("party")
        .record
        .inventory = ia;
    world
        .players
        .get_mut(&ids[1])
        .expect("party")
        .record
        .inventory = ib;
    finish(world, &s, sid, |_| "Accepted trade.");
    for id in ids {
        game(world, id, "Accepted trade.");
        // Both sides persist in the same tick, so a crash never keeps one half.
        world.content.saves.insert(id);
    }
}

fn to_offer_stage(world: &mut World, sid: u64) {
    let s = world.trades.sessions.get_mut(&sid).expect("open session");
    s.stage = TradeStage::Offer;
    let ids = [s.parties[0].id, s.parties[1].id];
    reset_accepts(world, sid);
    for p in ids {
        open_offer(world, p);
    }
    broadcast(world, sid, false);
}

fn party_message(world: &World, p: &Party) -> TradeParty {
    TradeParty {
        player_id: Some(i64::from(p.id)),
        name: Some(name(world, p.id)),
        offers: p
            .offers
            .iter()
            .enumerate()
            .map(|(i, o)| ItemSlot {
                slot: i as i64,
                item_id: i64::from(o.item),
                quantity: o.qty,
            })
            .collect(),
        accepted: p.accepted,
        confirm_accepted: p.confirmed,
    }
}

/// `broadcastSession`: both screens' text and each side's view of the session.
fn broadcast(world: &mut World, sid: u64, opened: bool) {
    let s = world.trades.sessions[&sid].clone();
    for (me, other) in [
        (&s.parties[0], &s.parties[1]),
        (&s.parties[1], &s.parties[0]),
    ] {
        let (mine_done, other_done) = match s.stage {
            TradeStage::Offer => (me.accepted, other.accepted),
            TradeStage::Confirm => (me.confirmed, other.confirmed),
        };
        let info = if mine_done && !other_done {
            Some("Waiting for the other player...")
        } else if !mine_done && other_done {
            Some("Other player has accepted.")
        } else if s.stage == TradeStage::Confirm {
            Some("Please check the items carefully.")
        } else {
            None
        };
        let other_name = name(world, other.id);
        let (group, texts) = match s.stage {
            TradeStage::Offer => {
                let free = world.players[&other.id].record.inventory.free_slots();
                let plural = if free == 1 { "" } else { "s" };
                (
                    world.rules.ids.groups.trade_offer,
                    vec![
                        (
                            9,
                            format!("{other_name} has {free} free inventory slot{plural}."),
                        ),
                        (24, "Your offer".into()),
                        (27, format!("{other_name}'s offer")),
                        (30, info.unwrap_or_default().into()),
                        (31, format!("Trading with: {other_name}")),
                    ],
                )
            }
            TradeStage::Confirm => (
                world.rules.ids.groups.trade_confirm,
                vec![
                    (4, format!("Trading with: {other_name}")),
                    (23, "You are about to give:".into()),
                    (24, "In return you will receive:".into()),
                    (30, info.unwrap_or_default().into()),
                ],
            ),
        };
        for (child, text) in texts {
            let uid = (group << 16) | child;
            world.content.widget(
                me.id,
                json!({ "action": "set_text", "uid": uid, "text": text }),
            );
        }
        let (session_id, stage) = (s.id.clone(), s.stage);
        let (mine, other) = (party_message(world, me), party_message(world, other));
        let info = info.map(str::to_string);
        let t = if opened {
            Trade::Open {
                session_id,
                stage,
                mine,
                other,
                info,
            }
        } else {
            Trade::Update {
                session_id,
                stage,
                mine,
                other,
                info,
            }
        };
        send(world, me.id, t);
    }
}
