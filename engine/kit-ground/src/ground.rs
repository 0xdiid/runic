//! The ground item store and the per-player ground item stream.

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::String;
use alloc::vec::Vec;

use kit_items::ItemState;

pub type Tick = i64;

pub const MAX_QUANTITY: i64 = 2_147_483_647;
/// Ground item lifetimes and the per-chunk cap.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct GroundRules {
    /// Ticks a drop stays visible only to its owner.
    pub private_ticks: i64,
    pub tradeable_ticks: i64,
    pub untradeable_ticks: i64,
    pub monster_drop_ticks: i64,
    /// How long a consumable dropped in a PvP zone stays.
    pub pvp_consumable_ticks: i64,
    /// A drop onto a chunk this full removes its least valuable stacks first.
    pub max_stacks_per_chunk: usize,
}

pub const STREAM_RADIUS: i32 = 20;
pub const PICKUP_RADIUS: i32 = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Tile {
    pub x: i32,
    pub y: i32,
    pub level: i32,
}

/// The item fields ground rules read.
#[derive(Clone, Copy, Debug)]
pub struct ItemDef {
    pub stackable: bool,
    /// Ground tradeability: the powered-weapon override, else the item's own flag.
    pub tradeable: bool,
    /// The powered-weapon table marks this form untradeable.
    pub powered_untradeable: bool,
    /// Unit value for capacity eviction: GE guide price, else high alch, else value.
    pub value: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Stack {
    pub id: u32,
    pub item_id: i32,
    pub quantity: i64,
    pub tile: Tile,
    /// -1 is the top-level world.
    pub world_view: i32,
    pub created_tick: Tick,
    pub owner: Option<i64>,
    /// Stable account identity for native rewards; never exposed in pile payloads.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub reward_owner: Option<String>,
    pub private_until: Option<Tick>,
    pub expires: Option<Tick>,
    pub static_key: Option<String>,
    pub death_pile: bool,
    pub skip_log: bool,
    pub state: Option<ItemState>,
}

impl Stack {
    fn expired(&self, tick: Tick) -> bool {
        self.expires.is_some_and(|e| e <= tick)
    }

    /// Hidden from `observer` (`None` sees everything, like an omitted requester).
    fn hidden_from(&self, observer: Option<i64>, tick: Tick) -> bool {
        self.private_until.is_some_and(|p| p != 0 && p > tick)
            && self.owner.is_some_and(|o| o != observer.unwrap_or(o))
    }
}

#[derive(Clone, Debug, Default)]
pub struct SpawnOpts {
    pub owner: Option<i64>,
    pub reward_owner: Option<String>,
    pub private_ticks: Option<i64>,
    pub duration_ticks: Option<i64>,
    pub monster_drop: bool,
    /// Dropped in a PvP zone.
    pub pvp: bool,
    pub consumable: bool,
    pub static_key: Option<String>,
    pub death_pile: bool,
    pub skip_log: bool,
    pub state: Option<ItemState>,
}

#[derive(Clone, Debug)]
pub struct StaticSpawn {
    pub key: Option<String>,
    pub item_id: i32,
    pub quantity: i64,
    pub tile: Tile,
    pub respawn_ticks: i64,
    pub world_view: i32,
}

#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[derive(Clone)]
struct StaticRecord {
    key: String,
    item_id: i32,
    quantity: i64,
    tile: Tile,
    respawn_ticks: i64,
    world_view: i32,
    active: Option<u32>,
    respawn: Option<Tick>,
}

/// An account-owned pile saved with the player, timed in remaining ticks.
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Persisted {
    pub item_id: i32,
    pub quantity: i64,
    pub tile: Tile,
    pub remaining_ticks: i64,
    pub death_pile: bool,
    pub skip_log: bool,
    pub state: Option<ItemState>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Removed {
    pub removed: i64,
    pub remaining: Option<i64>,
    pub static_key: Option<String>,
}

type TileKey = (i32, i32, i32, i32);

fn tile_key(t: Tile, world_view: i32) -> TileKey {
    (world_view, t.level, t.x, t.y)
}

fn valid_stack(item_id: i32, quantity: i64) -> bool {
    item_id > 0 && quantity > 0 && quantity <= MAX_QUANTITY
}

fn safe(v: i64) -> bool {
    (-kit_core::MAX_SAFE_INTEGER..=kit_core::MAX_SAFE_INTEGER).contains(&v)
}

#[derive(Clone)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Ground {
    #[cfg_attr(feature = "serde", serde(skip))]
    pub rules: GroundRules,
    #[cfg_attr(feature = "serde", serde(skip))]
    items: BTreeMap<i32, ItemDef>,
    /// Ids ascend in creation order, which is the TypeScript `stacksById` order.
    stacks: BTreeMap<u32, Stack>,
    #[cfg_attr(feature = "serde", serde(with = "kit_core::pairs"))]
    tiles: BTreeMap<TileKey, Vec<u32>>,
    statics: Vec<StaticRecord>,
    next_id: u32,
    serial: u64,
}

/// Compact: the state root dumps every static spawn on every call.
impl core::fmt::Debug for StaticRecord {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        let t = &self.tile;
        write!(
            f,
            "{} {} {} {} {} {} {} {} {:?} {:?};",
            self.key,
            self.item_id,
            self.quantity,
            t.x,
            t.y,
            t.level,
            self.respawn_ticks,
            self.world_view,
            self.active,
            self.respawn
        )
    }
}

/// Everything but the item definitions (content data) and the stacks ([`Ground::stack_map`]).
impl core::fmt::Debug for Ground {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Ground")
            .field("tiles", &self.tiles)
            .field("statics", &self.statics)
            .field("next_id", &self.next_id)
            .field("serial", &self.serial)
            .finish()
    }
}

impl Ground {
    pub fn new(items: BTreeMap<i32, ItemDef>) -> Self {
        Self {
            rules: GroundRules::default(),
            items,
            stacks: BTreeMap::new(),
            tiles: BTreeMap::new(),
            statics: Vec::new(),
            next_id: 1,
            serial: 1,
        }
    }

    /// Takes a snapshot's stacks and statics; keeps this ground's rules and item definitions.
    pub fn restore(&mut self, snap: Ground) {
        let Ground {
            rules: _,
            items: _,
            stacks,
            tiles,
            statics,
            next_id,
            serial,
        } = snap;
        (self.stacks, self.tiles, self.statics) = (stacks, tiles, statics);
        (self.next_id, self.serial) = (next_id, serial);
    }

    pub fn serial(&self) -> u64 {
        self.serial
    }

    /// Every stack by id.
    pub fn stack_map(&self) -> &BTreeMap<u32, Stack> {
        &self.stacks
    }

    pub fn stacks(&self) -> impl Iterator<Item = &Stack> {
        self.stacks.values()
    }

    pub fn get(&self, id: u32) -> Option<&Stack> {
        self.stacks.get(&id)
    }

    fn bump(&mut self) {
        self.serial += 1;
    }

    fn tradeable(&self, item_id: i32) -> bool {
        self.items.get(&item_id).is_some_and(|d| d.tradeable)
    }

    pub fn register_static(&mut self, spawn: &StaticSpawn, tick: Tick) -> Option<u32> {
        if !valid_stack(spawn.item_id, spawn.quantity) {
            return None;
        }
        let key = match spawn.key.as_deref().map(str::trim) {
            Some(k) if !k.is_empty() => String::from(k),
            _ => format!(
                "{}:{}:{}:{}:{}:{}",
                spawn.world_view,
                spawn.tile.level,
                spawn.tile.x,
                spawn.tile.y,
                spawn.item_id,
                spawn.quantity
            ),
        };
        if self.statics.iter().any(|r| r.key == key) {
            return None;
        }
        self.statics.push(StaticRecord {
            key,
            item_id: spawn.item_id,
            quantity: spawn.quantity,
            tile: spawn.tile,
            respawn_ticks: spawn.respawn_ticks.max(1),
            world_view: spawn.world_view,
            active: None,
            respawn: None,
        });
        self.spawn_static(self.statics.len() - 1, tick)
    }

    pub fn restore_static_now(&mut self, key: &str, tick: Tick) -> Option<u32> {
        let i = self.statics.iter().position(|r| r.key == key)?;
        if self.statics[i].active.is_some() {
            return None;
        }
        self.statics[i].respawn = None;
        self.spawn_static(i, tick)
    }

    fn spawn_static(&mut self, i: usize, tick: Tick) -> Option<u32> {
        let r = &self.statics[i];
        let opts = SpawnOpts {
            private_ticks: Some(0),
            duration_ticks: Some(0),
            static_key: Some(r.key.clone()),
            ..SpawnOpts::default()
        };
        let id = self.spawn(r.item_id, r.quantity, r.tile, tick, &opts, r.world_view)?;
        let r = &mut self.statics[i];
        r.active = Some(id);
        r.respawn = None;
        Some(id)
    }

    fn release_static(&mut self, stack: &Stack, tick: Tick) {
        let Some(key) = &stack.static_key else { return };
        if let Some(r) = self.statics.iter_mut().find(|r| &r.key == key)
            && r.active == Some(stack.id)
        {
            r.active = None;
            r.respawn = Some(tick + r.respawn_ticks);
        }
    }

    /// Spawns or merges into a matching stack; returns the stack id.
    pub fn spawn(
        &mut self,
        item_id: i32,
        quantity: i64,
        tile: Tile,
        tick: Tick,
        opts: &SpawnOpts,
        world_view: i32,
    ) -> Option<u32> {
        if !valid_stack(item_id, quantity) {
            return None;
        }
        let death = opts.death_pile;
        if death
            && (world_view != -1
                || opts.static_key.is_some()
                || !opts
                    .owner
                    .is_some_and(|o| (0..=kit_core::MAX_SAFE_INTEGER).contains(&o))
                || !opts
                    .duration_ticks
                    .is_some_and(|d| d > 0 && d <= kit_core::MAX_SAFE_INTEGER)
                || !safe(tick + opts.duration_ticks.unwrap_or(0)))
        {
            return None;
        }
        if opts.state.is_some() && quantity != 1 {
            return None;
        }
        let def = *self.items.get(&item_id)?;
        let key = tile_key(tile, world_view);
        let stackable = opts.state.is_none() && def.stackable;
        let tradeable = def.tradeable;

        let duration = if let Some(d) = opts.duration_ticks {
            d.max(0)
        } else if opts.pvp && opts.consumable {
            self.rules.pvp_consumable_ticks
        } else if opts.monster_drop && tradeable {
            self.rules.monster_drop_ticks
        } else if tradeable {
            self.rules.tradeable_ticks
        } else {
            self.rules.untradeable_ticks
        };
        let forever = if duration > 0 {
            duration
        } else {
            kit_core::MAX_SAFE_INTEGER - tick
        };
        let private_ticks = if death || (def.powered_untradeable && opts.owner.is_some()) {
            forever
        } else if let Some(p) = opts.private_ticks {
            p.max(0)
        } else if !tradeable {
            forever
        } else if opts.pvp && !opts.consumable {
            0
        } else {
            self.rules.private_ticks
        };

        let private_until = (private_ticks > 0).then_some(tick + private_ticks);
        let expires = (duration > 0).then_some(tick + duration);
        let is_private = opts.owner.is_some() && private_until.is_some_and(|p| p > tick);
        let merge = if stackable && !death {
            self.tiles.get(&key).and_then(|ids| {
                ids.iter().copied().find(|id| {
                    let s = &self.stacks[id];
                    let private = s.owner.is_some() && s.private_until.is_some_and(|p| p > tick);
                    s.item_id == item_id
                        && s.state.is_none()
                        && !s.death_pile
                        && s.skip_log == opts.skip_log
                        // Stable beneficiaries cannot be combined even after
                        // privacy ends: eligibility may depend on who earned it.
                        && s.reward_owner == opts.reward_owner
                        && !s.expired(tick)
                        && s.static_key == opts.static_key
                        && private == is_private
                        && (!is_private
                            || (s.owner == opts.owner && s.reward_owner == opts.reward_owner))
                })
            })
        } else {
            None
        };
        if let Some(id) = merge
            && quantity > MAX_QUANTITY - self.stacks[&id].quantity
        {
            return None;
        }

        // Death piles are exempt from chunk capacity both ways.
        if merge.is_none() && tradeable && !death {
            self.evict_for(tile, world_view, tick);
        }

        let id = merge.unwrap_or_else(|| {
            let id = self.next_id;
            self.next_id += 1;
            self.stacks.insert(
                id,
                Stack {
                    id,
                    item_id,
                    quantity: 0,
                    tile,
                    world_view,
                    created_tick: tick,
                    owner: None,
                    reward_owner: opts.reward_owner.clone(),
                    private_until: None,
                    expires: None,
                    static_key: None,
                    death_pile: death,
                    skip_log: opts.skip_log,
                    state: opts.state,
                },
            );
            self.tiles.entry(key).or_default().push(id);
            id
        });
        let s = self.stacks.get_mut(&id).unwrap();
        s.quantity += quantity;
        s.static_key.clone_from(&opts.static_key);
        s.owner = if is_private || opts.reward_owner.is_some() {
            opts.owner
        } else {
            None
        };
        s.private_until =
            is_private.then(|| s.private_until.unwrap_or(0).max(private_until.unwrap_or(0)));
        if let Some(e) = expires {
            s.expires = Some(s.expires.unwrap_or(0).max(e));
        }
        self.bump();
        Some(id)
    }

    /// Bind private reward piles to a live connection, or hide them from every
    /// player while the account is offline. Public piles remain public.
    pub fn bind_reward_owner(&mut self, account: &str, player: Option<i64>) {
        let owner = Some(player.unwrap_or(-1));
        let mut changed = false;
        for stack in self.stacks.values_mut() {
            if stack.reward_owner.as_deref() == Some(account)
                && stack.owner.is_some()
                && stack.owner != owner
            {
                stack.owner = owner;
                changed = true;
            }
        }
        if changed {
            self.bump();
        }
    }

    /// Replaces the lowest total-value tradeable piles once a chunk holds the maximum.
    fn evict_for(&mut self, tile: Tile, world_view: i32, tick: Tick) {
        let (cx, cy) = (tile.x.div_euclid(8) * 8, tile.y.div_euclid(8) * 8);
        let mut candidates: Vec<(u128, u32, i64, Option<i64>)> = Vec::new();
        for x in cx..cx + 8 {
            for y in cy..cy + 8 {
                let Some(ids) = self.tiles.get(&(world_view, tile.level, x, y)) else {
                    continue;
                };
                for s in ids.iter().map(|id| &self.stacks[id]) {
                    if !s.death_pile && self.tradeable(s.item_id) && !s.expired(tick) {
                        let unit = self.items[&s.item_id].value;
                        let value = u128::from(unit) * s.quantity.max(0) as u128;
                        candidates.push((value, s.id, s.quantity, s.owner));
                    }
                }
            }
        }
        let cap = self.rules.max_stacks_per_chunk;
        if candidates.len() < cap {
            return;
        }
        candidates.sort_unstable_by_key(|c| (c.0, c.1));
        let n = candidates.len() - cap + 1;
        for &(_, id, quantity, owner) in &candidates[..n] {
            self.remove(id, quantity, tick, owner);
        }
    }

    /// Takes up to `quantity` (clamped to 1..=2^31-1) if `requester` may see it.
    pub fn remove(
        &mut self,
        id: u32,
        quantity: i64,
        tick: Tick,
        requester: Option<i64>,
    ) -> Option<Removed> {
        let s = self.stacks.get(&id)?;
        if s.expired(tick) || s.hidden_from(requester, tick) {
            return None;
        }
        let take = s.quantity.min(quantity.clamp(1, MAX_QUANTITY));
        let s = self.stacks.get_mut(&id).unwrap();
        s.quantity -= take;
        let (remaining, static_key) = (s.quantity, s.static_key.clone());
        if remaining <= 0 {
            let s = self.detach(id);
            self.release_static(&s, tick);
        }
        self.bump();
        Some(Removed {
            removed: take,
            remaining: (remaining > 0).then_some(remaining),
            static_key,
        })
    }

    fn detach(&mut self, id: u32) -> Stack {
        let s = self.stacks.remove(&id).unwrap();
        let key = tile_key(s.tile, s.world_view);
        let ids = self.tiles.get_mut(&key).unwrap();
        ids.retain(|&i| i != id);
        if ids.is_empty() {
            self.tiles.remove(&key);
        }
        s
    }

    /// Discards a retired instance with its static spawns.
    pub fn remove_world_view(&mut self, world_view: i32) -> usize {
        let before = self.stacks.len();
        self.stacks.retain(|_, s| s.world_view != world_view);
        self.tiles.retain(|k, _| k.0 != world_view);
        self.statics.retain(|r| r.world_view != world_view);
        let removed = before - self.stacks.len();
        if removed > 0 {
            self.bump();
        }
        removed
    }

    pub fn remove_owned_by(&mut self, owner: i64, world_view: Option<i32>) -> usize {
        let ids: Vec<u32> = self
            .stacks
            .values()
            .filter(|s| s.owner == Some(owner) && world_view.is_none_or(|w| s.world_view == w))
            .map(|s| s.id)
            .collect();
        for &id in &ids {
            self.detach(id);
        }
        if !ids.is_empty() {
            self.bump();
        }
        ids.len()
    }

    /// Owned overworld piles saved with the account: death piles and untradeables.
    fn persistent(&self, s: &Stack, owner: i64) -> bool {
        s.owner == Some(owner)
            && s.world_view == -1
            && s.static_key.is_none()
            && (s.death_pile || !self.tradeable(s.item_id))
    }

    pub fn snapshot_owned(&self, owner: i64, tick: Tick) -> Vec<Persisted> {
        self.stacks
            .values()
            .filter(|s| self.persistent(s, owner) && s.expires.is_some_and(|e| e > tick))
            .map(|s| Persisted {
                item_id: s.item_id,
                quantity: s.quantity,
                tile: s.tile,
                remaining_ticks: s.expires.unwrap() - tick,
                death_pile: s.death_pile,
                skip_log: s.skip_log,
                state: s.state,
            })
            .collect()
    }

    pub fn detach_owned(&mut self, owner: i64) {
        let piles: Vec<(u32, i64)> = self
            .stacks
            .values()
            .filter(|s| self.persistent(s, owner) && s.expires.is_some())
            .map(|s| (s.id, s.quantity))
            .collect();
        for (id, quantity) in piles {
            self.remove(id, quantity, 0, Some(owner));
        }
    }

    /// Restores saved piles exactly (no merging, no capacity), skipping invalid entries.
    pub fn restore_owned(&mut self, owner: i64, entries: &[Persisted], tick: Tick) {
        self.detach_owned(owner);
        for e in entries {
            let t = e.tile;
            if !valid_stack(e.item_id, e.quantity)
                || !self.items.contains_key(&e.item_id)
                || (!e.death_pile && self.tradeable(e.item_id))
                || !safe(e.remaining_ticks)
                || e.remaining_ticks <= 0
                || !safe(tick + e.remaining_ticks)
                || !(0..=32767).contains(&t.x)
                || !(0..=32767).contains(&t.y)
                || !(0..=3).contains(&t.level)
            {
                continue;
            }
            let id = self.next_id;
            self.next_id += 1;
            let end = tick + e.remaining_ticks;
            self.stacks.insert(
                id,
                Stack {
                    id,
                    item_id: e.item_id,
                    quantity: e.quantity,
                    tile: t,
                    world_view: -1,
                    created_tick: tick,
                    owner: Some(owner),
                    reward_owner: None,
                    private_until: Some(end),
                    expires: Some(end),
                    static_key: None,
                    death_pile: e.death_pile,
                    skip_log: e.skip_log,
                    state: e.state,
                },
            );
            self.tiles.entry(tile_key(t, -1)).or_default().push(id);
            self.bump();
        }
    }

    /// Remove only the explicitly account-persistent death piles for this actor.
    /// Other private drops can carry stable reward receipts and keep world timers.
    pub fn detach_death_piles(&mut self, owner: i64) {
        let piles: Vec<(u32, i64)> = self
            .stacks
            .values()
            .filter(|s| self.persistent(s, owner) && s.death_pile && s.expires.is_some())
            .map(|s| (s.id, s.quantity))
            .collect();
        for (id, quantity) in piles {
            self.remove(id, quantity, 0, Some(owner));
        }
    }

    /// Restore account-saved piles and bind their private visibility to the account.
    /// Runtime actor IDs may be recycled between logout and login.
    pub fn restore_owned_for_account(
        &mut self,
        owner: i64,
        account: &str,
        entries: &[Persisted],
        tick: Tick,
    ) {
        self.restore_owned(owner, entries, tick);
        for stack in self.stacks.values_mut() {
            if stack.owner == Some(owner)
                && stack.world_view == -1
                && stack.static_key.is_none()
                && (stack.death_pile
                    || !self.items.get(&stack.item_id).is_some_and(|i| i.tradeable))
            {
                stack.reward_owner = Some(account.into());
            }
        }
    }

    /// Expires stacks, then respawns static spawns in registration order.
    pub fn tick(&mut self, tick: Tick) {
        let expired: Vec<u32> = self
            .stacks
            .values()
            .filter(|s| s.expires.is_some_and(|e| e != 0 && e <= tick))
            .map(|s| s.id)
            .collect();
        let mut touched = !expired.is_empty();
        for id in expired {
            let s = self.detach(id);
            self.release_static(&s, tick);
        }
        for i in 0..self.statics.len() {
            let r = &self.statics[i];
            if r.active.is_none() && r.respawn.is_some_and(|t| t <= tick) {
                if self.spawn_static(i, tick).is_some() {
                    touched = true;
                } else {
                    self.statics[i].respawn = Some(tick + 1);
                }
            }
        }
        if touched {
            self.bump();
        }
    }

    /// Visible stacks in a square, x-major then y, in tile order.
    pub fn query(
        &self,
        center: Tile,
        radius: i32,
        tick: Tick,
        observer: Option<i64>,
        world_view: i32,
    ) -> Vec<&Stack> {
        let r = radius.max(0);
        let mut out = Vec::new();
        // One range per column: the keys sort by x then y, so only occupied tiles are visited.
        for x in center.x - r..=center.x + r {
            let column = (world_view, center.level, x, center.y - r)
                ..=(world_view, center.level, x, center.y + r);
            for ids in self.tiles.range(column).map(|(_, ids)| ids) {
                out.extend(
                    ids.iter()
                        .map(|id| &self.stacks[id])
                        .filter(|s| !s.expired(tick) && !s.hidden_from(observer, tick)),
                );
            }
        }
        out
    }

    /// The ground half of a pickup, up to the inventory check: the target stack
    /// and the requested amount. Insert into the inventory, then `remove` what was added and
    /// `Views::force_snapshot` the player.
    pub fn pickup_target(
        &self,
        viewer: &Viewer,
        tile: Tile,
        item_id: i32,
        stack_id: u32,
        requested: Option<i64>,
        tick: Tick,
    ) -> Result<(&Stack, i64), PickupError> {
        if viewer.tile.level != tile.level {
            return Err(PickupError::CantReach);
        }
        let d = (viewer.tile.x - tile.x)
            .abs()
            .max((viewer.tile.y - tile.y).abs());
        if d > PICKUP_RADIUS {
            return Err(PickupError::TooFar);
        }
        if requested.is_some_and(|q| q <= 0) {
            return Err(PickupError::Invalid);
        }
        let quantity = requested.unwrap_or(MAX_QUANTITY).min(MAX_QUANTITY);
        self.query(tile, 0, tick, Some(viewer.id), viewer.world_view)
            .into_iter()
            .find(|s| s.id == stack_id && s.item_id == item_id)
            .map(|s| (s, quantity))
            .ok_or(PickupError::Gone)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PickupError {
    /// "You can't reach that."
    CantReach,
    /// "You are too far away to pick that up."
    TooFar,
    /// A non-positive requested amount: ignored silently.
    Invalid,
    /// "Too late - it's gone!"
    Gone,
    /// "You already have one of those."
    AlreadyHave,
    /// "Your inventory is too full to pick that up."
    InventoryFull,
}

/// How much to take given the gamemode limit and the destination capacity (inventory free
/// slots for a stateful stack, else insert capacity, plus any gamemode storage).
pub fn pickup_amount(
    quantity: i64,
    limit: i64,
    stack_quantity: i64,
    capacity: i64,
) -> Result<i64, PickupError> {
    if limit <= 0 {
        return Err(PickupError::AlreadyHave);
    }
    if capacity <= 0 {
        return Err(PickupError::InventoryFull);
    }
    let take = quantity.min(limit).min(stack_quantity.max(0)).min(capacity);
    if take <= 0 {
        return Err(PickupError::InventoryFull);
    }
    Ok(take)
}

#[derive(Clone, Copy, Debug)]
pub struct Viewer {
    pub id: i64,
    pub tile: Tile,
    pub world_view: i32,
}

impl Viewer {
    /// World view, level and 64x64 map square.
    fn stream_key(&self) -> u64 {
        let chunk = (((self.tile.x >> 6) << 16) | ((self.tile.y >> 6) & 0xffff)) as u32;
        let plane = u64::from(self.world_view as u32 & 0xffff) * 4 + (self.tile.level & 3) as u64;
        (plane << 32) | u64::from(chunk)
    }
}

/// One stack as a player sees it.
#[derive(Clone, Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Payload {
    pub id: u32,
    pub item_id: i32,
    pub quantity: i64,
    pub tile: Tile,
    pub created_tick: Tick,
    pub private_until: Option<Tick>,
    pub expires: Option<Tick>,
    pub owner: Option<i64>,
    pub is_private: bool,
    /// 0 none, 1 the viewer, 2 someone else.
    pub ownership: u8,
}

impl Payload {
    fn new(s: &Stack, tick: Tick, viewer: i64) -> Self {
        Self {
            id: s.id,
            item_id: s.item_id,
            quantity: s.quantity.max(1),
            tile: s.tile,
            created_tick: s.created_tick,
            private_until: s.private_until.filter(|&p| p > 0),
            expires: s.expires.filter(|&e| e > 0),
            owner: s.owner,
            is_private: s.private_until.is_some_and(|p| p != 0 && p > tick)
                && s.owner == Some(viewer),
            ownership: match s.owner {
                None => 0,
                Some(o) if o == viewer => 1,
                Some(_) => 2,
            },
        }
    }

    /// Payload equality, with defaults for absent fields.
    fn same(&self, o: &Self) -> bool {
        self.id == o.id
            && self.item_id == o.item_id
            && self.quantity == o.quantity
            && self.tile == o.tile
            && self.created_tick == o.created_tick
            && self.private_until.unwrap_or(0) == o.private_until.unwrap_or(0)
            && self.expires.unwrap_or(0) == o.expires.unwrap_or(0)
            && self.owner.unwrap_or(-1) == o.owner.unwrap_or(-1)
            && self.is_private == o.is_private
            && self.ownership == o.ownership
    }
}

#[derive(Clone, Debug)]
pub enum Frame {
    Snapshot {
        serial: u64,
        stacks: Vec<Payload>,
    },
    Delta {
        serial: u64,
        upserts: Vec<Payload>,
        removes: Vec<u32>,
    },
}

#[derive(Debug, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
struct View {
    serial: Option<u64>,
    stream: Option<u64>,
    last: Option<Vec<Payload>>,
}

/// What each player was last sent.
#[derive(Debug, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Views {
    players: BTreeMap<i64, View>,
}

impl Views {
    /// On logout.
    pub fn clear(&mut self, player: i64) {
        self.players.remove(&player);
    }

    /// After a pickup: the next frame is a snapshot.
    pub fn force_snapshot(&mut self, player: i64) {
        if let Some(v) = self.players.get_mut(&player) {
            v.serial = None;
        }
    }

    /// A snapshot on first view, map-square change or forced
    /// resync, otherwise a delta when anything visible changed.
    pub fn frame(&mut self, ground: &Ground, viewer: &Viewer, tick: Tick) -> Option<Frame> {
        let serial = ground.serial();
        let key = viewer.stream_key();
        let v = self.players.entry(viewer.id).or_default();
        if v.serial == Some(serial) && v.stream == Some(key) {
            return None;
        }
        let current: Vec<Payload> = ground
            .query(
                viewer.tile,
                STREAM_RADIUS,
                tick,
                Some(viewer.id),
                viewer.world_view,
            )
            .into_iter()
            .map(|s| Payload::new(s, tick, viewer.id))
            .collect();
        let frame = match &v.last {
            Some(prev) if v.serial.is_some() && v.stream == Some(key) => {
                // ponytail: linear lookups over at most a 41x41 view; index by id if it grows.
                let upserts: Vec<Payload> = current
                    .iter()
                    .filter(|c| !prev.iter().any(|p| p.id == c.id && p.same(c)))
                    .cloned()
                    .collect();
                let removes: Vec<u32> = prev
                    .iter()
                    .filter(|p| !current.iter().any(|c| c.id == p.id))
                    .map(|p| p.id)
                    .collect();
                (!upserts.is_empty() || !removes.is_empty()).then_some(Frame::Delta {
                    serial,
                    upserts,
                    removes,
                })
            }
            _ => Some(Frame::Snapshot {
                serial,
                stacks: current.clone(),
            }),
        };
        v.serial = Some(serial);
        v.stream = Some(key);
        v.last = Some(current);
        frame
    }
}
