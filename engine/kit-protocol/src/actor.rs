//! Pieces shared by the player and NPC info encoders: update-block inputs, hitsplat observer
//! selection and the health bar baseline rule.

use serde::{Deserialize, Serialize};

pub const NO_TARGET: u32 = 0xffffff;
pub const SMART_MAX: i64 = 32767;
/// Largest type ID before the two hitsplat protocol sentinels.
pub const HIT_TYPE_MAX: i64 = SMART_MAX - 2;

/// `clampUShortSmart`.
pub fn clamp_smart(v: i64) -> i64 {
    v.clamp(0, SMART_MAX)
}

/// `clampHitsplatTypeId`: the two top values are protocol sentinels, not type ids.
pub fn clamp_hit_type(v: i64) -> i64 {
    let v = clamp_smart(v);
    if v > HIT_TYPE_MAX { 0 } else { v }
}

/// `Math.max(1, Math.round(tickMs / 20))`, client cycles per server tick.
pub fn cycles_per_tick(tick_ms: i64) -> i64 {
    let ms = tick_ms.max(1);
    ((ms + 10) / 20).max(1)
}

/// A hitsplat event as the combat tick reports it.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HitsplatEvent {
    pub target_id: i64,
    /// "player" or "npc".
    pub target_type: String,
    pub style: Option<i64>,
    pub damage: i64,
    pub type2: Option<i64>,
    pub damage2: Option<i64>,
    /// "player", "npc", "follower" or "status".
    pub source_type: Option<String>,
    pub source_player_id: Option<i64>,
    pub tick: Option<i64>,
    pub delay_ticks: Option<i64>,
    /// The `style` / `type2` ids a viewer sees, resolved by the sim from the game's rules.
    /// Unset sends the raw id to every viewer.
    pub observer: Option<ObserverIds>,
    pub observer2: Option<ObserverIds>,
}

/// One hitsplat's ids per viewer: `mine` for the target or the source player, `other` for the rest.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ObserverIds {
    pub mine: i64,
    pub other: i64,
}

/// A spot animation event; exactly one of `player_id` / `npc_id` names the actor.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpotAnimEvent {
    pub player_id: Option<i64>,
    pub npc_id: Option<i64>,
    pub spot_id: i64,
    pub slot: Option<i64>,
    pub height: Option<i64>,
    /// Server ticks.
    pub delay: Option<i64>,
}

/// An HSL tint collected for this tick.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ColorOverride {
    pub hue: i64,
    pub sat: i64,
    pub lum: i64,
    pub amount: i64,
    pub duration_ticks: i64,
}

#[derive(Clone, Debug, Default)]
pub struct Hit {
    pub kind: i64,
    pub damage: i64,
    pub kind2: Option<i64>,
    pub damage2: Option<i64>,
    pub delay_cycles: i64,
}

#[derive(Clone, Debug, Default)]
pub struct HealthBar {
    pub id: i64,
    pub health: i64,
    pub removed: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Spot {
    pub slot: i64,
    pub id: i64,
    pub height: i64,
    pub delay_cycles: i64,
}

impl SpotAnimEvent {
    /// The update-block spot, `None` for an invalid id.
    pub fn spot(&self, cycles: i64) -> Option<Spot> {
        (self.spot_id >= -1).then(|| Spot {
            slot: self.slot.map_or(0, |s| s & 0xff),
            id: self.spot_id,
            height: self.height.unwrap_or(0),
            delay_cycles: (self.delay.unwrap_or(0).max(0) * cycles).min(0xffff),
        })
    }
}

impl HitsplatEvent {
    /// Whether `viewer` is the target or the source player.
    fn is_mine(&self, viewer: i64) -> bool {
        let target = if self.target_type == "player" {
            self.target_id
        } else {
            0
        };
        let source = self.source_player_id.unwrap_or(0);
        (viewer > 0 && target > 0 && viewer as i32 == target as i32)
            || (self.source_type.as_deref() == Some("player")
                && viewer > 0
                && source > 0
                && viewer as i32 == source as i32)
    }

    fn observer_type(ids: Option<ObserverIds>, raw: Option<i64>, mine: bool) -> i64 {
        match ids {
            Some(ids) if mine => ids.mine,
            Some(ids) => ids.other,
            None => raw.unwrap_or(0),
        }
    }

    /// The hit for `viewer`, with the delay in client cycles.
    pub fn hit(&self, viewer: i64, tick: i64, cycles: i64, damage: i64) -> Hit {
        let delay =
            (self.tick.unwrap_or(tick) - tick).max(0) + self.delay_ticks.unwrap_or(0).max(0);
        let secondary = self.type2.unwrap_or(-1) >= 0 && self.damage2.unwrap_or(-1) >= 0;
        let mine = self.is_mine(viewer);
        Hit {
            kind: clamp_hit_type(Self::observer_type(self.observer, self.style, mine)),
            damage,
            kind2: secondary
                .then(|| clamp_hit_type(Self::observer_type(self.observer2, self.type2, mine))),
            damage2: secondary.then(|| clamp_smart(self.damage2.unwrap_or(0))),
            delay_cycles: (delay * cycles).max(0),
        }
    }
}

/// Health bar baselines per actor: (definition id, last scaled value) in insertion order.
pub type BarHistory = Vec<(i64, i64)>;

/// The bar inputs of one actor.
pub struct BarInput {
    pub def: i64,
    pub width: i64,
    pub hp: i64,
    pub hp_max: i64,
    /// Scaled values clamp to this (the width for players, 255 for NPCs).
    pub cap: i64,
    /// A first-seen bar below full is sent only when this is set (players: just spawned).
    pub spawned: bool,
}

/// One actor's health bar entries for this frame, updating `prev`.
pub fn health_bars(prev: &mut BarHistory, b: &BarInput, has_hits: bool) -> Vec<HealthBar> {
    let (def, hp) = (b.def, b.hp.max(0));
    let mut out = Vec::new();
    let mut scaled = (hp * b.width / b.hp_max.max(1)).clamp(0, b.cap);
    if hp > 0 && scaled <= 0 {
        scaled = 1;
    }
    prev.retain(|&(d, _)| {
        if d != def {
            out.push(HealthBar {
                id: d,
                health: 0,
                removed: true,
            });
        }
        d == def
    });
    let bar = HealthBar {
        id: def,
        health: scaled,
        removed: false,
    };
    match prev.first_mut() {
        None => {
            prev.push((def, scaled));
            if has_hits || (b.spawned && scaled < b.width) {
                out.push(bar);
            }
        }
        Some((_, last)) if *last == scaled => {
            if has_hits {
                out.push(bar);
            }
        }
        Some((_, last)) => {
            let healed = scaled > *last;
            *last = scaled;
            // Silent heals (regen) do not pop the bar.
            if !(healed && !has_hits && hp > 0) {
                out.push(bar);
            }
        }
    }
    out
}
