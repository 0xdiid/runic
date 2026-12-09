//! The world state: players, NPCs, collision and the tick counter. Phases live in `phases.rs`.

use std::collections::{BTreeMap, BTreeSet};

use kit_combat::{AggressionState, CombatWorld, Fighter, Stats};
use kit_core::EntityRef;
use kit_core::{JournalEntry, TickContext};
use kit_ground::{Ground, Views};
use kit_items::PlayerRecord;
use kit_protocol::npcs::NpcSyncSession;
use kit_protocol::players::{Appearance, PlayerSyncSession};
use kit_protocol::wire::{Actors, AnimSet, Frame, Receipt, ServerMessage};
use kit_world::{Actor, CollisionWorld, NpcWorld, PathService};

use crate::content::Content;
use crate::rules::{CombatRules, NpcSpawn, SimRules, Tile};
use crate::store::{Store, StoreError};

/// NPC ids index the client's 16-bit NPC list; all ones ends the add list.
pub(crate) const MAX_NPC_ID: u32 = u16::MAX as u32 - 1;
/// `NpcManager` spatial buckets.
pub(crate) const NPC_REGION_SIZE: i32 = 32;

/// One outbound message and the TypeScript send context it corresponds to.
#[derive(Clone, Debug, PartialEq)]
pub struct Message {
    pub context: &'static str,
    pub msg: ServerMessage,
}

/// Each player's outbound messages for one tick, in send order; `frame` turns them into the
/// tick's frame.
#[derive(Default, Debug)]
pub struct Outbox {
    pub tick: u64,
    pub time: u64,
    pub players: BTreeMap<u32, Vec<Message>>,
    pub actors: BTreeMap<u32, Actors>,
    pub receipts: BTreeMap<u32, Vec<Receipt>>,
    /// Players whose logout was accepted this tick; the host closes their sockets after the
    /// frame, which queues the disconnect that removes them.
    pub logouts: Vec<u32>,
    /// The inventory capacity frames carry (`constants.containers.inventorySize`).
    pub inventory_size: u32,
}

impl Outbox {
    pub(crate) fn send(&mut self, player: u32, context: &'static str, msg: &ServerMessage) {
        self.players.entry(player).or_default().push(Message {
            context,
            msg: msg.clone(),
        });
    }

    pub fn frame(&self, player: u32) -> Frame {
        let msgs = self.players.get(&player).map_or(&[][..], Vec::as_slice);
        crate::frame::build(
            self.tick,
            self.time,
            self.actors.get(&player).cloned(),
            msgs.iter().map(|m| &m.msg),
            self.receipts.get(&player).cloned().unwrap_or_default(),
            self.inventory_size,
        )
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Player {
    pub id: u32,
    /// The display name: shown, typed by other players, renameable.
    pub name: String,
    /// The account's save key: `#<id>` for an account with a stable id
    /// ([`account_store_key`]), else the name key ([`account_key`]).
    pub account: String,
    pub actor: Actor,
    pub record: PlayerRecord,
    /// Completed connected simulation time, persisted independently of world tick origins.
    #[serde(default)]
    pub online_time_ms: u64,
    pub appearance: Appearance,
    pub anim: AnimSet,
    /// Movement order within a tick; reshuffled every 100..150 ticks.
    pub pid: f64,
    /// A walk click waiting for the movement phases (`pendingWalkCommands`).
    pub pending_walk: Option<(i32, i32, bool)>,
    /// The clicked tile a long walk is still heading for, and whether it runs.
    pub walk_destination: Option<(i32, i32, bool)>,
    pub walk_repath_after: u64,
    /// Queued one-shot sequences; -1 stops the current animation.
    pub pending_seqs: Vec<Seq>,
    /// The NPC this player is fighting (`npcCombat` interaction state).
    pub npc_combat: Option<u32>,
    pub interaction: i64,
    pub interaction_dirty: bool,
    /// Run energy changed since the client was last told.
    pub energy_dirty: bool,
    /// A teleport or login placed the player this tick.
    pub snap: bool,
    /// The appearance changed; observers get it with the next tick's frame
    /// (`hasAppearanceUpdate` in the broadcast queues a snapshot for the next tick).
    pub appearance_changed: bool,
    /// This tick's frame carries an appearance snapshot.
    pub appearance_snapshot: bool,
    pub player_sync: PlayerSyncSession,
    pub npc_sync: NpcSyncSession,
    /// How this account fights (content-resolved weapon, styles, animations).
    pub combat_rules: CombatRules,
    /// Where a death respawns this account.
    pub respawn: Tile,
    /// `ACTIVE_COMBAT_TIMER`: ticks of logout protection left since the last hit taken.
    pub combat_timer: i64,
    /// The tick a worn weapon's in-combat charge drain next runs; 0 out of combat.
    pub charge_drain_at: i64,
    /// Explicit-slot equipment drains: slot -> (bound item, next debit tick).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub equipment_charge_drains: BTreeMap<usize, (i32, i64)>,
    /// `LockState.FULL` while dying.
    pub locked: bool,
    /// The two-anchor aggression tolerance region, from the first tick in the world.
    pub aggression: Option<AggressionState>,
    pub next_hp_regen: i64,
    /// Last game-owned identity of the native health clock's reset condition.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hitpoint_regen_token: Option<String>,
    /// Independent, game-named health clocks. Missing sources are retired.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub hitpoint_regen_sources: BTreeMap<String, HitpointRecoveryClock>,
    /// Special attack energy, 0..=100.
    pub special_energy: i64,
    pub next_special_regen: i64,
    /// Disconnected in combat at this tick: still in the world, without a socket.
    pub orphaned_at: Option<u64>,
    /// The last envelope seq this session ran (`Envelope::seq`), 0 before the first.
    pub last_seq: u32,
    /// The account's permission rank, from the world entry.
    pub rank: crate::social::Rank,
    /// A guest account, from the world entry. Not serialized while false, so older snapshots match.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub guest: bool,
    /// Ticks of this session's recent chat lines, for the rate limit.
    pub chat_ticks: Vec<u64>,
    /// A face direction for this tick's sync (`Player::face`).
    pub face_dir: Option<i64>,
    /// Skull, PJ timer and retaliation state.
    pub pvp: crate::pvp::PvpState,
}

/// One named native recovery source; world state, not an account buff.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct HitpointRecoveryClock {
    pub next_tick: i64,
    pub reset_token: Option<String>,
}

/// A queued one-shot sequence (`Actor.pendingSeqs`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Seq {
    pub id: i64,
    pub delay: i64,
    /// Blocks yield to anything else queued the same tick.
    pub interruptible: bool,
}

impl Player {
    /// Adds xp; a level-up refreshes the appearance, which carries the combat and total level.
    pub(crate) fn add_xp(&mut self, rules: &kit_items::SkillRules, skill: usize, tenths: i64) {
        let before = self.record.skills.skills[skill].base;
        self.record.skills.add_xp(rules, skill, tenths);
        if self.record.skills.skills[skill].base != before {
            self.appearance_changed = true;
        }
    }

    /// Turns the player and sends the face direction in this tick's sync.
    pub(crate) fn face(&mut self, rot: i32) {
        self.actor.face_rot(rot);
        self.face_dir = Some(i64::from(self.actor.rot));
    }

    /// `queueOneShotSeq`: a non-interruptible sequence drops queued interruptible ones.
    pub(crate) fn queue_seq(&mut self, id: i64, delay: i64, interruptible: bool) {
        if !interruptible {
            self.pending_seqs.retain(|s| !s.interruptible);
        }
        self.pending_seqs.push(Seq {
            id,
            delay: delay.max(0),
            interruptible,
        });
    }

    pub(crate) fn stop_animation(&mut self) {
        self.pending_seqs.clear();
        self.queue_seq(-1, 0, false);
    }

    /// `clearInteractionTarget`: stop facing without stopping the animation.
    pub(crate) fn clear_interaction_target(&mut self) {
        if self.interaction != -1 {
            self.interaction = -1;
            self.interaction_dirty = true;
        }
    }

    pub(crate) fn set_interaction(&mut self, index: i64) {
        if self.interaction != index {
            self.interaction = index;
            self.interaction_dirty = true;
        }
    }

    pub(crate) fn clear_interaction(&mut self) {
        if self.interaction != -1 {
            self.interaction = -1;
            self.interaction_dirty = true;
            self.stop_animation();
        }
    }

    /// `canLogout`: not dying and not hit recently.
    pub(crate) fn can_logout(&self) -> bool {
        !self.locked && self.combat_timer <= 0
    }

    pub(crate) fn connected(&self) -> bool {
        self.orphaned_at.is_none()
    }

    pub(crate) fn wants_to_run(&self) -> bool {
        self.actor.run_toggle
    }

    pub(crate) fn resolve_run(&self, run: bool) -> bool {
        run && self.actor.run_energy > 0
    }
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Npc {
    pub spawn: NpcSpawn,
    /// Face-entity index: -1, an NPC id, or 32768 + a player id.
    pub interaction: i64,
    /// `nextAggressionCheckTick`.
    pub next_aggression_check: u64,
}

/// A fighter for an NPC whose type has a combat profile, at its spawn.
pub(crate) fn npc_fighter(rules: &SimRules, s: &NpcSpawn) -> Option<Fighter> {
    let t = rules.npc_types.get(&s.type_id)?;
    let mut f = Fighter::new(Stats::Npc(t.combat_def()), s.x, s.y, s.level, s.hp as i32);
    f.hp_max = s.hp_max as i32;
    f.size = s.size.max(1);
    Some(f)
}

/// The face-entity index of a player (`PLAYER_INDEX_OFFSET`).
pub(crate) const PLAYER_INDEX_OFFSET: i64 = 0x8000;

pub struct World {
    pub id: String,
    pub genesis_ms: u64,
    pub secret: [u8; 32],
    /// The last tick run.
    pub tick: u64,
    pub rules: SimRules,
    /// The game's rules on top of the mechanics.
    pub ruleset: crate::SharedRuleset,
    pub collision: CollisionWorld,
    pub(crate) paths: PathService,
    pub players: BTreeMap<u32, Player>,
    pub(crate) next_player_id: u32,
    pub(crate) free_player_ids: Vec<u32>,
    pub(crate) next_pid_shuffle: u64,
    /// Authored baseline, separate from mutable live state.
    pub(crate) authored_npcs: BTreeMap<u32, NpcSpawn>,
    pub npcs: BTreeMap<u32, Npc>,
    pub npc_world: NpcWorld,
    /// `NpcManager.regionIndex`: 32-tile buckets of NPC ids, by the tile they last stepped to.
    pub(crate) npc_regions: BTreeMap<i32, BTreeSet<u32>>,
    /// Fighters for every player and every NPC with a combat profile.
    pub combat: CombatWorld,
    /// `CombatInteractionProcessor.routes`: the target tile each pursuit last routed to.
    pub(crate) combat_routes: BTreeMap<EntityRef, crate::combat::RouteState>,
    pub ground: Ground,
    pub(crate) ground_views: Views,
    /// NPC deaths from the fatal hit to the respawn, and who damaged whom.
    pub npc_deaths: crate::npcs::NpcDeaths,
    /// Players in the death sequence, in the order they died.
    pub(crate) player_deaths: Vec<(u32, crate::death::PlayerDeath)>,
    /// What the kit host API keeps per world (queues, interfaces, subscriptions, sends).
    pub content: crate::host::ContentState,
    /// Trade requests and sessions, and players following players.
    pub trades: crate::trade::Trades,
    /// When set, the tick records the area roots at its start and after each phase.
    pub trace: Option<crate::root::Trace>,
    pub(crate) memo: std::cell::RefCell<crate::root::Memo>,
    /// This tick's public chat lines, for player sync.
    pub(crate) public_chat: Vec<kit_protocol::players::PublicChat>,
    pub(crate) friends: crate::social::FriendsChats,
    /// Milliseconds per tick, from the `world_state` row.
    pub tick_ms: u64,
    /// The chat Huffman table from the cache (binary `huffman`), else the ruleset's.
    pub chat_huffman: Option<std::sync::Arc<kit_protocol::huffman::Huffman>>,
}

pub(crate) fn npc_region_key(x: i32, y: i32, level: i32) -> i32 {
    let (rx, ry) = (x.div_euclid(NPC_REGION_SIZE), y.div_euclid(NPC_REGION_SIZE));
    ((rx & 0x7ff) << 13) | ((ry & 0x7ff) << 2) | (level & 3)
}

impl World {
    /// Content's copies of the rules' ids and action interruption, after they change.
    pub(crate) fn sync_rules(&mut self) {
        self.content.ids = std::sync::Arc::new(self.rules.ids.clone());
        self.content.actions.interruption = self.rules.actions.interruption.clone();
    }

    /// The client gets skill `skill` of player `id` with this tick's sends.
    pub fn skill_changed(&mut self, id: u32, skill: usize) {
        self.content.out(id).skills.insert(skill);
    }

    /// A player's combat level under the ruleset.
    pub fn combat_level(&self, p: &Player) -> i64 {
        (self.ruleset).combat_level(&p.record.skills, &self.rules.ids.skills)
    }
}

impl World {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        id: String,
        genesis_ms: u64,
        secret: [u8; 32],
        tick: u64,
        rules: SimRules,
        collision: CollisionWorld,
        npcs: Vec<NpcSpawn>,
        ruleset: crate::SharedRuleset,
    ) -> Self {
        let mut world = Self {
            ruleset,
            id,
            genesis_ms,
            secret,
            tick,
            rules,
            collision,
            paths: PathService::default(),
            players: BTreeMap::new(),
            next_player_id: 1,
            free_player_ids: Vec::new(),
            next_pid_shuffle: 0,
            authored_npcs: npcs.iter().map(|s| (s.id, s.clone())).collect(),
            npcs: BTreeMap::new(),
            npc_world: NpcWorld::default(),
            npc_regions: BTreeMap::new(),
            combat: CombatWorld::default(),
            combat_routes: BTreeMap::new(),
            ground: Ground::new(BTreeMap::new()),
            ground_views: Views::default(),
            npc_deaths: Default::default(),
            player_deaths: Vec::new(),
            content: Default::default(),
            trades: Default::default(),
            trace: None,
            memo: Default::default(),
            public_chat: Vec::new(),
            friends: Default::default(),
            tick_ms: kit_core::DEFAULT_TICK_MS,
            chat_huffman: None,
        };
        world.sync_rules();
        world.ground = crate::ground::genesis(&world.rules, tick as i64);
        {
            world.combat.rules.hitsplats = world.rules.combat.hitsplats.ids();
            world.combat.rules.constants = world.rules.constants.combat;
        }
        for s in npcs {
            world.insert_authored_npc(s);
        }
        world
    }

    /// Reads the ruleset's files (`rulesetFiles`) from the content's `files` and runs the
    /// ruleset's [`crate::WorldRules::load`].
    pub fn load_ruleset(&mut self, files: &BTreeMap<String, String>) -> Result<(), String> {
        for name in self.rules.ruleset_file_names.clone() {
            let file = (files.get(&name))
                .ok_or_else(|| format!("rulesetFiles: the content has no {name}"))?;
            let v = serde_json::from_str(file).map_err(|e| format!("{name}: {e}"))?;
            self.rules.ruleset_files.insert(name, v);
        }
        let ruleset = self.ruleset.clone();
        ruleset.load(&mut self.rules)
    }

    pub(crate) fn insert_authored_npc(&mut self, s: NpcSpawn) {
        let mut npc = kit_world::Npc::new(
            s.x,
            s.y,
            s.level,
            s.size,
            s.wander_radius,
            s.turn_speed,
            s.rot,
        );
        npc.stationary = s.stationary;
        self.npc_world.spawn(s.id, npc);
        self.npc_regions
            .entry(npc_region_key(s.x, s.y, s.level))
            .or_default()
            .insert(s.id);
        if let Some(f) = npc_fighter(&self.rules, &s) {
            self.combat.npcs.insert(s.id, f);
        }
        self.npcs.insert(
            s.id,
            Npc {
                spawn: s,
                interaction: -1,
                next_aggression_check: 0,
            },
        );
    }

    /// Run journaled tick `entry.tick`: inputs first, then every phase, inside the tick's
    /// seeded runtime. Returns each player's outbound messages.
    pub fn tick(
        &mut self,
        entry: &JournalEntry,
        store: &mut dyn Store,
        content: &mut dyn Content,
    ) -> Result<Outbox, StoreError> {
        let mut ctx = TickContext::timed(
            self.genesis_ms,
            self.tick_ms,
            entry.tick,
            &self.secret,
            &entry.inputs_root,
        );
        self.tick = entry.tick;
        crate::phases::run(self, &mut ctx, &entry.records, store, content)
    }

    pub(crate) fn allocate_player_id(&mut self) -> Option<u32> {
        if let Some(id) = self.free_player_ids.pop() {
            return Some(id);
        }
        let last = self.rules.player_sync.unwrap_or_default().player_slots() as u32;
        if self.next_player_id <= last {
            self.next_player_id += 1;
            return Some(self.next_player_id - 1);
        }
        (1..=last).find(|id| !self.players.contains_key(id))
    }

    /// Current combat identity of an actor. Games can validate captured hit
    /// provenance without reading or mutating the framework's lifetime store.
    pub fn combat_lifetime(&self, actor: kit_core::EntityRef) -> u64 {
        self.content
            .combat_lifetimes
            .get(&actor)
            .copied()
            .unwrap_or(0)
    }

    /// Record already-applied, untyped NPC damage from a current player.
    /// Bind the source account now, before logout or connection-ID reuse.
    /// Delayed combat hits use their captured source lifetime instead.
    pub fn record_npc_damage(&mut self, npc: u32, player: u32, damage: i64) {
        if let Some(source) = self.players.get(&player) {
            let lifetime = *self
                .content
                .combat_lifetimes
                .get(&kit_core::EntityRef::Player(player))
                .unwrap_or(&0);
            self.npc_deaths.record_bound_damage(
                npc,
                player,
                lifetime,
                source.account.clone(),
                damage,
                None,
            );
        } else {
            self.npc_deaths.record_damage(npc, player, damage);
        }
    }

    /// Current hitpoints: the fighter's, or the spawn's for an NPC that cannot fight (every NPC
    /// without the combat engine).
    pub fn npc_hp(&self, id: u32) -> i64 {
        if let Some(f) = self.combat.npcs.get(&id) {
            return i64::from(f.hp);
        }
        self.npcs.get(&id).map_or(0, |n| n.spawn.hp)
    }

    /// `canLogout`: the engine's death lock and combat timer, and the content lock state.
    pub fn can_logout(&self, id: u32) -> bool {
        self.players.get(&id).is_some_and(Player::can_logout)
            && self
                .content
                .players
                .get(&id)
                .is_none_or(|c| c.lock.can_logout())
    }

    /// Saves every player in the world, orphans included (server shutdown). Players stay in
    /// the world. Returns the number of saves that failed.
    pub fn save_all(&mut self, store: &mut dyn Store) -> usize {
        let ids: Vec<u32> = self.players.keys().copied().collect();
        let groups: Vec<String> = self.content.groups.keys().cloned().collect();
        let players = (ids.into_iter())
            .filter(|&id| !crate::phases::save_player(self, id, store))
            .count();
        players
            + (groups.iter())
                .filter(|g| !crate::phases::save_group(self, g, store))
                .count()
    }

    /// Loads the group saves (`group:<name>`) among a store's saves; run at boot.
    pub fn load_groups(&mut self, saves: &BTreeMap<String, serde_json::Value>) {
        let prefix = crate::host::GROUP_SAVE_PREFIX;
        for (key, save) in saves {
            if let Some(name) = key.strip_prefix(prefix) {
                let g = crate::host::Group::from_json(save);
                self.content.groups.insert(name.to_string(), g);
            }
        }
    }

    pub fn player_by_account(&self, key: &str) -> Option<&Player> {
        self.players.values().find(|p| p.account == key)
    }

    /// Players in the world with a session (not orphaned), by id.
    pub fn connected_players(&self) -> Vec<u32> {
        (self.players.values())
            .filter(|p| p.connected())
            .map(|p| p.id)
            .collect()
    }

    pub fn player_by_name(&self, name: &str) -> Option<&Player> {
        let key = account_key(name);
        self.players.values().find(|p| account_key(&p.name) == key)
    }
}

/// `normalizePlayerAccountName`: a display name compared case-blind, and the save key of an
/// account without an id.
pub fn account_key(name: &str) -> String {
    name.trim().to_lowercase()
}

/// The save key of account `id`. `#` cannot appear in a name, so it never meets a name key.
pub fn account_store_key(id: u64) -> String {
    format!("#{id}")
}
