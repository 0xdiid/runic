//! The wire schema (protocol v2): every type sent between client and server. `build.rs` reads
//! this file and generates the binary codecs, Rust (`Wire` impls) and TypeScript
//! (`packages/protocol/wire.ts`), so both ends share one definition. The serde shape is what
//! the TypeScript decoder produces and what content JSON deserializes from.
//!
//! Encoding: integers are LEB128 varints (signed ones zigzag), `u8` and `bool` one byte,
//! strings and byte arrays length-prefixed, `Option` a presence byte, lists and maps
//! count-prefixed, enums a varint variant index then the variant's fields.
//!
//! Only structs and enums with named, newtype or unit variants; field types limited to
//! integers, `bool`, `String`, `Vec`, `Option`, `Box`, `BTreeMap` and types in this file.
//! Integer `const`s become TypeScript constants of the same name.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// Object keys are strings in JSON; inside a tagged enum serde no longer parses them as ints.
fn int_keys<'de, D: serde::Deserializer<'de>>(d: D) -> Result<BTreeMap<u32, i64>, D::Error> {
    let m = BTreeMap::<String, i64>::deserialize(d)?;
    m.into_iter()
        .map(|(k, v)| k.parse().map(|k| (k, v)).map_err(serde::de::Error::custom))
        .collect()
}

// ---------------------------------------------------------------- client to server

/// One WebSocket message from the client.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum Upstream {
    /// No client sends it; it holds position 0 because journaled inputs encode variants by position.
    Hello {
        client: String,
        version: Option<String>,
    },
    /// Authenticates the connection, off the tick; not journaled.
    #[serde(rename_all = "camelCase")]
    Login {
        username: String,
        /// A wallet sign-in token (kit-server `auth::SignIn`); empty when `session_token` resumes a session, a guest logs in or `password` signs in.
        identity_token: String,
        revision: i64,
        session_token: Option<String>,
        /// The browser's guest key: a guest login, or with a sign-in token, the guest to claim.
        guest_key: Option<String>,
        /// The character token a player holding several chose from `LoginResponse::characters`.
        character: Option<u64>,
        /// A password sign-in to `username`'s account, where the game offers one (docs/SIGN-IN.md).
        password: Option<String>,
        /// With `password`: make the account `username` rather than sign in to it.
        create: bool,
    },
    /// Enters the world once logged in (mobile = 1 picks the mobile gameframe).
    #[serde(rename_all = "camelCase")]
    Handshake {
        client_type: u8,
    },
    Envelope(Envelope),
}

/// The intents of one client flush. `seq` is per session and gapless from 1.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Envelope {
    /// The earliest tick these may apply to.
    pub target_tick: u64,
    pub seq: u32,
    pub intents: Vec<Intent>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Intent {
    /// Walk to a tile; `run` overrides the run toggle for this click (ctrl-click).
    Move {
        x: i32,
        y: i32,
        run: Option<bool>,
    },
    /// Op 1..10 on an entity; the label comes from content data.
    Op {
        target: Target,
        op: u8,
        run: Option<bool>,
    },
    /// The item in an inventory slot used on a target.
    Use {
        slot: u16,
        item: i32,
        on: Target,
    },
    /// Interface component op 1..10 (`sub_op` from an op submenu).
    #[serde(rename_all = "camelCase")]
    Ui {
        widget: i64,
        op: u8,
        sub_op: Option<u8>,
        slot: Option<i64>,
        item: Option<i64>,
    },
    /// Interface closed by the player.
    Close,
    /// Answers a prompt: `prompt` is the id its `ServerMessage::Prompt` carried, so a reply to a
    /// prompt that has since been replaced is refused. 0 (a client-side dialog) answers the open
    /// prompt of that kind, if any.
    Resume {
        prompt: u32,
        value: ResumeValue,
    },
    /// A client-owned setting: one of the pack's declared preferences (`preferences.json`, a
    /// varp and the bits the client owns); any other varp is refused.
    Pref {
        varp: u32,
        value: i64,
    },
    /// `colour` 13..=20 carries a `pattern` of `colour - 12` bytes.
    Chat {
        channel: Channel,
        text: String,
        #[serde(default)]
        colour: u8,
        #[serde(default)]
        effects: u8,
        pattern: Option<Vec<u8>>,
    },
    /// The character design screen's final choice.
    Appearance {
        gender: u8,
        kits: Vec<i64>,
        colors: Vec<i64>,
    },
    Logout,
    /// An interface slot dragged onto another slot (inventory, bank, bank tabs).
    #[serde(rename_all = "camelCase")]
    Drag {
        widget: i64,
        from_slot: u16,
        to_widget: i64,
        to_slot: u16,
    },
    /// A content-declared intent; `fields` must match the pack's declared schema.
    Custom {
        name: String,
        fields: BTreeMap<String, CustomValue>,
    },
    /// Joins (by owner name), leaves or kicks from a friends chat channel.
    FriendsChat {
        action: FriendsChatAction,
        name: Option<String>,
    },
    /// Turn toward a tile; ignored while moving or interacting.
    Face {
        x: i32,
        y: i32,
    },
    /// Admin teleport, also sent by a world map click.
    Teleport {
        x: i32,
        y: i32,
        level: i32,
    },
    /// A trade screen action. Offer takes an inventory slot, remove an offer slot; accept is
    /// the current screen's accept.
    Trade {
        action: TradeAction,
        slot: Option<u16>,
        amount: Option<i64>,
    },
    /// A spell on a target. `spell` is the selected spellbook component (`group << 16 | child`)
    /// or, below 65536, a spell id.
    Cast {
        spell: i64,
        on: Target,
    },
    /// Adds, removes or ranks (`rank`, 0..=6) a friend on the friends list.
    Friend {
        action: FriendAction,
        name: String,
        rank: Option<i64>,
    },
    Ignore {
        action: IgnoreAction,
        name: String,
    },
    /// A private message to an online player.
    PrivateMessage {
        to: String,
        text: String,
    },
    /// The chat filters (CS2 `CHAT_SETFILTER`): 0 on, 1 friends, 2 off; 3 hide for public.
    /// The server applies `private` to private messages and online status.
    ChatFilter {
        public: u8,
        private: u8,
        trade: u8,
    },
    /// A line picked from the game's phrase list (quick chat, safe chat): content resolves
    /// `phrase` with its `args` to the text, so players only say what the list allows.
    PhraseChat {
        channel: Channel,
        phrase: u32,
        args: Vec<i32>,
    },
    /// A moderation action by an operator; the sender's rank authorizes it in the sim, so
    /// it is journaled and replayed like any input.
    Operator {
        action: OperatorAction,
    },
    /// Text submitted from a custom group's input node (`CustomWidgetNode::Input`); content
    /// gets it as the component's op 1 with `text`.
    UiText {
        widget: i64,
        text: String,
    },
}

/// The longest `Intent::UiText` text, in characters (the chat line's).
pub const UI_TEXT_MAX_CHARS: usize = 80;

/// Run energy units at full energy, the host API's scale (`RunEnergy` carries a percent).
pub const RUN_ENERGY_MAX: i32 = 10_000;

/// Operator actions on a player named by account. `ticks` 0 is until lifted.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum OperatorAction {
    Mute {
        target: String,
        ticks: u64,
    },
    Unmute {
        target: String,
    },
    Kick {
        target: String,
    },
    Ban {
        target: String,
        ticks: u64,
    },
    TeleportTo {
        target: String,
    },
    /// Puts `quantity` of `item` in the account's bank (an item restore).
    RestoreItem {
        target: String,
        item: i32,
        quantity: i64,
    },
    /// Replaces an offline account's save with the one it had at `tick`. Console only: the
    /// console record carries that save, so the journal holds what the rollback wrote.
    Rollback {
        target: String,
        tick: u64,
    },
    /// A new display name; the account (its save key) stays the same.
    Rename {
        target: String,
        name: String,
    },
    /// A shared loc edit for the whole world (in-world building): the swap content makes with
    /// `locs.replaceTemporary` in world scope. `new_id` 0 hides the old loc; `old_id` 0 adds one.
    Loc {
        x: i64,
        y: i64,
        level: i64,
        old_id: i64,
        old_shape: i64,
        old_rotation: i64,
        new_id: i64,
        new_shape: i64,
        new_rotation: i64,
    },
    /// Drops the shared loc edit keyed by `old_id` and `old_shape` at the tile (`locs.clearTemporary`).
    LocClear {
        x: i64,
        y: i64,
        level: i64,
        old_id: i64,
        old_shape: i64,
    },
    /// One game message to every player in the world, such as a restart warning.
    Announce {
        text: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FriendAction {
    Add,
    Remove,
    Rank,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IgnoreAction {
    Add,
    Remove,
}

/// A custom intent field value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CustomValue {
    Int(i64),
    Str(String),
    Bool(bool),
    /// A byte log (a minigame session's inputs); JSON is an array of numbers.
    Bytes(Vec<u8>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FriendsChatAction {
    Join,
    Leave,
    Kick,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Target {
    Npc {
        id: u32,
    },
    Player {
        id: u32,
    },
    Loc {
        id: i64,
        x: i32,
        y: i32,
        #[serde(default, rename = "sourceKey", skip_serializing_if = "Option::is_none")]
        source_key: Option<String>,
    },
    /// A ground item stack.
    Obj {
        id: i64,
        x: i32,
        y: i32,
    },
    /// An interface slot (item on item).
    Slot {
        widget: i64,
        slot: i64,
        item: i64,
    },
    /// An inventory slot holding `id` (spells on items).
    Item {
        slot: u16,
        id: i32,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum ResumeValue {
    /// A pause button (dialogue continue, Make-X choice).
    Pause {
        widget: i64,
        child: i64,
    },
    Count(i64),
    Name(String),
    Text(String),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    Public,
    Friends,
}

// ---------------------------------------------------------------- server to client

/// One WebSocket message from the server: the session replies, then one frame per tick.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum Downstream {
    #[serde(rename_all = "camelCase")]
    Welcome {
        tick_ms: u32,
        server_time: u64,
    },
    #[serde(rename_all = "camelCase")]
    LoginResponse {
        success: bool,
        error_code: Option<i64>,
        error: Option<String>,
        display_name: Option<String>,
        session_token: Option<String>,
        /// The characters to choose from, when `error_code` asks for a choice.
        characters: Vec<CharacterChoice>,
    },
    Frame(Frame),
}

/// `LoginResponse::error_code` values the server sends.
pub const LOGIN_WORLD_FULL: i64 = 2;
pub const LOGIN_INVALID_CREDENTIALS: i64 = 3;
pub const LOGIN_ALREADY_LOGGED_IN: i64 = 5;
pub const LOGIN_CLIENT_OUTDATED: i64 = 6;
pub const LOGIN_TOO_MANY_ATTEMPTS: i64 = 9;
pub const LOGIN_FAILED: i64 = 13;
pub const LOGIN_SERVER_UPDATING: i64 = 14;
/// The client asks the new account for a display name.
pub const LOGIN_NAME_REQUIRED: i64 = 31;
/// The client sends the player to buy a character.
pub const LOGIN_CHARACTER_REQUIRED: i64 = 32;
/// The client offers `characters` to choose from.
pub const LOGIN_CHARACTER_CHOICE: i64 = 33;

/// The longest account name, in characters, after trimming.
pub const ACCOUNT_NAME_MAX_CHARS: usize = 12;

/// WebSocket close reasons the server sends. The client does not reconnect after a logout
/// or a newer login of the same account.
pub const CLOSE_LOGOUT: &str = "logout";
pub const CLOSE_REPLACED: &str = "replaced";
pub const CLOSE_LOGIN_REQUIRED: &str = "login_required";
pub const CLOSE_CHARACTER_SOLD: &str = "character_sold";
pub const CLOSE_SHUTDOWN: &str = "shutdown";
pub const CLOSE_SERVER_FULL: &str = "server_full";

/// Player ops (`Intent::Op` on a player, OPPLAYER1..3) the engine answers.
pub const PLAYER_OP_ATTACK: u8 = 1;
pub const PLAYER_OP_TRADE: u8 = 2;
pub const PLAYER_OP_FOLLOW: u8 = 3;

/// A trade request's chat text, after the requester's name.
pub const TRADE_REQUEST_TEXT: &str = "wishes to trade with you.";

/// `raw` trimmed when it is a valid account name: 1..=[`ACCOUNT_NAME_MAX_CHARS`] of
/// `[A-Za-z0-9 _-]`. Case is kept; accounts compare lowercased.
pub fn account_name(raw: &str) -> Option<&str> {
    let n = raw.trim();
    let ok = (1..=ACCOUNT_NAME_MAX_CHARS).contains(&n.chars().count())
        && n.chars()
            .all(|c| c.is_ascii_alphanumeric() || " _-".contains(c));
    ok.then_some(n)
}

/// A character a player can log in as.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterChoice {
    pub token_id: u64,
    /// The character's name; none until someone has played it.
    pub name: Option<String>,
}

/// Everything one player learns in one tick. The client applies the sections in field order.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub tick: u64,
    /// Canonical time of the tick, epoch milliseconds.
    pub time: u64,
    pub actors: Option<Actors>,
    /// `Varp` and `Varbit`.
    pub vars: Vec<ServerMessage>,
    /// `Widget` and `RunClientScript`.
    pub ui: Vec<ServerMessage>,
    pub inventories: Vec<SlotDelta>,
    /// Locs, ground items, projectiles, sounds, music, region rebuilds, camera, minimap.
    pub world: Vec<ServerMessage>,
    /// `Chat`.
    pub chat: Vec<ServerMessage>,
    /// Player state and the rest.
    pub events: Vec<ServerMessage>,
    pub receipts: Vec<Receipt>,
}

/// The player and NPC info bitstreams, as the client's sync decoders read them.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Actors {
    pub base_x: i32,
    pub base_y: i32,
    pub local_index: u32,
    pub players: Vec<u8>,
    /// Empty when nothing changed for this viewer.
    pub npcs: Vec<u8>,
    pub npcs_large: bool,
}

/// `SlotDelta::container` of the player's inventory.
pub const INVENTORY: i64 = -1;
/// `SlotDelta::container` of the bank.
pub const BANK: i64 = -2;

/// Changed slots of one item container; `reset` clears every slot not listed first.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotDelta {
    /// `INVENTORY` (-1), `BANK` (-2) or a content item container id.
    pub container: i64,
    pub capacity: u32,
    pub reset: bool,
    pub slots: Vec<SlotItem>,
}

/// An empty slot has item -1 and quantity 0.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotItem {
    pub slot: u32,
    pub item_id: i64,
    pub quantity: i64,
    pub placeholder: bool,
    pub tab: Option<i64>,
}

/// Whether the envelope with `seq` ran, and why not.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Receipt {
    pub seq: u32,
    pub accepted: bool,
    pub reason: Option<String>,
}

// ---------------------------------------------------------------- frame messages

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Tile {
    pub x: i64,
    pub y: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct LevelTile {
    pub x: i64,
    pub y: i64,
    pub level: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum ScriptArg {
    Int(i64),
    Str(String),
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Script {
    pub script_id: i64,
    pub args: Vec<ScriptArg>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemSlot {
    pub slot: i64,
    pub item_id: i64,
    pub quantity: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankSlot {
    pub slot: i64,
    pub item_id: i64,
    pub quantity: i64,
    #[serde(default)]
    pub placeholder: bool,
    pub tab: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Skill {
    pub id: i64,
    pub xp: i64,
    pub base_level: i64,
    pub virtual_level: i64,
    pub boost: i64,
    pub current_level: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroundStack {
    pub id: i64,
    pub item_id: i64,
    pub quantity: i64,
    pub tile: LevelTile,
    pub created_tick: Option<i64>,
    pub private_until_tick: Option<i64>,
    pub expires_tick: Option<i64>,
    pub owner_id: Option<i64>,
    #[serde(default)]
    pub is_private: bool,
    pub ownership: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HandshakeAppearance {
    pub gender: Option<i64>,
    pub colors: Option<Vec<i64>>,
    pub kits: Option<Vec<i64>>,
    pub equip: Option<Vec<i64>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectileActor {
    pub kind: String,
    pub server_id: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectileEnd {
    pub tile_x: i64,
    pub tile_y: i64,
    pub plane: i64,
    pub actor: Option<ProjectileActor>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Projectile {
    pub projectile_id: i64,
    pub source: ProjectileEnd,
    pub target: ProjectileEnd,
    pub source_height: i64,
    pub end_height: i64,
    pub slope: i64,
    pub start_pos: i64,
    pub start_cycle_offset: i64,
    pub end_cycle_offset: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CombatState {
    pub weapon_category: i64,
    pub weapon_item_id: Option<i64>,
    pub auto_retaliate: bool,
    pub active_style: Option<i64>,
    pub active_prayers: Vec<String>,
    pub active_spell_id: Option<i64>,
    pub special_energy: Option<i64>,
    pub special_activated: bool,
    pub quick_prayers: Vec<String>,
    pub quick_prayers_enabled: bool,
}

/// The eleven player animation ids; `None` is sent as -1.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AnimSet {
    pub idle: Option<i64>,
    pub walk: Option<i64>,
    pub walk_back: Option<i64>,
    pub walk_left: Option<i64>,
    pub walk_right: Option<i64>,
    pub run: Option<i64>,
    pub run_back: Option<i64>,
    pub run_left: Option<i64>,
    pub run_right: Option<i64>,
    pub turn_left: Option<i64>,
    pub turn_right: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum Camera {
    Reset,
    Move {
        x: i64,
        y: i64,
        height: i64,
        #[serde(default)]
        instant: bool,
    },
    Look {
        x: i64,
        y: i64,
        height: i64,
        #[serde(default)]
        instant: bool,
    },
    #[serde(rename_all = "camelCase")]
    Shake {
        slot: i64,
        random_amplitude: i64,
        sine_amplitude: i64,
        sine_frequency: i64,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Inventory {
    Snapshot { slots: Vec<ItemSlot> },
    Slot { slot: ItemSlot },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Skills {
    #[serde(rename_all = "camelCase")]
    Snapshot {
        skills: Vec<Skill>,
        total_level: i64,
        combat_level: i64,
    },
    #[serde(rename_all = "camelCase")]
    Delta {
        skills: Vec<Skill>,
        total_level: i64,
        combat_level: i64,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Bank {
    Snapshot { capacity: i64, slots: Vec<BankSlot> },
    Slot { slot: BankSlot },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum GroundItems {
    Snapshot {
        serial: i64,
        stacks: Vec<GroundStack>,
    },
    Delta {
        serial: i64,
        upserts: Vec<GroundStack>,
        removes: Vec<i64>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum Widget {
    #[serde(rename_all = "camelCase")]
    Open {
        group_id: i64,
        #[serde(default)]
        modal: bool,
    },
    #[serde(rename_all = "camelCase")]
    Close {
        group_id: i64,
    },
    #[serde(rename_all = "camelCase")]
    SetRoot {
        group_id: i64,
        #[serde(default, deserialize_with = "int_keys")]
        varps: BTreeMap<u32, i64>,
        #[serde(default, deserialize_with = "int_keys")]
        varbits: BTreeMap<u32, i64>,
        #[serde(default)]
        hidden_uids: Vec<i64>,
        #[serde(default)]
        pre_scripts: Vec<Script>,
        #[serde(default)]
        post_scripts: Vec<Script>,
    },
    #[serde(rename_all = "camelCase")]
    OpenSub {
        target_uid: i64,
        group_id: i64,
        #[serde(rename = "type")]
        kind: i64,
        #[serde(default, deserialize_with = "int_keys")]
        varps: BTreeMap<u32, i64>,
        #[serde(default, deserialize_with = "int_keys")]
        varbits: BTreeMap<u32, i64>,
        #[serde(default)]
        hidden_uids: Vec<i64>,
        #[serde(default)]
        pre_scripts: Vec<Script>,
        #[serde(default)]
        post_scripts: Vec<Script>,
    },
    DialogAbort,
    #[serde(rename_all = "camelCase")]
    CloseSub {
        target_uid: i64,
    },
    SetText {
        uid: i64,
        #[serde(default)]
        text: String,
    },
    SetHidden {
        uid: i64,
        #[serde(default)]
        hidden: bool,
    },
    #[serde(rename_all = "camelCase")]
    SetItem {
        uid: i64,
        item_id: i64,
        quantity: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    SetNpcHead {
        uid: i64,
        npc_id: i64,
    },
    #[serde(rename_all = "camelCase")]
    SetFlagsRange {
        uid: i64,
        from_slot: i64,
        to_slot: i64,
        flags: i64,
    },
    #[serde(rename_all = "camelCase")]
    RunScript {
        script_id: i64,
        #[serde(default)]
        args: Vec<ScriptArg>,
        #[serde(default, deserialize_with = "int_keys")]
        varps: BTreeMap<u32, i64>,
        #[serde(default, deserialize_with = "int_keys")]
        varbits: BTreeMap<u32, i64>,
    },
    SetFlags {
        uid: i64,
        flags: i64,
    },
    #[serde(rename_all = "camelCase")]
    SetAnimation {
        uid: i64,
        animation_id: i64,
    },
    SetPlayerHead {
        uid: i64,
    },
    #[serde(rename_all = "camelCase")]
    SetVarbit {
        varbit_id: i64,
        value: i64,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum ServerMessage {
    #[serde(rename_all = "camelCase")]
    Destination {
        world_x: i64,
        world_y: i64,
    },
    #[serde(rename_all = "camelCase")]
    LocAddChange {
        loc_id: i64,
        tile: Tile,
        level: i64,
        shape: i64,
        rotation: i64,
    },
    LocDel {
        tile: Tile,
        level: i64,
        shape: i64,
        rotation: i64,
    },
    #[serde(rename_all = "camelCase")]
    RebuildRegion {
        region_x: i64,
        region_y: i64,
        #[serde(default)]
        force_reload: bool,
        template_chunks: Vec<Vec<Vec<i64>>>,
        xtea_keys: Vec<Vec<i64>>,
    },
    #[serde(rename_all = "camelCase")]
    Handshake {
        id: i64,
        name: Option<String>,
        appearance: Option<HandshakeAppearance>,
        chat_icons: Option<Vec<i64>>,
        chat_prefix: Option<String>,
        /// The world number (`map_world`).
        #[serde(default)]
        world: i64,
    },
    #[serde(rename_all = "camelCase")]
    Varp {
        varp_id: i64,
        value: i64,
    },
    #[serde(rename_all = "camelCase")]
    Varbit {
        varbit_id: i64,
        value: i64,
    },
    #[serde(rename_all = "camelCase")]
    ItemContainer {
        container_id: i64,
        capacity: i64,
        slots: Vec<ItemSlot>,
    },
    Inventory(Inventory),
    Skills(Skills),
    RunEnergy {
        percent: i64,
        #[serde(default)]
        running: bool,
    },
    #[serde(rename_all = "camelCase")]
    Chat {
        message_type: String,
        text: String,
        from: Option<String>,
        prefix: Option<String>,
        player_id: Option<i64>,
        chat_type: Option<i64>,
        /// The sender's player type, for the crown before `from` (friends chat, private).
        player_type: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    Sound {
        sound_id: i64,
        x: Option<i64>,
        y: Option<i64>,
        level: Option<i64>,
        loops: Option<i64>,
        delay: Option<i64>,
        radius: Option<i64>,
        attenuation: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    PlayJingle {
        jingle_id: i64,
        delay: Option<i64>,
    },
    #[serde(rename_all = "camelCase")]
    PlaySong {
        track_id: i64,
        fade_out_delay: Option<i64>,
        fade_out_duration: Option<i64>,
        fade_in_delay: Option<i64>,
        fade_in_duration: Option<i64>,
    },
    #[serde(rename = "runClientScript", rename_all = "camelCase")]
    RunClientScript {
        script_id: i64,
        #[serde(default)]
        args: Vec<ScriptArg>,
    },
    Bank(Bank),
    GroundItems(GroundItems),
    Projectiles {
        #[serde(default)]
        list: Vec<Projectile>,
    },
    #[serde(rename_all = "camelCase")]
    LocChange {
        old_id: i64,
        new_id: i64,
        tile: Tile,
        level: i64,
        old_rotation: Option<i64>,
        new_rotation: Option<i64>,
        new_tile: Option<Tile>,
        new_shape: Option<i64>,
        source_key: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    LocAnim {
        loc_id: i64,
        tile: Tile,
        level: i64,
        shape: i64,
        rotation: i64,
        anim_id: i64,
        world_view_id: Option<i64>,
        #[serde(default)]
        persistent: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source_key: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        clock: Option<LocAnimationClock>,
    },
    MinimapState {
        state: i64,
    },
    Camera(Camera),
    Combat(CombatState),
    Anim(AnimSet),
    LogoutResponse {
        #[serde(default)]
        success: bool,
        reason: Option<String>,
    },
    Widget(Widget),
    #[serde(rename_all = "camelCase")]
    Notification {
        kind: Option<String>,
        title: Option<String>,
        message: Option<String>,
        item_id: i64,
        quantity: i64,
        duration_ms: i64,
    },
    /// A spot graphic on a tile (`playLocGraphic`); `delay` is in client cycles.
    #[serde(rename_all = "camelCase")]
    Spot {
        spot_id: i64,
        tile: LevelTile,
        height: Option<i64>,
        delay: Option<i64>,
    },
    /// The friends chat channel the player is in (`FriendsChatSnapshot`); none after leaving.
    /// Also the friends and ignore lists.
    FriendsChat {
        channel: Option<FriendsChannel>,
        #[serde(default)]
        friends: Vec<FriendEntry>,
        #[serde(default)]
        ignores: Vec<IgnoreEntry>,
    },
    Trade(Trade),
    /// The pack's custom item definitions (`custom-items.json`), sent on entry.
    CustomItems {
        items: Vec<CustomItem>,
    },
    /// The pack's custom interface groups (`custom-widgets.json`), sent on entry.
    CustomWidgets {
        groups: Vec<CustomWidgetGroup>,
    },
    /// Leaving an instance: back to the normal map around this chunk.
    #[serde(rename_all = "camelCase")]
    RebuildNormal {
        region_x: i64,
        region_y: i64,
    },
    /// The gamemode's client datasets (`client-data.json`), sent on entry: cache struct and
    /// enum overrides for its interfaces, and loc and terrain changes to the map. kit-server
    /// leaves out struct params the cache already holds with the same value.
    #[serde(rename_all = "camelCase")]
    ClientData {
        #[serde(default)]
        structs: Vec<ClientStruct>,
        #[serde(default)]
        enums: Vec<ClientEnum>,
        #[serde(default)]
        loc_changes: Vec<WorldLocChange>,
        #[serde(default)]
        loc_spawns: Vec<WorldLocSpawn>,
        #[serde(default)]
        terrain: Vec<TerrainOverride>,
    },
    /// The pack's gameframe (`client-layout.json`), sent on entry: the toplevel root per
    /// display mode and the chatbox input line, so the client names no gameframe ids itself.
    #[serde(rename_all = "camelCase")]
    ClientLayout {
        roots: Vec<LayoutRoot>,
        chat_input: LayoutComponent,
    },
    /// The pack's appearance block layout (`rules.appearanceSchema`), sent on entry so the
    /// client decodes player appearance with the table the engine encodes it with.
    AppearanceSchema(AppearanceSchema),
    /// A pack-declared message (`custom-messages.json`); the engine checks `fields` against the
    /// schema before it is sent, and the client routes it to the handler registered for `name`.
    Custom {
        name: String,
        fields: BTreeMap<String, CustomData>,
    },
    /// Clears the client's loc changes in the 8x8 zone at (`zone_x` * 8, `zone_y` * 8) on
    /// `level`; the zone's current loc messages follow.
    #[serde(rename_all = "camelCase")]
    ZoneReset {
        zone_x: i64,
        zone_y: i64,
        level: i64,
    },
    /// `SET_PLAYER_OP`: the right-click option `index` (1 to 8) on other players; `None`
    /// removes it. `priority` puts it above Walk here.
    PlayerOp {
        index: i64,
        text: Option<String>,
        priority: bool,
    },
    /// A script now waits on a prompt of this kind: the reply's `Intent::Resume` names `id`.
    Prompt {
        id: u32,
        kind: ResumeKind,
    },
    /// Loads a world entity's scene (a boat); `board` also puts the local player in its world
    /// view (an observer's scene does not). `world_x`/`world_y` anchor its local frame: a pose
    /// at that tile (x 128) is at home.
    #[serde(rename_all = "camelCase")]
    RebuildWorldentity {
        entity_index: i64,
        config_id: i64,
        size_x: i64,
        size_z: i64,
        zone_x: i64,
        zone_z: i64,
        region_x: i64,
        region_y: i64,
        #[serde(default)]
        force_reload: bool,
        template_chunks: Vec<Vec<Vec<i64>>>,
        xtea_keys: Vec<Vec<i64>>,
        build_areas: Vec<WorldEntityBuildArea>,
        extra_locs: Vec<WorldEntityLoc>,
        /// Complete template overrides in deck coordinates, replaced on every rebuild.
        #[serde(default)]
        template_loc_changes: Vec<WorldLocChange>,
        extra_npcs: Vec<WorldEntityNpc>,
        world_x: i64,
        world_y: i64,
        base_plane: i64,
        board: bool,
    },
    /// The per-tick world entity list: the first `old_count` entities the client had, each
    /// updated (0 gone, 1 unchanged, 2 moved smoothly, 3 set), then the new ones.
    #[serde(rename_all = "camelCase")]
    WorldentityInfo {
        old_count: i64,
        old_updates: Vec<WorldEntityUpdate>,
        new_spawns: Vec<WorldEntitySpawn>,
    },
}

/// A world entity pose in fine units (128 a tile); orientation 0..2047.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorldEntityPose {
    pub x: i64,
    pub y: i64,
    pub z: i64,
    pub orientation: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldEntityMask {
    pub animation_id: Option<i64>,
    pub sequence_frame: Option<i64>,
    pub action_mask: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldEntityUpdate {
    pub update_type: i64,
    /// The change from the last pose sent.
    pub position_delta: Option<WorldEntityPose>,
    pub mask: Option<WorldEntityMask>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldEntitySpawn {
    pub entity_index: i64,
    pub size_x: i64,
    pub size_z: i64,
    pub config_id: i64,
    pub draw_mode: i64,
    pub position: WorldEntityPose,
    pub mask: Option<WorldEntityMask>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldEntityBuildArea {
    pub source_base_x: i64,
    pub source_base_y: i64,
    pub dest_base_x: i64,
    pub dest_base_y: i64,
    pub planes: i64,
    pub rotation: i64,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WorldEntityLoc {
    #[serde(default, rename = "sourceKey", skip_serializing_if = "Option::is_none")]
    pub source_key: Option<String>,
    pub id: i64,
    pub x: i64,
    pub y: i64,
    pub level: i64,
    pub shape: i64,
    pub rotation: i64,
}

// Debug output feeds native deterministic roots; an unset `source_key` is left out so
// those roots stay stable.
impl std::fmt::Debug for WorldEntityLoc {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut out = f.debug_struct("WorldEntityLoc");
        out.field("id", &self.id)
            .field("x", &self.x)
            .field("y", &self.y)
            .field("level", &self.level)
            .field("shape", &self.shape)
            .field("rotation", &self.rotation);
        if let Some(name) = &self.source_key {
            out.field("source_key", name);
        }
        out.finish()
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct WorldEntityNpc {
    pub id: i64,
    pub x: i64,
    pub y: i64,
    pub level: i64,
}

/// The kind of value a prompt waits for (the `ResumeValue` it takes).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResumeKind {
    Count,
    Name,
    Text,
}

/// A custom message field value: a primitive, a list or a record (absent fields are omitted).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum CustomData {
    Bool(bool),
    Int(i64),
    Str(String),
    List(Vec<CustomData>),
    Record(BTreeMap<String, CustomData>),
}

// ---------------------------------------------------------------- client data

/// Params over a cache struct (or a new one): each answers `struct_param` before the cache.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ClientStruct {
    pub id: i64,
    pub params: Vec<StructParam>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct StructParam {
    pub param: i64,
    pub int: Option<i64>,
    pub text: Option<String>,
}

/// `prepend` takes the keys from `first_key` on and moves the cache entries after them;
/// cache entries whose value is in `remove` drop out. With `replace`, no cache entry is kept:
/// the enum is `prepend` from `first_key`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientEnum {
    pub id: i64,
    pub first_key: i64,
    pub prepend: Vec<i64>,
    #[serde(default)]
    pub remove: Vec<i64>,
    #[serde(default)]
    pub replace: bool,
}

/// A map loc replaced, turned or moved (`matchType`/`matchRotation` narrow which).
/// In entity template snapshots, oldId 0 declares final spawn geometry;
/// matchType gives its shape and newRotation its orientation before bridge projection.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldLocChange {
    pub old_id: i64,
    pub new_id: i64,
    pub x: i64,
    pub y: i64,
    pub level: i64,
    pub new_rotation: Option<i64>,
    pub move_to_x: Option<i64>,
    pub move_to_y: Option<i64>,
    pub match_type: Option<i64>,
    pub match_rotation: Option<i64>,
    /// Authored identity of a composed entity-template spawn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_key: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldLocSpawn {
    pub loc_id: i64,
    pub x: i64,
    pub y: i64,
    pub level: i64,
    pub shape: i64,
    pub rotation: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerrainOverride {
    pub x: i64,
    pub y: i64,
    pub level: i64,
    pub underlay: Option<i64>,
    pub overlay: Option<i64>,
    pub shape: Option<i64>,
    pub rotation: Option<i64>,
    pub render_flags: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendsChannel {
    pub name: String,
    pub owner: String,
    pub min_kick_rank: i64,
    pub local_rank: i64,
    pub members: Vec<FriendsChatMember>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FriendsChatMember {
    pub name: String,
    pub world: i64,
    pub rank: i64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FriendEntry {
    pub name: String,
    pub previous_name: String,
    /// 0 when offline.
    pub world: i64,
    pub rank: i64,
    pub is_online: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreEntry {
    pub name: String,
    pub previous_name: String,
}

// ---------------------------------------------------------------- trade

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TradeAction {
    Offer,
    Remove,
    Accept,
    Decline,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TradeStage {
    Offer,
    Confirm,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TradeParty {
    pub player_id: Option<i64>,
    pub name: Option<String>,
    pub offers: Vec<ItemSlot>,
    #[serde(default)]
    pub accepted: bool,
    #[serde(default)]
    pub confirm_accepted: bool,
}

/// TradeManager.ts payloads, as the client's `TradeServerPayload`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Trade {
    #[serde(rename_all = "camelCase")]
    Request {
        from_id: i64,
        from_name: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Open {
        session_id: String,
        stage: TradeStage,
        #[serde(rename = "self")]
        mine: TradeParty,
        other: TradeParty,
        info: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Update {
        session_id: String,
        stage: TradeStage,
        #[serde(rename = "self")]
        mine: TradeParty,
        other: TradeParty,
        info: Option<String>,
    },
    Close {
        reason: Option<String>,
    },
}

// ---------------------------------------------------------------- custom items

/// A pack item beyond the cache (`CustomItemDefinition`); the client builds its `ObjType` from
/// `base_item_id` with `obj_type` over it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomItem {
    pub id: i64,
    pub base_item_id: Option<i64>,
    pub obj_type: CustomObjType,
}

/// The `CustomObjTypeProps` the client applies; unset fields keep the base item's.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomObjType {
    pub name: Option<String>,
    pub examine: Option<String>,
    pub model: Option<i64>,
    pub recolor_from: Option<Vec<i64>>,
    pub recolor_to: Option<Vec<i64>>,
    pub retexture_from: Option<Vec<i64>>,
    pub retexture_to: Option<Vec<i64>>,
    pub ground_actions: Option<Vec<Option<String>>>,
    pub inventory_actions: Option<Vec<Option<String>>>,
    pub stackability: Option<i64>,
    pub is_tradable: Option<bool>,
    pub is_members: Option<bool>,
    pub price: Option<i64>,
}

// ---------------------------------------------------------------- custom widgets

/// A custom interface group (`WidgetSchemaGroup` in `packages/kit/src/widgets.ts`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomWidgetGroup {
    pub group_id: i64,
    /// Parents before children; a node names its parent by component id.
    pub nodes: Vec<CustomWidgetNode>,
}

/// `WidgetSchemaNode`: the shared box (id, parent, position and size modes, hidden, ops), then
/// the kind's own fields. The wire has no flatten, so each kind lists the box; `width` is `w`
/// (the codecs' writer is `w`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum CustomWidgetNode {
    Layer {
        id: i64,
        parent: Option<i64>,
        x: Option<i64>,
        y: Option<i64>,
        #[serde(rename = "w")]
        width: Option<i64>,
        h: Option<i64>,
        x_mode: Option<i64>,
        y_mode: Option<i64>,
        w_mode: Option<i64>,
        h_mode: Option<i64>,
        hidden: Option<bool>,
        ops: Option<Vec<String>>,
        scroll: Option<Vec<i64>>,
        no_click_through: Option<bool>,
    },
    Rect {
        id: i64,
        parent: Option<i64>,
        x: Option<i64>,
        y: Option<i64>,
        #[serde(rename = "w")]
        width: Option<i64>,
        h: Option<i64>,
        x_mode: Option<i64>,
        y_mode: Option<i64>,
        w_mode: Option<i64>,
        h_mode: Option<i64>,
        hidden: Option<bool>,
        ops: Option<Vec<String>>,
        color: i64,
        filled: Option<bool>,
        opacity: Option<i64>,
        hover_color: Option<i64>,
    },
    Text {
        id: i64,
        parent: Option<i64>,
        x: Option<i64>,
        y: Option<i64>,
        #[serde(rename = "w")]
        width: Option<i64>,
        h: Option<i64>,
        x_mode: Option<i64>,
        y_mode: Option<i64>,
        w_mode: Option<i64>,
        h_mode: Option<i64>,
        hidden: Option<bool>,
        ops: Option<Vec<String>>,
        text: Option<String>,
        font: i64,
        color: i64,
        shadow: Option<bool>,
        align: Option<Vec<i64>>,
        line_height: Option<i64>,
    },
    Graphic {
        id: i64,
        parent: Option<i64>,
        x: Option<i64>,
        y: Option<i64>,
        #[serde(rename = "w")]
        width: Option<i64>,
        h: Option<i64>,
        x_mode: Option<i64>,
        y_mode: Option<i64>,
        w_mode: Option<i64>,
        h_mode: Option<i64>,
        hidden: Option<bool>,
        ops: Option<Vec<String>>,
        sprite: i64,
        tiled: Option<bool>,
    },
    Item {
        id: i64,
        parent: Option<i64>,
        x: Option<i64>,
        y: Option<i64>,
        #[serde(rename = "w")]
        width: Option<i64>,
        h: Option<i64>,
        x_mode: Option<i64>,
        y_mode: Option<i64>,
        w_mode: Option<i64>,
        h_mode: Option<i64>,
        hidden: Option<bool>,
        ops: Option<Vec<String>>,
        item: Option<i64>,
        quantity: Option<i64>,
        quantity_mode: Option<i64>,
        outline: Option<i64>,
        shadow: Option<i64>,
    },
    Model {
        id: i64,
        parent: Option<i64>,
        x: Option<i64>,
        y: Option<i64>,
        #[serde(rename = "w")]
        width: Option<i64>,
        h: Option<i64>,
        x_mode: Option<i64>,
        y_mode: Option<i64>,
        w_mode: Option<i64>,
        h_mode: Option<i64>,
        hidden: Option<bool>,
        ops: Option<Vec<String>>,
        model: i64,
        zoom: Option<i64>,
        rotation: Option<Vec<i64>>,
    },
    /// A one-line text field: a click focuses it, Enter sends `Intent::UiText`.
    Input {
        id: i64,
        parent: Option<i64>,
        x: Option<i64>,
        y: Option<i64>,
        #[serde(rename = "w")]
        width: Option<i64>,
        h: Option<i64>,
        x_mode: Option<i64>,
        y_mode: Option<i64>,
        w_mode: Option<i64>,
        h_mode: Option<i64>,
        hidden: Option<bool>,
        ops: Option<Vec<String>>,
        font: i64,
        color: i64,
        text: Option<String>,
        placeholder: Option<String>,
        max_length: Option<i64>,
        shadow: Option<bool>,
    },
}

// ---------------------------------------------------------------- client layout

/// One toplevel interface and what the client derives from it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutRoot {
    pub group: i64,
    /// The display mode this root serves (OSRS: fixed 0, resizable 1, list 2, fullscreen 3, mobile 4).
    pub display_mode: i64,
    /// Varc 170 while this root is open: its index into enum 185, which picks the tab widgets.
    pub tabs_enum_index: i64,
    /// The enum script 914 reads to switch this root's tabs.
    pub tabs_enum: i64,
    /// The child that holds notification_display, when the root has one.
    pub notifications_child: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LayoutComponent {
    pub group: i64,
    pub child: i64,
}

// ---------------------------------------------------------------- appearance

/// The player appearance block's layout. The OSRS table is the default
/// (`players::AppearanceSchema::osrs`); a pack declares its own in `rules.appearanceSchema`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppearanceSchema {
    /// The wire slots in order (written twice, as the primary and secondary arrays).
    pub slots: Vec<AppearanceSlot>,
    /// Body types a design may pick (`Appearance::gender` is below this).
    pub genders: u8,
    /// Body kits in a design (`Appearance::kits`).
    pub kits: u16,
    /// Colour bytes in a design (`Appearance::colors`).
    pub colors: u16,
    /// The head icon bytes leading the block, in wire order.
    pub head_icons: Vec<HeadIcon>,
    /// The equipment slot whose worn ammo id and quantity trail the block.
    pub ammo_slot: Option<u16>,
    /// The equipment slot whose stack quantity trails the block.
    pub weapon_slot: Option<u16>,
    /// What a slot's u16 adds to a kit id and an item id; `None` is OSRS (256, 512).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot_bases: Option<SlotBases>,
    /// The body recolours the colour bytes pick from, applied in order; `None` is OSRS's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recolors: Option<Vec<BodyRecolor>>,
}

/// Colour byte `color` picks `to[byte]` to replace the kit models' `from` HSL (ignored past the end).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BodyRecolor {
    pub color: u16,
    pub from: u16,
    pub to: Vec<u16>,
}

/// A slot's value is `kit + kit` or `item + item`; 0 in its high byte is an empty slot, so
/// `kit` is at least 256, kit ids stay below `item - kit` and item ids below `65536 - item`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SlotBases {
    pub kit: u16,
    pub item: u16,
}

/// One wire slot: the worn item in `equip` shows there, else body kit `kit`, else nothing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppearanceSlot {
    pub equip: Option<u16>,
    pub kit: Option<u16>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HeadIcon {
    Skull,
    Prayer,
}

/// Persisted request identity and elapsed simulation time for location animation replay.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocAnimationClock {
    pub request_id: String,
    pub started_tick: u64,
    pub elapsed_ms: u64,
}
