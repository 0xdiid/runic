//! The drop roll engine over resolved tables, with the nested rare/gem/mega-rare/herb/seed
//! tables as data. Draws match the TypeScript order exactly.

use alloc::string::String;
use alloc::vec::Vec;

use kit_core::Mulberry32;

#[derive(Clone, Copy, Debug)]
pub struct Quantity {
    pub min: i64,
    pub max: i64,
    pub step: Option<i64>,
}

/// A drop condition; empty lists mean no requirement.
#[derive(Clone, Debug, Default)]
pub struct Condition {
    /// (npc type, min, max) of the recipient's prior kills.
    pub prior_kills: Option<(u32, i64, i64)>,
    /// (varbit, min, max), all required.
    pub varbits: Vec<(u32, i64, i64)>,
    /// (varp, min, max), all required from an authenticated recipient.
    pub varps: Vec<(u32, i64, i64)>,
    /// Only for a kill in a PvP zone.
    pub pvp_only: bool,
    pub excluded_owned: Vec<i32>,
    pub min_quest_points: Option<i64>,
    pub required_equipped: Vec<i32>,
}

#[derive(Clone, Debug)]
pub struct Entry {
    pub item_id: i32,
    pub quantity: Quantity,
    pub probability: Option<f64>,
    pub alt_probability: Option<f64>,
    pub condition: Option<Condition>,
    pub alt_condition: Option<Condition>,
    pub boost: bool,
    /// Substituted reward when its condition holds; keeps the slot's probability.
    pub alternate: Option<(i32, Quantity, Condition)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Nested {
    Gem,
    Rare,
    Herb,
    Seed,
}

#[derive(Clone, Copy, Debug)]
pub struct Remainder {
    pub table: Nested,
    pub rolls: u32,
    pub probability: f64,
}

#[derive(Clone, Debug)]
pub struct Pool {
    /// Weighted picks one entry per roll; independent rolls every entry.
    pub weighted: bool,
    /// Tertiary pools still roll after a successful pre-roll.
    pub tertiary: bool,
    pub rolls: u32,
    pub entries: Vec<Entry>,
    pub nothing: f64,
    pub remainder_tables: Option<Vec<Remainder>>,
    pub remainder_table: Option<Nested>,
    pub remainder_table_probability: Option<f64>,
}

#[derive(Clone, Debug, Default)]
pub struct Table {
    pub always: Vec<Entry>,
    pub pre_roll: Vec<Entry>,
    pub pre_roll_pools: Vec<Pool>,
    pub pools: Vec<Pool>,
}

/// `item` of [`TALISMAN`] is the gem table's region-dependent talisman.
pub const TALISMAN: i32 = -1;

#[derive(Clone, Copy, Debug)]
pub struct Slot {
    pub item: i32,
    pub weight: u32,
    pub quantity: i64,
}

/// A slot table rolled as `floor(random() * size)`. With a wealth ring (and `wealth_size > 0`)
/// it rolls `wealth_size` and skips the `empty` slots instead.
#[derive(Clone, Debug)]
pub struct SlotTable {
    pub size: u32,
    pub wealth_size: u32,
    pub empty: u32,
    pub slots: Vec<Slot>,
}

#[derive(Clone, Copy, Debug)]
pub struct Talisman {
    pub x0: i32,
    pub x1: i32,
    pub y0: i32,
    pub y1: i32,
    pub inside: i32,
    pub outside: i32,
}

/// Content data the roll engine needs besides the NPC's own table.
#[derive(Clone, Debug)]
pub struct DropRules {
    pub quest_points_varp: u32,
    /// Mega-rare access through the gem table needs this varp at `legends_min`.
    pub legends_varp: u32,
    pub legends_min: i64,
    pub ring_slot: u32,
    pub wealth_rings: Vec<i32>,
    pub talisman: Talisman,
    pub rare: SlotTable,
    /// Slots after the rare table's items that roll the gem table; the rest roll mega-rare.
    pub rare_gem_slots: u32,
    pub gem: SlotTable,
    pub mega: SlotTable,
    pub herb: SlotTable,
    pub seed: SlotTable,
    /// The content state key holding kill counts as `{ npcTypeId: count }`; none reads 0.
    pub kill_count_state: Option<String>,
}

/// What drop conditions read from the recipient.
pub trait PlayerFacts {
    fn kill_count(&self, npc: u32) -> i64;
    fn varbit(&self, id: u32) -> Option<i64>;
    fn varp(&self, id: u32) -> i64;
    /// Any of `items` with quantity > 0 in the inventory or bank.
    fn owns_any(&self, items: &[i32]) -> bool;
    fn equipped_any(&self, items: &[i32]) -> bool;
    /// (item, quantity) worn in `slot`.
    fn equipped(&self, slot: u32) -> Option<(i32, i64)>;
    fn tile(&self) -> (i32, i32);
}

#[derive(Clone, Copy)]
pub struct Recipient<'a> {
    pub owner: Option<i64>,
    pub player: Option<&'a dyn PlayerFacts>,
    pub multiplier: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct DropCtx {
    pub npc: u32,
    pub tile: (i32, i32),
    /// The kill was in a PvP zone.
    pub pvp: bool,
}

/// One rolled item, before the gamemode's `transformDropItemId`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Drop {
    pub item_id: i32,
    pub quantity: i64,
    pub owner: Option<i64>,
}

struct Roller<'a> {
    rules: &'a DropRules,
    ctx: DropCtx,
    rng: &'a mut Mulberry32,
}

/// Rolls `table` once per recipient (a single unowned roll when there are none).
pub fn roll(
    table: &Table,
    rules: &DropRules,
    ctx: DropCtx,
    recipients: &[Recipient],
    rng: &mut Mulberry32,
) -> Vec<Drop> {
    let none = [Recipient {
        owner: None,
        player: None,
        multiplier: 1.0,
    }];
    let recipients = if recipients.is_empty() {
        &none[..]
    } else {
        recipients
    };
    let mut r = Roller { rules, ctx, rng };
    let mut out = Vec::new();
    for rc in recipients {
        r.recipient(table, rc, &mut out);
    }
    out
}

impl Roller<'_> {
    fn recipient(&mut self, table: &Table, rc: &Recipient, out: &mut Vec<Drop>) {
        let push = |out: &mut Vec<Drop>, (item_id, quantity): (i32, i64)| {
            out.push(Drop {
                item_id,
                quantity,
                owner: rc.owner,
            });
        };
        for e in &table.always {
            // Guaranteed rewards can still have recipient eligibility. Keep
            // unconditional entries and their RNG stream unchanged.
            if !self.matches(e.condition.as_ref(), rc) {
                continue;
            }
            let d = self.reward(e, rc);
            push(out, d);
        }
        let mut pre_rolled = false;
        for e in &table.pre_roll {
            let chance = self.probability(e, rc);
            if chance <= 0.0 || self.rng.random() >= chance {
                continue;
            }
            let d = self.reward(e, rc);
            push(out, d);
            pre_rolled = true;
            break;
        }
        for pool in &table.pre_roll_pools {
            if pre_rolled {
                break;
            }
            let rolled = self.pool(pool, rc);
            pre_rolled = !rolled.is_empty();
            rolled.into_iter().for_each(|d| push(out, d));
        }
        for pool in &table.pools {
            if pre_rolled && !pool.tertiary {
                continue;
            }
            self.pool(pool, rc).into_iter().for_each(|d| push(out, d));
        }
    }

    fn pool(&mut self, pool: &Pool, rc: &Recipient) -> Vec<(i32, i64)> {
        let mut out = Vec::new();
        for _ in 0..pool.rolls {
            if !pool.weighted {
                for e in &pool.entries {
                    let chance = self.probability(e, rc);
                    if chance <= 0.0 || self.rng.random() >= chance {
                        continue;
                    }
                    out.push(self.reward(e, rc));
                }
                continue;
            }
            match self.pick(pool, rc) {
                Picked::Nothing => {}
                Picked::Entry(e) => out.push(self.reward(e, rc)),
                Picked::Nested(table, rolls) => {
                    for _ in 0..rolls {
                        out.extend(self.nested(table, rc));
                    }
                }
            }
        }
        out
    }

    fn pick<'p>(&mut self, pool: &'p Pool, rc: &Recipient) -> Picked<'p> {
        let mut total = pool.nothing;
        let weights: Vec<f64> = pool
            .entries
            .iter()
            .map(|e| {
                let w = self.probability(e, rc);
                total += w;
                w
            })
            .collect();
        if total <= 0.0 || total.is_nan() {
            return Picked::Nothing;
        }
        let mut roll = self.rng.random() * total;
        if roll < pool.nothing {
            if let Some(tables) = &pool.remainder_tables {
                for t in tables {
                    if roll < t.probability {
                        return Picked::Nested(t.table, t.rolls);
                    }
                    roll -= t.probability;
                }
                return Picked::Nothing;
            }
            return match pool.remainder_table {
                Some(t) if roll < pool.remainder_table_probability.unwrap_or(pool.nothing) => {
                    Picked::Nested(t, 1)
                }
                _ => Picked::Nothing,
            };
        }
        roll -= pool.nothing;
        for (e, w) in pool.entries.iter().zip(weights) {
            roll -= w;
            if roll <= 0.0 {
                return Picked::Entry(e);
            }
        }
        Picked::Nothing
    }

    fn matches(&self, c: Option<&Condition>, rc: &Recipient) -> bool {
        let Some(c) = c else { return true };
        let p = rc.player;
        if let Some((npc, min, max)) = c.prior_kills {
            let Some(p) = p else { return false };
            if !(min..=max).contains(&p.kill_count(npc)) {
                return false;
            }
        }
        for &(id, min, max) in &c.varbits {
            if !p
                .and_then(|p| p.varbit(id))
                .is_some_and(|v| (min..=max).contains(&v))
            {
                return false;
            }
        }
        for &(id, min, max) in &c.varps {
            if !p.is_some_and(|p| (min..=max).contains(&p.varp(id))) {
                return false;
            }
        }
        if c.pvp_only && !self.ctx.pvp {
            return false;
        }
        if !c.excluded_owned.is_empty() && p.is_none_or(|p| p.owns_any(&c.excluded_owned)) {
            return false;
        }
        if let Some(min) = c.min_quest_points
            && p.map_or(0, |p| p.varp(self.rules.quest_points_varp)) < min
        {
            return false;
        }
        c.required_equipped.is_empty() || p.is_some_and(|p| p.equipped_any(&c.required_equipped))
    }

    fn probability(&self, e: &Entry, rc: &Recipient) -> f64 {
        if !self.matches(e.condition.as_ref(), rc) {
            return 0.0;
        }
        let p = match e.alt_probability {
            Some(alt) if self.matches(e.alt_condition.as_ref(), rc) => alt,
            _ => e.probability.unwrap_or(0.0),
        };
        if !e.boost || rc.multiplier <= 1.0 {
            return p;
        }
        (p * rc.multiplier).clamp(0.0, 1.0)
    }

    fn reward(&mut self, e: &Entry, rc: &Recipient) -> (i32, i64) {
        match &e.alternate {
            Some((item, q, c)) if self.matches(Some(c), rc) => (*item, self.quantity(q)),
            _ => (e.item_id, self.quantity(&e.quantity)),
        }
    }

    fn quantity(&mut self, q: &Quantity) -> i64 {
        let min = q.min.max(1);
        let max = q.max.max(min);
        if min == max {
            return min;
        }
        let step = q.step.unwrap_or(1);
        let slots = (max - min) as f64 / step as f64 + 1.0;
        min + step * (self.rng.random() * slots) as i64
    }

    fn wealth(&self, rc: &Recipient) -> bool {
        rc.player
            .and_then(|p| p.equipped(self.rules.ring_slot))
            .is_some_and(|(item, q)| q > 0 && self.rules.wealth_rings.contains(&item))
    }

    fn slots(&mut self, t: &SlotTable, wealth: bool) -> SlotRoll {
        let w = wealth && t.wealth_size > 0;
        let size = if w { t.wealth_size } else { t.size };
        let mut roll = (self.rng.random() * f64::from(size)) as u32;
        if !w {
            if roll < t.empty {
                return SlotRoll::Empty;
            }
            roll -= t.empty;
        }
        for s in &t.slots {
            if roll < s.weight {
                return SlotRoll::Slot(*s);
            }
            roll -= s.weight;
        }
        SlotRoll::Past(roll)
    }

    fn nested(&mut self, table: Nested, rc: &Recipient) -> Option<(i32, i64)> {
        let rules = self.rules;
        match table {
            Nested::Herb => self.slots(&rules.herb, false).item(),
            Nested::Seed => self.slots(&rules.seed, false).item(),
            Nested::Gem => self.gem(rc),
            Nested::Rare => match self.slots(&rules.rare, false) {
                SlotRoll::Past(r) if r < rules.rare_gem_slots => self.gem(rc),
                SlotRoll::Past(_) => self.mega(rc),
                other => other.item(),
            },
        }
    }

    fn gem(&mut self, rc: &Recipient) -> Option<(i32, i64)> {
        let rules = self.rules;
        let (x, y) = rc.player.map_or(self.ctx.tile, |p| p.tile());
        let t = rules.talisman;
        let talisman = if (t.x0..=t.x1).contains(&x) && (t.y0..=t.y1).contains(&y) {
            t.inside
        } else {
            t.outside
        };
        match self.slots(&rules.gem, self.wealth(rc)) {
            SlotRoll::Empty => None,
            SlotRoll::Slot(s) if s.item == TALISMAN => Some((talisman, s.quantity)),
            SlotRoll::Slot(s) => Some((s.item, s.quantity)),
            SlotRoll::Past(_) => {
                if rc.player.map_or(0, |p| p.varp(rules.legends_varp)) < rules.legends_min {
                    Some((talisman, 1))
                } else {
                    self.mega(rc)
                }
            }
        }
    }

    fn mega(&mut self, rc: &Recipient) -> Option<(i32, i64)> {
        let (rules, wealth) = (self.rules, self.wealth(rc));
        self.slots(&rules.mega, wealth).item()
    }
}

enum Picked<'a> {
    Nothing,
    Entry(&'a Entry),
    Nested(Nested, u32),
}

enum SlotRoll {
    Empty,
    Slot(Slot),
    Past(u32),
}

impl SlotRoll {
    fn item(self) -> Option<(i32, i64)> {
        match self {
            SlotRoll::Slot(s) => Some((s.item, s.quantity)),
            _ => None,
        }
    }
}
