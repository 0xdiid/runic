//! Engine-side state the kit host API needs that the content-free world does not have: player
//! queues, locks, timers, mounted interfaces and the active chatbox dialog, event subscriptions,
//! the content scheduler, and the sends content queued this tick. Interfaces and dialogs follow
//! the TypeScript `PlayerWidgetManager`, `InterfaceService` and `WidgetDialogHandler`.

use std::collections::{BTreeMap, BTreeSet};

use kit_content::{BindingId, FnId};
use kit_protocol::wire::{self, ItemSlot, ResumeKind, ServerMessage};
use kit_tasks::{LockState, PromptKind, QueueTaskSet, ScriptScheduler};
use serde_json::{Value as Json, json};

use crate::world::{Outbox, World};

/// One declared input range: (component, from slot, to slot, IF_SETEVENTS flags). Bit 0 is the
/// resume (pause button) input, bits 1-10 ops 1-10; a -1..-1 range is the static component.
pub type Input = (i64, i64, i64, i64);

/// A mounted interface (`WidgetEntry`).
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct WidgetEntry {
    pub group: i64,
    pub target: Option<i64>,
    pub kind: Option<i64>,
    pub modal: bool,
    pub scope: Option<String>,
    pub data: Json,
    /// The mount's input contract. A declared mount takes the event flags sent for its
    /// components since it opened. `None`, an imperative mount, takes ops on its components
    /// while open. A group with no mount takes none.
    pub inputs: Option<Vec<Input>>,
    /// Called (no args) when the mount closes for any reason.
    pub on_close: Option<FnId>,
    /// Called with (component, value) for a declared resume input.
    pub on_resume: Option<FnId>,
}

/// What a pause-button resume did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Resumed {
    Handled,
    /// The group declares inputs and this is not one of them.
    Rejected,
    /// Neither the active dialog nor a declared mount owns it.
    Undeclared,
}

/// The count, name or string prompt a script opened; its reply goes to that script only.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Prompt {
    pub id: u32,
    pub kind: PromptKind,
    pub script: u64,
}

impl WidgetEntry {
    /// A modal mounted as the top-level interface, for a player with no root.
    pub(crate) fn top_level(&self) -> bool {
        self.target.is_none() && self.scope.as_deref() == Some("modal")
    }

    pub(crate) fn to_json(&self) -> Json {
        let mut o = json!({ "groupId": self.group });
        if let Some(t) = self.target {
            o["targetUid"] = json!(t);
        }
        if let Some(k) = self.kind {
            o["type"] = json!(k);
        }
        if let Some(s) = &self.scope {
            o["scope"] = json!(s);
        }
        if !self.data.is_null() {
            o["data"] = self.data.clone();
        }
        o
    }
}

/// `player.widgets.open` options.
#[derive(Clone, Debug, Default)]
pub struct OpenOptions {
    pub modal: Option<bool>,
    pub target: Option<i64>,
    pub kind: Option<i64>,
    pub varps: Option<Json>,
    pub varbits: Option<Json>,
    pub hidden: Option<Json>,
    pub pre: Option<Json>,
    pub post: Option<Json>,
    pub scope: Option<String>,
    pub data: Json,
    pub declared: bool,
    pub on_close: Option<FnId>,
    pub on_resume: Option<FnId>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub enum Continue {
    None,
    /// Close the dialog (`closeOnContinue`, the default).
    Close,
    Fn(FnId),
}

/// The active chatbox dialog (`ActiveChatboxDialogState`).
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Dialog {
    pub serial: u64,
    pub id: String,
    pub group: i64,
    pub resume_widget: Option<i64>,
    pub resume_child: Option<i64>,
    pub option_count: i64,
    pub on_select: Option<FnId>,
    pub on_continue: Continue,
    pub on_close: Option<FnId>,
}

fn zero_status_serial(value: &u64) -> bool {
    *value == 0
}
fn zero_actor_life(value: &u64) -> bool {
    *value == 0
}

fn awake() -> bool {
    true
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
pub struct ContentPlayer {
    #[serde(default)]
    pub(crate) minimap: crate::minimap::Minimap,
    pub queue: QueueTaskSet<Json>,
    pub widgets: Vec<WidgetEntry>,
    pub dialog: Option<Dialog>,
    pub prompt: Option<Prompt>,
    pub prompt_serial: u32,
    pub lock: LockState,
    /// Exclusive ownership of this lock, cleared by every `set_lock`.
    #[serde(default)]
    pub(crate) lock_owner: Option<i64>,
    /// Declaration identity, checkpoint-only like the live lock (never an account save).
    #[serde(default)]
    pub(crate) lock_owner_name: Option<String>,
    /// Ticks left per timer name. Order is unobservable: content only has, sets and removes, and
    /// expiry runs nothing.
    pub timers: BTreeMap<String, i64>,
    /// Whether the gamemode's `onPlayerTick` runs for this player (`timers.wake`; it returned false).
    #[serde(default = "awake")]
    pub tick_awake: bool,
    pub state: BTreeMap<String, Json>,
    pub world_view: i64,
    pub display_mode: i64,
    /// Plain values the engine stores for content without reading them (account stage, shop
    /// modes, slayer task, follower entry, ...), keyed by their kit member name. Persisted.
    pub props: BTreeMap<String, Json>,
    pub prayers: Vec<String>,
    #[serde(default, skip_serializing_if = "zero_status_serial")]
    status_serial: u64,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    status_tokens: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    status_changes: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    status_change_ticks: BTreeMap<String, u64>,
    pub quick_prayers: Vec<String>,
    pub quick_prayers_enabled: bool,
    /// The prayer drain counter; a point goes each time it reaches the drain resistance.
    pub prayer_drain: i64,
    /// The tick a prayer last went on; that tick costs nothing (flicking).
    pub prayer_activated: u64,
    pub special_activated: bool,
    /// Instant specials clicked and not yet fired, by the click tick.
    pub instant_specials: Vec<u64>,
    /// Timed statuses by name: each is on before its tick (`u64::MAX`: until removed).
    pub statuses: BTreeMap<String, u64>,
    /// Bumps on every combat reset / teleport (`combatGeneration`, `teleportGeneration`).
    pub combat_generation: i64,
    /// A distinct respawn-only identity; target cancellation does not change it.
    #[serde(default, skip_serializing_if = "zero_actor_life")]
    pub actor_life_generation: u64,
    pub teleport_generation: i64,
    /// Content-classified physical travel, persisted with the account and checkpoint.
    #[serde(default)]
    pub(crate) travel_generations: crate::travel::TravelGenerations,
    pub stun_until: u64,
    pub target: Option<kit_core::EntityRef>,
    pub autocast: Option<(i64, bool)>,
    /// The autocast parked while a non-magic weapon is wielded.
    pub autocast_memory: Option<(i64, bool)>,
    /// A loc conversion batch (charge orb), and the tick the next one may be cast.
    pub loc_spell: Option<LocSpell>,
    pub loc_spell_ready: u64,
    /// Losses a death held for the player to reclaim, while its timer runs.
    pub held_losses: Option<HeldLosses>,
    /// The scenes this player owns, by key. Persisted.
    pub scenes: BTreeMap<String, OwnedScene>,
    pub drain_enabled: bool,
    pub pending_face: Option<(i64, i64)>,
    /// The player's companion NPC, which follows them.
    pub companion: Option<u32>,
    /// The companion stops following until this tick (content drives it meanwhile).
    pub companion_paused_until: u64,
    pub instance_npcs: BTreeSet<u32>,
    pub last_input: u64,
    /// A scripted walk step: (handle id, tile).
    pub walk_step: Option<(u32, (i32, i32))>,
    /// A forced move's server placement, due at its end tick.
    #[serde(default)]
    pub forced_end: Option<ForcedEnd>,
    pub approach: Option<Approach>,
    pub interaction: Option<Interaction>,
    /// The tile zone triggers last saw (x, y, level, world view); `None` before the first.
    pub zone_tile: Option<(i32, i32, i32, i64)>,
}

/// Lost items held until a timer runs out (`PlayerGraveState`).
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct HeldLosses {
    pub tile: (i64, i64, i64),
    pub ticks: i64,
    pub items: Vec<Json>,
}

/// A scheduled landing bound to the actor lifetime, scene, travel and origin.
#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
pub struct ForcedEnd {
    pub tick: u64,
    pub from: (i32, i32),
    pub to: (i32, i32),
    // Old checkpoints remain readable, but cannot authorize an unbound landing.
    #[serde(default)]
    pub scope: Option<InteractionScope>,
    #[serde(default)]
    pub plane: Option<i32>,
    #[serde(default)]
    pub teleport_generation: Option<i64>,
}

/// Scene and actor lifetimes captured by a walk-to continuation.
#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct InteractionScope {
    world_view: i64,
    lifetime: u64,
    target: Option<(kit_core::EntityRef, u64)>,
}

/// `startPlayerSupport` / `startTileSpell`: walk into range, then call back.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq)]
pub struct Approach {
    #[serde(default)]
    pub scope: Option<InteractionScope>,
    pub target: ApproachTarget,
    pub range: i64,
    pub validate: FnId,
    pub on_arrive: FnId,
    /// Additional arrival condition; false keeps walking instead of retiring the approach.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub can_arrive: Option<FnId>,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize, PartialEq)]
pub enum ApproachTarget {
    Player(u32),
    Tile(i32, i32, i32),
    Loc(Box<LocationTarget>),
}

/// Receipt for an NPC callback queued after approach, bound to the original player tile.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct QueuedInteraction {
    pub job: u64,
    pub origin: (i32, i32, i32),
}

/// A clicked target the player walks to before the click resolves.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Interaction {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    // Checkpoint field name; guards any resolved location source.
    pub named_loc: Option<LocationTarget>,
    #[serde(default)]
    pub scope: Option<InteractionScope>,
    pub target: Reach,
    pub run: bool,
    /// The inventory (slot, item) used on the target; still held on arrival or nothing happens.
    pub source: Option<(u16, i32)>,
    /// Selected inventory contents bound before approach. Item-use interactions
    /// without it require a new click.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inventory_input: Option<Json>,
    pub arrive: Arrive,
    /// The target tile the current path leads to, for targets that move.
    pub routed: Option<(i32, i32)>,
    /// Delivery ownership while an arrived NPC handler waits for the scripts phase.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub queued: Option<QueuedInteraction>,
}

#[derive(Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct LocationTarget {
    pub id: i64,
    pub x: i32,
    pub y: i32,
    pub level: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_key: Option<String>,
    pub identity: String,
    pub route: kit_world::RouteStrategy,
}

// State roots hash Debug output: keep named guards' encoding and the checkpoint field
// name while allowing unnamed guards.
impl std::fmt::Debug for LocationTarget {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut d = f.debug_struct("NamedLocationTarget");
        d.field("id", &self.id)
            .field("x", &self.x)
            .field("y", &self.y)
            .field("level", &self.level);
        match &self.source_key {
            Some(key) => {
                d.field("source_key", key);
            }
            None => {
                d.field("source_key", &self.source_key);
            }
        }
        d.field("identity", &self.identity)
            .field("route", &self.route)
            .finish()
    }
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
pub enum Reach {
    /// A loc or ground tile: the route is fixed; on arrival the player faces `face`.
    Fixed {
        route: kit_world::RouteStrategy,
        level: i32,
        face: (i32, i32),
    },
    /// Next to the NPC (or within `range`) while it is the same spawn generation.
    Npc {
        id: u32,
        generation: i64,
        /// The gamemode's approach range; above 1 the player stops within it in line of sight.
        range: i32,
    },
    Player(u32),
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub enum Arrive {
    /// Schedule the handler with this event.
    Invoke(BindingId, Json),
    /// Nothing handles it: a game message on arrival.
    Message(String),
    /// A ground item op, or an item used on a ground item: resolved against the stack.
    Ground {
        item: i64,
        stack: u32,
        tile: (i32, i32, i32),
        option: Option<String>,
        op: u8,
    },
    /// A spell cast on a loc (charge orb).
    LocSpell {
        spell: i32,
        loc: i64,
        tile: (i32, i32, i32),
    },
}

/// A loc spell cast once per orb held (`LocationSpellService` batches).
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct LocSpell {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    // Checkpoint field name; guards any resolved location source.
    pub named_loc: Option<LocationTarget>,
    #[serde(default)]
    pub scope: Option<InteractionScope>,
    pub spell: i32,
    pub loc: i64,
    pub tile: (i32, i32, i32),
    pub left: i64,
    pub next: u64,
}

/// What the engine keeps per NPC for content.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct ContentNpc {
    /// Content-owned slot identity; scoped by world view and owner.
    #[serde(default)]
    pub source_key: Option<String>,
    /// Creation of this actor instance, including replacements. Zero in checkpoints without it.
    #[serde(default)]
    pub created_tick: u64,
    #[serde(default)]
    pub movement_policy: kit_world::CollisionReadPolicy,
    pub owner: Option<u32>,
    pub world_view: i64,
    pub name: Option<String>,
    /// Spawned by content without a respawn: removed when it dies.
    pub transient: bool,
    pub expires: Option<u64>,
    pub generation: i64,
    pub attributes: BTreeMap<String, Json>,
    /// (owner, item) when this NPC is a player's companion.
    pub companion: Option<(u32, i64)>,
    /// Owner scene lifetime acknowledged by companion movement.
    #[serde(default)]
    pub companion_scope: Option<InteractionScope>,
}

impl Default for ContentNpc {
    fn default() -> Self {
        Self {
            source_key: None,
            created_tick: 0,
            movement_policy: Default::default(),
            owner: None,
            world_view: -1,
            name: None,
            transient: false,
            expires: None,
            generation: 0,
            attributes: BTreeMap::new(),
            companion: None,
            companion_scope: None,
        }
    }
}

/// An instance (`InstancedAreaManager` handle).
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct Instance {
    pub world_view: i64,
    pub base: (i64, i64),
    /// The cache chunk mapping used to build this visitor's scene. Missing in
    /// older checkpoints: scoped placement must fail closed rather than guess.
    #[serde(default)]
    pub template: Json,
    pub exit: Option<Json>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub death_recovery: Option<Json>,
    pub shared: Option<String>,
    /// Temporary locs to clear on dispose: (scope, old id, x, y, level, old shape).
    pub locs: Vec<(Json, i64, i64, i64, i64, i64)>,
    /// The owned scene this is a visit to: (owner, scene key).
    pub scene: Option<(SceneOwner, String)>,
}

/// Who owns a scene: an account (by its online player id) or a named group.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, serde::Serialize, serde::Deserialize)]
pub enum SceneOwner {
    Account(u32),
    Group(String),
}

// An account prints as its bare id, so roots match saves from before groups.
impl std::fmt::Debug for SceneOwner {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Account(id) => write!(f, "{id:?}"),
            Self::Group(name) => write!(f, "group:{name:?}"),
        }
    }
}

/// A named group (a clan): its members by account key and the scenes it owns. Persisted as
/// the save `group:<name>`, so it outlives any member's session.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Group {
    pub members: BTreeSet<String>,
    pub scenes: BTreeMap<String, OwnedScene>,
}

/// The save key prefix of a group; account names cannot hold `:`.
pub const GROUP_SAVE_PREFIX: &str = "group:";

impl Group {
    pub fn to_json(&self) -> Json {
        let scenes: serde_json::Map<String, Json> = (self.scenes.iter())
            .map(|(k, v)| (k.clone(), v.to_json()))
            .collect();
        json!({ "members": self.members, "scenes": scenes })
    }

    pub fn from_json(v: &Json) -> Self {
        Self {
            members: (v["members"].as_array().into_iter().flatten())
                .filter_map(|m| m.as_str().map(crate::world::account_key))
                .collect(),
            scenes: (v["scenes"].as_object().into_iter().flatten())
                .map(|(k, v)| (k.clone(), OwnedScene::from_json(v)))
                .collect(),
        }
    }
}

/// A scene an account or group owns: its map template, the locs placed in it (kept in the
/// owner's save) and who may enter. Player-owned houses, clan halls and the like.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct OwnedScene {
    pub template: Json,
    /// Where visitors arrive, and leave to.
    pub destination: Json,
    pub exit: Json,
    /// `"owner"` (a group: its members), `"public"`, or the account names allowed besides.
    pub access: Json,
    /// Placed locs by (offset x, offset y, level): (loc id, shape, rotation).
    #[serde(with = "kit_core::pairs")]
    pub locs: BTreeMap<(i64, i64, i64), (i64, i64, i64)>,
}

impl OwnedScene {
    pub fn from_json(v: &Json) -> Self {
        let n = |v: &Json| v.as_i64().unwrap_or(0);
        Self {
            template: v["template"].clone(),
            destination: v["destination"].clone(),
            exit: v["exit"].clone(),
            access: v.get("access").cloned().unwrap_or_else(|| json!("owner")),
            locs: (v["locs"].as_array().into_iter().flatten())
                .map(|l| {
                    let at = (n(&l["offsetX"]), n(&l["offsetY"]), n(&l["level"]));
                    (at, (n(&l["id"]), n(&l["shape"]), n(&l["rotation"])))
                })
                .collect(),
        }
    }

    pub fn to_json(&self) -> Json {
        let locs: Vec<Json> = (self.locs.iter())
            .map(|(&(x, y, level), &(id, shape, rotation))| {
                json!({ "offsetX": x, "offsetY": y, "level": level, "id": id, "shape": shape, "rotation": rotation })
            })
            .collect();
        json!({ "template": self.template, "destination": self.destination, "exit": self.exit,
                "access": self.access, "locs": locs })
    }

    /// Whether `visitor` may enter; `owns` when the visitor is the owner or a member.
    pub fn admits(&self, owns: bool, visitor: &str) -> bool {
        let same = |a: &str| a.eq_ignore_ascii_case(visitor);
        owns || self.access == json!("public")
            || (self.access.as_array().into_iter().flatten()).any(|n| n.as_str().is_some_and(same))
    }
}

/// Geometry fixed for the lifetime of one occupied scene view.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct LiveSceneGeometry {
    pub template: Json,
    pub destination: Json,
}

/// An owned scene someone is in: its world view, base and the locs placed there.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct LiveScene {
    #[serde(default)]
    pub geometry: Option<LiveSceneGeometry>,
    pub world_view: i64,
    pub base: (i64, i64),
    /// Where locs stand now, to clear when the last one leaves.
    pub placed: BTreeSet<(i64, i64, i64)>,
}

/// A shared instance group: (world view, admissions, capacity).
#[derive(Clone, serde::Serialize, serde::Deserialize)]
pub struct SharedInstance {
    pub world_view: i64,
    pub admissions: i64,
    pub capacity: i64,
    pub base: (i64, i64),
    pub template: Json,
    /// The tick since which no player in the world has stood in the group. A group idle for
    /// [`crate::services::SHARED_GROUP_IDLE_MS`] is dropped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub empty_since: Option<u64>,
    /// The group's locs (the creator's `spec.locs`), as `Instance::locs`: they stand for
    /// every visitor and go when the group does.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub locs: Vec<(Json, i64, i64, i64, i64, i64)>,
}

// The state root prints the new fields only when set, so roots of groups without them
// are unchanged.
impl std::fmt::Debug for SharedInstance {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut d = f.debug_struct("SharedInstance");
        d.field("world_view", &self.world_view)
            .field("admissions", &self.admissions)
            .field("capacity", &self.capacity)
            .field("base", &self.base)
            .field("template", &self.template);
        if let Some(t) = &self.empty_since {
            d.field("empty_since", t);
        }
        if !self.locs.is_empty() {
            d.field("locs", &self.locs);
        }
        d.finish()
    }
}

/// Actor visuals content queued this tick, merged into the next actor sync.
#[derive(Default, Debug, serde::Serialize, serde::Deserialize)]
pub struct ActorEvents {
    pub spots: Vec<kit_protocol::actor::SpotAnimEvent>,
    pub hitsplats: Vec<kit_protocol::actor::HitsplatEvent>,
    pub forced_chats: Vec<kit_protocol::players::ForcedChat>,
    pub forced_movements: Vec<kit_protocol::players::ForcedMovement>,
    pub npc_say: BTreeMap<u32, String>,
    pub npc_seqs: Vec<(u32, i64)>,
    /// `npcs.faceTile`: the tile each NPC turned to.
    pub npc_faces: BTreeMap<u32, (i64, i64)>,
}

/// A temporary loc change (`TemporaryLocChange`) as content sees it, by its key.
/// The prop `movement.registerTransientSceneExit` keeps.
pub(crate) const TRANSIENT_EXIT: &str = "movement.transientSceneExit";

pub type LocKey = (i64, i64, i64, i64, i64, i64);

impl Default for ContentPlayer {
    fn default() -> Self {
        Self {
            minimap: Default::default(),
            queue: QueueTaskSet::default(),
            widgets: Vec::new(),
            dialog: None,
            prompt: None,
            prompt_serial: 0,
            lock: LockState::None,
            lock_owner: None,
            lock_owner_name: None,
            timers: BTreeMap::new(),
            tick_awake: true,
            state: BTreeMap::new(),
            world_view: -1,
            display_mode: 1,
            props: BTreeMap::new(),
            prayers: Vec::new(),
            status_serial: 0,
            status_tokens: BTreeMap::new(),
            status_changes: BTreeMap::new(),
            status_change_ticks: BTreeMap::new(),
            quick_prayers: Vec::new(),
            quick_prayers_enabled: false,
            prayer_drain: 0,
            prayer_activated: 0,
            special_activated: false,
            instant_specials: Vec::new(),
            statuses: BTreeMap::new(),
            combat_generation: 0,
            actor_life_generation: 0,
            teleport_generation: 0,
            travel_generations: Default::default(),
            stun_until: 0,
            target: None,
            autocast: None,
            autocast_memory: None,
            loc_spell: None,
            loc_spell_ready: 0,
            held_losses: None,
            scenes: BTreeMap::new(),
            drain_enabled: true,
            pending_face: None,
            companion: None,
            companion_paused_until: 0,
            instance_npcs: BTreeSet::new(),
            last_input: 0,
            walk_step: None,
            forced_end: None,
            approach: None,
            interaction: None,
            zone_tile: None,
        }
    }
}

impl ContentPlayer {
    /// Membership, not ordering, owns activation identity. No status-specific policy.
    pub(crate) fn set_active_statuses(&mut self, next: Vec<String>, tick: u64) -> bool {
        let changed: Vec<String> = self
            .prayers
            .iter()
            .filter(|name| !next.contains(name))
            .chain(next.iter().filter(|name| !self.prayers.contains(name)))
            .cloned()
            .collect();
        if !changed.is_empty() && self.status_serial == u64::MAX {
            return false;
        }
        if !changed.is_empty() {
            self.status_serial += 1;
            for name in changed {
                self.status_change_ticks.insert(name.clone(), tick);
                self.status_changes.insert(name, self.status_serial);
            }
        }
        for name in &next {
            if !self.prayers.contains(name) {
                self.status_tokens.insert(name.clone(), self.status_serial);
            }
        }
        self.prayers = next;
        true
    }
    /// Native tick of the last membership change, including removal.
    pub fn status_change_tick(&self, name: &str) -> Option<u64> {
        self.status_change_ticks.get(name).copied()
    }
    /// Last membership revision. Unrelated statuses and order changes retain
    /// this value; a complete on/off flick remains observable.
    pub fn status_change_token(&self, name: &str) -> u64 {
        self.status_changes.get(name).copied().unwrap_or(0)
    }
    pub(crate) fn status_last_activation_token(&self, name: &str) -> Option<String> {
        self.status_tokens
            .get(name)
            .copied()
            .or_else(|| self.prayers.iter().any(|v| v == name).then_some(0))
            .map(|v| v.to_string())
    }
    pub(crate) fn status_activation_token(&self, name: &str) -> Option<String> {
        self.prayers.iter().any(|v| v == name).then(|| {
            self.status_tokens
                .get(name)
                .copied()
                .unwrap_or(0)
                .to_string()
        })
    }

    pub(crate) fn set_lock(&mut self, lock: LockState) {
        self.lock = lock;
        self.lock_owner = None;
        self.lock_owner_name = None;
    }

    /// Scheduler calls round-trip the current value even when nothing changed.
    pub(crate) fn reconcile_lock(&mut self, lock: LockState) {
        if self.lock != lock {
            self.set_lock(lock);
        }
    }

    pub fn status(&self, name: &str, tick: u64) -> bool {
        self.statuses.get(name).is_some_and(|&until| tick < until)
    }

    /// The content half of a save: what content stored and the host keeps for it.
    pub fn save_json(&self) -> Json {
        let mut o = json!({
            "state": self.state,
            "props": self.props,
            "quickPrayers": self.quick_prayers,
        });
        // Content may persist effects bound to an actor's life or travel revision.
        // Hydration must retain these revisions; resetting them loses live effects
        // and can make an old invalidation token look current again.
        if self.actor_life_generation != 0 {
            o["actorLifeGeneration"] = json!(self.actor_life_generation.to_string());
        }
        if self.combat_generation != 0 {
            o["lifeGeneration"] = json!(self.combat_generation);
        }
        if self.teleport_generation != 0 {
            o["teleportGeneration"] = json!(self.teleport_generation);
        }
        // A fallback belongs to one scene and travel generation. Filter before
        // the content player is removed, when its current context is still known.
        if self.props.get(TRANSIENT_EXIT).is_some_and(|exit| {
            exit["worldViewId"].as_i64() != Some(self.world_view)
                || exit["generation"].as_i64() != Some(self.teleport_generation)
        }) {
            o["props"].as_object_mut().unwrap().remove(TRANSIENT_EXIT);
        }
        if !self.travel_generations.is_empty() {
            o["travelGenerations"] = json!(self.travel_generations);
        }
        if !self.scenes.is_empty() {
            let scenes: serde_json::Map<String, Json> = (self.scenes.iter())
                .map(|(k, v)| (k.clone(), v.to_json()))
                .collect();
            o["scenes"] = Json::Object(scenes);
        }
        if let Some(g) = &self.held_losses {
            o["heldLosses"] = json!({ "tile": [g.tile.0, g.tile.1, g.tile.2], "ticks": g.ticks, "items": g.items });
        }
        o
    }

    pub fn load_save(&mut self, save: &Json) {
        let generation = |value: &Json| {
            value
                .as_i64()
                .filter(|n| *n >= 0 && *n < kit_core::MAX_SAFE_INTEGER)
                .unwrap_or(0)
        };
        self.actor_life_generation = save["actorLifeGeneration"]
            .as_str()
            .and_then(|s| s.parse().ok())
            .unwrap_or(0);
        self.combat_generation = generation(&save["lifeGeneration"]);
        self.teleport_generation = generation(&save["teleportGeneration"]);
        let map = |v: &Json| -> BTreeMap<String, Json> {
            v.as_object()
                .map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
                .unwrap_or_default()
        };
        self.state = map(&save["state"]);
        self.travel_generations =
            serde_json::from_value(save["travelGenerations"].clone()).unwrap_or_default();
        // Virulence's minimum does not outlast the session.
        self.state.remove(crate::special::NEXT_HIT_MINIMUM);
        self.props = map(&save["props"]);
        // The save already put the player at the exit.
        self.props.remove(TRANSIENT_EXIT);
        self.quick_prayers = (save["quickPrayers"].as_array().into_iter().flatten())
            .filter_map(|s| s.as_str().map(str::to_string))
            .collect();
        self.scenes = (save["scenes"].as_object().into_iter().flatten())
            .map(|(k, v)| (k.clone(), OwnedScene::from_json(v)))
            .collect();
        let g = if save["heldLosses"].is_null() {
            &save["grave"]
        } else {
            &save["heldLosses"]
        };
        if let (Some(x), Some(y), Some(l)) = (
            g["tile"][0].as_i64(),
            g["tile"][1].as_i64(),
            g["tile"][2].as_i64(),
        ) {
            self.held_losses = Some(HeldLosses {
                tile: (x, y, l),
                ticks: g["ticks"].as_i64().unwrap_or(0),
                items: g["items"].as_array().cloned().unwrap_or_default(),
            });
        }
    }
}

/// One send in a player's widget stream.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) enum WidgetSend {
    Action(Json),
    Script(Box<ServerMessage>),
}

/// What content queued for one player this tick, flushed in the broadcast phase.
#[derive(Default, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct Pending {
    pub widgets: Vec<WidgetSend>,
    pub vars: Vec<ServerMessage>,
    pub skills: BTreeSet<usize>,
    pub chat: Vec<ServerMessage>,
    #[serde(deserialize_with = "crate::snapshot::static_strs")]
    pub misc: Vec<(&'static str, ServerMessage)>,
    pub inventory: bool,
    pub bank: bool,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub(crate) struct Subscription {
    pub id: u32,
    pub event: String,
    pub handler: FnId,
    pub priority: i64,
}

/// A host-owned resource tracker (`ResourceNodeTracker` by name).
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct Tracker {
    pub on_expire: Option<FnId>,
    /// key -> (tile key, node json with expiryTick)
    pub nodes: BTreeMap<String, Json>,
}

/// Legacy player jobs lack enough information to safely resume an arrived interaction.
#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
pub enum InvokeGuard {
    #[default]
    Legacy,
    Unrestricted,
    Interaction(Box<Interaction>),
    Inventory(Json),
}

/// A scheduled content call: an interaction or tick handler, or a `scheduler.*` callback.
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub enum Job {
    Invoke {
        player: Option<u32>,
        binding: kit_content::BindingId,
        event: Json,
        #[serde(default)]
        guard: InvokeGuard,
    },
    Callback(FnId),
    /// Content-requested inventory input, resolved against the current registry
    /// only after its captured actor and inventory selection are revalidated.
    InventoryOption {
        player: u32,
        scope: InteractionScope,
        input: Json,
    },
}

/// [`ContentState::take_loaded`].
pub struct LoadedHandles {
    subscriptions: Vec<Subscription>,
    next_id: u32,
    scheduler: ScriptScheduler,
    jobs: BTreeMap<u64, Job>,
    next_job: u64,
    on_terminate: BTreeMap<u64, FnId>,
    open_hooks: BTreeMap<i64, Vec<FnId>>,
    close_hooks: BTreeMap<i64, Vec<FnId>>,
    widget_close: BTreeMap<i64, FnId>,
    hooks: BTreeMap<String, Json>,
    encoders: BTreeMap<String, (FnId, Option<FnId>)>,
    trackers: BTreeMap<String, Tracker>,
}

#[derive(Default, Debug, serde::Serialize, serde::Deserialize)]
pub struct ContentState {
    /// The pack whose sandbox made this state's handles. Absent from roots; absent from
    /// snapshots older than the field, which keep the rule they were recorded under.
    #[serde(default)]
    pub pack: Option<String>,
    /// Shared authored changes have been included in derived collision.
    #[serde(default)]
    pub(crate) shared_loc_collision: bool,
    /// Version of derived location collision semantics; zero denotes legacy saves.
    #[serde(default)]
    pub(crate) loc_collision_version: u32,
    /// The world's game ids (`World::new` copies them from the rules).
    #[serde(skip)]
    pub(crate) ids: std::sync::Arc<crate::ids::Ids>,
    pub players: BTreeMap<u32, ContentPlayer>,
    pub(crate) subscriptions: Vec<Subscription>,
    pub(crate) next_id: u32,
    pub(crate) dialog_serial: u64,
    /// World-scoped lock identity survives checkpoints and player index reuse.
    #[serde(default)]
    pub(crate) lock_serial: i64,
    /// `ScriptScheduler`: handlers and content callbacks by tick; each task's script is a job id.
    pub scheduler: ScriptScheduler,
    pub(crate) jobs: BTreeMap<u64, Job>,
    pub(crate) next_job: u64,
    /// `task.onTerminate` per script.
    pub on_terminate: BTreeMap<u64, FnId>,
    /// Callbacks a host call or an input triggered (close hooks, dialog replies), run by the
    /// content driver right after, in order.
    pub deferred: Vec<(FnId, Vec<Json>)>,
    /// `console.*` and `host.log.*` lines from content, and content errors.
    pub logs: Vec<(String, String)>,
    pub(crate) pending: BTreeMap<u32, Pending>,
    pub(crate) open_hooks: BTreeMap<i64, Vec<FnId>>,
    pub(crate) close_hooks: BTreeMap<i64, Vec<FnId>>,
    pub(crate) widget_close: BTreeMap<i64, FnId>,
    /// `hooks.gamemode` / `hooks.provider`: stored as sent.
    pub hooks: BTreeMap<String, Json>,
    pub(crate) trackers: BTreeMap<String, Tracker>,
    pub gamemode: String,
    pub npcs: BTreeMap<u32, ContentNpc>,
    pub(crate) next_npc: u32,
    /// Last interaction generation of removed NPCs, bounded by the protocol ID space.
    #[serde(default)]
    pub(crate) retired_npc_generations: BTreeMap<u32, i64>,
    /// Player ownership survives checkpoints but retires on logout, before ID reuse.
    #[serde(default)]
    pub(crate) player_session_generations: BTreeMap<u32, u64>,
    /// Tombstones survive actor removal so reused IDs cannot inherit queued hits.
    #[serde(default, with = "kit_core::pairs")]
    pub(crate) combat_lifetimes: BTreeMap<kit_core::EntityRef, u64>,
    pub actors: ActorEvents,
    /// `ActionScheduler`: each action's data is its request Json.
    pub actions: kit_tasks::ActionScheduler<Json>,
    /// World loc changes (`DynamicLocState`), net of reverts: (world view, level, x, y, id)
    /// of the original loc -> the change from it to the current loc.
    #[serde(with = "kit_core::pairs")]
    pub loc_changes: BTreeMap<(i64, i64, i64, i64, i64), Json>,
    /// Per-location mutation history, retained after a change is reverted.
    /// (world view, owner or -1, level, x, y). Saturated histories fail closed.
    #[serde(default, with = "kit_core::pairs")]
    pub loc_revisions: BTreeMap<(i64, i64, i64, i64, i64), u64>,
    /// Scoped named-source mutation histories, retained through overlay restoration.
    #[serde(
        default,
        with = "kit_core::pairs",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub named_loc_revisions: BTreeMap<(i64, i64, i64, String), u64>,
    /// Temporary locs by key, as `TemporaryLocChange` Json.
    #[serde(with = "kit_core::pairs")]
    pub temp_locs: BTreeMap<LocKey, Json>,
    /// Global ownership sequence survives scope deletion and player-ID reuse.
    #[serde(default)]
    pub next_temp_loc_token: u64,
    /// Named source lifetimes survive identical rewrites and recreation.
    #[serde(default)]
    pub next_named_loc_token: u64,
    pub temp_loc_store: kit_world::TemporaryLocs,
    #[serde(default, with = "kit_core::pairs")]
    pub scoped_temp_loc_stores: BTreeMap<(i64, i64), kit_world::TemporaryLocs>,
    /// Private layers: player -> (world, level, x, y, root or -2-shape) -> message.
    /// Replayed only in the world where the override was authored.
    #[serde(with = "personal_loc_saves")]
    #[allow(clippy::type_complexity)]
    pub personal_locs: BTreeMap<u32, BTreeMap<(i64, i64, i64, i64, i64), ServerMessage>>,
    /// Sub-interfaces content mounted with a raw `open_sub` widget event: player -> target -> group.
    /// They take ops while mounted, as tracked mounts do. ponytail: closing the parent leaves
    /// them, so raw mounts should move to tracked opens.
    pub raw_mounts: BTreeMap<u32, BTreeMap<i64, i64>>,
    /// Each player's top-level interface (`set_root`). A modal opened with none mounts there.
    #[serde(default)]
    pub roots: BTreeMap<u32, i64>,
    #[serde(default, skip_serializing_if = "is_zero_animation_request")]
    pub next_loc_animation_request: u64,
    /// Persistent loc anims by (world view, owner or -1, level, x, y, shape), replayed on a zone reset.
    #[serde(with = "kit_core::pairs")]
    pub loc_anims: BTreeMap<LocKey, ServerMessage>,
    /// Authoring-time provenance for persistent legacy requests. Missing entries
    /// in old checkpoints never adopt the currently visible replacement source.
    #[serde(
        default,
        with = "kit_core::pairs",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub(crate) loc_anim_sources: BTreeMap<LocKey, String>,
    #[serde(
        default,
        with = "kit_core::pairs",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub named_loc_anims:
        BTreeMap<crate::named_animations::Key, crate::named_animations::NamedAnimation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) pending_named_loc_anims: Vec<crate::named_animations::PendingAnimation>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) pending_legacy_loc_anims: Vec<crate::legacy_animations::PendingAnimation>,
    /// Each zone's loc revision, bumped on every change in it.
    #[serde(with = "kit_core::pairs")]
    pub zone_revs: BTreeMap<crate::zones::ZoneKey, u64>,
    /// The zone revisions each connected player was sent.
    #[serde(with = "kit_core::pairs::nested")]
    pub zone_seen: BTreeMap<u32, BTreeMap<crate::zones::ZoneKey, u64>>,
    /// Template/base fingerprint of each derived instance collision map.
    /// Missing old-save bindings rebuild before movement rather than trusting stale flags.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) instance_collision_mappings: BTreeMap<i64, String>,
    pub instances: BTreeMap<u32, Instance>,
    pub shared_instances: BTreeMap<String, SharedInstance>,
    /// Owned scenes with someone inside, by (owner, scene key).
    #[serde(with = "kit_core::pairs")]
    pub live_scenes: BTreeMap<(SceneOwner, String), LiveScene>,
    /// Named groups by name. Persisted as group saves.
    pub groups: BTreeMap<String, Group>,
    /// Groups changed this tick, written by the pipeline with the player saves.
    pub group_saves: BTreeSet<String>,
    pub(crate) next_world_view: i64,
    /// World entities by (owner, index).
    #[serde(default, with = "kit_core::pairs")]
    pub world_entities: BTreeMap<(u32, i64), crate::entities::WorldEntity>,
    /// Template collision sampled onto deck-relative tiles, retained across recovery.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub entity_template_collision: BTreeMap<i64, kit_world::ViewCollision>,
    /// Compiled authored extra-location collision, retained for reads immediately after recovery.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub entity_extra_collision: BTreeMap<i64, kit_world::OverlayStore>,
    /// Views whose extra locations use the anchored deck frame; absent legacy rows use source coordinates.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub entity_deck_locs: BTreeSet<i64>,
    /// Entity scene projections awaiting end-of-tick replay: (view, owner or -1).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub entity_scene_dirty: BTreeSet<(i64, i64)>,
    /// Entity view lifetimes, retained after removal so reused views cannot revive targets.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub entity_generations: BTreeMap<i64, u64>,
    /// Named extra lifetimes, including tombstones until the entity is replaced.
    #[serde(
        default,
        with = "kit_core::pairs",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    pub entity_source_revisions: BTreeMap<(i64, i64, String), u64>,
    /// Players standing in another player's entity: player -> owner.
    #[serde(default)]
    pub aboard: BTreeMap<u32, u32>,
    /// Per player: the entities its client has, by key in order, with the pose last sent.
    #[serde(default)]
    pub entity_views: BTreeMap<u32, Vec<crate::entities::Shown>>,
    /// `client.registerSnapshotEncoder`: key -> (encoder, onSent).
    pub encoders: BTreeMap<String, (FnId, Option<FnId>)>,
    /// Queued gamemode snapshots: (key, player, payload), encoded by content after the tick.
    pub snapshots: Vec<(String, u32, Json)>,
    /// `equipment.performAction` ops for the registry: (player, slot, item, label).
    pub(crate) equipment_ops: Vec<(u32, i64, i64, String)>,
    /// `persistence.save` requests, written by the pipeline after post effects.
    pub saves: BTreeSet<u32>,
    pub(crate) walk_steps: BTreeMap<u32, bool>,
    /// Multi-combat areas, as data: (min x, min y, max x, max y, level or -1).
    pub multi_areas: Vec<(i32, i32, i32, i32, i32)>,
    pub(crate) pin_salts: u64,
    /// Content saves of players who logged out this tick, for the pipeline's save.
    pub(crate) logout_saves: BTreeMap<u32, Json>,
    /// `world.state`: content's world key/value store. In snapshots, never saved.
    #[serde(default)]
    pub world_state: BTreeMap<String, Json>,
}

impl ContentState {
    pub fn player(&mut self, id: u32) -> &mut ContentPlayer {
        self.players.entry(id).or_default()
    }

    /// The content half of a player's save, from the live state or the logout stash.
    pub(crate) fn take_save(&mut self, id: u32) -> Option<Json> {
        self.players
            .get(&id)
            .map(ContentPlayer::save_json)
            .or_else(|| self.logout_saves.remove(&id))
    }

    pub(crate) fn interaction_scope(
        &self,
        player: u32,
        target: Option<kit_core::EntityRef>,
    ) -> InteractionScope {
        InteractionScope {
            world_view: self.world_view(player),
            lifetime: *self
                .combat_lifetimes
                .get(&kit_core::EntityRef::Player(player))
                .unwrap_or(&0),
            target: target.map(|actor| (actor, *self.combat_lifetimes.get(&actor).unwrap_or(&0))),
        }
    }

    pub(crate) fn interaction_scope_valid(
        &self,
        player: u32,
        scope: Option<InteractionScope>,
    ) -> bool {
        let Some(scope) = scope else {
            return false;
        };
        let current = self.interaction_scope(player, scope.target.map(|t| t.0));
        if scope.world_view != current.world_view
            || scope.lifetime == u64::MAX
            || scope.lifetime != current.lifetime
            || scope.target != current.target
        {
            return false;
        }
        match scope.target {
            None => true,
            Some((_, u64::MAX)) => false,
            Some((kit_core::EntityRef::Player(id), _)) => self.world_view(id) == scope.world_view,
            Some((kit_core::EntityRef::Npc(id), _)) => {
                let (view, owner) = self
                    .npcs
                    .get(&id)
                    .map_or((-1, None), |n| (n.world_view, n.owner));
                view == scope.world_view && owner.is_none_or(|owner| owner == player)
            }
        }
    }

    pub(crate) fn retire_combat_lifetime(&mut self, actor: kit_core::EntityRef) {
        let epoch = self.combat_lifetimes.entry(actor).or_default();
        *epoch = epoch.saturating_add(1);
    }

    pub(crate) fn set_world_view(&mut self, id: u32, view: i64) {
        if self.world_view(id) != view {
            self.retire_combat_lifetime(kit_core::EntityRef::Player(id));
            self.player(id).props.remove(TRANSIENT_EXIT);
        }
        self.player(id).world_view = view;
    }

    /// A player's world view, -1 without content state.
    pub fn world_view(&self, id: u32) -> i64 {
        self.players.get(&id).map_or(-1, |p| p.world_view)
    }

    pub(crate) fn out(&mut self, id: u32) -> &mut Pending {
        self.pending.entry(id).or_default()
    }

    pub(crate) fn widget(&mut self, id: u32, action: Json) {
        if matches!(
            action["action"].as_str(),
            Some("set_flags" | "set_flags_range")
        ) && let Some(uid) = crate::dispatch::num(&action["uid"])
        {
            let slot = |k: &str| crate::dispatch::num(&action[k]).unwrap_or(-1);
            let flags = crate::dispatch::num(&action["flags"]).unwrap_or(0);
            self.declare(
                id,
                (uid & 0xffff, slot("fromSlot"), slot("toSlot"), flags),
                uid >> 16,
            );
        }
        self.out(id).widgets.push(WidgetSend::Action(action));
    }

    /// A raw widget event from content: `open_sub` and `close_sub` mount and unmount.
    pub(crate) fn raw_widget(&mut self, id: u32, action: Json) {
        let num = |k: &str| crate::dispatch::num(&action[k]);
        match (action["action"].as_str(), num("targetUid"), num("groupId")) {
            (Some("open_sub"), Some(t), Some(g)) => {
                self.raw_mounts.entry(id).or_default().insert(t, g);
            }
            (Some("close_sub"), Some(t), _) => {
                if let Some(m) = self.raw_mounts.get_mut(&id) {
                    m.remove(&t);
                }
            }
            (Some("set_root"), _, Some(g)) => {
                // The client already swapped out a top-level modal.
                self.close_where(id, true, |e| e.top_level() && e.group != g);
                self.set_root_group(id, g);
            }
            _ => {}
        }
        self.widget(id, action);
    }

    fn set_root_group(&mut self, id: u32, group: i64) {
        if group < 0 {
            self.roots.remove(&id);
        } else {
            self.roots.insert(id, group);
        }
    }

    /// `interfaces.openRoot`: the player's top-level interface.
    pub(crate) fn open_root(&mut self, id: u32, group: i64) {
        self.raw_widget(id, json!({ "action": "set_root", "groupId": group }));
    }

    /// Whether a component's group is on the player's screen: the root, a tracked mount or a
    /// raw one. Groups the client mounts from its own layout are invisible here.
    fn shown(&self, id: u32, uid: i64) -> bool {
        let group = uid >> 16;
        self.roots.get(&id) == Some(&group)
            || self
                .players
                .get(&id)
                .is_some_and(|p| p.widgets.iter().any(|e| e.group == group))
            || self
                .raw_mounts
                .get(&id)
                .is_some_and(|m| m.values().any(|&g| g == group))
    }

    /// Records flags sent for a declared mount's component; zero flags withdraw the range.
    fn declare(&mut self, id: u32, input: Input, group: i64) {
        let Some(inputs) = self
            .player(id)
            .widgets
            .iter_mut()
            .rev()
            .find(|e| e.group == group)
            .and_then(|e| e.inputs.as_mut())
        else {
            return;
        };
        inputs.retain(|i| (i.0, i.1, i.2) != (input.0, input.1, input.2));
        if input.3 != 0 {
            inputs.push(input);
        }
    }

    fn declared(&mut self, id: u32, group: i64) -> Option<WidgetEntry> {
        self.player(id)
            .widgets
            .iter()
            .rev()
            .find(|e| e.group == group && e.inputs.is_some())
            .cloned()
    }

    /// The `ui` contract: an op needs its group mounted (or to be the gameframe `root`), and on
    /// a declared mount it must be one the mount declared.
    pub fn accepts_ui(
        &mut self,
        id: u32,
        uid: i64,
        slot: Option<i64>,
        op: i64,
        root: bool,
    ) -> bool {
        let Some(e) = self.declared(id, uid >> 16) else {
            let group = uid >> 16;
            let raw = (self
                .raw_mounts
                .get(&id)
                .into_iter()
                .flat_map(|m| m.values()))
            .any(|&g| g == group);
            return root || raw || self.is_open(id, group);
        };
        let (component, slot) = (uid & 0xffff, slot.unwrap_or(-1));
        (1..=10).contains(&op)
            && e.inputs
                .unwrap_or_default()
                .iter()
                .any(|&(c, from, to, flags)| {
                    c == component
                        && flags & (1 << op) != 0
                        && ((from, to) == (-1, -1) || (from..=to).contains(&slot))
                })
    }

    /// A drag end on a declared mount must be a component declared with one of `mask`'s flags.
    pub fn accepts_drag(&mut self, id: u32, uid: i64, slot: i64, mask: i64) -> bool {
        let Some(e) = self.declared(id, uid >> 16) else {
            return true;
        };
        e.inputs
            .unwrap_or_default()
            .iter()
            .any(|&(c, from, to, flags)| {
                c == uid & 0xffff
                    && flags & mask != 0
                    && ((from, to) == (-1, -1) || (from..=to).contains(&slot))
            })
    }

    /// A pause-button resume: the active chatbox dialog's, else a declared mount's resume input.
    pub fn resume(&mut self, id: u32, uid: i64, value: i64) -> Resumed {
        if self.resume_pause_button(id, uid, value) {
            return Resumed::Handled;
        }
        let Some(e) = self.declared(id, uid >> 16) else {
            return Resumed::Undeclared;
        };
        let component = uid & 0xffff;
        let inputs = e.inputs.unwrap_or_default();
        if !inputs
            .iter()
            .any(|&(c, _, _, f)| c == component && f & 1 != 0)
        {
            return Resumed::Rejected;
        }
        if let Some(f) = e.on_resume {
            self.defer(f, vec![json!(component), json!(value)]);
        }
        Resumed::Handled
    }

    /// A script yielded a prompt: it is now the open one, replacing any earlier prompt. The
    /// client learns its id, which its reply names.
    pub fn open_prompt(&mut self, id: u32, kind: PromptKind, script: u64) -> u32 {
        let p = self.player(id);
        p.prompt_serial += 1;
        let serial = p.prompt_serial;
        p.prompt = Some(Prompt {
            id: serial,
            kind,
            script,
        });
        let kind = match kind {
            PromptKind::Count => ResumeKind::Count,
            PromptKind::Name => ResumeKind::Name,
            PromptKind::String => ResumeKind::Text,
        };
        let msg = ServerMessage::Prompt { id: serial, kind };
        self.out(id).misc.push(("prompt", msg));
        serial
    }

    /// The script a prompt reply belongs to: the open prompt, when the kind (and the id, if the
    /// reply names one) match. The prompt closes either way it is answered.
    pub fn take_prompt(&mut self, id: u32, prompt: Option<u32>, kind: PromptKind) -> Option<u64> {
        let p = self.player(id);
        let open = p
            .prompt
            .filter(|o| o.kind == kind && prompt.is_none_or(|n| n == o.id))?;
        p.prompt = None;
        Some(open.script)
    }

    pub(crate) fn defer(&mut self, f: FnId, args: Vec<Json>) {
        self.deferred.push((f, args));
    }

    pub(crate) fn job(&mut self, job: Job) -> u64 {
        self.next_job += 1;
        self.jobs.insert(self.next_job, job);
        self.next_job
    }

    pub(crate) fn next_id(&mut self) -> u32 {
        self.next_id += 1;
        self.next_id
    }

    // ------------------------------------------------------------ PlayerWidgetManager

    fn dispatch_open(&mut self, id: u32, e: &WidgetEntry, o: &OpenOptions) {
        let mut action = match e.target {
            Some(target) => json!({
                "action": "open_sub",
                "targetUid": target,
                "groupId": e.group,
                "type": e.kind.unwrap_or(if e.modal { 0 } else { 1 }),
            }),
            None if e.top_level() => {
                self.set_root_group(id, e.group);
                json!({ "action": "set_root", "groupId": e.group })
            }
            None => json!({ "action": "open", "groupId": e.group, "modal": e.modal }),
        };
        if action["action"] != "open" {
            for (k, v) in [
                ("varps", &o.varps),
                ("varbits", &o.varbits),
                ("hiddenUids", &o.hidden),
                ("preScripts", &o.pre),
                ("postScripts", &o.post),
            ] {
                if let Some(v) = v {
                    action[k] = v.clone();
                }
            }
        }
        self.widget(id, action);
    }

    fn dispatch_close(&mut self, id: u32, e: &WidgetEntry) {
        let action = match e.target {
            Some(t) => json!({ "action": "close_sub", "targetUid": t }),
            None if e.top_level() => json!({ "action": "set_root", "groupId": -1 }),
            None => json!({ "action": "close", "groupId": e.group }),
        };
        self.widget(id, action);
    }

    /// Removes the entries `pick` selects, sending their closes unless `silent`.
    pub(crate) fn close_where(
        &mut self,
        id: u32,
        silent: bool,
        pick: impl Fn(&WidgetEntry) -> bool,
    ) -> Vec<WidgetEntry> {
        let widgets = &mut self.player(id).widgets;
        let (closed, kept): (Vec<_>, Vec<_>) = widgets.drain(..).partition(|e| pick(e));
        *widgets = kept;
        for e in &closed {
            if e.top_level() && self.roots.get(&id) == Some(&e.group) {
                self.roots.remove(&id);
            }
            if !silent {
                self.dispatch_close(id, e);
            }
            if let Some(f) = e.on_close {
                self.defer(f, vec![]);
            }
        }
        closed
    }

    pub(crate) fn open(&mut self, id: u32, group: i64, o: OpenOptions) {
        let entry = WidgetEntry {
            group,
            target: o.target,
            kind: o.kind,
            modal: o.modal.unwrap_or(o.kind == Some(0)),
            scope: o.scope.clone(),
            data: o.data.clone(),
            inputs: o.declared.then(Vec::new),
            on_close: o.on_close,
            on_resume: o.on_resume,
        };
        // The same mount reopening replaces itself without a close packet.
        let same = |e: &WidgetEntry| {
            e.group == entry.group && e.target == entry.target && e.scope == entry.scope
        };
        let replaced: Vec<FnId> = self
            .player(id)
            .widgets
            .iter()
            .filter(|e| same(e))
            .filter_map(|e| e.on_close)
            .collect();
        self.player(id).widgets.retain(|e| !same(e));
        for f in replaced {
            self.defer(f, vec![]);
        }
        let (scope, target) = (o.scope.clone(), o.target);
        if let (Some(t), Some(m)) = (target, self.raw_mounts.get_mut(&id)) {
            m.remove(&t);
        }
        self.close_where(id, false, |e| {
            (scope.is_some() && e.scope == scope)
                || (target.is_some() && e.target == target)
                || (scope.is_none() && target.is_none() && e.group == group)
        });
        if let Some(t) = target
            && !self.roots.contains_key(&id)
            && !self.shown(id, t)
        {
            self.logs.push((
                "warn".into(),
                format!(
                    "player {id} has no root: group {group} opens into {}:{}, which is not on screen",
                    t >> 16,
                    t & 0xffff
                ),
            ));
        }
        self.dispatch_open(id, &entry, &o);
        let data = entry.data.clone();
        self.player(id).widgets.push(entry);
        self.open_hooks(id, group, &data);
    }

    pub(crate) fn by_scope(&mut self, id: u32, scope: &str) -> Option<WidgetEntry> {
        self.player(id)
            .widgets
            .iter()
            .find(|e| e.scope.as_deref() == Some(scope))
            .cloned()
    }

    pub(crate) fn is_open(&mut self, id: u32, group: i64) -> bool {
        self.player(id).widgets.iter().any(|e| e.group == group)
    }

    pub(crate) fn has_modal(&mut self, id: u32) -> bool {
        self.player(id).widgets.iter().any(|e| e.modal)
    }

    // ------------------------------------------------------------ InterfaceService

    fn varbit_action(&mut self, id: u32, varbit: i64, value: i64) {
        self.widget(
            id,
            json!({ "action": "set_varbit", "varbitId": varbit, "value": value }),
        );
    }

    /// `executeOpenHooks`: the dialog hooks (DialogInterfaceHooks.ts), then content's.
    pub(crate) fn open_hooks(&mut self, id: u32, group: i64, data: &Json) {
        let g = self.ids.groups;
        let continue_component = if group == g.dialog_npc || group == g.dialog_player {
            Some(5)
        } else if group == g.dialog_double_sprite {
            Some(4)
        } else {
            None
        };
        if let Some(c) = continue_component {
            self.widget(
                id,
                json!({ "action": "set_flags", "uid": (group << 16) | c, "flags": 1 }),
            );
        }
        for f in self.open_hooks.get(&group).cloned().unwrap_or_default() {
            self.defer(f, vec![json!({ "$player": id }), json!({ "data": data })]);
        }
    }

    /// `executeCloseHooks`: dialog varbit resets, the active dialog's onClose, then content's.
    pub(crate) fn close_hooks(&mut self, id: u32, group: i64, data: &Json) {
        let (g, v) = (self.ids.groups, self.ids.varbits);
        let dialog = g.dialogs().contains(&group);
        if dialog && group != g.dialog_message {
            self.varbit_action(id, v.chatmodal_unclamp.into(), 0);
            if group == g.dialog_options {
                self.varbit_action(id, v.dialog_mode.into(), 0);
            } else if group == g.skill_multi {
                self.varbit_action(id, v.busy.into(), 0);
            }
        }
        if dialog {
            self.dialog_closed(id, Some(group));
        }
        for f in self.close_hooks.get(&group).cloned().unwrap_or_default() {
            self.defer(f, vec![json!({ "$player": id }), json!({ "data": data })]);
        }
    }

    /// `triggerAndClearActiveDialogCloseHandler`.
    pub(crate) fn dialog_closed(&mut self, id: u32, group: Option<i64>) {
        let p = self.player(id);
        if p.dialog
            .as_ref()
            .is_none_or(|d| group.is_some_and(|g| g != d.group))
        {
            return;
        }
        if let Some(f) = p.dialog.take().and_then(|d| d.on_close) {
            self.defer(f, vec![]);
        }
    }

    pub(crate) fn open_chatbox_modal(
        &mut self,
        id: u32,
        group: i64,
        data: Json,
        mut o: OpenOptions,
        skip_unclamp: bool,
    ) {
        if self
            .by_scope(id, "chatbox_modal")
            .is_some_and(|e| e.group != group)
        {
            self.close_chatbox_modal(id, false);
        }
        let chatbox = self.ids.components.chatbox.uid();
        self.widget(
            id,
            json!({ "action": "set_hidden", "uid": chatbox, "hidden": false }),
        );
        let mut varbits = o.varbits.take().unwrap_or_else(|| json!({}));
        if !skip_unclamp {
            varbits[self.ids.varbits.chatmodal_unclamp.to_string()] = json!(1);
        }
        o.varbits = Some(varbits);
        o.target = Some(chatbox);
        o.kind = Some(0);
        o.modal = Some(false);
        o.scope = Some("chatbox_modal".into());
        o.data = data.clone();
        self.open(id, group, o);
    }

    pub(crate) fn close_chatbox_modal(&mut self, id: u32, silent: bool) {
        let Some(current) = self.by_scope(id, "chatbox_modal") else {
            return;
        };
        self.close_where(id, silent, |e| e.scope.as_deref() == Some("chatbox_modal"));
        if !silent {
            let chatbox = self.ids.components.chatbox.uid();
            self.widget(
                id,
                json!({ "action": "set_hidden", "uid": chatbox, "hidden": true, "phase": "close" }),
            );
        }
        self.close_hooks(id, current.group, &current.data);
    }

    /// `openModal` into the mainmodal of the player's display mode, or as the top-level
    /// interface when the player has no root.
    pub(crate) fn open_modal(&mut self, id: u32, group: i64, data: Json, mut o: OpenOptions) {
        let closed = self.close_where(id, false, |e| e.modal && e.group != group);
        for e in closed {
            self.close_hooks(id, e.group, &e.data);
        }
        let top = self.roots.get(&id).is_none_or(|&r| r == group);
        let mode = self.player(id).display_mode;
        o.target = (!top).then(|| self.ids.gameframe.uid("mainmodal", mode));
        o.kind = Some(0);
        o.modal = Some(true);
        o.scope = Some("modal".into());
        o.data = data.clone();
        self.open(id, group, o);
    }

    /// Closes the modal and any other modal mount (`openSubInterface` with `modal`).
    pub(crate) fn close_modal(&mut self, id: u32, silent: bool) {
        let is_modal = |e: &WidgetEntry| e.modal || e.scope.as_deref() == Some("modal");
        let open: Vec<WidgetEntry> = self
            .player(id)
            .widgets
            .iter()
            .filter(|e| is_modal(e))
            .cloned()
            .collect();
        for e in &open {
            self.close_hooks(id, e.group, &e.data);
        }
        self.close_where(id, silent, is_modal);
    }

    // ------------------------------------------------------------ WidgetDialogHandler

    /// `closeDialog(player, dialogId?, _, groupHint?)`.
    pub(crate) fn close_dialog(&mut self, id: u32, dialog: Option<&str>, group: Option<i64>) {
        let active = self.player(id).dialog.clone();
        if let Some(a) = &active {
            let matches_dialog = dialog.is_none_or(|d| a.id == d);
            let matches_group = group.is_none_or(|g| a.group == g);
            if !matches_dialog || !matches_group {
                return;
            }
        }
        let modal = self.by_scope(id, "chatbox_modal");
        let owned = match &active {
            Some(a) => modal.as_ref().is_some_and(|m| m.group == a.group),
            None => {
                dialog.is_none() || modal.is_some_and(|m| m.data["dialogId"].as_str() == dialog)
            }
        };
        if owned {
            self.close_chatbox_modal(id, false);
        }
        if let Some(a) = active
            && self.player(id).dialog.as_ref().map(|d| d.serial) == Some(a.serial)
        {
            self.dialog_closed(id, Some(a.group));
        }
    }

    /// The player's content session ends (logout, or a new sandbox): their scripts,
    /// inventory-option jobs and queued tasks stop and their interfaces close silently.
    pub(crate) fn end_player_session(&mut self, id: u32) {
        self.scheduler.cancel_owner(&kit_tasks::Owner::Player(id));
        self.jobs.retain(|_, job| {
            !matches!(job,
            Job::InventoryOption { player: owner, .. } if *owner == id)
        });
        self.player(id).queue.terminate_tasks();
        self.close_all_silently(id);
    }

    /// Every mount, the dialogue and the prompt close with their hooks and no packets, so
    /// content drops its state for the player.
    fn close_all_silently(&mut self, id: u32) {
        for e in self.close_where(id, true, |_| true) {
            self.close_hooks(id, e.group, &e.data);
        }
        self.dialog_closed(id, None);
        self.player(id).prompt = None;
    }

    pub(crate) fn set_dialog(&mut self, id: u32, mut d: Dialog) {
        self.dialog_serial += 1;
        d.serial = self.dialog_serial;
        self.player(id).dialog = Some(d);
    }

    /// `handleResumePauseButton`: true when the active dialog consumed the resume.
    pub(crate) fn resume_pause_button(&mut self, id: u32, widget: i64, child: i64) -> bool {
        let Some(active) = self.player(id).dialog.clone() else {
            return false;
        };
        if (widget >> 16) & 0xffff != active.group {
            return false;
        }
        if active.resume_widget.is_some_and(|w| w != widget) {
            return false;
        }
        if active.resume_child.is_some_and(|c| c != child)
            && !(active.group == self.ids.groups.dialog_message && (child == -1 || child == 65535))
        {
            return false;
        }
        if active.group == self.ids.groups.dialog_options
            && let Some(on_select) = active.on_select
        {
            // Native option replies are one-based; anything else selects nothing.
            if child < 1 || child > active.option_count {
                return true;
            }
            self.player(id).dialog = None;
            self.close_chatbox_modal(id, false);
            self.defer(on_select, vec![json!(child - 1)]);
            return true;
        }
        match active.on_continue {
            Continue::None => {}
            Continue::Close => {
                self.player(id).dialog = None;
                self.close_dialog(id, Some(&active.id), None);
            }
            Continue::Fn(f) => {
                self.player(id).dialog = None;
                self.defer(f, vec![]);
            }
        }
        true
    }

    /// What a pack's load registered, taken before a snapshot replaces this state.
    pub fn take_loaded(&mut self) -> LoadedHandles {
        LoadedHandles {
            subscriptions: std::mem::take(&mut self.subscriptions),
            next_id: self.next_id,
            scheduler: std::mem::take(&mut self.scheduler),
            jobs: std::mem::take(&mut self.jobs),
            next_job: self.next_job,
            on_terminate: std::mem::take(&mut self.on_terminate),
            open_hooks: std::mem::take(&mut self.open_hooks),
            close_hooks: std::mem::take(&mut self.close_hooks),
            widget_close: std::mem::take(&mut self.widget_close),
            hooks: std::mem::take(&mut self.hooks),
            encoders: std::mem::take(&mut self.encoders),
            trackers: std::mem::take(&mut self.trackers),
        }
    }

    /// A content epoch on another pack: every handle in the snapshot numbers the old pack's
    /// functions, which the new sandbox numbers differently, so none of them may run.
    pub fn adopt(&mut self, loaded: LoadedHandles) {
        self.subscriptions = loaded.subscriptions;
        self.next_id = self.next_id.max(loaded.next_id);
        self.scheduler = loaded.scheduler;
        self.jobs = loaded.jobs;
        self.next_job = self.next_job.max(loaded.next_job);
        self.on_terminate = loaded.on_terminate;
        self.open_hooks = loaded.open_hooks;
        self.close_hooks = loaded.close_hooks;
        self.widget_close = loaded.widget_close;
        self.hooks = loaded.hooks;
        self.encoders = loaded.encoders;
        self.deferred.clear();
        // Deadlines and nodes persist; only the callback belongs to a sandbox.
        for (name, tracker) in &mut self.trackers {
            tracker.on_expire = loaded.trackers.get(name).and_then(|t| t.on_expire);
        }
        for (name, tracker) in loaded.trackers {
            self.trackers.entry(name).or_insert(tracker);
        }
        for p in self.players.values_mut() {
            p.approach = None;
            if matches!(
                &p.interaction,
                Some(Interaction {
                    arrive: Arrive::Invoke(..),
                    ..
                })
            ) {
                p.interaction = None;
            }
        }
    }

    /// A new content epoch: drops subscriptions and walk-to callbacks on handles the old
    /// sandbox made after its load (`binding`, `f`: the new sandbox's first free ids), which
    /// the new sandbox does not have. Handles from the load mean the same in both.
    pub fn rebase(&mut self, binding: u64, f: u64) {
        self.subscriptions.retain(|s| u64::from(s.handler) < f);
        for p in self.players.values_mut() {
            if p.approach.as_ref().is_some_and(|a| {
                u64::from(a.validate) >= f
                    || u64::from(a.on_arrive) >= f
                    || a.can_arrive
                        .is_some_and(|callback| u64::from(callback) >= f)
            }) {
                p.approach = None;
            }
            if let Some(Interaction {
                arrive: Arrive::Invoke(b, _),
                ..
            }) = &p.interaction
                && u64::from(*b) > binding
            {
                p.interaction = None;
            }
        }
    }

    /// Logout: everything the player held, without close packets or hooks. Its save waits for
    /// the pipeline.
    pub(crate) fn remove_player(&mut self, id: u32) -> Option<ContentPlayer> {
        self.pending.remove(&id);
        self.actions.unregister(id);
        self.raw_mounts.remove(&id);
        self.roots.remove(&id);
        let p = self.players.remove(&id)?;
        self.logout_saves.insert(id, p.save_json());
        Some(p)
    }
}

// ---------------------------------------------------------------- broadcast

fn widget_message(action: &Json) -> Option<ServerMessage> {
    serde_json::from_value(json!({ "type": "widget", "payload": action })).ok()
}

/// `getEarlyCloseEvents`: closes that do not follow an open of the same mount this tick.
fn early_closes(widgets: &[WidgetSend]) -> Vec<bool> {
    let (mut targets, mut groups) = (BTreeSet::new(), BTreeSet::new());
    widgets
        .iter()
        .map(|w| {
            let WidgetSend::Action(a) = w else {
                return false;
            };
            let (target, group) = (a["targetUid"].as_i64(), a["groupId"].as_i64());
            match a["action"].as_str().unwrap_or("") {
                "open_sub" => {
                    targets.extend(target);
                    groups.extend(group);
                    false
                }
                "open" => {
                    groups.extend(group);
                    false
                }
                "close_sub" => !target.is_some_and(|t| targets.contains(&t)),
                "close" => !group.is_some_and(|g| groups.contains(&g)),
                "set_hidden" => a["hidden"] == json!(true) && a["phase"] == json!("close"),
                _ => false,
            }
        })
        .collect()
}

fn send_widget(
    world: &mut World,
    out: &mut Outbox,
    id: u32,
    w: &WidgetSend,
    context: &'static str,
) {
    match w {
        WidgetSend::Action(a) => match widget_message(a) {
            Some(msg) => out.send(id, context, &msg),
            None => world
                .content
                .logs
                .push(("error".into(), format!("widget event does not encode: {a}"))),
        },
        WidgetSend::Script(msg) => out.send(id, "client_script", msg),
    }
}

/// Early widget closes, vars, then skills: what goes ahead of actor sync.
pub(crate) fn flush_before_sync(world: &mut World, out: &mut Outbox) {
    let ids: Vec<u32> = world.content.pending.keys().copied().collect();
    for id in ids {
        if !world.players.get(&id).is_some_and(|p| p.connected()) {
            world.content.pending.remove(&id);
            continue;
        }
        let pending = world.content.pending.get_mut(&id).unwrap();
        let widgets = pending.widgets.clone();
        let vars = std::mem::take(&mut pending.vars);
        let skills = std::mem::take(&mut pending.skills);
        for (w, early) in widgets.iter().zip(early_closes(&widgets)) {
            if early {
                send_widget(world, out, id, w, "widget_close_event");
            }
        }
        for msg in &vars {
            let context = match msg {
                ServerMessage::Varp { .. } => "varp",
                _ => "varbit",
            };
            out.send(id, context, msg);
        }
        if !skills.is_empty() {
            out.send(id, "skill_snapshot", &skills_delta(world, id, &skills));
        }
    }
}

/// Widget opens and the rest of the widget stream, chat, misc sends, then the inventory.
pub(crate) fn flush_after_sync(world: &mut World, out: &mut Outbox) {
    for (id, pending) in std::mem::take(&mut world.content.pending) {
        for (w, early) in pending.widgets.iter().zip(early_closes(&pending.widgets)) {
            if !early {
                send_widget(world, out, id, w, "widget_event");
            }
        }
        for msg in &pending.chat {
            out.send(id, "chat_direct", msg);
        }
        for (context, msg) in &pending.misc {
            out.send(id, context, msg);
        }
        if pending.inventory
            && let Some(p) = world.players.get(&id)
        {
            let slots = p
                .record
                .inventory
                .slots
                .iter()
                .enumerate()
                .map(|(i, s)| ItemSlot {
                    slot: i as i64,
                    item_id: i64::from(s.item),
                    quantity: s.qty,
                })
                .collect();
            let msg = ServerMessage::Inventory(wire::Inventory::Snapshot { slots });
            out.send(id, "inventory_snapshot", &msg);
        }
        if pending.bank
            && let Some(p) = world.players.get(&id)
        {
            let bank = &p.record.bank;
            let slots = bank
                .slots
                .iter()
                .enumerate()
                .filter(|(_, s)| s.item >= 0 && (s.qty > 0 || s.placeholder))
                .map(|(i, s)| wire::BankSlot {
                    slot: i as i64,
                    item_id: i64::from(s.item),
                    quantity: s.qty,
                    placeholder: s.placeholder,
                    tab: Some(s.tab),
                })
                .collect();
            let msg = ServerMessage::Bank(wire::Bank::Snapshot {
                capacity: bank.capacity(),
                slots,
            });
            out.send(id, "bank_snapshot", &msg);
        }
    }
}

fn skills_delta(world: &World, id: u32, skills: &BTreeSet<usize>) -> ServerMessage {
    let p = &world.players[&id];
    let rules = &world.rules.items.skills;
    let s = &p.record.skills;
    let list = skills
        .iter()
        .filter_map(|&i| {
            let k = s.skills.get(i)?;
            Some(wire::Skill {
                id: i as i64,
                xp: k.xp / 10,
                base_level: k.base,
                virtual_level: k.virtual_level,
                boost: k.boost,
                current_level: s.current_level(rules, i),
            })
        })
        .collect();
    ServerMessage::Skills(wire::Skills::Delta {
        skills: list,
        total_level: s.total_level(),
        combat_level: world.combat_level(p),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAKE_X: i64 = 270; // the default ids' skill_multi

    /// A save's held losses under `grave` load and save back as `heldLosses`.
    #[test]
    fn held_losses_round_trip() {
        let old = json!({
            "state": {}, "quickPrayers": ["piety"],
            "grave": { "tile": [1, 2, 0], "ticks": 30, "items": [{ "itemId": 1 }] },
        });
        let mut c = ContentPlayer::default();
        c.load_save(&old);
        assert_eq!(c.held_losses.as_ref().map(|g| g.ticks), Some(30));
        let saved = c.save_json();
        assert!(saved["grave"].is_null());
        let mut again = ContentPlayer::default();
        again.load_save(&saved);
        assert_eq!(again.state, c.state);
        assert_eq!(again.held_losses, c.held_losses);
    }

    /// A declared Make-X mount with product 0 accepting resumes and an op-1 button on 3.
    fn declared() -> ContentState {
        let mut c = ContentState::default();
        let o = OpenOptions {
            declared: true,
            on_close: Some(7),
            on_resume: Some(8),
            ..OpenOptions::default()
        };
        c.open_chatbox_modal(1, MAKE_X, Json::Null, o, false);
        c.widget(1, json!({ "action": "set_flags_range", "uid": (MAKE_X << 16) | 15, "fromSlot": 0, "toSlot": 28, "flags": 1 }));
        c.widget(
            1,
            json!({ "action": "set_flags", "uid": (MAKE_X << 16) | 3, "flags": 1 << 1 }),
        );
        c.deferred.clear();
        c
    }

    #[test]
    fn ui_inputs_follow_the_declared_flags() {
        let mut c = declared();
        assert!(c.accepts_ui(1, (MAKE_X << 16) | 3, None, 1, false));
        assert!(
            !c.accepts_ui(1, (MAKE_X << 16) | 3, None, 2, false),
            "op 2 was not declared"
        );
        assert!(
            !c.accepts_ui(1, (MAKE_X << 16) | 15, Some(1), 1, false),
            "a resume-only range"
        );
        assert!(
            !c.accepts_ui(1, (MAKE_X << 16) | 16, None, 1, false),
            "an undeclared component"
        );
        assert!(
            !c.accepts_ui(1, 149 << 16, Some(3), 1, false),
            "a group that is not mounted takes nothing"
        );
        assert!(
            c.accepts_ui(1, 161 << 16, None, 1, true),
            "the gameframe root"
        );
        c.open(1, 149, OpenOptions::default());
        assert!(
            c.accepts_ui(1, 149 << 16, Some(3), 1, false),
            "an imperative mount takes ops while open"
        );
        // Zero flags withdraw the input.
        c.widget(
            1,
            json!({ "action": "set_flags", "uid": (MAKE_X << 16) | 3, "flags": 0 }),
        );
        assert!(!c.accepts_ui(1, (MAKE_X << 16) | 3, None, 1, false));
    }

    #[test]
    fn resumes_reach_the_declared_handler_only() {
        let mut c = declared();
        assert_eq!(c.resume(1, (MAKE_X << 16) | 16, 5), Resumed::Rejected);
        assert!(c.deferred.is_empty());
        assert_eq!(c.resume(1, (MAKE_X << 16) | 15, 5), Resumed::Handled);
        assert_eq!(c.deferred, vec![(8, vec![json!(15), json!(5)])]);
        assert_eq!(c.resume(1, (231 << 16) | 5, 5), Resumed::Undeclared);
    }

    #[test]
    fn every_close_of_a_mount_reports_back_once() {
        let mut c = declared();
        c.close_chatbox_modal(1, false);
        assert_eq!(c.deferred, vec![(7, vec![])]);
        assert_eq!(
            c.resume(1, (MAKE_X << 16) | 15, 5),
            Resumed::Undeclared,
            "the contract left with the mount"
        );
        // Another chatbox mount replaces it: the replaced one hears about it.
        let mut c = declared();
        c.open_chatbox_modal(1, 219, Json::Null, OpenOptions::default(), false);
        assert_eq!(c.deferred, vec![(7, vec![])]);
    }

    #[test]
    fn prompt_replies_go_to_the_open_prompt() {
        let mut c = ContentState::default();
        assert_eq!(
            c.take_prompt(1, None, PromptKind::Count),
            None,
            "nothing is open"
        );
        let first = c.open_prompt(1, PromptKind::Count, 40);
        let second = c.open_prompt(1, PromptKind::Count, 41);
        // PRO-05: the client learns each id, and its reply names it.
        let sent: Vec<_> = c.out(1).misc.iter().map(|(_, m)| m.clone()).collect();
        let prompt = |id| ServerMessage::Prompt {
            id,
            kind: ResumeKind::Count,
        };
        assert_eq!(sent, vec![prompt(first), prompt(second)]);
        assert_eq!(
            c.take_prompt(1, Some(first), PromptKind::Count),
            None,
            "a replaced prompt"
        );
        assert_eq!(
            c.take_prompt(1, None, PromptKind::Name),
            None,
            "the wrong kind"
        );
        assert_eq!(c.take_prompt(1, Some(second), PromptKind::Count), Some(41));
        assert_eq!(
            c.take_prompt(1, None, PromptKind::Count),
            None,
            "answered once"
        );
    }
}

/// Private overrides saved without their world cannot safely be assigned to the
/// player's current instance on restore, so only those are discarded; scoped
/// entries round-trip intact.
mod personal_loc_saves {
    use super::*;
    use serde::{Deserialize, Deserializer, Serializer};
    type Locs = BTreeMap<u32, BTreeMap<(i64, i64, i64, i64, i64), ServerMessage>>;

    pub fn serialize<S: Serializer>(value: &Locs, serializer: S) -> Result<S::Ok, S::Error> {
        kit_core::pairs::nested::serialize(value, serializer)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Locs, D::Error> {
        let saved = Vec::<(u32, Vec<(Vec<i64>, ServerMessage)>)>::deserialize(deserializer)?;
        let mut result = Locs::new();
        for (player, entries) in saved {
            for (key, message) in entries {
                match key.as_slice() {
                    &[world, level, x, y, layer] => {
                        result
                            .entry(player)
                            .or_default()
                            .insert((world, level, x, y, layer), message);
                    }
                    &[world, level, x, y] => {
                        let layer = match &message {
                            ServerMessage::LocChange { old_id, .. } => *old_id,
                            ServerMessage::LocAddChange { shape, .. }
                            | ServerMessage::LocDel { shape, .. } => -2 - shape,
                            _ => {
                                return Err(serde::de::Error::custom(
                                    "invalid private location message",
                                ));
                            }
                        };
                        result
                            .entry(player)
                            .or_default()
                            .insert((world, level, x, y, layer), message);
                    }
                    [_, _, _] => {} // Pre-scope checkpoint: no trustworthy world identity.
                    _ => {
                        return Err(serde::de::Error::custom(
                            "invalid private location scope key",
                        ));
                    }
                }
            }
        }
        Ok(result)
    }
}

fn is_zero_animation_request(value: &u64) -> bool {
    *value == 0
}

#[cfg(test)]
mod instance_recovery_schema_tests {
    use super::*;
    #[test]
    fn recovery_is_optional_in_old_checkpoints_and_round_trips_when_authored() {
        let instance = Instance {
            world_view: 7,
            base: (100, 200),
            template: serde_json::json!([]),
            exit: None,
            death_recovery: None,
            shared: None,
            locs: Vec::new(),
            scene: None,
        };
        let mut legacy = serde_json::to_value(&instance).unwrap();
        assert!(legacy.get("death_recovery").is_none());
        assert!(
            serde_json::from_value::<Instance>(legacy.clone())
                .unwrap()
                .death_recovery
                .is_none()
        );
        legacy["death_recovery"] = serde_json::json!({"x":3,"y":4,"level":0});
        let restored: Instance = serde_json::from_value(legacy.clone()).unwrap();
        assert_eq!(serde_json::to_value(restored).unwrap(), legacy);
    }
}
