//! NPCs in `runPreMovementPhase` order: deaths due this tick (`processScheduledNpcDeath`),
//! then `NpcManager.tick`: despawns with their drops, respawns, and the turn of every NPC
//! near a player (aggression, retreat, roaming, movement).

use std::collections::{BTreeMap, BTreeSet};

use kit_combat::{AggroCandidate, AggroNpc, CombatWorld, Stats, select_aggression_target};
use kit_core::EntityRef;
use kit_core::{Mulberry32, TickContext};
use kit_ground::{Drop, DropCtx, PlayerFacts, Recipient, SpawnOpts};
use kit_protocol::npcs::NpcUpdate;
use kit_world::NpcTurn;
use serde_json::Value as Json;

use crate::combat::RouteState;
use crate::content::{Content, NpcDamageContribution, NpcDeathFacts};
use crate::phases::Frame;
use crate::rules::SimRules;
use crate::world::{Npc, PLAYER_INDEX_OFFSET};
use crate::world::{Player, World, npc_region_key};

/// `NPC_SIM_RADIUS_TILES`: NPCs this close to a player take their turn.
const NPC_SIM_RADIUS: i32 = 15 + 2 + 12;

/// NPC deaths from the fatal hit to the respawn, and the damage that decides the looter.
#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct NpcDeaths {
    /// Fatal hits waiting for their death tick: (npc, killer, tick), in schedule order.
    scheduled: Vec<(u32, u32, u64)>,
    /// Attack type captured from a scheduled fatal combat hit, never inferred
    /// from the killer's equipment when the death is processed later.
    #[serde(default)]
    final_hits: BTreeMap<u32, (u32, kit_core::AttackType)>,
    /// Dying NPCs, in death order.
    dying: Vec<(u32, Dying)>,
    /// Despawned NPCs and their respawn tick, in despawn order.
    respawning: Vec<(u32, kit_world::Npc, u64)>,
    /// `DamageTracker`: total damage per player, in first-hit order.
    damage: BTreeMap<u32, Vec<(u32, i64)>>,
    #[serde(default)]
    contributions: BTreeMap<u32, Vec<DamageContribution>>,
    #[serde(default)]
    last_hit: BTreeMap<u32, (usize, Option<kit_core::AttackType>)>,
    #[serde(
        default,
        skip_serializing_if = "crate::death_receipts::Ledger::is_empty"
    )]
    pub(crate) watches: crate::death_receipts::Ledger,
}
// Keep pre-feature state roots identical until a pack opts in to a watch.
impl std::fmt::Debug for NpcDeaths {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut d = f.debug_struct("NpcDeaths");
        d.field("scheduled", &self.scheduled)
            .field("final_hits", &self.final_hits)
            .field("dying", &self.dying)
            .field("respawning", &self.respawning)
            .field("damage", &self.damage)
            .field("contributions", &self.contributions)
            .field("last_hit", &self.last_hit);
        if !self.watches.is_empty() {
            d.field("watches", &self.watches);
        }
        d.finish()
    }
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
struct DamageContribution {
    player: u32,
    lifetime: u64,
    account: String,
    damage: i64,
    attack_damage: [i64; 3],
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
struct Dying {
    despawn: u64,
    respawn: u64,
    drops: Vec<Drop>,
    /// Capture beneficiaries before delayed despawn; connection IDs can be reused.
    #[serde(default)]
    owner_accounts: BTreeMap<i64, String>,
    tile: kit_ground::Tile,
}

impl NpcDeaths {
    /// Rolled, not yet materialized rewards with a captured stable beneficiary.
    /// Never infer attribution from a reusable connection ID.
    pub fn pending_drops_for<'a>(&'a self, account: &'a str) -> impl Iterator<Item = &'a Drop> {
        self.dying.iter().flat_map(move |(_, dying)| {
            dying.drops.iter().filter(move |drop| {
                drop.owner
                    .and_then(|owner| dying.owner_accounts.get(&owner))
                    .is_some_and(|owner| owner == account)
            })
        })
    }

    /// `scheduleDeathProcessing`: the death runs on `tick` unless one is already scheduled.
    pub fn schedule(&mut self, npc: u32, killer: u32, tick: u64) {
        self.schedule_with_hit(npc, killer, tick, None);
    }

    pub fn schedule_combat(
        &mut self,
        npc: u32,
        killer: u32,
        tick: u64,
        kind: kit_core::AttackType,
    ) {
        self.schedule_with_hit(npc, killer, tick, Some(kind));
    }

    fn schedule_with_hit(
        &mut self,
        npc: u32,
        killer: u32,
        tick: u64,
        kind: Option<kit_core::AttackType>,
    ) {
        if !self.scheduled.iter().any(|s| s.0 == npc) {
            self.scheduled.push((npc, killer, tick));
            if let Some(kind) = kind {
                self.final_hits.insert(npc, (killer, kind));
            } else {
                self.final_hits.remove(&npc);
            }
        }
    }

    /// Unattributed damage. Immediate player effects should use
    /// `World::record_npc_damage`; this numeric ID cannot establish ownership.
    pub fn record_damage(&mut self, npc: u32, player: u32, damage: i64) {
        if damage <= 0 {
            return;
        }
        self.last_hit.remove(&npc);
        let list = self.damage.entry(npc).or_default();
        match list.iter_mut().find(|e| e.0 == player) {
            Some(e) => e.1 = e.1.saturating_add(damage),
            None => list.push((player, damage)),
        }
    }

    pub(crate) fn record_combat_damage(
        &mut self,
        npc: u32,
        player: u32,
        lifetime: u64,
        account: String,
        damage: i64,
        kind: kit_core::AttackType,
    ) {
        self.record_bound_damage(npc, player, lifetime, account, damage, Some(kind));
    }

    pub(crate) fn record_bound_damage(
        &mut self,
        npc: u32,
        player: u32,
        lifetime: u64,
        account: String,
        damage: i64,
        kind: Option<kit_core::AttackType>,
    ) {
        if damage <= 0 {
            return;
        }
        self.record_damage(npc, player, damage);
        let list = self.contributions.entry(npc).or_default();
        let index = list
            .iter()
            .position(|entry| {
                entry.player == player && entry.lifetime == lifetime && entry.account == account
            })
            .unwrap_or_else(|| {
                list.push(DamageContribution {
                    player,
                    lifetime,
                    account,
                    damage: 0,
                    attack_damage: [0; 3],
                });
                list.len() - 1
            });
        let entry = &mut list[index];
        entry.damage = entry.damage.saturating_add(damage);
        if let Some(kind) = kind {
            let index_kind = match kind {
                kit_core::AttackType::Melee => 0,
                kit_core::AttackType::Ranged => 1,
                kit_core::AttackType::Magic => 2,
            };
            entry.attack_damage[index_kind] =
                entry.attack_damage[index_kind].saturating_add(damage);
        }
        self.last_hit.insert(npc, (index, kind));
    }

    /// Numeric damage source, first on ties, for event fields and untyped death
    /// scheduling; never use it to authenticate recipient ownership.
    pub(crate) fn primary_looter(&self, npc: u32) -> Option<u32> {
        let list = self.damage.get(&npc)?;
        let best = list.iter().map(|e| e.1).max()?;
        list.iter().find(|e| e.1 == best).map(|e| e.0)
    }
}

/// Capture public contribution facts before native death clears the ledgers.
fn death_facts(
    world: &World,
    npc: u32,
    killer: u32,
    kind: Option<kit_core::AttackType>,
) -> NpcDeathFacts {
    let d = &world.npc_deaths;
    let entries = d.contributions.get(&npc).map(Vec::as_slice).unwrap_or(&[]);
    let current = |account: &str| {
        world
            .players
            .values()
            .find(|p| p.account == account)
            .map(|p| p.id)
    };
    let final_hit = d.last_hit.get(&npc).and_then(|(index, recorded)| {
        let entry = entries.get(*index)?;
        (entry.player == killer && (recorded.is_none() || kind.is_some()))
            .then_some((entry, *recorded))
    });
    let final_hit_player = final_hit.and_then(|(entry, _)| current(&entry.account));
    let final_hit_attack_type = final_hit.and_then(|(_, kind)| kind);
    let mut contributions = Vec::new();
    // Numeric damage cannot be rebound to a replacement connection.
    for &(player, total) in d.damage.get(&npc).map(Vec::as_slice).unwrap_or(&[]) {
        let known = entries
            .iter()
            .filter(|entry| entry.player == player)
            .fold(0i64, |sum, e| sum.saturating_add(e.damage));
        let damage = total.saturating_sub(known).max(0);
        if damage > 0 {
            contributions.push(NpcDamageContribution {
                damage,
                ..Default::default()
            });
        }
    }
    let offset = contributions.len();
    let mut accounts: Vec<&str> = Vec::new();
    for entry in entries {
        let index = if let Some(index) = accounts
            .iter()
            .position(|account| *account == entry.account)
        {
            offset + index
        } else {
            accounts.push(&entry.account);
            contributions.push(NpcDamageContribution {
                account: Some(entry.account.clone()),
                player: current(&entry.account),
                ..Default::default()
            });
            contributions.len() - 1
        };
        let contribution = &mut contributions[index];
        contribution.damage = contribution.damage.saturating_add(entry.damage);
        for (sum, damage) in contribution
            .attack_damage
            .iter_mut()
            .zip(entry.attack_damage)
        {
            *sum = sum.saturating_add(damage);
        }
    }
    let primary = contributions
        .iter()
        .map(|entry| entry.damage)
        .max()
        .and_then(|best| contributions.iter().find(|entry| entry.damage == best));
    let primary_damage_player = primary.and_then(|entry| entry.player);
    let primary_damage_account = primary.and_then(|entry| entry.account.clone());
    NpcDeathFacts {
        contributions,
        primary_damage_player,
        primary_damage_account,
        final_hit_player,
        final_hit_attack_type,
    }
}

/// `runPreMovementPhase`'s NPC half.
pub(crate) fn pre_movement(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    content: &mut dyn Content,
) {
    let active = active_npcs(world);
    if world.rules.features.combat {
        update_aggression_states(world, ctx.tick);
    }
    process_scheduled_deaths(world, ctx, frame, content);
    process_despawns(world, ctx.tick);
    process_respawns(world, ctx);
    restore_stats(world, ctx.tick);
    content.on_before_npc_movement(world, ctx);
    npc_turns(world, ctx, frame, &active, content);
}

/// Passive recovery uses type-authored intervals on the world clock. Stat recovery
/// inherits the world default; health recovery is opt-in. Neither revives dead actors.
fn restore_stats(world: &mut World, tick: u64) {
    let due = |every: i64| every > 0 && tick.is_multiple_of(every as u64);
    for (id, f) in world.combat.npcs.iter_mut() {
        if f.hp <= 0 || world.npc_world.npcs.get(id).is_none_or(|n| n.dead) {
            continue;
        }
        let (Stats::Npc(def), Some(n)) = (&mut f.stats, world.npcs.get(id)) else {
            continue;
        };
        let Some(t) = world.rules.npc_types.get(&n.spawn.type_id) else {
            continue;
        };
        if due(t.hitpoint_regen_ticks.unwrap_or(0)) && f.hp < f.hp_max {
            f.hp += 1;
        }
        if !due(t
            .stat_restore_ticks
            .unwrap_or(world.rules.timers.npc_stat_restore))
        {
            continue;
        }
        let base = t.combat_def();
        for (level, base) in [
            (&mut def.attack_level, base.attack_level),
            (&mut def.strength_level, base.strength_level),
            (&mut def.defence_level, base.defence_level),
            (&mut def.magic_level, base.magic_level),
            (&mut def.ranged_level, base.ranged_level),
        ] {
            if *level < base {
                *level += 1;
            }
        }
    }
}

/// `collectNearbyIds` around every connected player, from the region buckets.
fn active_npcs(world: &World) -> Vec<u32> {
    let mut active = BTreeSet::new();
    let search = NPC_SIM_RADIUS + (world.rules.max_npc_size - 1).max(0);
    for p in world.players.values().filter(|p| p.connected()) {
        let a = &p.actor;
        let rx = ((a.tile_x - search).div_euclid(32))..=((a.tile_x + search).div_euclid(32));
        for x in rx {
            for y in ((a.tile_y - search).div_euclid(32))..=((a.tile_y + search).div_euclid(32)) {
                let key = npc_region_key(x * 32, y * 32, a.level);
                if let Some(bucket) = world.npc_regions.get(&key) {
                    active.extend(bucket.iter().copied());
                }
            }
        }
    }
    active.into_iter().collect()
}

/// `PlayerAggressionTracker.updateAggressionState` for every connected player.
fn update_aggression_states(world: &mut World, tick: u64) {
    let tick = tick as i64;
    let aggression = world.rules.constants.combat.aggression;
    for p in world.players.values_mut().filter(|p| p.connected()) {
        let (x, y) = (p.actor.tile_x, p.actor.tile_y);
        let state = p
            .aggression
            .unwrap_or_else(|| kit_combat::AggressionState::new(tick, x, y));
        p.aggression = Some(kit_combat::update_aggression_state(
            state,
            tick,
            x,
            y,
            &aggression,
        ));
    }
}

/// `broadcastNpcSequence`: one sequence per NPC per tick; blocks yield, otherwise the higher
/// forced priority wins.
pub(crate) fn npc_sequence(
    world: &World,
    frame: &mut Frame,
    npc: u32,
    seq: i64,
    yield_to_existing: bool,
) {
    if seq < 0 {
        return;
    }
    let t = &world.rules.npc_types[&world.npcs[&npc].spawn.type_id];
    let id = i64::from(npc);
    match frame.npc_updates.iter_mut().find(|u| u.id == id) {
        Some(u) if u.seq.is_some_and(|s| s >= 0) => {
            if !yield_to_existing && t.seq_priority(seq) >= t.seq_priority(u.seq.unwrap()) {
                u.seq = Some(seq);
                u.seq_delay = Some(0);
            }
        }
        Some(u) => {
            u.seq = Some(seq);
            u.seq_delay = Some(0);
        }
        None => frame.npc_updates.push(NpcUpdate {
            id,
            seq: Some(seq),
            seq_delay: Some(0),
            ..NpcUpdate::default()
        }),
    }
}

// ---------------------------------------------------------------- deaths

fn process_scheduled_deaths(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    content: &mut dyn Content,
) {
    let (due, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut world.npc_deaths.scheduled)
        .into_iter()
        .partition(|s| ctx.tick >= s.2);
    world.npc_deaths.scheduled = rest;
    for (npc, killer, _) in due {
        let final_hit_type = world
            .npc_deaths
            .final_hits
            .remove(&npc)
            .filter(|(player, _)| *player == killer)
            .map(|(_, kind)| kind);
        let dying = world.npc_world.npcs.get(&npc).is_none_or(|n| n.dead);
        if dying || world.npc_hp(npc) > 0 {
            continue;
        }
        let credited = world.npc_deaths.primary_looter(npc).unwrap_or(killer);
        let facts = death_facts(world, npc, killer, final_hit_type);
        let mut watches = std::mem::take(&mut world.npc_deaths.watches);
        watches.publish(world, npc, &facts, ctx.tick);
        world.npc_deaths.watches = watches;
        start_npc_death(world, ctx, frame, npc, facts.primary_damage_player, content);
        content.on_npc_death(world, ctx, npc, killer, credited, final_hit_type, &facts);
    }
}

/// `NpcHitHandler.handleNpcDeath`: roll the drops, play the death animation, release every
/// player fighting it, and queue the despawn and respawn.
fn start_npc_death(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    npc: u32,
    recipient: Option<u32>,
    content: &mut dyn Content,
) {
    let tick = ctx.tick;
    let meta = world.npcs.get_mut(&npc).expect("live npc");
    meta.interaction = -1;
    let spawn = meta.spawn.clone();
    let t = &world.rules.npc_types[&spawn.type_id];
    let (death_seq, death_delay) = (t.animations.death, t.death_delay);
    let n = &world.npc_world.npcs[&npc];
    let tile = kit_ground::Tile {
        x: n.actor.tile_x,
        y: n.actor.tile_y,
        level: n.actor.level,
    };
    let rolled = roll_drops(world, &mut ctx.rng, recipient, spawn.type_id, tile);
    let drops: Vec<_> = rolled
        .into_iter()
        .filter_map(|mut drop| {
            drop.item_id =
                content.npc_drop_item(world, ctx, spawn.type_id, drop.item_id, recipient)?;
            (drop.item_id > 0).then_some(drop)
        })
        .collect();
    let mapped = drops.clone();
    let drops = match content.npc_drop_choices(world, ctx, spawn.type_id, &drops, recipient) {
        None => drops,
        Some(choices) if crate::content::valid_drop_choices(&choices, &drops) => choices
            .into_iter()
            .map(|choice| {
                let mut drop = drops[choice.source];
                drop.quantity = choice.quantity;
                drop.item_id = choice.item_ids[if choice.item_ids.len() == 1 {
                    0
                } else {
                    ctx.rng.int(choice.item_ids.len() as u64) as usize
                }];
                drop
            })
            .collect(),
        Some(_) => {
            world.content.logs.push((
                "error".into(),
                "Invalid NPC drop batch plan; refusing rewards".into(),
            ));
            Vec::new()
        }
    };
    let feedback = content.npc_drop_feedback(world, ctx, spawn.type_id, &mapped, &drops, recipient);
    let owner_accounts = drops
        .iter()
        .filter_map(|drop| {
            let owner = drop.owner?;
            let player = world.players.get(&u32::try_from(owner).ok()?)?;
            Some((owner, player.account.clone()))
        })
        .collect();
    if let Some(seq) = death_seq.filter(|&s| s >= 0) {
        npc_sequence(world, frame, npc, seq, false);
    }
    release_players(world, npc);
    let despawn = tick + death_delay.max(1) as u64;
    let respawn = (tick + spawn.respawn_delay.max(1) as u64).max(despawn + 1);
    // markDeadUntil + cleanupCombatState.
    let n = world.npc_world.npcs.get_mut(&npc).unwrap();
    n.dead = true;
    n.in_combat = false;
    n.actor.clear_path();
    {
        if let Some(f) = world.combat.npcs.get_mut(&npc) {
            f.hp = 0;
            f.target = None;
        }
        world.combat_routes.remove(&EntityRef::Npc(npc));
    }
    world.npc_deaths.damage.remove(&npc);
    world.npc_deaths.contributions.remove(&npc);
    world.npc_deaths.last_hit.remove(&npc);
    world.npc_deaths.dying.push((
        npc,
        Dying {
            despawn,
            respawn,
            drops,
            owner_accounts,
            tile,
        },
    ));
    if let (Some(recipient), Some(text)) = (recipient, feedback) {
        world
            .content
            .out(recipient)
            .chat
            .push(kit_protocol::wire::ServerMessage::Chat {
                message_type: "game".into(),
                text,
                from: None,
                prefix: None,
                player_id: None,
                chat_type: None,
                player_type: None,
            });
    }
}

/// `clearInteractionsWithNpc` for connected players.
fn release_players(world: &mut World, npc: u32) {
    for p in world.players.values_mut().filter(|p| p.connected()) {
        if p.interaction == i64::from(npc) {
            p.clear_interaction_target();
        }
        if p.npc_combat == Some(npc) {
            p.npc_combat = None;
            if let Some(f) = world.combat.players.get_mut(&p.id)
                && f.target == Some(EntityRef::Npc(npc))
            {
                f.target = None;
            }
        }
    }
}

/// `rollNpcDrops`: one roll for the highest damage dealer, or an unowned one.
fn roll_drops(
    world: &World,
    rng: &mut Mulberry32,
    recipient: Option<u32>,
    type_id: i64,
    tile: kit_ground::Tile,
) -> Vec<Drop> {
    let (Some(table), Some(rules)) = (
        world.rules.drop_tables.get(&type_id),
        world.rules.drop_rules.as_ref(),
    ) else {
        return Vec::new();
    };
    let looter = recipient.and_then(|id| world.players.get(&id));
    let facts = looter.map(|p| Facts { player: p, world });
    let recipients: Vec<Recipient> = facts
        .iter()
        .map(|f| Recipient {
            owner: Some(i64::from(f.player.id)),
            player: Some(f as &dyn PlayerFacts),
            multiplier: 1.0,
        })
        .collect();
    let ctx = DropCtx {
        npc: type_id as u32,
        tile: (tile.x, tile.y),
        pvp: (world.rules.areas).pvp_level(tile.x.into(), tile.y.into(), tile.level.into()) > 0,
    };
    kit_ground::roll(table, rules, ctx, &recipients, rng)
}

/// A kill count in content state: `state[key][npc]`, 0 when absent or not a count.
fn state_kill_count(state: &BTreeMap<String, Json>, key: &str, npc: u32) -> i64 {
    state.get(key).map_or(0, |m| {
        m[npc.to_string()].as_i64().filter(|&n| n >= 0).unwrap_or(0)
    })
}

/// What drop conditions read from the looter.
struct Facts<'a> {
    player: &'a Player,
    world: &'a World,
}

impl PlayerFacts for Facts<'_> {
    fn kill_count(&self, npc: u32) -> i64 {
        let key = self.world.rules.drop_rules.as_ref();
        let key = key.and_then(|r| r.kill_count_state.as_deref());
        let state = self.world.content.players.get(&self.player.id);
        key.zip(state)
            .map_or(0, |(k, c)| state_kill_count(&c.state, k, npc))
    }

    fn varbit(&self, id: u32) -> Option<i64> {
        Some(self.player.record.vars.varbit(&self.world.rules.items, id))
    }

    fn varp(&self, id: u32) -> i64 {
        self.player.record.vars.varp(id)
    }

    fn owns_any(&self, items: &[i32]) -> bool {
        let r = &self.player.record;
        r.inventory
            .slots
            .iter()
            .any(|s| s.qty > 0 && items.contains(&s.item))
            || r.bank
                .slots
                .iter()
                .any(|s| s.qty > 0 && items.contains(&s.item))
    }

    fn equipped_any(&self, items: &[i32]) -> bool {
        let e = &self.player.record.equipment;
        e.items.iter().any(|&i| i > 0 && items.contains(&i))
    }

    fn equipped(&self, slot: u32) -> Option<(i32, i64)> {
        let e = &self.player.record.equipment;
        let item = *e.items.get(slot as usize)?;
        (item > 0).then(|| (item, e.qty[slot as usize].max(1)))
    }

    fn tile(&self) -> (i32, i32) {
        (self.player.actor.tile_x, self.player.actor.tile_y)
    }
}

/// `processNpcDeaths`: at the despawn tick the drops land and the NPC leaves the world.
fn process_despawns(world: &mut World, tick: u64) {
    let (due, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut world.npc_deaths.dying)
        .into_iter()
        .partition(|d| tick >= d.1.despawn);
    world.npc_deaths.dying = rest;
    for (npc, d) in due {
        // Dead actors retain their content metadata through delayed despawn and
        // checkpoints. Never materialize a private actor's loot in public scope.
        let view = i32::try_from(world.content.npcs.get(&npc).map_or(-1, |n| n.world_view)).ok();
        for drop in &d.drops {
            let Some(view) = view else {
                continue;
            };
            let opts = SpawnOpts {
                owner: drop.owner.map(|owner| {
                    d.owner_accounts.get(&owner).map_or(owner, |account| {
                        world
                            .players
                            .values()
                            .find(|p| &p.account == account && p.connected())
                            .map_or(-1, |p| i64::from(p.id))
                    })
                }),
                reward_owner: drop
                    .owner
                    .and_then(|owner| d.owner_accounts.get(&owner).cloned()),
                monster_drop: true,
                ..SpawnOpts::default()
            };
            world.ground.spawn(
                drop.item_id,
                drop.quantity,
                d.tile,
                tick as i64,
                &opts,
                view,
            );
        }
        let Some(n) = world.npc_world.despawn(npc) else {
            continue;
        };
        for bucket in world.npc_regions.values_mut() {
            bucket.remove(&npc);
        }
        world.npc_regions.retain(|_, b| !b.is_empty());
        world.combat.npcs.remove(&npc);
        world.npc_deaths.respawning.push((npc, n, d.respawn));
    }
}

/// `processNpcRespawns`: back at the spawn tile at full health.
fn process_respawns(world: &mut World, ctx: &mut TickContext) {
    let (due, rest): (Vec<_>, Vec<_>) = std::mem::take(&mut world.npc_deaths.respawning)
        .into_iter()
        .partition(|r| ctx.tick >= r.2);
    world.npc_deaths.respawning = rest;
    for (npc, n, _) in due {
        // Old checkpoints may retain credit while waiting for a scripted respawn.
        forget(world, npc);
        world
            .content
            .retire_combat_lifetime(kit_core::EntityRef::Npc(npc));
        world
            .npc_world
            .respawn(npc, n, ctx.tick as u32, &mut ctx.rng);
        let meta = world.npcs.get_mut(&npc).expect("respawned npc");
        meta.interaction = -1;
        meta.next_aggression_check = 0;
        let s = meta.spawn.clone();
        // `resetToSpawn`: interactions captured before the death no longer apply.
        world.content.npcs.entry(npc).or_default().generation += 1;
        world
            .npc_regions
            .entry(npc_region_key(s.x, s.y, s.level))
            .or_default()
            .insert(npc);
        if let Some(f) = crate::world::npc_fighter(&world.rules, &s) {
            world.combat.npcs.insert(npc, f);
        }
    }
}

// ---------------------------------------------------------------- turns

/// Aggression and retreat for one NPC turn.
struct Turn<'a> {
    tick: u64,
    rules: &'a SimRules,
    npcs: &'a mut BTreeMap<u32, Npc>,
    combat: &'a mut CombatWorld,
    routes: &'a mut BTreeMap<EntityRef, RouteState>,
    candidates: Vec<AggroCandidate>,
    candidate_views: BTreeMap<u32, i64>,
    scopes: &'a BTreeMap<u32, kit_world::CollisionScope>,
    denied_aggression: &'a BTreeSet<(u32, u32)>,
    denied_active: &'a BTreeSet<u32>,
}

impl NpcTurn for Turn<'_> {
    fn before_move(
        &mut self,
        id: u32,
        npc: &mut kit_world::Npc,
        recovering: bool,
        rng: &mut Mulberry32,
    ) {
        if recovering {
            if npc.in_combat {
                self.disengage(id, npc);
                self.npcs.get_mut(&id).unwrap().next_aggression_check =
                    self.tick + self.search_delay(id);
            }
            return;
        }
        if self.denied_active.contains(&id) {
            self.disengage(id, npc);
            self.npcs.get_mut(&id).unwrap().next_aggression_check =
                self.tick + self.search_delay(id);
            return;
        }
        if npc.in_combat || !self.npcs[&id].spawn.aggressive {
            return;
        }
        if let Some(player) = self.aggression_target(id, npc, rng) {
            self.engage(id, npc, player);
        }
    }
}

impl Turn<'_> {
    fn search_delay(&self, id: u32) -> u64 {
        self.npcs[&id].spawn.aggression_search_delay.max(1) as u64
    }

    /// `checkNpcAggression`: on its search timer, the first tile in scan order with a
    /// valid player.
    fn aggression_target(
        &mut self,
        id: u32,
        npc: &kit_world::Npc,
        rng: &mut Mulberry32,
    ) -> Option<u32> {
        let meta = &self.npcs[&id];
        let t = &self.rules.npc_types[&meta.spawn.type_id];
        if t.combat_level <= 0 || self.tick < meta.next_aggression_check {
            return None;
        }
        let next = self.tick + self.search_delay(id);
        let meta = self.npcs.get_mut(&id).unwrap();
        meta.next_aggression_check = next;
        let a = &npc.actor;
        let areas = &self.rules.areas;
        let (x, y, level) = (a.tile_x.into(), a.tile_y.into(), a.level.into());
        let aggro = AggroNpc {
            x: a.tile_x,
            y: a.tile_y,
            level: a.level,
            spawn: (npc.spawn_x, npc.spawn_y),
            combat_level: t.combat_level,
            radius: t.aggression_radius,
            tolerance_ticks: t.aggression_tolerance_ticks,
            pvp: areas.pvp_level(x, y, level) > 0,
            multi: areas.is_multi(x, y, level),
        };
        let scope = self.scopes.get(&id).copied().unwrap_or_default();
        for candidate in &mut self.candidates {
            candidate.visible = self.candidate_views.get(&candidate.id)
                == Some(&scope.world_view.unwrap_or(-1))
                && scope.owner.is_none_or(|owner| owner == candidate.id)
                && !self.denied_aggression.contains(&(id, candidate.id));
        }
        let rules = &self.rules.constants.combat;
        select_aggression_target(&aggro, &self.candidates, self.tick as i64, rng, rules)
    }

    /// `engageCombat`: take the player as target and face it; a new target drops the path.
    fn engage(&mut self, id: u32, npc: &mut kit_world::Npc, player: u32) {
        let Some(f) = self.combat.npcs.get_mut(&id) else {
            return;
        };
        let target = Some(EntityRef::Player(player));
        if f.target != target {
            npc.actor.clear_path();
        }
        f.target = target;
        npc.in_combat = true;
        self.npcs.get_mut(&id).unwrap().interaction = PLAYER_INDEX_OFFSET + i64::from(player);
    }

    /// `disengageCombat`.
    fn disengage(&mut self, id: u32, npc: &mut kit_world::Npc) {
        if let Some(f) = self.combat.npcs.get_mut(&id) {
            f.target = None;
        }
        npc.in_combat = false;
        npc.actor.clear_path();
        self.npcs.get_mut(&id).unwrap().interaction = -1;
        self.routes.remove(&EntityRef::Npc(id));
    }
}

/// What `getNearbyPlayers` reports for each connected player.
fn aggression_candidates(world: &World) -> Vec<AggroCandidate> {
    world
        .players
        .values()
        .filter(|p| p.connected())
        .map(|p| AggroCandidate {
            id: p.id,
            x: p.actor.tile_x,
            y: p.actor.tile_y,
            level: p.actor.level,
            combat_level: world.combat_level(p) as i32,
            in_combat: p.combat_timer > 0
                || world
                    .combat
                    .players
                    .get(&p.id)
                    .is_some_and(|f| f.target.is_some()),
            entry_tick: p.aggression.map_or(0, |s| s.entry_tick),
            visible: true,
        })
        .collect()
}

fn target_permissions(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    ids: &[u32],
    scopes: &BTreeMap<u32, kit_world::CollisionScope>,
) -> (BTreeSet<(u32, u32)>, BTreeSet<u32>) {
    use crate::content::NpcTargetReason;
    let mut candidates = Vec::new();
    let mut active = Vec::new();
    if world.rules.features.combat {
        for &id in ids {
            let (Some(meta), Some(n)) = (world.npcs.get(&id), world.npc_world.npcs.get(&id)) else {
                continue;
            };
            if let Some(EntityRef::Player(player)) =
                world.combat.npcs.get(&id).and_then(|f| f.target)
            {
                active.push((id, player));
            }
            if n.dead
                || n.in_combat
                || !meta.spawn.aggressive
                || ctx.tick < meta.next_aggression_check
            {
                continue;
            }
            let Some(t) = world.rules.npc_types.get(&meta.spawn.type_id) else {
                continue;
            };
            if t.combat_level <= 0 {
                continue;
            }
            let scope = scopes.get(&id).copied().unwrap_or_default();
            for p in world.players.values().filter(|p| p.connected()) {
                if p.actor.level == n.actor.level
                    && world.content.world_view(p.id) == scope.world_view.unwrap_or(-1)
                    && scope.owner.is_none_or(|owner| owner == p.id)
                    && (i64::from(p.actor.tile_x) - i64::from(n.actor.tile_x)).abs()
                        <= i64::from(t.aggression_radius)
                    && (i64::from(p.actor.tile_y) - i64::from(n.actor.tile_y)).abs()
                        <= i64::from(t.aggression_radius)
                {
                    candidates.push((id, p.id));
                }
            }
        }
    }
    let denied_aggression = candidates
        .into_iter()
        .filter(|&(npc, p)| {
            !content.npc_target_allowed(world, ctx, npc, p, NpcTargetReason::Aggression)
        })
        .collect();
    let denied_active = active
        .into_iter()
        .filter_map(|(npc, p)| {
            (!content.npc_target_allowed(world, ctx, npc, p, NpcTargetReason::Attack))
                .then_some(npc)
        })
        .collect();
    (denied_aggression, denied_active)
}

/// `NpcManager.tick` over the active NPCs in id order.
fn npc_turns(
    world: &mut World,
    ctx: &mut TickContext,
    frame: &mut Frame,
    ids: &[u32],
    content: &mut dyn Content,
) {
    for (id, n) in world.npc_world.npcs.iter_mut() {
        n.in_combat = world
            .combat
            .npcs
            .get(id)
            .is_some_and(|f| matches!(f.target, Some(EntityRef::Player(_))));
    }
    let scopes = world
        .npc_world
        .npcs
        .keys()
        .map(|&id| (id, crate::entities::npc_collision_scope(world, id)))
        .collect();
    let (denied_aggression, denied_active) = target_permissions(world, ctx, content, ids, &scopes);
    let speeds = world.rules.movement;
    let candidates = aggression_candidates(world);
    let candidate_views = candidates
        .iter()
        .map(|p| (p.id, world.content.world_view(p.id)))
        .collect();
    let mut turn = Turn {
        tick: ctx.tick,
        rules: &world.rules,
        npcs: &mut world.npcs,
        combat: &mut world.combat,
        routes: &mut world.combat_routes,
        candidates,
        candidate_views,
        scopes: &scopes,
        denied_aggression: &denied_aggression,
        denied_active: &denied_active,
    };
    let frames = world.npc_world.tick_ids_scoped(
        &mut world.collision,
        &scopes,
        &mut ctx.rng,
        ctx.tick as u32,
        ids,
        &mut turn,
        speeds,
    );
    for f in frames {
        let n = &world.npc_world.npcs[&f.id];
        if f.moved {
            // updateRegionIndex: from the tile it last stepped from, or wherever a teleport
            // or reset left it.
            let (lx, ly) = (n.actor.last_tile_x, n.actor.last_tile_y);
            let level = n.actor.level;
            let mut prev = npc_region_key(lx, ly, level);
            if !world
                .npc_regions
                .get(&prev)
                .is_some_and(|b| b.contains(&f.id))
                && let Some((&k, _)) = world.npc_regions.iter().find(|(_, b)| b.contains(&f.id))
            {
                prev = k;
            }
            let next = npc_region_key(n.actor.tile_x, n.actor.tile_y, level);
            if prev != next {
                if let Some(b) = world.npc_regions.get_mut(&prev) {
                    b.remove(&f.id);
                    if b.is_empty() {
                        world.npc_regions.remove(&prev);
                    }
                }
                world.npc_regions.entry(next).or_default().insert(f.id);
            }
        }
        let moves: Vec<(i64, i64)> = f
            .steps
            .iter()
            .filter_map(|s| {
                s.direction
                    .map(|d| (i64::from(d & 7), i64::from(s.traversal & 3)))
            })
            .collect();
        let id = i64::from(f.id);
        // Merged with updates queued earlier this tick (a death animation).
        let u = match frame.npc_updates.iter().position(|u| u.id == id) {
            Some(i) => &mut frame.npc_updates[i],
            None => {
                frame.npc_updates.push(NpcUpdate {
                    id,
                    ..NpcUpdate::default()
                });
                frame.npc_updates.last_mut().unwrap()
            }
        };
        u.directions = moves.iter().map(|m| m.0).collect();
        u.traversals = moves.iter().map(|m| m.1).collect();
        u.snap = f.teleported;
    }
}

// ---------------------------------------------------------------- content

/// Drops an NPC from every death list (content removal).
pub(crate) fn forget(world: &mut World, npc: u32) {
    let d = &mut world.npc_deaths;
    d.watches.forget(npc);
    d.scheduled.retain(|s| s.0 != npc);
    d.dying.retain(|s| s.0 != npc);
    d.respawning.retain(|s| s.0 != npc);
    d.damage.remove(&npc);
    d.final_hits.remove(&npc);
    d.contributions.remove(&npc);
    d.last_hit.remove(&npc);
}

/// Out of the world now, back at its spawn after `delay` ticks (`despawnForRespawn`).
pub(crate) fn despawn_for_respawn(world: &mut World, npc: u32, delay: u64, tick: u64) -> bool {
    let Some(n) = world.npc_world.despawn(npc) else {
        return false;
    };
    for bucket in world.npc_regions.values_mut() {
        bucket.remove(&npc);
    }
    world.npc_regions.retain(|_, b| !b.is_empty());
    world.combat.npcs.remove(&npc);
    release_players(world, npc);
    // A scripted respawn starts a new actor life, just like ordinary death.
    forget(world, npc);
    world
        .npc_deaths
        .respawning
        .push((npc, n, tick + delay.max(1)));
    true
}

/// Waiting for its respawn (dead and despawned).
pub(crate) fn is_respawning(world: &World, npc: u32) -> bool {
    world.npc_deaths.respawning.iter().any(|r| r.0 == npc)
}

/// Dying, or dead and waiting for its respawn (`npc.isDying`).
pub(crate) fn is_dying(world: &World, npc: u32) -> bool {
    world.npc_deaths.dying.iter().any(|d| d.0 == npc) || is_respawning(world, npc)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    /// ENG-28: prior kill conditions read the pack's kill count state.
    #[test]
    fn kill_counts_come_from_content_state() {
        let state = [("npcKillCounts".to_string(), json!({ "8061": 49, "1": -3 }))].into();
        assert_eq!(super::state_kill_count(&state, "npcKillCounts", 8061), 49);
        assert_eq!(super::state_kill_count(&state, "npcKillCounts", 1), 0);
        assert_eq!(super::state_kill_count(&state, "npcKillCounts", 2), 0);
        assert_eq!(super::state_kill_count(&state, "other", 8061), 0);
    }
}
