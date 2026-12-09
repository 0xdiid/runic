//! Player versus player (`PvpEligibility`, `PvpSkulling`, `SkullStatus`, `MultiCombatZones`,
//! `FeroxEnclave`, `WildernessDungeon`): the pack's zones, who may attack whom, skulls, the
//! single-way PJ timer, and the spell effects that only land on players. The OSRS wilderness is
//! one level-range PvP zone.

use std::collections::BTreeMap;

use kit_combat::{Attack, Hitsplat};
use kit_core::EntityRef;
use kit_core::TickContext;
use kit_protocol::players::HeadIcons;
use serde::Deserialize;
use serde_json::Value as Json;

use crate::content::Content;
use crate::ids::IconIds;
use crate::world::{Player, World};

/// One level band of a level-range zone: `level = offset + (y - base_y) * mul / div`
/// (truncating), or `fixed`.
#[derive(Clone, Debug, PartialEq)]
pub struct LevelBand {
    pub rect: [i64; 5],
    pub base_y: i64,
    pub mul: i64,
    pub div: i64,
    pub offset: i64,
    pub fixed: Option<i64>,
}

/// Where a zone lies: a rectangle, a polygon of tile corners on one level, or a region.
#[derive(Clone, Debug, PartialEq)]
pub enum Place {
    Rect([i64; 5]),
    Polygon { level: i64, points: Vec<(i64, i64)> },
    Region(i64),
}

impl Place {
    fn contains(&self, x: i64, y: i64, level: i64) -> bool {
        match self {
            Place::Rect(r) => in_rect(r, x, y, level),
            Place::Region(r) => ((x >> 6) << 8 | (y >> 6)) == *r,
            Place::Polygon { level: l, points } => *l == level && in_polygon(points, x, y),
        }
    }
}

/// Zone flags the engine and the rulesets read.
pub mod flag {
    /// Players may fight here.
    pub const PVP: &str = "pvp";
    /// The zone's `levels` give a PvP level; rulesets limit fights by it.
    pub const LEVEL_RANGE: &str = "levelRange";
    /// Several attackers may fight one target.
    pub const MULTI: &str = "multi";
    /// No PvP: carved out of every PvP zone.
    pub const SAFE: &str = "safe";
    /// A death here loses nothing.
    pub const SAFE_DEATH: &str = "safeDeath";
    /// PvP-only supplies work here.
    pub const PVP_SUPPLIES: &str = "pvpSupplies";
    /// Instanced copies of these tiles drop the `pvp` and `safeDeath` flags.
    pub const MAIN_WORLD: &str = "mainWorld";
}

/// An area the pack declares, with what holds inside it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Zone {
    pub name: String,
    pub flags: Vec<String>,
    pub places: Vec<Place>,
    /// Level bands (a `levelRange` zone): also where the zone lies, first hit wins.
    pub levels: Vec<LevelBand>,
    /// Only on worlds `worlds` gives this flag (a PvP world's zones).
    pub world: Option<String>,
}

impl Zone {
    fn has(&self, flag: &str) -> bool {
        self.flags.iter().any(|f| f == flag)
    }

    /// The first level band at the tile, its level clamped at 0.
    fn level_at(&self, x: i64, y: i64, level: i64) -> Option<i64> {
        let b = self.levels.iter().find(|b| in_rect(&b.rect, x, y, level))?;
        Some(
            b.fixed
                .unwrap_or(b.offset + (y - b.base_y) * b.mul / b.div)
                .max(0),
        )
    }
}

/// `areas.json`: the pack's zones, `{ "zones": [{ name, flags, rects, polygons, regions,
/// levels }] }`. Rectangles are `[minX, minY, maxX, maxY, level]` (level -1 for every level).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Areas {
    pub zones: Vec<Zone>,
    /// `worlds`: flags by world number, which gate the zones that name one.
    pub worlds: BTreeMap<i64, Vec<String>>,
}

/// `[minX, minY, maxX, maxY]`, or with a level (-1 every level).
#[derive(Deserialize)]
#[serde(untagged)]
enum RectJson {
    Level([i64; 5]),
    Any([i64; 4]),
}

impl RectJson {
    fn get(&self) -> [i64; 5] {
        match *self {
            RectJson::Level(r) => r,
            RectJson::Any([a, b, c, d]) => [a, b, c, d, -1],
        }
    }
}

pub(crate) fn in_rect(r: &[i64; 5], x: i64, y: i64, level: i64) -> bool {
    x >= r[0] && y >= r[1] && x <= r[2] && y <= r[3] && (r[4] < 0 || r[4] == level)
}

/// A level band: a fixed `level`, or `offset + (y - baseY) * mul / div` with `baseY` the
/// rectangle's southern edge unless given.
#[derive(Deserialize)]
#[serde(untagged)]
enum BandJson {
    Fixed(FixedBand),
    Scaled(ScaledBand),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FixedBand {
    #[serde(default, rename = "name")]
    _name: Option<String>,
    rect: RectJson,
    level: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScaledBand {
    #[serde(default, rename = "name")]
    _name: Option<String>,
    rect: RectJson,
    base_y: Option<i64>,
    mul: i64,
    div: std::num::NonZeroI64,
    offset: i64,
}

impl BandJson {
    fn band(self) -> LevelBand {
        match self {
            BandJson::Fixed(b) => LevelBand {
                rect: b.rect.get(),
                base_y: 0,
                mul: 0,
                div: 1,
                offset: 0,
                fixed: Some(b.level),
            },
            BandJson::Scaled(b) => {
                let rect = b.rect.get();
                LevelBand {
                    rect,
                    base_y: b.base_y.unwrap_or(rect[1]),
                    mul: b.mul,
                    div: b.div.get(),
                    offset: b.offset,
                    fixed: None,
                }
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PolygonJson {
    #[serde(default, rename = "name")]
    _name: Option<String>,
    #[serde(default)]
    level: i64,
    polygon: Vec<(i64, i64)>,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct ZoneJson {
    name: String,
    #[serde(rename = "note")]
    _note: Option<String>,
    flags: Vec<String>,
    rects: Vec<RectJson>,
    polygons: Vec<PolygonJson>,
    regions: Vec<i64>,
    levels: Vec<BandJson>,
    world: Option<String>,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
struct AreasJson {
    zones: Vec<ZoneJson>,
    worlds: BTreeMap<i64, Vec<String>>,
}

impl From<AreasJson> for Areas {
    fn from(a: AreasJson) -> Self {
        let zone = |z: ZoneJson| Zone {
            name: z.name,
            flags: z.flags,
            places: (z.rects.iter().map(|r| Place::Rect(r.get())))
                .chain(z.polygons.into_iter().map(|p| Place::Polygon {
                    level: p.level,
                    points: p.polygon,
                }))
                .chain(z.regions.into_iter().map(Place::Region))
                .collect(),
            levels: z.levels.into_iter().map(BandJson::band).collect(),
            world: z.world,
        };
        Self {
            zones: a.zones.into_iter().map(zone).collect(),
            worlds: a.worlds,
        }
    }
}

impl Areas {
    pub fn parse(text: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str::<AreasJson>(text).map(Self::from)
    }

    pub fn from_json(v: &Json) -> Result<Self, serde_json::Error> {
        AreasJson::deserialize(v).map(Self::from)
    }

    /// Drops the zones gated to world flags world `n` lacks. Until then no gated zone counts.
    pub fn on_world(mut self, n: i64) -> Self {
        let flags = self.worlds.get(&n).cloned().unwrap_or_default();
        (self.zones).retain(|z| z.world.as_ref().is_none_or(|w| flags.contains(w)));
        for z in &mut self.zones {
            z.world = None;
        }
        self
    }

    fn in_zone(&self, z: &Zone, (x, y, level): (i64, i64, i64)) -> bool {
        if z.world.is_some() {
            return false;
        }
        if z.has(flag::LEVEL_RANGE) {
            return !self.is_safe(x, y, level) && z.level_at(x, y, level).is_some_and(|l| l > 0);
        }
        z.places.iter().any(|p| p.contains(x, y, level)) || z.level_at(x, y, level).is_some()
    }

    fn is_safe(&self, x: i64, y: i64, level: i64) -> bool {
        (self
            .zones
            .iter()
            .filter(|z| z.world.is_none() && z.has(flag::SAFE)))
        .any(|z| z.places.iter().any(|p| p.contains(x, y, level)))
    }

    /// Whether a zone with `flag` covers the tile in world view `wv`.
    pub fn flagged(&self, f: &str, x: i64, y: i64, level: i64, wv: i64) -> bool {
        let t = (x, y, level);
        let hit = (self.zones.iter().filter(|z| z.has(f))).any(|z| self.in_zone(z, t));
        if !hit {
            return false;
        }
        let instanced_main = wv != -1
            && (f == flag::PVP || f == flag::SAFE_DEATH)
            && (self.zones.iter().filter(|z| z.has(flag::MAIN_WORLD))).any(|z| self.in_zone(z, t));
        !instanced_main
    }

    /// The PvP level of the first level-range zone at the tile: 0 outside them and in safe
    /// zones (OSRS: `getWildernessLevel`).
    pub fn pvp_level(&self, x: i64, y: i64, level: i64) -> i64 {
        if self.is_safe(x, y, level) {
            return 0;
        }
        (self
            .zones
            .iter()
            .filter(|z| z.world.is_none() && z.has(flag::LEVEL_RANGE)))
        .find_map(|z| z.level_at(x, y, level))
        .unwrap_or(0)
    }

    pub fn is_multi(&self, x: i64, y: i64, level: i64) -> bool {
        self.flagged(flag::MULTI, x, y, level, -1)
    }

    /// `inPvpArea`: a PvP zone that is not safe.
    pub fn is_pvp(&self, x: i64, y: i64, level: i64, wv: i64) -> bool {
        !self.is_safe(x, y, level) && self.flagged(flag::PVP, x, y, level, wv)
    }

    pub fn is_safe_death(&self, x: i64, y: i64, level: i64, wv: i64) -> bool {
        self.flagged(flag::SAFE_DEATH, x, y, level, wv)
    }

    /// Where PvP-only supplies work (OSRS: blighted supplies, the wilderness).
    pub fn allows_pvp_supplies(&self, x: i64, y: i64, level: i64) -> bool {
        self.flagged(flag::PVP_SUPPLIES, x, y, level, -1)
    }
}

/// `isFeroxEnclaveInterior`: the tile centre inside the polygon, or on one of its edges.
fn in_polygon(points: &[(i64, i64)], x: i64, y: i64) -> bool {
    // Doubled coordinates keep the tile centre (x + 0.5) exact.
    let (px, py) = (2 * x + 1, 2 * y + 1);
    let mut inside = false;
    for (i, &(ax, ay)) in points.iter().enumerate() {
        let (bx, by) = points[(i + points.len() - 1) % points.len()];
        let (ax, ay, bx, by) = (2 * ax, 2 * ay, 2 * bx, 2 * by);
        let on_edge = (px - ax) * (by - ay) == (py - ay) * (bx - ax)
            && (ax.min(bx)..=ax.max(bx)).contains(&px)
            && (ay.min(by)..=ay.max(by)).contains(&py);
        if on_edge {
            return true;
        }
        if (ay > py) != (by > py) {
            // px < (bx - ax) * (py - ay) / (by - ay) + ax, without the division.
            let (lhs, rhs) = ((px - ax) * (by - ay), (bx - ax) * (py - ay));
            if if by > ay { lhs < rhs } else { lhs > rhs } {
                inside = !inside;
            }
        }
    }
    inside
}

/// What the engine keeps per player for PvP.
#[derive(Clone, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct PvpState {
    /// Ticks of ordinary skull left; 0 is unskulled.
    pub skull_ticks: i64,
    /// Players who attacked this one first, and until when it may hit back without a skull.
    pub aggressors: BTreeMap<u32, u64>,
    /// The last attack this player launched: its target and tick.
    pub last_target: Option<(EntityRef, u64)>,
    /// The last attack launched at this player: its attacker and tick.
    pub last_attacker: Option<(EntityRef, u64)>,
    /// The last PvP attack either way.
    pub last_pvp: Option<u64>,
    /// Last accepted outgoing attack on another player; later NPC attacks do not erase it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_player_attack: Option<u64>,
    /// The PvP level, multi-combat and PvP zone flags the client last got (a new client:
    /// none).
    pub hud: (i64, bool, bool),
}

impl PvpState {
    /// Preserve known outgoing history from older snapshots without inferring it from incoming combat.
    pub fn last_player_attack_tick(&self, owner: u32) -> Option<u64> {
        let known = match self.last_target {
            Some((EntityRef::Player(target), tick)) if target != owner => Some(tick),
            _ => None,
        };
        self.last_player_attack.into_iter().chain(known).max()
    }

    pub fn skulled(&self) -> bool {
        self.skull_ticks > 0
    }

    pub(crate) fn recent_pvp(&self, tick: u64, ticks: u64) -> bool {
        self.last_pvp.is_some_and(|t| tick < t + ticks)
    }

    /// Whether this player may hit `target` back without a skull.
    pub fn may_retaliate(&self, target: u32, tick: u64) -> bool {
        self.aggressors
            .get(&target)
            .is_some_and(|&until| until > tick)
    }
}

pub fn player_tile(p: &Player) -> (i64, i64, i64) {
    let a = &p.actor;
    (a.tile_x.into(), a.tile_y.into(), a.level.into())
}

/// The neutral PvP area rule: both players in PvP zones, and inside level-range zones a
/// combat level gap no larger than the lower PvP level.
pub fn zone_refusal(world: &World, a: &Player, b: &Player) -> Option<&'static str> {
    let areas = &world.rules.areas;
    let (at, bt) = (player_tile(a), player_tile(b));
    let (wa, wb) = (
        world.content.world_view(a.id),
        world.content.world_view(b.id),
    );
    if !areas.is_pvp(at.0, at.1, at.2, wa) {
        return Some("You can't fight other players here.");
    }
    if !areas.is_pvp(bt.0, bt.1, bt.2, wb) {
        return Some("That player is out of reach.");
    }
    let (la, lb) = (
        areas.pvp_level(at.0, at.1, at.2),
        areas.pvp_level(bt.0, bt.1, bt.2),
    );
    if la == 0 && lb == 0 {
        return None;
    }
    if la == 0 || lb == 0 {
        return Some("That player is out of reach.");
    }
    let gap = (world.combat_level(a) - world.combat_level(b)).abs();
    (gap > la.min(lb)).then_some("Your level difference is too great.")
}

/// The ruleset's PvP checks plus content. `initiation` is a click; the combat phase rechecks a
/// running fight with the area rules only.
pub(crate) fn refusal(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    attacker: u32,
    target: u32,
    initiation: bool,
) -> Option<String> {
    let tick = ctx.tick;
    let (Some(a), Some(b)) = (world.players.get(&attacker), world.players.get(&target)) else {
        return Some(String::new());
    };
    let views = world.content.world_view(attacker) != world.content.world_view(target);
    if attacker == target || views || a.actor.level != b.actor.level || b.locked || !b.connected() {
        return Some(String::new());
    }
    let ruleset = world.ruleset.clone();
    let ruleset = crate::combat_rules(&*ruleset);
    if let Some(why) = ruleset.pvp_area_refusal(world, a, b) {
        return Some(why.into());
    }
    if initiation && let Some(why) = ruleset.pvp_initiation_refusal(world, a, b, tick) {
        return Some(why);
    }
    content.player_attack_failure(world, ctx, attacker, target)
}

/// Player op 1: the checks, then walk into reach of the target.
pub(crate) fn attack(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    id: u32,
    target: u32,
) -> Result<(), String> {
    if !world.players.get(&target).is_some_and(Player::connected) {
        return Err(format!("no player {target}"));
    }
    crate::trade::interrupt(world, id);
    content.on_interrupt(world, ctx, id);
    if let Some(why) = refusal(world, ctx, content, id, target, true) {
        if why.is_empty() {
            return Err("that player cannot be attacked".into());
        }
        crate::messages::chat(world, id, &why);
        return Ok(());
    }
    let p = &world.players[&id];
    let run = p.resolve_run(p.wants_to_run());
    if crate::combat::start_attack(world, id, EntityRef::Player(target), run) {
        Ok(())
    } else {
        Err(format!("no route to player {target}"))
    }
}

/// Before the combat tick: a running PvP fight whose rules no longer hold ends.
pub(crate) fn validate(world: &mut World, ctx: &mut TickContext, content: &mut dyn Content) {
    let fights: Vec<(u32, u32)> = world
        .combat
        .players
        .iter()
        .filter_map(|(&id, f)| match f.target {
            Some(EntityRef::Player(t)) => Some((id, t)),
            _ => None,
        })
        .collect();
    for (id, target) in fights {
        if let Some(why) = refusal(world, ctx, content, id, target, false) {
            if let Some(f) = world.combat.players.get_mut(&id) {
                f.target = None;
                f.manual_spell = None;
            }
            world.combat_routes.remove(&EntityRef::Player(id));
            if let Some(p) = world.players.get_mut(&id) {
                p.clear_interaction_target();
            }
            if !why.is_empty() {
                crate::messages::chat(world, id, &why);
            }
        }
    }
}

/// After the attacks launch: engagement for the PJ timer, then `recordPvpSkullAttack`.
pub(crate) fn launched(world: &mut World, attacks: &[Attack], tick: u64) {
    for a in attacks {
        let ruleset = world.ruleset.clone();
        crate::combat_rules(&*ruleset).attack_launched(world, a, tick);
        if let EntityRef::Player(id) = a.attacker
            && let Some(p) = world.players.get_mut(&id)
        {
            p.pvp.last_target = Some((a.target, tick));
        }
        if let EntityRef::Player(id) = a.target
            && let Some(p) = world.players.get_mut(&id)
        {
            p.pvp.last_attacker = Some((a.attacker, tick));
        }
        let (EntityRef::Player(from), EntityRef::Player(to)) = (a.attacker, a.target) else {
            continue;
        };
        if from == to {
            continue;
        }
        if let Some(player) = world.players.get_mut(&from) {
            player.pvp.last_player_attack = Some(tick);
        }
        for id in [from, to] {
            if let Some(p) = world.players.get_mut(&id) {
                p.pvp.last_pvp = Some(tick);
            }
        }
        let (Some(pa), Some(pb)) = (world.players.get(&from), world.players.get(&to)) else {
            continue;
        };
        if !crate::combat_rules(&*world.ruleset).pvp_marks_aggressor(world, pa, pb, tick) {
            continue;
        }
        let icons = world.rules.ids.icons;
        let skull_ticks = world.rules.constants.pvp.skull_ticks;
        skull(world.players.get_mut(&from).unwrap(), icons, skull_ticks);
        world
            .players
            .get_mut(&to)
            .unwrap()
            .pvp
            .aggressors
            .insert(from, tick + skull_ticks as u64);
    }
}

/// `applyOrdinarySkull`: never shortens a longer skull.
pub(crate) fn skull(p: &mut Player, ids: IconIds, ticks: i64) {
    let icons = p
        .appearance
        .head_icons
        .get_or_insert_with(HeadIcons::default);
    let icon = icons.skull.unwrap_or(-1);
    if icon != -1 && icon != ids.skull && icon != ids.cosmetic_skull {
        return;
    }
    if icon != ids.skull {
        icons.skull = Some(ids.skull);
        p.appearance_changed = true;
    }
    p.pvp.skull_ticks = p.pvp.skull_ticks.max(ticks);
}

pub(crate) fn unskull(p: &mut Player, ids: IconIds) {
    p.pvp.skull_ticks = 0;
    if let Some(icons) = p.appearance.head_icons.as_mut()
        && icons.skull == Some(ids.skull)
    {
        icons.skull = None;
        p.appearance_changed = true;
    }
}

/// `updateSkullStatus`, after the timers count down: recent PvP combat holds the last tick.
pub(crate) fn tick_player(p: &mut Player, ids: IconIds, recent_pvp: u64, tick: u64) {
    p.pvp.aggressors.retain(|_, &mut until| until > tick);
    if p.pvp.skull_ticks <= 0 {
        return;
    }
    p.pvp.skull_ticks -= 1;
    if p.pvp.skull_ticks == 0 {
        if p.pvp.recent_pvp(tick, recent_pvp) {
            p.pvp.skull_ticks = 1;
        } else {
            unskull(p, ids);
        }
    }
}

/// `handleMagicPvpEffects` for landed spells on players, which the game's rules handle; binds,
/// curses and blood healing are hit effects.
pub(crate) fn spell_effects(world: &mut World, hits: &[Hitsplat]) {
    let ruleset = world.ruleset.clone();
    for h in hits {
        if let (EntityRef::Player(target), Some((spell, true)), EntityRef::Player(caster)) =
            (h.target, h.spell, h.source)
        {
            crate::combat_rules(&*ruleset).player_spell_landed(world, caster, target, spell);
        }
    }
}

/// A frozen player cannot walk.
pub(crate) fn frozen(world: &World, id: u32, tick: u64) -> bool {
    world
        .combat
        .players
        .get(&id)
        .is_some_and(|f| (tick as i64) < f.freeze_until)
}

/// The PvP level overlay (OSRS: the wilderness, 90) and the multi-combat icon follow the
/// player's tile, as the TS movement phase: it opens on entering a level-range zone and closes
/// on leaving.
pub(crate) fn sync_hud(world: &mut World) {
    let ids: Vec<u32> = world
        .players
        .values()
        .filter(|p| p.connected())
        .map(|p| p.id)
        .collect();
    for id in ids {
        let p = &world.players[&id];
        let (x, y, level) = player_tile(p);
        let areas = &world.rules.areas;
        let now = (
            areas.pvp_level(x, y, level),
            areas.is_multi(x, y, level),
            areas.is_pvp(x, y, level, world.content.world_view(id)),
        );
        let (was_level, was_multi, was_pvp) = p.pvp.hud;
        if (was_level, was_multi, was_pvp) == now {
            continue;
        }
        world.players.get_mut(&id).unwrap().pvp.hud = now;
        let ids = &world.rules.ids;
        let (in_wild, multi) = (ids.varbits.in_pvp_level_area, ids.varbits.multicombat_area);
        let c = &mut world.content;
        let varbit = |c: &mut crate::host::ContentState, varbit_id: i64, on: bool| {
            let value = i64::from(on);
            c.out(id)
                .vars
                .push(kit_protocol::wire::ServerMessage::Varbit { varbit_id, value });
        };
        if now.0 > 0 && was_level == 0 {
            let mode = c.player(id).display_mode;
            let o = crate::host::OpenOptions {
                target: Some(ids.gameframe.uid("pvpIcons", mode)),
                kind: Some(1),
                modal: Some(false),
                scope: Some("pvp_icons".into()),
                ..Default::default()
            };
            c.open(id, ids.groups.pvp_icons, o);
            varbit(c, in_wild.into(), true);
        } else if now.0 == 0 && was_level > 0 {
            c.close_where(id, false, |e| e.scope.as_deref() == Some("pvp_icons"));
            varbit(c, in_wild.into(), false);
        }
        if now.0 > 0 && now.0 != was_level {
            // Draws the level component from the player's coordinates.
            let run = serde_json::json!({ "action": "run_script", "scriptId": ids.scripts.pvp_level,
                "args": [ids.components.pvp_level.uid()] });
            c.widget(id, run);
        }
        if now.1 != was_multi {
            varbit(c, multi.into(), now.1);
        }
        if now.2 != was_pvp {
            // The PvP zones, not the client, decide when players can be attacked: op 1 is
            // the one `attack` answers.
            if let Some(text) = &world.rules.pvp_attack_op {
                c.out(id)
                    .vars
                    .push(kit_protocol::wire::ServerMessage::PlayerOp {
                        index: kit_protocol::wire::PLAYER_OP_ATTACK.into(),
                        text: now.2.then(|| text.clone()),
                        priority: true,
                    });
            }
            if let Some(orb) = ids.varbits.pvp_area {
                varbit(c, orb.into(), now.2);
            }
        }
    }
}

#[cfg(test)]
mod zone_tests {
    use super::*;

    /// A game's own zones: a level-range arena with a safe pocket, and a flat multi PvP pit.
    #[test]
    fn pack_declared_zones() {
        let a = Areas::from_json(&serde_json::json!({ "zones": [
            { "name": "arena", "flags": ["pvp", "levelRange"], "levels": [{ "rect": [0, 0, 9, 9, 0], "level": 5 }] },
            { "name": "pocket", "flags": ["safe"], "rects": [[0, 0, 1, 1, 0]] },
            { "name": "pit", "flags": ["pvp", "multi", "safeDeath", "mainWorld"], "rects": [[20, 20, 29, 29, -1]] },
        ]}))
        .unwrap();
        assert_eq!(a.pvp_level(5, 5, 0), 5);
        assert!(a.is_pvp(5, 5, 0, -1) && !a.is_multi(5, 5, 0));
        assert!(
            !a.is_pvp(1, 1, 0, -1) && a.pvp_level(1, 1, 0) == 0,
            "safe pocket"
        );
        assert!(a.is_pvp(25, 25, 1, -1) && a.is_multi(25, 25, 1) && a.pvp_level(25, 25, 1) == 0);
        assert!(
            !a.is_pvp(25, 25, 1, 3) && !a.is_safe_death(25, 25, 1, 3),
            "an instanced copy"
        );
        assert!(!a.is_pvp(50, 50, 0, -1) && !a.allows_pvp_supplies(5, 5, 0));
    }

    /// A zone gated to a world flag applies only on the worlds `worlds` gives it.
    #[test]
    fn world_gated_zones() {
        let v = serde_json::json!({ "worlds": { "304": ["pvp"] }, "zones": [
            { "name": "pvp world", "world": "pvp", "flags": ["pvp", "levelRange"],
              "levels": [{ "rect": [0, 0, 99, 99, -1], "level": 15 }] },
        ]});
        let pvp = Areas::from_json(&v).unwrap().on_world(304);
        assert!(pvp.is_pvp(5, 5, 0, -1) && pvp.pvp_level(5, 5, 0) == 15);
        let normal = Areas::from_json(&v).unwrap().on_world(301);
        assert!(!normal.is_pvp(5, 5, 0, -1) && normal.pvp_level(5, 5, 0) == 0);
    }
    #[test]
    fn outgoing_player_history_is_directional_and_legacy_snapshots_still_load() {
        let mut state = PvpState::default();
        let legacy = serde_json::to_value(&state).unwrap();
        assert!(legacy.get("last_player_attack").is_none());
        state = serde_json::from_value(legacy).unwrap();
        state.last_pvp = Some(10);
        state.last_attacker = Some((EntityRef::Player(2), 10));
        assert_eq!(state.last_player_attack_tick(1), None);
        state.last_target = Some((EntityRef::Player(2), 11));
        assert_eq!(state.last_player_attack_tick(1), Some(11));
        state.last_player_attack = Some(12);
        state.last_target = Some((EntityRef::Npc(2), 13));
        assert_eq!(state.last_player_attack_tick(1), Some(12));
        let encoded = serde_json::to_vec(&state).unwrap();
        assert_eq!(serde_json::from_slice::<PvpState>(&encoded).unwrap(), state);
        state.last_player_attack = None;
        state.last_target = Some((EntityRef::Player(1), 14));
        assert_eq!(
            state.last_player_attack_tick(1),
            None,
            "self-target history is not outgoing PvP"
        );
    }
}
