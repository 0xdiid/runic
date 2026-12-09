//! Player info (GPI) for one recipient (`network/encoding/PlayerPacketEncoder.ts` with
//! `PlayerSyncSession.ts` and `AppearanceEncoder.ts`): the four local/external passes with skip
//! counts, adds capped per cycle, then the update blocks.

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};

use crate::actor::{
    self, BarHistory, BarInput, ColorOverride, HealthBar, Hit, HitsplatEvent, Spot, SpotAnimEvent,
};
use crate::buf::{BitWriter, Writer, cp1252};
use crate::huffman::Huffman;
use crate::wire::AnimSet;
pub use crate::wire::{AppearanceSchema, AppearanceSlot, HeadIcon};

const MAX_LOCAL: usize = 255;

const FORCED_CHAT: u32 = 0x01;
const FACE_DIR: u32 = 0x02;
const APPEARANCE: u32 = 0x04;
const ANIMATION: u32 = 0x08;
const PUBLIC_CHAT: u32 = 0x10;
const HIT: u32 = 0x20;
const FACE_ENTITY: u32 = 0x40;
const COLOR_OVERRIDE: u32 = 0x200;
const FORCE_MOVEMENT: u32 = 0x400;
const MOVEMENT_TYPE: u32 = 0x1000;
/// This frame's movement speed: a near teleport with it set glides instead of snapping.
const MOVEMENT_FLAG: u32 = 0x2000;
const EXT_PUBLIC_CHAT: u32 = 0x8000;
const SPOT_ANIM: u32 = 0x10000;

/// Chunk hop directions NW, N, NE, W, E, SW, S, SE (`CHUNK_DIRECTION_DELTAS`).
const CHUNK_DIRS: [(i64, i64); 8] = [
    (-1, -1),
    (0, -1),
    (1, -1),
    (-1, 0),
    (1, 0),
    (-1, 1),
    (0, 1),
    (1, 1),
];
/// Walk direction deltas indexed by `MovementDirection` (SW, S, SE, W, E, NW, N, NE).
const DIR_DELTA: [(i64, i64); 8] = [
    (-1, -1),
    (0, -1),
    (1, -1),
    (-1, 0),
    (1, 0),
    (-1, 1),
    (0, 1),
    (1, 1),
];

/// Player ids are small: one multiply spreads them for the table at a fraction of SipHash's cost.
#[derive(Default)]
struct IdHash(u64);

impl std::hash::Hasher for IdHash {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(u64::from(b));
        }
    }

    fn write_u64(&mut self, v: u64) {
        self.0 = (self.0 ^ v).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }

    fn write_i64(&mut self, v: i64) {
        self.write_u64(v as u64);
    }
}

type IdMap<V> = HashMap<i64, V, std::hash::BuildHasherDefault<IdHash>>;

/// Per-recipient state carried between frames (`PlayerSyncSession`).
#[derive(serde::Serialize, serde::Deserialize)]
pub struct PlayerSyncSession {
    pub base_tile_x: i64,
    pub base_tile_y: i64,
    update_flags: Vec<u8>,
    players: Vec<i64>,
    empty: Vec<i64>,
    regions: Vec<i32>,
    last_interaction: IdMap<i64>,
    last_appearance_hash: IdMap<u32>,
    last_known_tiles: IdMap<(i64, i64, i64)>,
    last_movement_type: IdMap<i64>,
    last_bars: IdMap<BarHistory>,
}

impl Default for PlayerSyncSession {
    fn default() -> Self {
        Self {
            base_tile_x: -1,
            base_tile_y: -1,
            update_flags: vec![0; PLAYER_INDICES],
            players: Vec::new(),
            empty: Vec::new(),
            regions: vec![0; PLAYER_INDICES],
            last_interaction: IdMap::default(),
            last_appearance_hash: IdMap::default(),
            last_known_tiles: IdMap::default(),
            last_movement_type: IdMap::default(),
            last_bars: IdMap::default(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HeadIcons {
    pub prayer: Option<i64>,
    pub skull: Option<i64>,
}

/// `PlayerAppearance`; `equip` and `equip_qty` are indexed by equipment slot.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Appearance {
    /// Presentation override; equipment and actor identity remain the player's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub npc_type_id: Option<i64>,
    pub gender: i64,
    pub colors: Option<Vec<i64>>,
    pub kits: Option<Vec<i64>>,
    pub equip: Option<Vec<i64>>,
    pub equip_qty: Option<Vec<i64>>,
    pub head_icons: Option<HeadIcons>,
}

// Debug output feeds state roots; an unset `npc_type_id` is left out so those roots stay stable.
impl std::fmt::Debug for Appearance {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut d = f.debug_struct("Appearance");
        d.field("gender", &self.gender)
            .field("colors", &self.colors)
            .field("kits", &self.kits)
            .field("equip", &self.equip)
            .field("equip_qty", &self.equip_qty)
            .field("head_icons", &self.head_icons);
        if let Some(id) = self.npc_type_id {
            d.field("npc_type_id", &id);
        }
        d.finish()
    }
}

/// A player as the world holds it this tick (`liveById`).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LivePlayer {
    pub id: i64,
    /// Sub-tile coordinates (tile * 128 + 64).
    pub x: i64,
    pub y: i64,
    pub level: i64,
    pub running: bool,
    pub world_view_id: i64,
    /// The world view of the player's private instance, if any.
    pub instance_world_view_id: Option<i64>,
    pub hp: i64,
    pub hp_max: i64,
    pub health_bar_def: i64,
    /// Width of `health_bar_def`, 1..=255.
    pub health_bar_width: i64,
    pub combat_level: i64,
    pub skill_total: i64,
    pub hidden: bool,
}

/// A player's view snapshot (`PlayerViewSnapshot`), appearance and anims already resolved.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlayerView {
    pub id: i64,
    pub x: i64,
    pub y: i64,
    pub level: i64,
    pub running: bool,
    pub appearance: Option<Appearance>,
    pub appearance_dirty: bool,
    pub name: Option<String>,
    pub anim: Option<AnimSet>,
    pub interaction_dirty: bool,
    pub snap: bool,
    pub world_view_id: Option<i64>,
}

/// A movement step record; `From<kit_world::StepRecord>` fills it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Step {
    pub x: i64,
    pub y: i64,
    pub level: i64,
    /// Network direction 0-7; `None` for a turn in place.
    pub direction: Option<i64>,
    /// 0 slow, 1 walk, 2 run.
    pub traversal: Option<i64>,
    pub running: bool,
}

impl From<&kit_world::StepRecord> for Step {
    fn from(s: &kit_world::StepRecord) -> Self {
        Self {
            x: s.x as i64,
            y: s.y as i64,
            level: s.level as i64,
            direction: s.direction.map(i64::from),
            traversal: Some(s.traversal as i64),
            running: s.running,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ForcedChat {
    pub target_id: i64,
    pub text: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ForcedMovement {
    pub target_id: i64,
    pub start_delta_x: i64,
    pub start_delta_y: i64,
    pub end_delta_x: i64,
    pub end_delta_y: i64,
    /// Server ticks.
    pub start_cycle: i64,
    pub end_cycle: i64,
    pub direction: i64,
}

/// A public chat line.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PublicChat {
    pub player_id: Option<i64>,
    pub text: Option<String>,
    pub player_type: Option<i64>,
    pub color_id: Option<i64>,
    pub effect_id: Option<i64>,
    pub auto_chat: bool,
    pub pattern: Option<Vec<i64>>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SeqUpdate {
    pub seq_id: i64,
    pub delay: i64,
}

/// Everything one tick contributes to player info (`PlayerTickFrameData`).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PlayerFrame {
    pub tick: i64,
    pub tick_ms: i64,
    pub players: Vec<LivePlayer>,
    pub views: Vec<PlayerView>,
    pub steps: BTreeMap<i64, Vec<Step>>,
    pub hitsplats: Vec<HitsplatEvent>,
    pub forced_chats: Vec<ForcedChat>,
    pub forced_movements: Vec<ForcedMovement>,
    pub spot_animations: Vec<SpotAnimEvent>,
    pub chat_messages: Vec<PublicChat>,
    pub pending_sequences: BTreeMap<i64, SeqUpdate>,
    pub interaction_indices: BTreeMap<i64, i64>,
    pub pending_face_dirs: BTreeMap<i64, i64>,
    pub color_overrides: BTreeMap<i64, ColorOverride>,
    /// `None` is [`AppearanceSchema::osrs`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub appearance_schema: Option<AppearanceSchema>,
    /// `None` is [`SyncLimits::default`].
    #[serde(skip_serializing_if = "Option::is_none")]
    pub limits: Option<SyncLimits>,
    /// Built by the frame's first `encode`; leave it empty and don't change the frame after.
    #[serde(skip)]
    pub shared: OnceLock<PlayerFrameShared>,
}

/// What player info sends every viewer alike, built once a tick: the update blocks that don't
/// depend on the viewer (chat Huffman-coded once), and each view's appearance and movement.
#[derive(Clone, Debug, Default)]
pub struct PlayerFrameShared {
    /// Slot table into `players`.
    live: Vec<Option<usize>>,
    /// Slot table of the viewer-independent blocks.
    blocks: Vec<Info<'static>>,
    /// Slot table into `views`, the last view of each id.
    view_slots: Vec<Option<usize>>,
    /// By position in `views`.
    views: Vec<SharedView>,
}

#[derive(Clone, Debug)]
struct SharedView {
    hash: u32,
    appearance: Vec<u8>,
    movement: Movement,
}

impl PlayerFrameShared {
    fn new(frame: &PlayerFrame, huffman: Option<&Huffman>) -> Self {
        static OSRS: std::sync::LazyLock<AppearanceSchema> =
            std::sync::LazyLock::new(AppearanceSchema::osrs);
        let schema = frame.appearance_schema.as_ref().unwrap_or(&OSRS);
        let cycles = actor::cycles_per_tick(frame.tick_ms);
        let slot = |id: i64| usize::try_from(id).ok().filter(|&i| i < PLAYER_INDICES);
        let mut live = vec![None; PLAYER_INDICES];
        for (i, p) in frame.players.iter().enumerate() {
            if let Some(s) = slot(p.id) {
                live[s] = Some(i);
            }
        }
        let mut blocks: Vec<Info<'static>> = Vec::new();
        blocks.resize_with(PLAYER_INDICES, Info::default);
        fn mark<'b>(
            blocks: &'b mut [Info<'static>],
            id: i64,
            mask: u32,
        ) -> Option<&'b mut Info<'static>> {
            let e = blocks.get_mut(usize::try_from(id).ok()?)?;
            e.mask |= mask;
            Some(e)
        }
        for (&id, seq) in &frame.pending_sequences {
            if let Some(e) = mark(&mut blocks, id, ANIMATION) {
                e.anim = Some(seq.clone());
            }
        }
        for (&id, &dir) in &frame.pending_face_dirs {
            if let Some(e) = mark(&mut blocks, id, FACE_DIR) {
                e.face_dir = dir & 2047;
            }
        }
        for fm in &frame.forced_movements {
            if let Some(e) = mark(&mut blocks, fm.target_id, FORCE_MOVEMENT) {
                e.forced_movement = Some(fm.clone());
            }
        }
        for fc in frame.forced_chats.iter().filter(|f| !f.text.is_empty()) {
            if let Some(e) = mark(&mut blocks, fc.target_id, FORCED_CHAT) {
                e.forced_chat = fc.text.clone();
            }
        }
        for ev in &frame.spot_animations {
            let Some(id) = ev.player_id else { continue };
            if let Some(spot) = ev.spot(cycles)
                && let Some(e) = mark(&mut blocks, id, SPOT_ANIM)
            {
                e.spots.push(spot);
            }
        }
        for (&id, co) in frame.color_overrides.iter().filter(|(_, co)| co.amount > 0) {
            if let Some(e) = mark(&mut blocks, id, COLOR_OVERRIDE) {
                e.color = Some(co.clone());
            }
        }
        for msg in &frame.chat_messages {
            let id = msg.player_id.unwrap_or(-1);
            let text = msg.text.as_deref().unwrap_or_default();
            if text.is_empty() {
                continue;
            }
            let color = msg.color_id.map_or(0, |c| c & 0xff);
            let effect = msg.effect_id.map_or(0, |e| e & 0xff);
            let extra_len = if (13..=20).contains(&color) {
                color - 12
            } else {
                0
            };
            let flag = if extra_len > 0 {
                EXT_PUBLIC_CHAT
            } else {
                PUBLIC_CHAT
            };
            let Some(entry) = mark(&mut blocks, id, flag) else {
                continue;
            };
            entry.chat = Some(Chat {
                packed: (color << 8) | effect,
                player_type: msg.player_type.filter(|&t| t >= 0).map_or(0, |t| t & 0xff),
                auto: msg.auto_chat,
                payload: huffman_chat(text, huffman),
                extra: msg
                    .pattern
                    .as_ref()
                    .filter(|_| extra_len > 0)
                    .map(|p| p.iter().map(|&v| v as u8).collect()),
            });
        }
        let mut view_slots = vec![None; PLAYER_INDICES];
        let views = (frame.views.iter().enumerate())
            .map(|(i, v)| {
                if let Some(s) = slot(v.id) {
                    view_slots[s] = Some(i);
                }
                let l = slot(v.id).and_then(|s| live[s]).map(|i| &frame.players[i]);
                SharedView {
                    hash: appearance_hash(v.appearance.as_ref(), v.name.as_deref()),
                    appearance: appearance_block(v, l, schema),
                    movement: movement(frame.steps.get(&v.id), Some(v)),
                }
            })
            .collect();
        Self {
            live,
            blocks,
            view_slots,
            views,
        }
    }

    fn live<'a>(&self, frame: &'a PlayerFrame, id: i64) -> Option<&'a LivePlayer> {
        let i = (*self.live.get(usize::try_from(id).ok()?)?)?;
        Some(&frame.players[i])
    }

    /// The shared work for `view` if it is the frame's own view of its id.
    fn view(&self, frame: &PlayerFrame, v: &PlayerView) -> Option<&SharedView> {
        let i = (*self.view_slots.get(usize::try_from(v.id).ok()?)?)?;
        std::ptr::eq(v, &frame.views[i]).then(|| &self.views[i])
    }
}

/// The player info format's index space: every frame walks these slots, and skip counts are
/// at most 11 bits. A world may use fewer ([`SyncLimits::max_players`]), never more.
pub const PLAYER_INDICES: usize = 2048; // format: GPI slot count

/// How far players see each other, how many new ones one frame adds and how many players the
/// world holds (a world rule, `rules.playerSync`). Adds carry absolute coordinates, so the
/// distance is bounded only by what the client's scene shows.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SyncLimits {
    pub view_distance: i64,
    pub adds_per_cycle: usize,
    /// Player slots, ids 1 to `max_players - 1`, capped at [`PLAYER_INDICES`]; a world entry
    /// past them is refused (world full). Read it through [`SyncLimits::player_slots`].
    pub max_players: usize,
}

impl SyncLimits {
    /// How many players the world holds: `max_players` clamped to `1..=PLAYER_INDICES`, less
    /// the unused id 0.
    pub fn player_slots(&self) -> usize {
        self.max_players.clamp(1, PLAYER_INDICES) - 1
    }
}

impl Default for SyncLimits {
    fn default() -> Self {
        Self {
            view_distance: 15,
            adds_per_cycle: 40,
            max_players: PLAYER_INDICES,
        }
    }
}

pub struct PlayerSyncResult {
    pub bytes: Vec<u8>,
    pub active_indices: Vec<i64>,
    pub base_tile_x: i64,
    pub base_tile_y: i64,
}

#[derive(Clone, Debug)]
struct Chat {
    packed: i64,
    player_type: i64,
    auto: bool,
    payload: Vec<u8>,
    extra: Option<Vec<u8>>,
}

/// Update blocks; per viewer only the face, hits, bars, appearance and movement fields.
#[derive(Clone, Debug, Default)]
struct Info<'a> {
    mask: u32,
    forced_movement: Option<ForcedMovement>,
    spots: Vec<Spot>,
    forced_chat: String,
    chat: Option<Chat>,
    face: i64,
    face_dir: i64,
    appearance: Cow<'a, [u8]>,
    anim: Option<SeqUpdate>,
    hits: Vec<Hit>,
    bars: Vec<HealthBar>,
    movement_type: i64,
    movement_flag: i64,
    color: Option<ColorOverride>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Mode {
    Idle,
    Walk,
    Run,
    Teleport,
    /// More steps than the run code carries: a near teleport plus `MOVEMENT_FLAG`.
    Glide,
}

#[derive(Clone, Debug)]
struct Movement {
    mode: Mode,
    dirs: Vec<i64>,
    travs: Vec<i64>,
}

fn movement(steps: Option<&Vec<Step>>, view: Option<&PlayerView>) -> Movement {
    let mut dirs = Vec::new();
    let mut travs = Vec::new();
    for s in steps.into_iter().flatten() {
        if let Some(d) = s.direction {
            dirs.push(d & 7);
            travs.push(s.traversal.map_or(if s.running { 2 } else { 1 }, |t| t & 3));
        }
    }
    let mode = match dirs.len() {
        _ if view.is_some_and(|v| v.snap) => Mode::Teleport,
        0 => Mode::Idle,
        1 => Mode::Walk,
        2 => Mode::Run,
        _ => Mode::Glide,
    };
    if mode == Mode::Teleport {
        dirs.clear();
        travs.clear();
    }
    if mode == Mode::Glide {
        // The glide's speed is its last step's.
        travs.drain(..travs.len() - 1);
    }
    dirs.truncate(2);
    travs.truncate(2);
    Movement { mode, dirs, travs }
}

/// 4-bit code of a two-step run delta, -1 if it is not one.
fn run_code(dx: i64, dy: i64) -> i64 {
    const CODES: [(i64, i64); 16] = [
        (-2, -2),
        (-1, -2),
        (0, -2),
        (1, -2),
        (2, -2),
        (-2, -1),
        (2, -1),
        (-2, 0),
        (2, 0),
        (-2, 1),
        (2, 1),
        (-2, 2),
        (-1, 2),
        (0, 2),
        (1, 2),
        (2, 2),
    ];
    CODES
        .iter()
        .position(|&c| c == (dx, dy))
        .map_or(-1, |p| p as i64)
}

/// Plane and the `>>> 13` coordinate bytes the client tracks for players outside the list.
fn region(level: i64, tile_x: i64, tile_y: i64) -> i32 {
    ((level & 3) << 28) as i32
        | ((((tile_x as u32) >> 13) & 0xff) << 14) as i32
        | (((tile_y as u32) >> 13) & 0xff) as i32
}

fn region_delta(cur: i32, want: i32) -> (u32, u32, u32) {
    let c = cur as u32;
    let d = want as u32;
    let plane = ((d >> 28) & 3).wrapping_sub((c >> 28) & 3) & 3;
    let dx = ((d >> 14) & 0xff).wrapping_sub((c >> 14) & 0xff) & 0xff;
    let dy = (d & 0xff).wrapping_sub(c & 0xff) & 0xff;
    (plane, dx, dy)
}

fn write_region_update(w: &mut BitWriter, plane: u32, dx: u32, dy: u32) {
    if dx == 0 && dy == 0 {
        w.bits(2, 1);
        w.bits(2, plane);
        return;
    }
    let s = |v: u32| if v > 127 { v as i64 - 256 } else { v as i64 };
    match CHUNK_DIRS.iter().position(|&d| d == (s(dx), s(dy))) {
        Some(dir) => {
            w.bits(2, 2);
            w.bits(5, (plane << 3) | dir as u32);
        }
        None => {
            w.bits(2, 3);
            w.bits(18, (plane << 16) | (dx << 8) | dy);
        }
    }
}

fn scene_base(current: i64, tile: i64) -> i64 {
    let centered = ((tile - 48) & !7).max(0);
    if current < 0 || !(16..88).contains(&(tile - current)) {
        centered
    } else {
        current
    }
}

fn fold(hash: i32, v: i64) -> i32 {
    hash.wrapping_mul(31).wrapping_add(v as i32)
}

/// `computeAppearanceHash`: Int32 folds over the appearance, then the name in float math.
fn appearance_hash(a: Option<&Appearance>, name: Option<&str>) -> u32 {
    let mut h = 0i32;
    if let Some(a) = a {
        h = a.gender as i32;
        if let Some(id) = a.npc_type_id {
            h = fold(fold(h, 65535), id);
        }
        let icons = a.head_icons.clone().unwrap_or_default();
        h = fold(h, icons.prayer.unwrap_or(-1));
        h = fold(h, icons.skull.unwrap_or(-1));
        for list in [&a.kits, &a.equip, &a.equip_qty, &a.colors] {
            for &v in list.iter().flatten() {
                h = fold(h, v);
            }
        }
    }
    let mut f = h as f64;
    for c in name.unwrap_or("").encode_utf16() {
        f = f * 31.0 + c as f64;
    }
    // ToUint32.
    if f.is_finite() {
        f.trunc().rem_euclid(4294967296.0) as u32
    } else {
        0
    }
}

impl AppearanceSchema {
    /// OSRS: twelve wire slots over fourteen equipment slots and seven body kits, two body
    /// types, five colours, skull then prayer icons, and worn ammo (slot 10) and weapon (slot 3) counts.
    pub fn osrs() -> Self {
        let slot = |equip: Option<u16>, kit: Option<u16>| AppearanceSlot { equip, kit };
        Self {
            slots: vec![
                slot(Some(0), None),
                slot(Some(1), None),
                slot(Some(2), None),
                slot(Some(3), None),
                slot(Some(4), Some(2)),
                slot(Some(5), None),
                slot(None, Some(3)),
                slot(Some(6), Some(5)),
                slot(None, Some(0)),
                slot(Some(7), Some(4)),
                slot(Some(8), Some(6)),
                slot(None, Some(1)),
            ],
            genders: 2,
            kits: 7,
            colors: 5,
            head_icons: vec![HeadIcon::Skull, HeadIcon::Prayer],
            ammo_slot: Some(10),
            weapon_slot: Some(3),
            slot_bases: None,
            recolors: None,
        }
    }
}

impl Default for AppearanceSchema {
    fn default() -> Self {
        Self::osrs()
    }
}

/// `encodeAppearanceBinary` over `schema`.
fn appearance_block(
    view: &PlayerView,
    live: Option<&LivePlayer>,
    schema: &AppearanceSchema,
) -> Vec<u8> {
    let a = view.appearance.clone().unwrap_or_default();
    let equip = a.equip.clone().unwrap_or_default();
    let kits = a.kits.clone().unwrap_or_default();
    let qty = a.equip_qty.clone().unwrap_or_default();
    let icons = a.head_icons.clone().unwrap_or_default();
    // Bases that would leave the high byte 0 (empty) or overlap fall back to OSRS's.
    let (kit_base, item_base) = match schema.slot_bases {
        Some(b) if b.kit >= 256 && b.item > b.kit => (i64::from(b.kit), i64::from(b.item)),
        _ => (256, 512),
    };
    let mut w = Writer::default();
    w.u8(a.gender);
    for icon in &schema.head_icons {
        w.u8(match icon {
            HeadIcon::Skull => icons.skull,
            HeadIcon::Prayer => icons.prayer,
        }
        .unwrap_or(-1));
    }
    for pass in 0..2 {
        if pass == 0
            && !schema.slots.is_empty()
            && let Some(id) = a.npc_type_id.filter(|id| (0..65535).contains(id))
        {
            w.u16(65535);
            w.u16(id);
            continue;
        }
        for slot in &schema.slots {
            let item = slot
                .equip
                .and_then(|e| equip.get(e as usize).copied())
                .filter(|&v| v >= 0);
            let kit = slot
                .kit
                .and_then(|k| kits.get(k as usize).copied())
                .filter(|&v| v >= 0);
            match (item, kit) {
                (Some(item), _) => w.u16(item + item_base),
                (None, Some(kit)) => w.u16(kit + kit_base),
                _ => w.u8(0),
            }
        }
    }
    let colors = a.colors.clone().unwrap_or_default();
    for i in 0..schema.colors as usize {
        w.u8(colors.get(i).copied().unwrap_or(0));
    }
    let anim = view.anim.clone().unwrap_or_default();
    for v in [
        anim.idle,
        anim.turn_left,
        anim.walk,
        anim.walk_back,
        anim.walk_left,
        anim.walk_right,
        anim.run,
    ] {
        w.u16(v.filter(|&v| v >= 0).unwrap_or(65535));
    }
    w.str_cp1252(view.name.as_deref().unwrap_or(""));
    w.u8(live.map_or(3, |l| l.combat_level));
    w.u16(live.map_or(32, |l| l.skill_total));
    w.bool(live.is_some_and(|l| l.hidden));
    w.u16(0);
    for _ in 0..3 {
        w.str_cp1252("");
    }
    w.u8(0);
    // Project extensions: worn ammo quantity and id, stackable weapon quantity.
    let at = |list: &[i64], slot: Option<u16>, none: i64| {
        slot.and_then(|s| list.get(s as usize).copied())
            .unwrap_or(none)
    };
    w.u32(at(&qty, schema.ammo_slot, 0).max(0));
    w.u32(at(&equip, schema.ammo_slot, -1));
    w.u32(at(&qty, schema.weapon_slot, 0).max(0));
    w.buf
}

/// Smart length prefix then the Huffman code; plain CP1252 without a coder.
fn huffman_chat(text: &str, huffman: Option<&Huffman>) -> Vec<u8> {
    let raw: Vec<u8> = cp1252(text).collect();
    let Some(h) = huffman else { return raw };
    let mut out = Vec::new();
    let len = raw.len() as i64;
    if len < 128 {
        out.push(len as u8);
    } else if len < 32768 {
        out.extend_from_slice(&((len + 32768) as u16).to_be_bytes());
    }
    match h.compress(&raw, &mut out) {
        Some(()) => out,
        None => raw,
    }
}

struct Enc<'a> {
    w: BitWriter,
    s: &'a mut PlayerSyncSession,
    frame: &'a PlayerFrame,
    shared: &'a PlayerFrameShared,
    views: Views<'a>,
    in_active: Vec<bool>,
    own_moves: IdMap<Movement>,
    pending: IdMap<Info<'a>>,
    order: Vec<i64>,
    spawn: Vec<bool>,
    local: i64,
    /// The recipient's rebuilt instance is its primary scene: no world view id on the wire.
    primary_world: Option<i64>,
}

/// The views one recipient sees, by slot; its own may be made up or snapped.
struct Views<'a> {
    slots: Vec<Option<&'a PlayerView>>,
    local: i64,
    own: Cow<'a, PlayerView>,
}

impl Views<'_> {
    fn get(&self, id: i64) -> Option<&PlayerView> {
        if id == self.local {
            return Some(&self.own);
        }
        *self.slots.get(usize::try_from(id).ok()?)?
    }

    /// Visible ids in order.
    fn ids(&self) -> impl Iterator<Item = i64> + '_ {
        (0..PLAYER_INDICES as i64).filter(|&id| self.get(id).is_some())
    }

    fn all(&self) -> impl Iterator<Item = &PlayerView> {
        self.ids().filter_map(|id| self.get(id))
    }
}

impl Enc<'_> {
    /// Movement of the players this frame streams.
    fn movement(&self, id: i64) -> Option<&Movement> {
        if !self.in_active[id as usize] {
            return None;
        }
        if let Some(m) = self.own_moves.get(&id) {
            return Some(m);
        }
        Some(&self.shared.view(self.frame, self.views.get(id)?)?.movement)
    }

    fn mask(&self, id: i64) -> u32 {
        self.pending.get(&id).map_or(0, |i| i.mask) | self.shared.blocks[id as usize].mask
    }

    fn should_update_player(&self, id: i64) -> bool {
        let Some(view) = self.views.get(id) else {
            return true;
        };
        let moving = self.movement(id).is_some_and(|m| m.mode != Mode::Idle);
        self.mask(id) != 0 || moving || view.snap
    }

    fn live_region(&self, id: i64) -> Option<i32> {
        (self.shared.live(self.frame, id)).map(|l| region(l.level, l.x >> 7, l.y >> 7))
    }

    fn should_update_external(&self, id: i64) -> bool {
        self.spawn[id as usize]
            || self
                .live_region(id)
                .is_some_and(|r| self.s.regions[id as usize] != r)
    }

    fn skip_count(&mut self, count: usize) {
        let c = count.min(2047) as u32;
        match c {
            0 => self.w.bits(2, 0),
            1..=31 => {
                self.w.bits(2, 1);
                self.w.bits(5, c);
            }
            32..=255 => {
                self.w.bits(2, 2);
                self.w.bits(8, c);
            }
            _ => {
                self.w.bits(2, 3);
                self.w.bits(11, c);
            }
        }
    }

    fn write_teleport(&mut self, id: i64, (x, y, level): (i64, i64, i64)) {
        let (tx, ty, tp) = (x >> 7, y >> 7, level & 3);
        let from = match self.s.last_known_tiles.get(&id) {
            Some(&t) => t,
            None if id == self.local => (0, 0, 0),
            None => (tx, ty, tp),
        };
        let plane = ((tp - from.2) & 3) as u32;
        let (dx, dy) = (tx - from.0, ty - from.1);
        self.w.bits(2, 3);
        if (-16..=15).contains(&dx) && (-16..=15).contains(&dy) {
            self.w.bits(1, 0);
            self.w.bits(
                12,
                (plane << 10) | (((dx & 0x1f) as u32) << 5) | (dy & 0x1f) as u32,
            );
        } else {
            self.w.bits(1, 1);
            self.w.bits(
                30,
                (plane << 28) | (((dx & 0x3fff) as u32) << 14) | (dy & 0x3fff) as u32,
            );
        }
    }

    fn write_player_update(&mut self, id: i64) {
        let view = self.views.get(id).map(|v| (v.x, v.y, v.level));
        let needs = view.is_some() && self.mask(id) != 0;
        if needs {
            self.order.push(id);
        }
        self.w.bits(1, needs as u32);
        let Some(view) = view else {
            // Removal, with the region the client should keep for this index.
            self.w.bits(2, 0);
            if let Some(&(x, y, level)) = self.s.last_known_tiles.get(&id) {
                self.s.regions[id as usize] = region(level, x, y);
            }
            let cur = self.s.regions[id as usize];
            match self.live_region(id).filter(|&r| r != cur) {
                Some(want) => {
                    self.w.bits(1, 1);
                    let (p, dx, dy) = region_delta(cur, want);
                    write_region_update(&mut self.w, p, dx, dy);
                    self.s.regions[id as usize] = want;
                }
                None => self.w.bits(1, 0),
            }
            self.s.last_interaction.remove(&id);
            self.s.last_appearance_hash.remove(&id);
            self.s.last_movement_type.remove(&id);
            return;
        };
        let Some(m) = self.movement(id) else {
            self.w.bits(2, 0);
            return;
        };
        let (mode, dir0) = (m.mode, m.dirs.first().copied().unwrap_or(0));
        let dir1 = m.dirs.get(1).copied().unwrap_or(0);
        match mode {
            Mode::Idle => self.w.bits(2, 0),
            Mode::Walk => {
                self.w.bits(2, 1);
                self.w.bits(3, (dir0 & 7) as u32);
            }
            Mode::Run => {
                let d1 = DIR_DELTA[(dir0 & 7) as usize];
                let d2 = DIR_DELTA[(dir1 & 7) as usize];
                let code = run_code(d1.0 + d2.0, d1.1 + d2.1);
                if code >= 0 {
                    self.w.bits(2, 2);
                    self.w.bits(4, code as u32);
                } else {
                    self.write_teleport(id, view);
                }
            }
            Mode::Teleport | Mode::Glide => self.write_teleport(id, view),
        }
    }

    /// Returns whether the player was added to the local list.
    fn write_external_update(&mut self, id: i64) -> bool {
        let Some((x, y, level, world)) =
            (self.views.get(id)).map(|v| (v.x, v.y, v.level, v.world_view_id))
        else {
            match self.live_region(id) {
                None => {
                    self.w.bits(2, 1);
                    self.w.bits(2, 0);
                }
                Some(want) => {
                    let (p, dx, dy) = region_delta(self.s.regions[id as usize], want);
                    write_region_update(&mut self.w, p, dx, dy);
                    self.s.regions[id as usize] = want;
                }
            }
            return false;
        };
        let (tx, ty) = (x >> 7, y >> 7);
        let want = region(level, tx, ty);
        let cur = self.s.regions[id as usize];
        self.w.bits(2, 0);
        self.w.bits(1, (cur != want) as u32);
        if cur != want {
            let (p, dx, dy) = region_delta(cur, want);
            self.w.bits(2, 3);
            self.w.bits(18, (p << 16) | (dx << 8) | dy);
            self.s.regions[id as usize] = want;
        }
        self.w.bits(13, (tx & 0x1fff) as u32);
        self.w.bits(13, (ty & 0x1fff) as u32);
        let world = world.unwrap_or(-1);
        let wv = if self.primary_world == Some(world) {
            -1
        } else {
            world
        };
        if wv >= 0 {
            self.w.bits(1, 1);
            self.w.bits(16, (wv & 0xffff) as u32);
        } else {
            self.w.bits(1, 0);
        }
        self.w.bits(1, 1);
        self.order.push(id);
        true
    }

    fn pass(&mut self, local_list: bool, bit: u8) {
        fn list(s: &mut PlayerSyncSession, local: bool) -> &mut Vec<i64> {
            if local { &mut s.players } else { &mut s.empty }
        }
        let ids = std::mem::take(list(self.s, local_list));
        let wants = |s: &PlayerSyncSession, id: i64| s.update_flags[id as usize] & 1 == bit;
        let mut skip = 0;
        for (i, &id) in ids.iter().enumerate() {
            if !wants(self.s, id) {
                continue;
            }
            if skip > 0 {
                skip -= 1;
                self.s.update_flags[id as usize] |= 2;
                continue;
            }
            let update = |e: &Self, id: i64| {
                if local_list {
                    e.should_update_player(id)
                } else {
                    e.should_update_external(id)
                }
            };
            if !update(self, id) {
                let mut run = 0;
                for &next in &ids[i + 1..] {
                    if run >= 2047 {
                        break;
                    }
                    if !wants(self.s, next) {
                        continue;
                    }
                    if update(self, next) {
                        break;
                    }
                    run += 1;
                }
                self.w.bits(1, 0);
                self.skip_count(run);
                self.s.update_flags[id as usize] |= 2;
                skip = run;
                continue;
            }
            self.w.bits(1, 1);
            if local_list {
                self.write_player_update(id);
            } else if self.write_external_update(id) {
                self.s.update_flags[id as usize] |= 2;
            }
        }
        *list(self.s, local_list) = ids;
    }
}

fn mark<'a, 'b>(pending: &'b mut IdMap<Info<'a>>, id: i64, mask: u32) -> &'b mut Info<'a> {
    let e = pending.entry(id).or_default();
    e.mask |= mask;
    e
}

/// `buildPlayerSyncPacket` for `viewer`, who must also be in `frame.players`. Every call for a
/// frame must pass the same `huffman`: the first builds the frame's shared blocks with it.
pub fn encode(
    session: &mut PlayerSyncSession,
    viewer: &LivePlayer,
    frame: &PlayerFrame,
    huffman: Option<&Huffman>,
) -> PlayerSyncResult {
    static OSRS: std::sync::LazyLock<AppearanceSchema> =
        std::sync::LazyLock::new(AppearanceSchema::osrs);
    let schema = frame.appearance_schema.as_ref().unwrap_or(&OSRS);
    let shared = frame
        .shared
        .get_or_init(|| PlayerFrameShared::new(frame, huffman));
    let limits = frame.limits.unwrap_or_default();
    let cycles = actor::cycles_per_tick(frame.tick_ms);
    let local = viewer.id;
    let (local_tx, local_ty, local_level) = (viewer.x >> 7, viewer.y >> 7, viewer.level & 3);
    session.base_tile_x = scene_base(session.base_tile_x, local_tx);
    session.base_tile_y = scene_base(session.base_tile_y, local_ty);

    if session.players.is_empty() && session.empty.is_empty() {
        for i in 1..PLAYER_INDICES as i64 {
            if i == local {
                session.players.push(i)
            } else {
                session.empty.push(i)
            }
        }
    }

    // Views the recipient can see: same plane, within view distance, and not in another
    // private scene (public world entities such as ships still share masks).
    let viewer_world = viewer.world_view_id;
    let viewer_private = viewer.instance_world_view_id == Some(viewer_world);
    let mut slots: Vec<Option<&PlayerView>> = vec![None; PLAYER_INDICES];
    for v in &frame.views {
        let id = v.id;
        if !(0..PLAYER_INDICES as i64).contains(&id) {
            continue;
        }
        let actor_world = v.world_view_id.unwrap_or(-1);
        let actor_private = shared
            .live(frame, id)
            .and_then(|l| l.instance_world_view_id)
            == Some(actor_world);
        if id != local && viewer_world != actor_world && (viewer_private || actor_private) {
            continue;
        }
        if v.level & 3 != local_level {
            continue;
        }
        let dist = ((v.x >> 7) - local_tx)
            .abs()
            .max(((v.y >> 7) - local_ty).abs());
        if dist > limits.view_distance && id != local {
            continue;
        }
        slots[id as usize] = Some(v);
    }
    let first_frame = !session.last_known_tiles.contains_key(&local);
    let mut own = match slots[local as usize] {
        Some(v) => Cow::Borrowed(v),
        None => Cow::Owned(PlayerView {
            id: local,
            x: viewer.x,
            y: viewer.y,
            level: viewer.level & 3,
            running: viewer.running,
            ..Default::default()
        }),
    };
    if first_frame {
        own.to_mut().snap = true;
    }
    slots[local as usize] = None;
    let views = Views { slots, local, own };

    let mut active = vec![local];
    let mut in_active = vec![false; PLAYER_INDICES];
    in_active[local as usize] = true;
    // Whether this call put `id` in the active set.
    let insert = |set: &mut Vec<bool>, id: i64| !std::mem::replace(&mut set[id as usize], true);
    let previous = session.players.clone();
    for &id in &previous {
        if active.len() >= MAX_LOCAL {
            break;
        }
        if id != local && views.get(id).is_some() && insert(&mut in_active, id) {
            active.push(id);
        }
    }
    let mut added = 0;
    for id in views.ids() {
        if active.len() >= MAX_LOCAL || (!in_active[id as usize] && added >= limits.adds_per_cycle)
        {
            break;
        }
        if insert(&mut in_active, id) {
            active.push(id);
            added += 1;
        }
    }
    let mut spawn = vec![false; PLAYER_INDICES];
    for &id in &active {
        spawn[id as usize] = true;
    }
    for &id in &previous {
        spawn[id as usize] = false;
    }
    // Movement the frame did not already work out (normally only the recipient's own).
    let own_moves: IdMap<Movement> = (active.iter())
        .filter_map(|&id| {
            let v = views.get(id);
            let fresh = v.is_none_or(|v| shared.view(frame, v).is_none());
            fresh.then(|| (id, movement(frame.steps.get(&id), v)))
        })
        .collect();

    let mut e = Enc {
        w: BitWriter::default(),
        s: session,
        frame,
        shared,
        views,
        in_active,
        own_moves,
        pending: IdMap::default(),
        order: Vec::new(),
        spawn,
        local,
        primary_world: viewer_private.then_some(viewer_world),
    };

    // Only hits (tinted for the viewer) and what the session remembers differ per viewer.
    for ev in frame
        .hitsplats
        .iter()
        .filter(|e| e.target_type == "player" && e.target_id >= 0)
    {
        let hit = ev.hit(local, frame.tick, cycles, actor::clamp_smart(ev.damage));
        mark(&mut e.pending, ev.target_id, HIT).hits.push(hit);
    }

    for &id in &active {
        let Some(p) = shared.live(frame, id) else {
            continue;
        };
        let width = p.health_bar_width;
        let bar = BarInput {
            def: p.health_bar_def.max(0),
            width,
            hp: p.hp,
            hp_max: p.hp_max,
            cap: width,
            spawned: e.spawn[id as usize],
        };
        let has_hits = e.pending.get(&id).is_some_and(|i| !i.hits.is_empty());
        let bars = actor::health_bars(e.s.last_bars.entry(id).or_default(), &bar, has_hits);
        if !bars.is_empty() {
            mark(&mut e.pending, id, HIT).bars.extend(bars);
        }
    }

    for &id in &active {
        let m = e.movement(id);
        let glide = m.is_some_and(|m| m.mode == Mode::Glide);
        let (first_trav, last_trav) = m.map_or((None, None), |m| {
            (m.travs.first().copied(), m.travs.last().copied())
        });
        let (s, pending) = (&mut *e.s, &mut e.pending);
        let view = e.views.get(id);
        // Interaction (face entity) deltas.
        let next = frame
            .interaction_indices
            .get(&id)
            .copied()
            .unwrap_or(-1)
            .max(-1);
        let force = view.is_some_and(|v| v.interaction_dirty);
        let last = s.last_interaction.get(&id).copied();
        if next < 0 {
            if last.is_some() || force {
                s.last_interaction.remove(&id);
                mark(pending, id, FACE_ENTITY).face = -1;
            }
        } else if last != Some(next) || force {
            s.last_interaction.insert(id, next);
            mark(pending, id, FACE_ENTITY).face = next;
        }

        if let Some(v) = view {
            let sv = shared.view(frame, v);
            // A spawn or dirty view sends without recording the hash.
            let mut changed = || {
                let h = sv.map_or_else(
                    || appearance_hash(v.appearance.as_ref(), v.name.as_deref()),
                    |s| s.hash,
                );
                s.last_appearance_hash.insert(id, h) != Some(h)
            };
            if e.spawn[id as usize] || v.appearance_dirty || changed() {
                mark(pending, id, APPEARANCE).appearance = match sv {
                    Some(s) => Cow::Borrowed(&s.appearance),
                    None => Cow::Owned(appearance_block(v, shared.live(frame, id), schema)),
                };
            }
        }

        if glide {
            mark(pending, id, MOVEMENT_FLAG).movement_flag = first_trav.unwrap_or(0);
        }
        let desired = match last_trav {
            Some(t) if (0..=2).contains(&t) => Some(t),
            _ if view.is_some_and(|v| v.running) => Some(2),
            _ => None,
        };
        if let Some(t) = desired {
            let prev = s.last_movement_type.insert(id, t);
            if (prev.is_none() && t != 1) || prev.is_some_and(|p| p != t) {
                mark(pending, id, MOVEMENT_TYPE).movement_type = t;
            }
        }
    }

    e.pass(true, 0);
    e.w.align();
    e.pass(true, 1);
    e.w.align();
    e.pass(false, 1);
    e.w.align();
    e.pass(false, 0);

    let s = &mut *e.s;
    for f in s.update_flags.iter_mut().skip(1) {
        *f >>= 1;
    }
    let in_active = &e.in_active;
    s.players.clear();
    s.empty.clear();
    for id in 1..PLAYER_INDICES as i64 {
        if in_active[id as usize] {
            s.players.push(id)
        } else {
            s.empty.push(id)
        }
    }
    s.last_bars
        .retain(|&id, _| in_active.get(id as usize) == Some(&true));
    for v in e.views.all() {
        s.last_known_tiles
            .insert(v.id, (v.x >> 7, v.y >> 7, v.level & 3));
    }
    let result_players = s.players.clone();
    let (base_x, base_y) = (s.base_tile_x, s.base_tile_y);

    e.w.align();
    let order = std::mem::take(&mut e.order);
    for id in order {
        let own = e.pending.remove(&id).unwrap_or_default();
        write_blocks(
            e.w.bytes(),
            &shared.blocks[id as usize],
            &own,
            frame.tick,
            cycles,
        );
    }
    PlayerSyncResult {
        bytes: e.w.finish(),
        active_indices: result_players,
        base_tile_x: base_x,
        base_tile_y: base_y,
    }
}

/// `round(max(0, at - tick) * cycles) & 0xffff`.
fn offset(at: i64, tick: i64, cycles: i64) -> i64 {
    ((at - tick).max(0) * cycles) & 0xffff
}

/// `shared` holds the viewer-independent blocks, `own` this viewer's.
fn write_blocks(w: &mut Writer, shared: &Info, own: &Info, tick: i64, cycles: i64) {
    let mask = shared.mask | own.mask;
    let third = mask & 0xffff_0000 != 0;
    let second = third || mask & 0xff00 != 0;
    let encoded = if third { mask | 0x4000 } else { mask };
    w.u8((encoded & 0xff | if second { 0x80 } else { 0 }) as i64);
    if second {
        w.u8((encoded >> 8) as i64);
    }
    if third {
        w.u8((encoded >> 16) as i64);
    }
    if mask & FORCED_CHAT != 0 {
        w.str_cp1252(&shared.forced_chat);
    }
    if mask & FACE_DIR != 0 {
        w.u16_le(shared.face_dir & 2047);
    }
    if mask & FACE_ENTITY != 0 {
        let face = if own.face >= 0 {
            own.face & 0xffffff
        } else {
            0xffffff
        };
        w.u16(face);
        w.u8(face >> 16);
    }
    let chat = shared.chat.as_ref();
    if mask & PUBLIC_CHAT != 0 {
        let payload = chat.map_or(&[][..], |c| &c.payload[..c.payload.len().min(255)]);
        w.u16_le(chat.map_or(0, |c| c.packed));
        w.u8_sub(chat.map_or(0, |c| c.player_type));
        w.u8_sub(chat.is_some_and(|c| c.auto) as i64);
        w.u8_neg(payload.len() as i64);
        w.buf.extend_from_slice(payload);
    }
    if mask & ANIMATION != 0 {
        let id = shared.anim.as_ref().map_or(-1, |a| a.seq_id);
        w.u16_le_add(if id >= 0 { id } else { 0xffff });
        w.u8(shared.anim.as_ref().map_or(0, |a| a.delay));
    }
    if mask & EXT_PUBLIC_CHAT != 0 {
        let packed = chat.map_or(0, |c| c.packed);
        let payload = chat.map_or(&[][..], |c| &c.payload[..c.payload.len().min(255)]);
        let color = (packed >> 8) & 0xff;
        let extra_len = if (13..=20).contains(&color) {
            (color - 12) as usize
        } else {
            0
        };
        w.u16_le(packed);
        w.u8_neg(chat.map_or(0, |c| c.player_type));
        w.u8_sub(chat.is_some_and(|c| c.auto) as i64);
        w.u8_neg(payload.len() as i64);
        w.buf.extend_from_slice(payload);
        let extra = chat.and_then(|c| c.extra.clone()).unwrap_or_default();
        for i in 0..extra_len {
            w.u8_add(if extra.len() == extra_len {
                extra[i] as i64
            } else {
                0
            });
        }
    }
    if mask & HIT != 0 {
        w.u8_neg(own.hits.len().min(255) as i64);
        for h in own.hits.iter().take(255) {
            let damage = actor::clamp_smart(h.damage);
            match (h.kind2, h.damage2) {
                (Some(k2), Some(d2)) if k2 >= 0 && d2 >= 0 => {
                    w.smart(32767);
                    w.smart(actor::clamp_hit_type(h.kind));
                    w.smart(damage);
                    w.smart(actor::clamp_hit_type(k2));
                    w.smart(actor::clamp_smart(d2));
                }
                _ if h.kind >= 0 => {
                    w.smart(actor::clamp_hit_type(h.kind));
                    w.smart(damage);
                }
                _ => w.smart(32766),
            }
            w.smart(actor::clamp_smart(h.delay_cycles));
        }
        w.u8_neg(own.bars.len().min(255) as i64);
        for b in own.bars.iter().take(255) {
            w.smart(actor::clamp_smart(b.id));
            if b.removed {
                w.smart(32767);
            } else {
                w.smart(0);
                w.smart(0);
                w.u8(b.health);
            }
        }
    }
    if mask & MOVEMENT_TYPE != 0 {
        w.u8_neg(own.movement_type);
    }
    if mask & APPEARANCE != 0 {
        let a = &own.appearance[..own.appearance.len().min(255)];
        w.u8_neg(a.len() as i64);
        w.buf.extend_from_slice(a);
    }
    if mask & FORCE_MOVEMENT != 0 {
        let fm = shared.forced_movement.clone().unwrap_or_default();
        w.u8_sub(fm.start_delta_x);
        w.u8(fm.start_delta_y);
        w.u8(fm.end_delta_x);
        w.u8_add(fm.end_delta_y);
        w.u16_be_add(offset(fm.start_cycle, tick, cycles));
        w.u16(offset(fm.end_cycle, tick, cycles));
        w.u16_le_add(fm.direction & 2047);
    }
    if mask & MOVEMENT_FLAG != 0 {
        w.u8_sub(own.movement_flag);
    }
    if mask & SPOT_ANIM != 0 {
        w.u8_add(shared.spots.len().min(255) as i64);
        for s in shared.spots.iter().take(255) {
            w.u8(s.slot);
            w.u16(if s.id >= 0 { s.id } else { 0xffff });
            w.u32_me(((s.height & 0xffff) << 16) | (s.delay_cycles & 0xffff));
        }
    }
    if mask & COLOR_OVERRIDE != 0 {
        let c = shared.color.clone().unwrap_or_default();
        w.u16_le(0);
        w.u16_le(offset(tick + c.duration_ticks, tick, cycles));
        w.u8_sub(c.hue);
        w.u8(c.sat);
        w.u8_add(c.lum);
        w.u8_neg(c.amount);
    }
}

#[cfg(test)]
mod npc_appearance_tests {
    use super::*;
    #[test]
    fn npc_zero_changes_the_identity_and_legacy_debug_is_unchanged() {
        let mut a = Appearance::default();
        assert_eq!(
            format!("{a:?}"),
            "Appearance { gender: 0, colors: None, kits: None, equip: None, equip_qty: None, head_icons: None }"
        );
        assert!(serde_json::to_value(&a).unwrap().get("npcTypeId").is_none());
        let normal = appearance_hash(Some(&a), Some("pip"));
        a.npc_type_id = Some(0);
        assert_ne!(appearance_hash(Some(&a), Some("pip")), normal);
        let view = PlayerView {
            appearance: Some(a),
            ..PlayerView::default()
        };
        let bytes = appearance_block(&view, None, &AppearanceSchema::default());
        assert_eq!(&bytes[3..7], &[255, 255, 0, 0]);
    }
}

#[cfg(test)]
mod slot_tests {
    use super::*;
    #[test]
    fn player_slots_clamp_max_players() {
        let slots = |max_players| {
            SyncLimits {
                max_players,
                ..SyncLimits::default()
            }
            .player_slots()
        };
        assert_eq!(slots(0), 0);
        assert_eq!(slots(4), 3);
        assert_eq!(slots(5000), PLAYER_INDICES - 1);
    }
}
