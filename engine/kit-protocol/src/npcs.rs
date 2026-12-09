//! NPC info for one recipient (`network/encoding/NpcPacketEncoder.ts` with `NpcSyncSession.ts`).

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::actor::{
    self, BarHistory, BarInput, ColorOverride, HealthBar, Hit, HitsplatEvent, NO_TARGET, Spot,
    SpotAnimEvent,
};
use crate::buf::{BitWriter, Writer};

/// The local NPC count is 8 bits; a world's limit may be lower, never higher.
const MAX_LOCAL: usize = 255;
/// Adds carry 8-bit signed offsets.
const MAX_VIEW_DISTANCE: i64 = 127;

/// How far players see NPCs and how many they stream at once (a world rule, `rules.npcSync`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NpcSyncLimits {
    pub view_distance: i64,
    pub max_local: usize,
}

impl Default for NpcSyncLimits {
    fn default() -> Self {
        Self {
            view_distance: 15,
            max_local: MAX_LOCAL,
        }
    }
}

const FACE_ENTITY: u32 = 0x8;
const SEQUENCE: u32 = 0x10;
const HIT: u32 = 0x20;
const SAY: u32 = 0x40;
/// Face a tile. The client's NPC decoder knew no face-coord block, so the bit is this
/// protocol's: unused by the other NPC blocks.
const FACE_COORD: u32 = 0x4;
const COLOR_OVERRIDE: u32 = 0x100;
const SPOT_ANIM: u32 = 0x20000;
/// More steps than the run code carries: the NPC is removed and re-added near, not jumping,
/// with this block's traversal, and the client glides it there. This protocol's bit.
const GLIDE: u32 = 0x1;

/// Orientations of the eight spawn directions (`DIRECTION_TO_ORIENTATION`).
const ROTATIONS: [i64; 8] = [256, 0, 1792, 512, 1536, 768, 1024, 1280];

/// Per-recipient state (`NpcSyncSession` plus `PlayerState.lastNpcHealthBarScaled`).
#[derive(Default, serde::Serialize, serde::Deserialize)]
pub struct NpcSyncSession {
    indices: Vec<i64>,
    last_type: HashMap<i64, i64>,
    last_target: HashMap<i64, u32>,
    last_bars: HashMap<i64, BarHistory>,
}

/// The recipient.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NpcViewer {
    pub id: i64,
    pub tile_x: i64,
    pub tile_y: i64,
    pub level: i64,
    pub world_view_id: i64,
    pub instance_world_view_id: Option<i64>,
    /// Per-recipient NPC type presentation (gamemode overrides), by NPC id.
    pub type_overrides: BTreeMap<i64, i64>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Npc {
    pub id: i64,
    pub type_id: i64,
    pub tile_x: i64,
    pub tile_y: i64,
    pub level: i64,
    pub rot: i64,
    pub size: i64,
    pub world_view_id: i64,
    pub owner_player_id: Option<i64>,
    /// -1 for none.
    pub interaction_index: i64,
    /// Overhead text, consumed by the first recipient that streams this NPC.
    pub pending_say: Option<String>,
    pub hp: i64,
    pub hp_max: i64,
    pub health_bar_def: i64,
    /// Width of `health_bar_def`, 1..=255.
    pub health_bar_width: i64,
}

/// Movement and one-shot sequence for one NPC this tick (`NpcUpdateDelta`).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NpcUpdate {
    pub id: i64,
    pub directions: Vec<i64>,
    /// 0 slow, 1 walk, 2 run, per direction.
    pub traversals: Vec<i64>,
    pub seq: Option<i64>,
    pub seq_delay: Option<i64>,
    pub snap: bool,
    /// A tile to turn to this tick.
    pub face_coord: Option<(i64, i64)>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EffectHitsplat {
    pub style: Option<i64>,
    pub amount: i64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NpcEffectEvent {
    pub npc_id: i64,
    pub hitsplat: Option<EffectHitsplat>,
}

/// Everything one tick contributes to NPC info (`NpcTickFrameData`).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NpcFrame {
    pub tick: i64,
    pub tick_ms: i64,
    pub npcs: Vec<Npc>,
    pub updates: Vec<NpcUpdate>,
    pub hitsplats: Vec<HitsplatEvent>,
    pub effect_events: Vec<NpcEffectEvent>,
    pub spot_animations: Vec<SpotAnimEvent>,
    pub color_overrides: BTreeMap<i64, ColorOverride>,
    /// `None` is [`NpcSyncLimits::default`].
    pub limits: Option<NpcSyncLimits>,
    /// Built by the frame's first `encode`; leave it `None`.
    #[serde(skip)]
    pub index: Option<NpcFrameIndex>,
}

/// The frame's NPCs by 8x8 chunk and its updates by id, built once a tick so each viewer looks
/// only at the chunks in view, not every NPC and update in the world.
#[derive(Clone, Debug, Default)]
pub struct NpcFrameIndex {
    chunks: HashMap<(i64, i64, i64), Vec<usize>>,
    max_size: i64,
    updates: HashMap<i64, usize>,
}

impl NpcFrameIndex {
    fn new(npcs: &[Npc], updates: &[NpcUpdate]) -> Self {
        let mut chunks: HashMap<(i64, i64, i64), Vec<usize>> = HashMap::new();
        for (i, n) in npcs.iter().enumerate() {
            chunks
                .entry((n.level, n.tile_x >> 3, n.tile_y >> 3))
                .or_default()
                .push(i);
        }
        Self {
            chunks,
            max_size: npcs.iter().map(|n| n.size.max(1)).max().unwrap_or(1),
            updates: (updates.iter().enumerate())
                .map(|(i, u)| (u.id, i))
                .collect(),
        }
    }

    /// Frame positions of the NPCs on the viewer's level whose footprint can reach view distance.
    fn near<'a>(&'a self, v: &'a NpcViewer, view: i64) -> impl Iterator<Item = usize> + 'a {
        let span = move |c: i64| ((c - view - (self.max_size - 1)) >> 3)..=((c + view) >> 3);
        span(v.tile_x)
            .flat_map(move |cx| {
                span(v.tile_y).filter_map(move |cy| self.chunks.get(&(v.level, cx, cy)))
            })
            .flatten()
            .copied()
    }
}

pub struct NpcSyncResult {
    pub packet: Vec<u8>,
    pub large: bool,
    /// The NPCs this recipient can see (`PlayerState.visibleNpcIds`).
    pub visible: Vec<i64>,
}

#[derive(Default)]
struct Info {
    mask: u32,
    target: u32,
    seq: (i64, i64),
    face: (i64, i64),
    spots: Vec<Spot>,
    color: ColorOverride,
    color_end: i64,
    say: String,
    hits: Vec<Hit>,
    bars: Vec<HealthBar>,
    glide: i64,
}

/// `getNearby` + `isNpcVisibleToPlayer`: same plane and world, public or owned by the viewer,
/// footprint within view distance.
fn visible(npc: &Npc, v: &NpcViewer, view: i64) -> bool {
    let size = npc.size.max(1);
    let dist = |c: i64, min: i64| {
        if c < min {
            min - c
        } else if c > min + size - 1 {
            c - (min + size - 1)
        } else {
            0
        }
    };
    npc.level == v.level
        && dist(v.tile_x, npc.tile_x).max(dist(v.tile_y, npc.tile_y)) <= view
        && npc.world_view_id == v.world_view_id
        && npc.owner_player_id.is_none_or(|o| o == v.id)
}

/// `buildNpcSyncPacket` for `viewer`. Takes `pending_say` from the NPCs it streams.
pub fn encode(
    session: &mut NpcSyncSession,
    viewer: &NpcViewer,
    frame: &mut NpcFrame,
) -> NpcSyncResult {
    let cycles = actor::cycles_per_tick(frame.tick_ms);
    let tick = frame.tick;
    let limits = frame.limits.unwrap_or_default();
    let view = limits.view_distance.min(MAX_VIEW_DISTANCE);
    let max_local = limits.max_local.min(MAX_LOCAL);
    let (npcs, all_updates) = (&frame.npcs, &frame.updates);
    let frame_index = (frame.index).get_or_insert_with(|| NpcFrameIndex::new(npcs, all_updates));
    // (id, position in the frame) of what this viewer sees; only those are looked up below.
    let mut seen: Vec<(i64, usize)> = (frame_index.near(viewer, view))
        .filter(|&i| visible(&frame.npcs[i], viewer, view))
        .map(|i| (frame.npcs[i].id, i))
        .collect();
    seen.sort_unstable();
    seen.truncate(max_local);
    let desired: Vec<i64> = seen.iter().map(|&(id, _)| id).collect();
    let desired_set: HashSet<i64> = desired.iter().copied().collect();
    // Only streamed NPCs' updates are read below.
    let updates: HashMap<i64, &NpcUpdate> = (desired.iter())
        .filter_map(|id| Some((*id, &frame.updates[*frame_index.updates.get(id)?])))
        .collect();
    let index: HashMap<i64, usize> = seen.into_iter().collect();

    let mut hits: HashMap<i64, Vec<Hit>> = HashMap::new();
    for ev in frame
        .hitsplats
        .iter()
        .filter(|e| e.target_type == "npc" && desired_set.contains(&e.target_id))
    {
        hits.entry(ev.target_id).or_default().push(ev.hit(
            viewer.id,
            tick,
            cycles,
            ev.damage.max(0),
        ));
    }
    for ev in frame
        .effect_events
        .iter()
        .filter(|e| desired_set.contains(&e.npc_id))
    {
        let Some(h) = &ev.hitsplat else { continue };
        hits.entry(ev.npc_id).or_default().push(Hit {
            kind: actor::clamp_hit_type(h.style.unwrap_or(0)),
            damage: h.amount.max(0),
            ..Default::default()
        });
    }
    let mut spots: HashMap<i64, Vec<Spot>> = HashMap::new();
    for ev in &frame.spot_animations {
        let Some(id) = ev.npc_id.filter(|id| desired_set.contains(id)) else {
            continue;
        };
        if let Some(s) = ev.spot(cycles) {
            spots.entry(id).or_default().push(s);
        }
    }

    let type_of = |n: &Npc| {
        viewer
            .type_overrides
            .get(&n.id)
            .copied()
            .unwrap_or(n.type_id)
    };
    // Streamed NPCs that move more than two steps without a snap or a type change.
    let glides: HashMap<i64, i64> = (session.indices.iter())
        .filter(|id| desired_set.contains(id))
        .filter_map(|id| {
            let u = updates
                .get(id)
                .filter(|u| !u.snap && u.directions.len() > 2)?;
            let same = index
                .get(id)
                .is_some_and(|&i| session.last_type.get(id) == Some(&type_of(&frame.npcs[i])));
            same.then(|| (*id, u.traversals.last().map_or(1, |t| t & 3)))
        })
        .collect();
    let mut infos: HashMap<i64, Info> = HashMap::new();
    let mut info_for = |s: &mut NpcSyncSession, npc: &mut Npc| -> u32 {
        let id = npc.id;
        if let Some(i) = infos.get(&id) {
            return i.mask;
        }
        let mut info = Info::default();
        let target = if npc.interaction_index >= 0 {
            npc.interaction_index as u32 & 0xffffff
        } else {
            NO_TARGET
        };
        if s.last_target.insert(id, target) != Some(target) {
            info.mask |= FACE_ENTITY;
            info.target = target;
        }
        if let Some(seq) = updates
            .get(&id)
            .and_then(|u| u.seq.map(|q| (q, u.seq_delay.unwrap_or(0).clamp(0, 255))))
        {
            info.mask |= SEQUENCE;
            info.seq = seq;
        }
        if let Some(at) = updates.get(&id).and_then(|u| u.face_coord) {
            info.mask |= FACE_COORD;
            info.face = at;
        }
        if let Some(list) = spots.get(&id).filter(|l| !l.is_empty()) {
            info.mask |= SPOT_ANIM;
            info.spots = list.clone();
        }
        if let Some(co) = frame.color_overrides.get(&id).filter(|c| c.amount > 0) {
            info.mask |= COLOR_OVERRIDE;
            info.color = co.clone();
            info.color_end = co.duration_ticks * cycles;
        }
        if let Some(&t) = glides.get(&id) {
            info.mask |= GLIDE;
            info.glide = t;
        }
        if let Some(say) = npc.pending_say.take_if(|s| !s.is_empty()) {
            info.mask |= SAY;
            info.say = say;
        }
        let npc_hits = hits.get(&id).cloned().unwrap_or_default();
        let bar = BarInput {
            def: npc.health_bar_def.max(0),
            width: npc.health_bar_width,
            hp: npc.hp,
            hp_max: npc.hp_max,
            cap: 255,
            spawned: true,
        };
        info.bars = actor::health_bars(
            s.last_bars.entry(id).or_default(),
            &bar,
            !npc_hits.is_empty(),
        );
        if !npc_hits.is_empty() || !info.bars.is_empty() {
            info.mask |= HIT;
            info.hits = npc_hits;
        }
        let mask = info.mask;
        infos.insert(id, info);
        mask
    };
    let mut w = BitWriter::default();
    let prev_count = session.indices.len().min(max_local);
    w.bits(8, prev_count as u32);
    let mut next: Vec<i64> = Vec::new();
    let mut order: Vec<i64> = Vec::new();
    let mut readd = HashSet::new();
    for &id in session.indices.clone().iter().take(prev_count) {
        let Some(&i) = index.get(&id).filter(|_| desired_set.contains(&id)) else {
            w.bits(1, 1);
            w.bits(2, 3);
            session.last_target.remove(&id);
            session.last_bars.remove(&id);
            continue;
        };
        let upd = updates.get(&id).copied();
        let kind = type_of(&frame.npcs[i]);
        // A snap, more steps than the run code carries (a glide), or a presentation change for
        // this observer, re-adds the NPC.
        if upd.is_some_and(|u| u.snap || u.directions.len() > 2)
            || session.last_type.get(&id).is_some_and(|&t| t != kind)
        {
            w.bits(1, 1);
            w.bits(2, 3);
            readd.insert(id);
            session.last_target.remove(&id);
            session.last_bars.remove(&id);
            continue;
        }
        let needs = info_for(session, &mut frame.npcs[i]) != 0;
        let dirs = upd.map_or(&[][..], |u| &u.directions[..]);
        let trav = upd.map_or(&[][..], |u| &u.traversals[..]);
        match dirs {
            [] => {
                w.bits(1, needs as u32);
                if needs {
                    w.bits(2, 0);
                }
            }
            [d] => {
                w.bits(1, 1);
                if trav.first().map_or(1, |t| t & 3) == 0 {
                    w.bits(2, 2);
                    w.bits(1, 0);
                } else {
                    w.bits(2, 1);
                }
                w.bits(3, (d & 7) as u32);
                w.bits(1, needs as u32);
            }
            [d0, d1, ..] => {
                w.bits(1, 1);
                w.bits(2, 2);
                let run = |k: usize| trav.get(k).map_or(2, |t| t & 3) == 2;
                if run(0) && run(1) {
                    w.bits(1, 1);
                    w.bits(3, (d0 & 7) as u32);
                    w.bits(3, (d1 & 7) as u32);
                } else {
                    w.bits(1, 0);
                    w.bits(3, (d0 & 7) as u32);
                }
                w.bits(1, needs as u32);
            }
        }
        if needs {
            order.push(id);
        }
        next.push(id);
    }

    let mut next_set: HashSet<i64> = next.iter().copied().collect();
    let adds: Vec<i64> = desired
        .iter()
        .copied()
        .filter(|id| !next_set.contains(id))
        .collect();
    let rel = |n: &Npc| (n.tile_x - viewer.tile_x, n.tile_y - viewer.tile_y);
    let large = adds.iter().any(|id| {
        let (dx, dy) = rel(&frame.npcs[index[id]]);
        !(-16..=15).contains(&dx) || !(-16..=15).contains(&dy)
    });
    let primary_world = (viewer.instance_world_view_id == Some(viewer.world_view_id))
        .then_some(viewer.world_view_id);
    let max_add = max_local.saturating_sub(next.len());
    for &id in adds.iter().take(max_add) {
        let i = index[&id];
        // NPC ids are reused for respawns: reset this id's caches.
        session.last_target.remove(&id);
        session.last_bars.remove(&id);
        let needs = info_for(session, &mut frame.npcs[i]) != 0;
        let npc = &frame.npcs[i];
        let (dx, dy) = rel(npc);
        w.bits(16, (id & 0xffff) as u32);
        w.bits(1, needs as u32);
        // A rebuilt instance is the recipient's primary scene; only moving world entities keep an id.
        let wv = if primary_world == Some(npc.world_view_id) {
            -1
        } else {
            npc.world_view_id as i32 as i64
        };
        if wv >= 0 {
            w.bits(1, 1);
            w.bits(32, (wv & 0xffff) as u32);
        } else {
            w.bits(1, 0);
        }
        w.bits(1, (readd.contains(&id) && !glides.contains_key(&id)) as u32);
        let bits = if large { 8 } else { 5 };
        w.bits(bits, (dy & ((1 << bits) - 1)) as u32);
        w.bits(bits, (dx & ((1 << bits) - 1)) as u32);
        w.bits(
            3,
            ROTATIONS
                .iter()
                .position(|&r| r == npc.rot & 2047)
                .unwrap_or(0) as u32,
        );
        let kind = type_of(npc);
        w.bits(14, (kind & 0x3fff) as u32);
        session.last_type.insert(id, kind);
        if needs {
            order.push(id);
        }
        next.push(id);
        next_set.insert(id);
    }
    w.bits(16, 0xffff);

    next.truncate(max_local);
    session.indices = next;
    session.last_target.retain(|id, _| next_set.contains(id));
    session.last_type.retain(|id, _| next_set.contains(id));
    session.last_bars.retain(|id, _| next_set.contains(id));

    let wb = w.bytes();
    for id in order {
        if let Some(info) = infos.get(&id).filter(|i| i.mask != 0) {
            write_blocks(wb, info);
        }
    }
    NpcSyncResult {
        packet: w.finish(),
        large,
        visible: desired,
    }
}

fn write_blocks(w: &mut Writer, info: &Info) {
    let mask = info.mask;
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
    if mask & FACE_ENTITY != 0 {
        w.u16_le_add(info.target as i64);
        w.u8_add((info.target >> 16) as i64);
    }
    if mask & HIT != 0 {
        w.u8_sub(info.hits.len().min(255) as i64);
        for h in info.hits.iter().take(255) {
            let damage = actor::clamp_smart(h.damage);
            match (h.kind2, h.damage2) {
                _ if h.kind < 0 => w.smart(32766),
                (Some(k2), Some(d2)) if k2 >= 0 && d2 >= 0 => {
                    w.smart(32767);
                    w.smart(actor::clamp_smart(h.kind));
                    w.smart(damage);
                    w.smart(actor::clamp_hit_type(k2));
                    w.smart(actor::clamp_smart(d2));
                }
                _ => {
                    w.smart(actor::clamp_smart(h.kind));
                    w.smart(damage);
                }
            }
            w.smart(actor::clamp_smart(h.delay_cycles));
        }
        w.u8_add(info.bars.len().min(255) as i64);
        for b in info.bars.iter().take(255) {
            w.smart(actor::clamp_smart(b.id));
            if b.removed {
                w.smart(32767);
            } else {
                w.smart(0);
                w.smart(0);
                w.u8_neg(b.health);
            }
        }
    }
    if mask & SAY != 0 {
        w.str_cp1252(&info.say);
    }
    if mask & COLOR_OVERRIDE != 0 {
        let c = &info.color;
        w.u16_be_add(0);
        w.u16_be_add(info.color_end);
        w.u8_neg(c.hue);
        w.u8_sub(c.sat);
        w.u8_neg(c.lum);
        w.u8_sub(c.amount);
    }
    if mask & SPOT_ANIM != 0 {
        w.u8(info.spots.len().min(255) as i64);
        for s in info.spots.iter().take(255) {
            w.u8_add(s.slot & 0xff);
            w.u16_le(if s.id >= 0 { s.id } else { 0xffff });
            w.u32_me(((s.height & 0xffff) << 16) | (s.delay_cycles & 0xffff));
        }
    }
    if mask & SEQUENCE != 0 {
        w.u16(if info.seq.0 >= 0 { info.seq.0 } else { 0xffff });
        w.u8(info.seq.1);
    }
    if mask & FACE_COORD != 0 {
        // Absolute tile, then OSRS's instant flag (0: turn at the NPC's turn speed).
        w.u16(info.face.0 & 0xffff);
        w.u16(info.face.1 & 0xffff);
        w.u8(0);
    }
    if mask & GLIDE != 0 {
        w.u8(info.glide);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ENG-61: the chunk index finds exactly what a scan of every NPC finds, large NPCs and
    /// chunk edges included.
    #[test]
    fn the_chunk_index_sees_what_a_full_scan_sees() {
        let mut seed = 7u64;
        let mut next = |n: i64| {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (seed >> 33) as i64 % n
        };
        let npcs: Vec<Npc> = (0..4000)
            .map(|id| Npc {
                id,
                tile_x: 3150 + next(100),
                tile_y: 3150 + next(100),
                level: next(2),
                size: 1 + next(5),
                world_view_id: -1,
                ..Npc::default()
            })
            .collect();
        let index = NpcFrameIndex::new(&npcs, &[]);
        for _ in 0..200 {
            let v = NpcViewer {
                tile_x: 3150 + next(100),
                tile_y: 3150 + next(100),
                level: next(2),
                world_view_id: -1,
                ..NpcViewer::default()
            };
            let mut near: Vec<usize> = (index.near(&v, 15))
                .filter(|&i| visible(&npcs[i], &v, 15))
                .collect();
            near.sort_unstable();
            let all: Vec<usize> = (0..npcs.len())
                .filter(|&i| visible(&npcs[i], &v, 15))
                .collect();
            assert_eq!(near, all);
        }
    }

    #[test]
    fn a_face_coord_is_the_last_block() {
        let npc = Npc {
            id: 5,
            type_id: 1,
            tile_x: 3220,
            tile_y: 3218,
            size: 1,
            world_view_id: -1,
            interaction_index: -1,
            ..Npc::default()
        };
        let viewer = NpcViewer {
            tile_x: 3220,
            tile_y: 3218,
            world_view_id: -1,
            ..NpcViewer::default()
        };
        let mut session = NpcSyncSession::default();
        let mut frame = NpcFrame {
            tick_ms: 600,
            npcs: vec![npc.clone()],
            ..NpcFrame::default()
        };
        encode(&mut session, &viewer, &mut frame);
        let mut frame = NpcFrame {
            tick_ms: 600,
            npcs: vec![npc],
            updates: vec![NpcUpdate {
                id: 5,
                face_coord: Some((3222, 3218)),
                ..NpcUpdate::default()
            }],
            ..NpcFrame::default()
        };
        let packet = encode(&mut session, &viewer, &mut frame).packet;
        assert_eq!(packet[packet.len() - 6..], [0x4, 0x0c, 0x96, 0x0c, 0x92, 0]);
    }

    /// The world's `npcSync` sets how far NPCs show and how many stream at once.
    #[test]
    fn npc_sync_limits_come_from_the_frame() {
        let npc = |id: i64, x: i64| Npc {
            id,
            type_id: 1,
            tile_x: x,
            tile_y: 3218,
            size: 1,
            world_view_id: -1,
            interaction_index: -1,
            ..Npc::default()
        };
        let viewer = NpcViewer {
            tile_x: 3200,
            tile_y: 3218,
            world_view_id: -1,
            ..NpcViewer::default()
        };
        let seen = |limits| {
            let mut frame = NpcFrame {
                tick_ms: 600,
                npcs: vec![npc(1, 3201), npc(2, 3218)],
                limits,
                ..NpcFrame::default()
            };
            encode(&mut NpcSyncSession::default(), &viewer, &mut frame).visible
        };
        assert_eq!(seen(None), vec![1]);
        let wide = NpcSyncLimits {
            view_distance: 20,
            ..NpcSyncLimits::default()
        };
        assert_eq!(seen(Some(wide)), vec![1, 2]);
        let one = NpcSyncLimits {
            max_local: 1,
            ..wide
        };
        assert_eq!(seen(Some(one)), vec![1]);
    }

    /// Three steps in one tick: removed and re-added near, not jumping, with a walk glide
    /// block, which the client glides along (`apps/client/tests/npc-face-coord.test.ts`).
    /// Pinned in `fixtures/npc-glide.json`.
    #[test]
    fn three_steps_glide_as_a_near_readd() {
        let npc = |x: i64| Npc {
            id: 5,
            type_id: 1,
            tile_x: x,
            tile_y: 3218,
            size: 1,
            world_view_id: -1,
            interaction_index: -1,
            ..Npc::default()
        };
        let viewer = NpcViewer {
            tile_x: 3220,
            tile_y: 3218,
            world_view_id: -1,
            ..NpcViewer::default()
        };
        let mut session = NpcSyncSession::default();
        let mut frame = NpcFrame {
            tick_ms: 600,
            npcs: vec![npc(3220)],
            ..NpcFrame::default()
        };
        let first = encode(&mut session, &viewer, &mut frame).packet;
        let mut frame = NpcFrame {
            tick_ms: 600,
            npcs: vec![npc(3223)],
            updates: vec![NpcUpdate {
                id: 5,
                directions: vec![4, 4, 4],
                traversals: vec![1, 1, 1],
                ..NpcUpdate::default()
            }],
            ..NpcFrame::default()
        };
        let second = encode(&mut session, &viewer, &mut frame).packet;
        assert_eq!(second.last(), Some(&1), "the glide block, walking, is last");
        let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
        let json = format!(
            "{{\n  \"first\": \"{}\",\n  \"second\": \"{}\"\n}}\n",
            hex(&first),
            hex(&second)
        );
        let path = format!("{}/../fixtures/npc-glide.json", env!("CARGO_MANIFEST_DIR"));
        if std::env::var_os("UPDATE_SYNC").is_some() {
            std::fs::write(&path, json).unwrap();
        } else {
            let pinned = std::fs::read_to_string(&path).unwrap();
            assert_eq!(pinned, json, "rerun with UPDATE_SYNC=1 if intended");
        }
    }
}
