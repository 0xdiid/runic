//! Spells (`SpellCaster`, `RuneValidator`): the pack's spell and rune data, the rune bill with
//! staff and combination substitutes, and the checks a cast passes before it pays.

use std::collections::BTreeMap;

use kit_combat::SpellDef;
use serde_json::{Value as Json, json};

use kit_core::TickContext;
use kit_protocol::wire;

use crate::content::Content;
use crate::dispatch::num;
use crate::world::World;

#[derive(Clone, Debug, Default)]
pub struct Spell {
    pub id: i32,
    pub level: i64,
    /// `SpellbookType`: standard 0, ancient 1, lunar 2, arceuus 3.
    pub book: Option<i64>,
    pub runes: Vec<(i32, i64)>,
    /// Cast through the combat flow (combat and binding spells).
    pub combat: bool,
    pub cast_anim: Option<i64>,
    /// (spot, height).
    pub cast_spot: Option<(i64, i64)>,
    pub projectile: Option<i64>,
    pub impact_spot: Option<(i64, i64)>,
    pub splash_spot: Option<(i64, i64)>,
    /// The spellbook child that selects it.
    pub widget: Option<i64>,
    /// Other visible skill levels it needs: (skill, level, message).
    pub skills: Vec<(usize, i64, String)>,
    pub weapon: Option<RequiredWeapon>,
    pub flight: Flight,
    /// The base max hit by Magic level, highest level first: (level, max hit).
    pub max_hit_by_level: Vec<(i64, i64)>,
    /// The element NPC weaknesses match.
    pub element: Option<String>,
    /// The cast animation with a magic weapon.
    pub staff_cast_anim: Option<i64>,
    /// The content entry as loaded (`SpellCastOutcome.spellData`).
    pub raw: Json,
}

impl Spell {
    /// The projectile and impact graphic cast with `weapon`: its `weaponVisuals` entry's, else
    /// the spell's own (the enchanted Magic Dart from the Slayer's staff (e)).
    pub fn visuals(&self, weapon: i32) -> (Option<i64>, Option<(i64, i64)>) {
        let own = (self.projectile, self.impact_spot);
        let list = self.raw["weaponVisuals"].as_array();
        let Some(v) = list
            .into_iter()
            .flatten()
            .find(|v| ids(&v["weaponIds"]).contains(&weapon))
        else {
            return own;
        };
        let projectile = num(&v["projectileId"]).or(own.0);
        (
            projectile,
            spot(v, "impactSpotAnim", "impactSpotAnimHeight", 124).or(own.1),
        )
    }
}

/// `requiredWeapon`: the wielded weapon a spell needs, and the charges it spends.
#[derive(Clone, Debug, Default)]
pub struct RequiredWeapon {
    pub items: Vec<i32>,
    pub message: String,
    /// (per NPC cast, per player cast, message when short).
    pub charges: Option<(i64, i64, String)>,
}

/// Projectile shape and timing (`projectileParams` over the spell's own fields).
#[derive(Clone, Debug, PartialEq)]
pub struct Flight {
    pub start_height: i64,
    pub end_height: i64,
    pub slope: i64,
    pub steepness: i64,
    /// Ticks before release; `None` uses `delay_frames`.
    pub start_delay: Option<f64>,
    pub delay_frames: f64,
    /// Fixed flight in ticks; `None` uses the life model.
    pub travel: Option<f64>,
    pub release_delay: f64,
    /// Ranged life model in client cycles: (per tile, floor, constant). `None` is magic's.
    pub life: Option<(i64, i64, i64)>,
}

impl Default for Flight {
    /// The MAGIC archetype.
    fn default() -> Self {
        Self {
            start_height: 43,
            end_height: 31,
            slope: 16,
            steepness: 64,
            start_delay: None,
            delay_frames: 51.0,
            travel: None,
            release_delay: 0.0,
            life: None,
        }
    }
}

/// A powered staff's built-in spell (`PoweredStaffSpellData`).
#[derive(Clone, Debug, Default)]
pub struct PoweredStaff {
    pub max_hit: Option<StaffMaxHit>,
    /// `canTargetPlayers`: the built-in spell may hit players anywhere PvP is allowed.
    pub pvp: bool,
    pub projectile: Option<i64>,
    pub cast_spot: Option<(i64, i64)>,
    pub impact_spot: Option<(i64, i64)>,
    pub splash_spot: Option<(i64, i64)>,
    /// `attackSpeed`, for packs without weapon profiles.
    pub speed: Option<i32>,
}

/// A powered staff's max hit: max(min, (multiplier * magic + add) / divisor + offset).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StaffMaxHit {
    pub multiplier: i64,
    pub add: i64,
    pub divisor: i64,
    pub offset: i64,
    pub min: Option<i64>,
}

impl StaffMaxHit {
    fn from_json(e: &Json) -> Option<Self> {
        Some(Self {
            multiplier: num(&e["multiplier"]).unwrap_or(1),
            add: num(&e["add"]).unwrap_or(0),
            divisor: num(&e["divisor"]).filter(|&d| d > 0)?,
            offset: num(&e["offset"]).unwrap_or(0),
            min: num(&e["min"]),
        })
    }

    pub fn at(&self, magic: i64) -> i64 {
        let hit = (self.multiplier * magic + self.add) / self.divisor + self.offset;
        self.min.map_or(hit, |m| hit.max(m))
    }
}

/// A weapon's magic bonus on NPCs in some areas, while it has charges.
#[derive(Clone, Debug, Default)]
pub struct AreaWeaponBonus {
    pub percent: i64,
    /// Also anywhere with a PvP level.
    pub pvp_level_areas: bool,
    /// (min x, max x, min y, max y).
    pub areas: Vec<(i64, i64, i64, i64)>,
}

impl AreaWeaponBonus {
    fn from_json(e: &Json) -> Self {
        Self {
            percent: num(&e["percent"]).unwrap_or(0),
            pvp_level_areas: e["pvpLevelAreas"] == true,
            areas: (e["areas"].as_array().into_iter().flatten())
                .filter_map(|a| {
                    Some((
                        num(&a["minX"])?,
                        num(&a["maxX"])?,
                        num(&a["minY"])?,
                        num(&a["maxY"])?,
                    ))
                })
                .collect(),
        }
    }

    /// Whether (x, y, level) is in one of its areas.
    pub(crate) fn covers(&self, world: &World, (x, y, l): (i64, i64, i64)) -> bool {
        let boxed = (self.areas.iter())
            .any(|&(x0, x1, y0, y1)| (x0..=x1).contains(&x) && (y0..=y1).contains(&y));
        boxed || (self.pvp_level_areas && world.rules.areas.pvp_level(x, y, l) > 0)
    }
}

impl PoweredStaff {
    pub(crate) fn from_json(e: &Json) -> Self {
        Self {
            max_hit: StaffMaxHit::from_json(&e["maxHit"]),
            pvp: e["canTargetPlayers"] == true,
            projectile: num(&e["projectileId"]).filter(|&p| p > 0),
            cast_spot: spot(e, "castSpotAnim", "castSpotAnimHeight", 96),
            impact_spot: spot(e, "impactSpotAnim", "impactSpotAnimHeight", 124),
            splash_spot: spot(e, "splashSpotAnim", "splashSpotAnimHeight", 100),
            speed: num(&e["attackSpeed"]).map(|s| s as i32),
        }
    }
}

/// What a cast may draw on: carried supplies (inventory, rune pouch) and the runes worn items
/// stand in for (`getSpellSupplies`, `getStaffNegatedRunes`).
#[derive(Clone, Debug, Default)]
pub struct Sources {
    pub supplies: Vec<(i32, i64)>,
    pub negated: Vec<i32>,
}

/// What a spell is cast on, for the target checks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum On {
    Nothing,
    Npc(u32),
    Player(u32),
}

/// Rune sources other than the runes themselves.
#[derive(Clone, Debug, Default)]
pub struct RuneRules {
    /// Worn items and the rune each one stands in for.
    pub staves: Vec<(Vec<i32>, i32)>,
    /// Combination rune and the runes it provides.
    pub combos: Vec<(i32, Vec<i32>)>,
}

/// Why a cast was refused.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    Book,
    Level(i64),
    Locked(String),
    Runes,
    Charges(String),
    Target,
    TargetMessage(String),
}

impl Refusal {
    pub(crate) fn reason(&self) -> &'static str {
        match self {
            Refusal::Book => "wrong_spellbook",
            Refusal::Level(_) => "level_requirement",
            Refusal::Locked(_) => "spell_locked",
            Refusal::Runes => "out_of_runes",
            Refusal::Charges(_) => "out_of_charges",
            Refusal::Target | Refusal::TargetMessage(_) => "invalid_target",
        }
    }

    pub(crate) fn message(&self) -> String {
        match self {
            Refusal::Book => "That spell is not in your current spellbook.".into(),
            Refusal::Level(n) => format!("You need a Magic level of {n} to cast this spell."),
            Refusal::Locked(m) => m.clone(),
            Refusal::Runes => "You do not have enough runes to cast this spell.".into(),
            Refusal::Charges(m) => m.clone(),
            Refusal::Target => "You can't cast that on that target.".into(),
            Refusal::TargetMessage(m) => m.clone(),
        }
    }

    /// The combat engine's rejection code.
    pub(crate) fn code(&self) -> u32 {
        match self {
            Refusal::Book => 1,
            Refusal::Level(_) => 2,
            Refusal::Locked(_) => 3,
            Refusal::Runes => 4,
            Refusal::Charges(_) => 5,
            Refusal::Target | Refusal::TargetMessage(_) => 6,
        }
    }
}

/// (spot, height) from `key` and `height`; the height falls back to `default`.
fn spot(e: &Json, key: &str, height: &str, default: i64) -> Option<(i64, i64)> {
    Some((num(&e[key])?, num(&e[height]).unwrap_or(default)))
}

impl Spell {
    pub(crate) fn from_json(e: &Json, game: &crate::ids::Ids) -> Option<Self> {
        let category = e["category"].as_str().unwrap_or("");
        Some(Self {
            id: i32::try_from(num(&e["id"])?).ok()?,
            level: num(&e["levelRequired"]).unwrap_or(1),
            book: e["spellbook"].as_str().map(|b| game.spellbook(b)),
            runes: e["runeCosts"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|c| Some((num(&c["runeId"])? as i32, num(&c["quantity"])?.max(0))))
                .collect(),
            combat: e["combat"]
                .as_bool()
                .unwrap_or(matches!(category, "combat" | "binding")),
            cast_anim: num(&e["castAnimId"]),
            cast_spot: spot(e, "castSpotAnim", "castSpotAnimHeight", 96),
            projectile: num(&e["projectileId"]),
            impact_spot: spot(e, "impactSpotAnim", "impactSpotAnimHeight", 124),
            splash_spot: spot(e, "splashSpotAnim", "splashSpotAnimHeight", 100),
            widget: num(&e["widgetChildId"]),
            skills: e["skillRequirements"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| {
                    let msg = r["message"].as_str().unwrap_or("").to_string();
                    Some((
                        usize::try_from(num(&r["skillId"])?).ok()?,
                        num(&r["level"])?,
                        msg,
                    ))
                })
                .collect(),
            weapon: e["requiredWeapon"].as_object().map(|w| RequiredWeapon {
                items: ids(&w["itemIds"]),
                message: w["message"].as_str().unwrap_or("").into(),
                charges: w.get("charges").and_then(|c| {
                    let msg = c["message"]
                        .as_str()
                        .unwrap_or("Your weapon needs recharging.");
                    Some((num(&c["npc"])?, num(&c["player"])?, msg.to_string()))
                }),
            }),
            flight: Flight::from_json(e),
            max_hit_by_level: (e["maxHitByMagicLevel"].as_array().into_iter().flatten())
                .filter_map(|t| Some((num(&t["level"])?, num(&t["maxHit"])?)))
                .collect(),
            element: e["element"].as_str().map(str::to_string),
            staff_cast_anim: num(&e["staffCastAnimId"]),
            raw: e.clone(),
        })
    }
}

fn ids(v: &Json) -> Vec<i32> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|i| num(i).map(|i| i as i32))
        .collect()
}

impl Flight {
    /// The spell's `projectile*` fields, then its `projectileParams` (`getProjectileParams`).
    fn from_json(e: &Json) -> Self {
        let p = &e["projectileParams"];
        let f = |k: &str, pk: &str| e[k].as_f64().or_else(|| p[pk].as_f64()).map(|v| v as i64);
        let d = Self::default();
        Self {
            start_height: f("projectileStartHeight", "startHeight").unwrap_or(d.start_height),
            end_height: f("projectileEndHeight", "endHeight").unwrap_or(d.end_height),
            slope: f("projectileSlope", "slope").unwrap_or(d.slope),
            steepness: f("projectileSteepness", "steepness").unwrap_or(d.steepness),
            start_delay: e["projectileStartDelay"]
                .as_f64()
                .or_else(|| p["startDelay"].as_f64()),
            delay_frames: p["delayFrames"].as_f64().unwrap_or(d.delay_frames),
            travel: e["projectileTravelTime"].as_f64(),
            release_delay: e["projectileReleaseDelayTicks"].as_f64().unwrap_or(0.0),
            life: None,
        }
    }

    /// `estimateProjectileTiming` + `buildCycleOffsets`: client cycles (20ms) to release and
    /// to arrival over `distance` tiles, at `per_tick` cycles a tick (30 at 600 ms).
    pub(crate) fn cycles(&self, distance: i64, per_tick: i64) -> (i64, i64) {
        let frames = per_tick as f64;
        let start = self
            .start_delay
            .unwrap_or(self.delay_frames / frames)
            .max(0.0)
            + self.release_delay;
        // Magic lifespan: ten cycles a tile, less five.
        let life = |(per, floor, base): (i64, i64, i64)| (distance.max(0) * per + base).max(floor);
        let travel = self
            .travel
            .map(|t| t.max(1.0))
            .unwrap_or_else(|| life(self.life.unwrap_or((10, 1, -5))).max(1) as f64 / frames);
        let first = (start * frames).round() as i64;
        let last = ((start + travel) * frames).ceil() as i64;
        (first.max(0), last.max(first + 1))
    }
}

impl RuneRules {
    pub(crate) fn from_json(staves: &Json, combos: &Json) -> Self {
        Self {
            staves: staves
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| Some((ids(&s["itemIds"]), num(&s["negatesRune"])? as i32)))
                .collect(),
            combos: combos
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|c| Some((num(&c["itemId"])? as i32, ids(&c["provides"]))))
                .collect(),
        }
    }
}

/// Installs the pack's spells (with their combat max hit and base XP) and rune sources.
pub(crate) fn install(
    world: &mut World,
    spells: &Json,
    runes: RuneRules,
    powered: &Json,
    area_bonuses: &Json,
) {
    let ruleset = world.ruleset.clone();
    for e in area_bonuses.as_array().into_iter().flatten() {
        let bonus = AreaWeaponBonus::from_json(e);
        for w in ids(&e["weaponIds"]) {
            world.rules.area_weapon_bonuses.insert(w, bonus.clone());
        }
    }
    for e in powered.as_array().into_iter().flatten() {
        let staff = PoweredStaff::from_json(e);
        for w in ids(&e["weaponIds"]) {
            world.rules.powered_staves.insert(w, staff.clone());
        }
    }
    for s in spells.as_array().into_iter().flatten() {
        let Some(spell) = Spell::from_json(s, &world.rules.ids) else {
            continue;
        };
        let base_xp = s["experienceGained"].as_f64().unwrap_or(0.0);
        world.combat.rules.spells.insert(
            spell.id,
            SpellDef {
                base_max_hit: num(&s["baseMaxHit"]).unwrap_or(0),
                base_xp: if spell.combat || crate::combat_rules(&*ruleset).player_utility_spell(s) {
                    base_xp
                } else {
                    0.0
                },
            },
        );
        world.rules.spells.insert(spell.id, spell);
    }
    world.rules.runes = runes;
}

/// The rejection code of a powered staff out of charges.
pub(crate) const NO_CHARGES: u32 = 5;

/// The spell a `cast` names: a spellbook component, or a spell id below 65536.
pub(crate) fn resolve(world: &World, spell: i64) -> Option<i32> {
    if spell < 0x10000 {
        return resolve_raw(&world.rules.spells, spell);
    }
    // Every spellbook is a child of the magic interface.
    if spell >> 16 != world.rules.ids.groups.spellbook {
        return None;
    }
    let child = spell & 0xffff;
    world
        .rules
        .spells
        .values()
        .find(|s| s.widget == Some(child))
        .map(|s| s.id)
}

/// Canonical IDs win. Conflicting aliases fail closed rather than depending on load order.
fn resolve_raw(spells: &BTreeMap<i32, Spell>, id: i64) -> Option<i32> {
    let id = i32::try_from(id).ok()?;
    if spells.contains_key(&id) {
        return Some(id);
    }
    let mut owners = spells.values().filter(|spell| {
        spell.raw["aliases"].as_array().is_some_and(|aliases| {
            aliases
                .iter()
                .any(|alias| alias.as_i64() == Some(i64::from(id)))
        })
    });
    let owner = owners.next()?;
    owners.next().is_none().then_some(owner.id)
}

/// `getUnmetUnlockRequirement`: the first var requirement the player falls short of.
pub(crate) fn unmet_unlock(world: &World, player: u32, reqs: &Json) -> Option<Json> {
    let r = &world.players.get(&player)?.record.vars;
    reqs.as_array()
        .into_iter()
        .flatten()
        .find(|req| {
            let value = match (num(&req["varbitId"]), num(&req["varpId"])) {
                (Some(vb), _) => r.varbit(&world.rules.items, vb as u32),
                (_, Some(vp)) => r.varp(vp as u32),
                _ => 0,
            };
            value < num(&req["minValue"]).unwrap_or(0)
        })
        .cloned()
}

/// Items to take: (item, quantity).
pub(crate) type Bill = Vec<(i32, i64)>;
/// A rune short: (rune, need, have).
pub(crate) type Shortfall = (i32, i64, i64);

/// The engine's own sources: the inventory, and the staves worn.
pub(crate) fn sources(world: &World, player: u32) -> Sources {
    let Some(p) = world.players.get(&player) else {
        return Sources::default();
    };
    let inv = &p.record.inventory;
    Sources {
        supplies: (inv.slots.iter())
            .filter(|s| s.item > 0 && s.qty > 0)
            .map(|s| (s.item, s.qty))
            .collect(),
        negated: negated(&world.rules.runes, &p.record.equipment.items),
    }
}

/// `getStaffNegatedRunes` from the engine's staff table.
pub(crate) fn negated(rules: &RuneRules, worn: &[i32]) -> Vec<i32> {
    (rules.staves.iter())
        .filter(|(items, _)| items.iter().any(|i| worn.contains(i)))
        .map(|&(_, rune)| rune)
        .collect()
}

pub(crate) fn cost_request(spell: i32, costs: &[(i32, i64)], src: &Sources) -> Json {
    json!({"spellId":spell,"costs":cost_json(costs),
        "supplies":src.supplies.iter().map(|&(i,q)|json!({"itemId":i,"quantity":q})).collect::<Vec<_>>(),
        "negated":src.negated})
}
pub(crate) fn cost_json(costs: &[(i32, i64)]) -> Json {
    json!(
        costs
            .iter()
            .map(|&(i, q)| json!({"runeId":i,"quantity":q}))
            .collect::<Vec<_>>()
    )
}
/// Validate the entire selected recipe before it reaches allocation or payment.
/// Null explicitly keeps the authored costs; every other invalid result refuses.
pub(crate) fn selected_costs(value: &Json, original: &[(i32, i64)]) -> Result<Bill, Refusal> {
    if value.is_null() {
        return Ok(original.to_vec());
    }
    let entries = value
        .as_array()
        .filter(|entries| entries.len() <= 64)
        .ok_or(Refusal::Runes)?;
    let mut totals = BTreeMap::<i32, i64>::new();
    let mut costs = Vec::new();
    for entry in entries {
        let id = entry["runeId"]
            .as_i64()
            .and_then(|v| i32::try_from(v).ok())
            .filter(|v| *v > 0)
            .ok_or(Refusal::Runes)?;
        let quantity = entry["quantity"]
            .as_i64()
            .filter(|v| (0..=i64::from(i32::MAX)).contains(v))
            .ok_or(Refusal::Runes)?;
        let total = totals.entry(id).or_default();
        *total = total
            .checked_add(quantity)
            .filter(|v| *v <= i64::from(i32::MAX))
            .ok_or(Refusal::Runes)?;
        costs.push((id, quantity));
    }
    Ok(costs)
}

/// `RuneValidator.validateAndCalculate`: the bill, or each rune that falls short as
/// (rune, need, have).
pub(crate) fn allocate(
    rules: &RuneRules,
    src: &Sources,
    costs: &[(i32, i64)],
) -> Result<Bill, Vec<Shortfall>> {
    let mut remaining: BTreeMap<i32, i64> = BTreeMap::new();
    for &(rune, n) in costs.iter().filter(|(r, _)| !src.negated.contains(r)) {
        *remaining.entry(rune).or_default() += n;
    }
    let mut held: BTreeMap<i32, i64> = BTreeMap::new();
    for &(item, n) in &src.supplies {
        *held.entry(item).or_default() += n;
    }
    let mut take = Vec::new();
    // A combination rune pays every element it provides at once; lowest item id first.
    let mut combos: Vec<&(i32, Vec<i32>)> = (rules.combos.iter())
        .filter(|(_, provides)| provides.iter().any(|r| remaining.contains_key(r)))
        .collect();
    combos.sort_by_key(|c| c.0);
    for (combo, provides) in combos {
        let needed = (provides.iter())
            .filter_map(|r| remaining.get(r))
            .copied()
            .max()
            .unwrap_or(0);
        let have = held.entry(*combo).or_default();
        let n = needed.min(*have);
        if n <= 0 {
            continue;
        }
        take.push((*combo, n));
        *have -= n;
        for r in provides {
            if let Some(left) = remaining.get_mut(r) {
                *left = (*left - n).max(0);
            }
        }
    }
    let mut missing = Vec::new();
    for (rune, n) in remaining.into_iter().filter(|&(_, n)| n > 0) {
        let have = held.get(&rune).copied().unwrap_or(0);
        if have < n {
            missing.push((rune, n, have));
        } else {
            take.push((rune, n));
        }
    }
    if missing.is_empty() {
        Ok(take)
    } else {
        Err(missing)
    }
}

/// `RuneValidator.getMaxCasts`: consecutive casts the supplies cover, up to `limit`.
pub(crate) fn max_casts(rules: &RuneRules, src: &Sources, costs: &[(i32, i64)], limit: i64) -> i64 {
    let mut left = src.clone();
    let mut casts = 0;
    while casts < limit {
        let Ok(bill) = allocate(rules, &left, costs) else {
            break;
        };
        if bill.is_empty() {
            return limit;
        }
        let count = |item: i32, s: &Sources| -> i64 {
            s.supplies.iter().filter(|e| e.0 == item).map(|e| e.1).sum()
        };
        let repeats = (bill.iter())
            .map(|&(item, n)| count(item, &left) / n.max(1))
            .min()
            .unwrap_or(0)
            .min(limit - casts);
        if repeats <= 0 {
            break;
        }
        for &(item, n) in &bill {
            let total = count(item, &left) - n * repeats;
            left.supplies.retain(|e| e.0 != item);
            left.supplies.push((item, total));
        }
        casts += repeats;
    }
    casts
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct CastTarget {
    actor: kit_core::EntityRef,
    tile: (i32, i32, i32),
    size: i32,
    generation: i64,
}

/// A provider callback cannot silently move a native cast to a new actor/scene.
#[derive(Clone, Copy)]
pub(crate) struct CastOrigin {
    player: u32,
    scope: crate::host::InteractionScope,
    tile: (i32, i32, i32),
    target: Option<CastTarget>,
}

impl CastOrigin {
    pub(crate) fn capture(world: &World, player: u32) -> Option<Self> {
        let p = world.players.get(&player).filter(|p| p.connected())?;
        Some(Self {
            player,
            scope: world.content.interaction_scope(player, None),
            tile: (p.actor.tile_x, p.actor.tile_y, p.actor.level),
            target: None,
        })
    }

    fn target_state(world: &World, actor: kit_core::EntityRef) -> Option<CastTarget> {
        match actor {
            kit_core::EntityRef::Player(id) => {
                let p = world
                    .players
                    .get(&id)
                    .filter(|p| p.connected() && p.record.skills.hitpoints > 0)?;
                Some(CastTarget {
                    actor,
                    tile: (p.actor.tile_x, p.actor.tile_y, p.actor.level),
                    size: 1,
                    generation: 0,
                })
            }
            kit_core::EntityRef::Npc(id) => {
                if crate::npcs::is_dying(world, id) {
                    return None;
                }
                let n = world.npc_world.npcs.get(&id)?;
                Some(CastTarget {
                    actor,
                    tile: (n.actor.tile_x, n.actor.tile_y, n.actor.level),
                    size: n.actor.size.max(1),
                    generation: world.content.npcs.get(&id).map_or(0, |m| m.generation),
                })
            }
        }
    }

    pub(crate) fn capture_target(world: &World, player: u32, on: On) -> Option<Self> {
        let mut origin = Self::capture(world, player)?;
        let target = match on {
            On::Nothing => None,
            On::Npc(id) => Some(kit_core::EntityRef::Npc(id)),
            On::Player(id) => Some(kit_core::EntityRef::Player(id)),
        };
        if let Some(target) = target {
            origin.target = Some(Self::target_state(world, target)?);
            origin.scope = world.content.interaction_scope(player, Some(target));
        }
        Some(origin)
    }

    pub(crate) fn valid(self, world: &World) -> bool {
        world
            .content
            .interaction_scope_valid(self.player, Some(self.scope))
            && world.players.get(&self.player).is_some_and(|p| {
                p.connected() && (p.actor.tile_x, p.actor.tile_y, p.actor.level) == self.tile
            })
            && self
                .target
                .is_none_or(|state| Self::target_state(world, state.actor) == Some(state))
    }

    pub(crate) fn valid_at(
        self,
        world: &mut World,
        arrival: Option<kit_world::RouteStrategy>,
    ) -> bool {
        if !self.valid(world) {
            return false;
        }
        crate::entities::with_view(world, self.player, |w| {
            arrival.is_none_or(|route| {
                route.has_arrived(self.tile.0, self.tile.1, 1, &w.collision, self.tile.2)
            }) && self.target.is_none_or(|target| {
                let (x, y, level) = target.tile;
                level == self.tile.2
                    && (w.collision)
                        .flag_at(self.tile.0, self.tile.1, level)
                        .is_some_and(|f| f != -1)
                    && crate::combat::sees_rect(
                        &w.collision,
                        (self.tile.0, self.tile.1),
                        level,
                        (x, y, target.size),
                    )
            })
        })
    }
}

/// `SpellCaster.validate`: spellbook, target, level, other skills, unlocks, god spell
/// the ruleset's unlock rules, the wielded weapon and its charges, then the rune bill.
pub(crate) fn check(
    world: &World,
    player: u32,
    spell: &Spell,
    on: On,
    src: &Sources,
) -> Result<Vec<(i32, i64)>, Refusal> {
    let p = world.players.get(&player).ok_or(Refusal::Runes)?;
    if let Some(b) = spell.book
        && p.record
            .vars
            .varbit(&world.rules.items, world.rules.ids.varbits.spellbook)
            != b
    {
        return Err(Refusal::Book);
    }
    let rules = crate::combat_rules(&*world.ruleset);
    if let Some(r) = rules.spell_target_refusal(world, player, spell, on) {
        return Err(r);
    }
    let skills = &world.rules.items.skills;
    // A game whose skill list has no magic role does not level-gate spells.
    let magic = world.rules.ids.skills.magic;
    let level = if magic < p.record.skills.skills.len() {
        p.record.skills.current_level(skills, magic)
    } else {
        i64::MAX
    };
    if level < spell.level {
        return Err(Refusal::Level(spell.level));
    }
    if let Some((_, _, msg)) = (spell.skills.iter()).find(|(s, n, _)| {
        *s < p.record.skills.skills.len() && p.record.skills.current_level(skills, *s) < *n
    }) {
        return Err(Refusal::Locked(msg.clone()));
    }
    if let Some(req) = unmet_unlock(world, player, &spell.raw["unlockRequirements"]) {
        let msg = req["message"]
            .as_str()
            .unwrap_or("You haven't unlocked that spell yet.");
        return Err(Refusal::Locked(msg.into()));
    }
    if let Some(r) = rules.spell_unlock_refusal(world, player, spell, on) {
        return Err(r);
    }
    let weapon = p
        .record
        .equipment
        .items
        .get(world.rules.ids.slots.weapon)
        .copied()
        .unwrap_or(-1);
    if let Some(w) = &spell.weapon {
        if !w.items.contains(&weapon) {
            return Err(Refusal::Locked(w.message.clone()));
        }
        if let Some((npc, pvp, msg)) = &w.charges {
            let need = if matches!(on, On::Player(_)) {
                *pvp
            } else {
                *npc
            };
            if p.record.equipment.charges(weapon) < need {
                return Err(Refusal::Charges(msg.clone()));
            }
        }
    }
    allocate(&world.rules.runes, src, &spell.runes).map_err(|_| Refusal::Runes)
}

/// Spends the weapon charges a checked spell costs (Iban's staff).
pub(crate) fn spend_charges(world: &mut World, player: u32, spell: &Spell, on: On) {
    let Some((npc, pvp, _)) = spell.weapon.as_ref().and_then(|w| w.charges.as_ref()) else {
        return;
    };
    let need = if matches!(on, On::Player(_)) {
        *pvp
    } else {
        *npc
    };
    let slot = world.rules.ids.slots.weapon;
    if let Some(p) = world.players.get_mut(&player) {
        let e = &mut p.record.equipment;
        let weapon = e.worn(slot);
        if weapon > 0 {
            e.set_charges(weapon, e.charges(weapon) - need);
        }
    }
}

/// Takes a bill from the inventory.
pub(crate) fn pay(world: &mut World, player: u32, bill: &[(i32, i64)]) {
    let Some(p) = world.players.get_mut(&player) else {
        return;
    };
    for &(item, n) in bill {
        p.record.inventory.remove(item, n, true, 0);
    }
    if !bill.is_empty() {
        world.content.out(player).inventory = true;
    }
}

/// `SpellCaster.validate` + `execute` with the content's rune sources: checks, pays the
/// bill and the weapon charges, and tells the ruleset.
#[allow(clippy::too_many_arguments)]
pub(crate) fn cast(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    player: u32,
    spell: i32,
    on: On,
    arrival: Option<kit_world::RouteStrategy>,
    launch_context: Option<&Json>,
) -> Result<Vec<(i32, i64)>, Refusal> {
    let origin = CastOrigin::capture_target(world, player, on).ok_or(Refusal::Target)?;
    let s = world
        .rules
        .spells
        .get(&spell)
        .cloned()
        .ok_or(Refusal::Target)?;
    let src = content
        .spell_sources(world, ctx, player)
        .unwrap_or_else(|| sources(world, player));
    if !origin.valid_at(world, arrival) {
        return Err(Refusal::Target);
    }
    let mut s = with_sack(world, player, &s, &src);
    s.runes = content.spell_costs(world, ctx, s.id, &s.runes, &src)?;
    if !origin.valid_at(world, arrival) {
        return Err(Refusal::Target);
    }
    let mut bill = check(world, player, &s, on, &src)?;
    let sacked = s.runes.len() == 1 && sack_of(&s) == Some(s.runes[0].0);
    // `getSpellRuneSaveChance`: one roll waives the whole rune bill (Kodai, the staves of the dead).
    let save = content
        .provider_call(
            world,
            ctx,
            crate::providers::RUNES_SAVE_CHANCE,
            &[json!({ "$player": player }), json!(spell)],
        )
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    if !origin.valid_at(world, arrival) {
        return Err(Refusal::Target);
    }
    if !bill.is_empty() && !sacked && save > 0.0 && save <= 1.0 && ctx.rng.random() < save {
        bill.clear();
    }
    let pvp = matches!(on, On::Player(_));
    let mut details = json!({"selectedCosts":cost_json(&s.runes)});
    if let Some(context) = launch_context {
        details["launchContext"] = context.clone();
    }
    let paid = content.pay_spell(
        world,
        ctx,
        player,
        spell,
        pvp,
        &bill,
        details,
        &mut |world| origin.valid_at(world, arrival),
    );
    if !origin.valid_at(world, arrival) {
        return Err(Refusal::Target);
    }
    match paid {
        Some(false) => return Err(Refusal::Runes),
        Some(true) => world.content.out(player).inventory = true,
        None => pay(world, player, &bill),
    }
    spend_charges(world, player, &s, on);
    let ruleset = world.ruleset.clone();
    crate::combat_rules(&*ruleset).spell_cast(world, player, spell, on);
    Ok(bill)
}

fn sack_of(s: &Spell) -> Option<i32> {
    s.raw["pvpSupplySack"].as_i64().map(|v| v as i32)
}

/// Where PvP-only supplies work (OSRS: blighted supplies).
pub(crate) fn pvp_supplies(world: &World, player: u32) -> bool {
    let Some(p) = world.players.get(&player) else {
        return false;
    };
    let (x, y, l) = (
        i64::from(p.actor.tile_x),
        i64::from(p.actor.tile_y),
        i64::from(p.actor.level),
    );
    world.rules.areas.allows_pvp_supplies(x, y, l)
}

/// The Wilderness spell sack: one carried sack is the whole bill where blighted supplies work.
pub(crate) fn with_sack(world: &World, player: u32, s: &Spell, src: &Sources) -> Spell {
    match sack_of(s) {
        Some(sack)
            if pvp_supplies(world, player)
                && src.supplies.iter().any(|&(i, q)| i == sack && q > 0) =>
        {
            Spell {
                runes: vec![(sack, 1)],
                ..s.clone()
            }
        }
        _ => s.clone(),
    }
}

pub(crate) fn bill_json(bill: &[(i32, i64)]) -> Json {
    json!(
        bill.iter()
            .map(|&(i, q)| json!({ "itemId": i, "quantity": q }))
            .collect::<Vec<_>>()
    )
}

/// The combat engine's `cast_spell`: check and pay a combat spell at launch. Spells the pack
/// has no data for cost nothing.
pub(crate) fn pay_for_attack(
    world: &mut World,
    ctx: &mut TickContext,
    content: &mut dyn Content,
    player: u32,
    spell: i32,
    on: On,
    launch_context: Option<&Json>,
) -> Result<(), u32> {
    if !world.rules.spells.contains_key(&spell) {
        return Ok(());
    }
    match cast(world, ctx, content, player, spell, on, None, launch_context) {
        Ok(_) => Ok(()),
        Err(r) => {
            crate::messages::chat(world, player, &r.message());
            Err(r.code())
        }
    }
}

/// Where an actor stands and how the projectile names it.
fn actor_end(world: &World, who: kit_core::EntityRef) -> Option<wire::ProjectileEnd> {
    let (kind, id, a) = match who {
        kit_core::EntityRef::Player(id) => ("player", id, &world.players.get(&id)?.actor),
        kit_core::EntityRef::Npc(id) => ("npc", id, &world.npc_world.npcs.get(&id)?.actor),
    };
    Some(wire::ProjectileEnd {
        tile_x: i64::from(a.tile_x),
        tile_y: i64::from(a.tile_y),
        plane: i64::from(a.level),
        actor: Some(wire::ProjectileActor {
            kind: kind.into(),
            server_id: i64::from(id),
        }),
    })
}

/// A spell projectile from `caster` to `target` (`buildSpellProjectileLaunch`), sent to
/// everyone in view of the caster.
pub(crate) fn launch(
    world: &mut World,
    caster: u32,
    target: kit_core::EntityRef,
    projectile: i64,
    flight: &Flight,
) {
    let (Some(source), Some(end)) = (
        actor_end(world, kit_core::EntityRef::Player(caster)),
        actor_end(world, target),
    ) else {
        return;
    };
    let d = (source.tile_x - end.tile_x)
        .abs()
        .max((source.tile_y - end.tile_y).abs());
    let per_tick = kit_protocol::actor::cycles_per_tick(world.tick_ms as i64);
    let (start, arrive) = flight.cycles(d, per_tick);
    let p = wire::Projectile {
        projectile_id: projectile,
        source_height: flight.start_height * 4,
        end_height: flight.end_height * 4,
        slope: flight.slope,
        start_pos: flight.steepness,
        start_cycle_offset: start,
        end_cycle_offset: arrive,
        source,
        target: end,
    };
    broadcast(world, caster, p);
}

/// Queues a projectile for every player in view of `caster`.
pub(crate) fn broadcast(world: &mut World, caster: u32, p: wire::Projectile) {
    let (x, y, level) = (p.source.tile_x, p.source.tile_y, p.source.plane);
    let wv = world.content.world_view(caster);
    let viewers: Vec<u32> = (world.players.values())
        .filter(|v| {
            let a = &v.actor;
            v.connected()
                && i64::from(a.level) == level
                && world.content.world_view(v.id) == wv
                && (i64::from(a.tile_x) - x)
                    .abs()
                    .max((i64::from(a.tile_y) - y).abs())
                    <= 32
        })
        .map(|v| v.id)
        .collect();
    for id in viewers {
        let msg = wire::ServerMessage::Projectiles {
            list: vec![p.clone()],
        };
        world.content.out(id).misc.push(("projectiles", msg));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_aliases_are_unique_and_cannot_shadow_canonical_ids() {
        let mut spells = BTreeMap::new();
        spells.insert(
            10,
            Spell {
                id: 10,
                raw: json!({"aliases":[20,20,"21",22.5,null]}),
                ..Spell::default()
            },
        );
        assert_eq!(resolve_raw(&spells, 20), Some(10));
        for invalid in [21, 22, 23] {
            assert_eq!(resolve_raw(&spells, invalid), None);
        }
        spells.insert(
            30,
            Spell {
                id: 30,
                raw: json!({"aliases":[20,10]}),
                ..Spell::default()
            },
        );
        assert_eq!(resolve_raw(&spells, 20), None);
        assert_eq!(resolve_raw(&spells, 10), Some(10));
        assert_eq!(resolve_raw(&spells, 30), Some(30));
    }

    #[test]
    fn custom_target_feedback_keeps_invalid_target_semantics() {
        let refusal = Refusal::TargetMessage("Game target rule".into());
        assert_eq!(refusal.reason(), Refusal::Target.reason());
        assert_eq!(refusal.code(), Refusal::Target.code());
        assert_eq!(refusal.message(), "Game target rule");
    }

    #[test]
    fn flight_cycles_follow_the_magic_life_model() {
        let f = Flight::default();
        assert_eq!(f.cycles(1, 30), (51, 56));
        assert_eq!(f.cycles(5, 30), (51, 96));
        let fixed = Flight {
            start_delay: Some(0.0),
            travel: Some(2.0),
            ..Flight::default()
        };
        assert_eq!(fixed.cycles(5, 30), (0, 60));
    }

    #[test]
    fn combination_runes_pay_both_elements() {
        let rules = RuneRules {
            staves: vec![],
            combos: vec![(4695, vec![556, 555])],
        };
        let src = Sources {
            supplies: vec![(4695, 3), (555, 10)],
            negated: vec![],
        };
        let bill = allocate(&rules, &src, &[(556, 2), (555, 4)]).unwrap();
        assert_eq!(bill, [(4695, 3), (555, 1)]);
        assert_eq!(max_casts(&rules, &src, &[(556, 1), (555, 1)], 100), 3);
        let short = allocate(&rules, &src, &[(556, 5)]).unwrap_err();
        assert_eq!(short, [(556, 2, 0)]);
    }
}
