//! NPC aggression: tolerance regions, the level gate and target choice.

use kit_core::Mulberry32;

use crate::{CombatConstants, floor};

/// Aggression tunables.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct AggressionRules {
    /// Ticks in one tolerance region before NPCs stop attacking.
    pub timer_ticks: i64,
    pub tolerance_radius: i32,
    /// NPCs below this level ignore players more than `safe_level_ratio` times their level.
    pub safe_level_cap: i32,
    pub safe_level_ratio: i32,
}

/// A player's two-anchor tolerance region.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct AggressionState {
    pub entry_tick: i64,
    pub expired: bool,
    pub tile1: (i32, i32),
    pub tile2: (i32, i32),
}

impl AggressionState {
    pub fn new(tick: i64, x: i32, y: i32) -> Self {
        Self {
            entry_tick: tick,
            expired: false,
            tile1: (x, y),
            tile2: (x, y),
        }
    }
}

fn chebyshev(a: (i32, i32), b: (i32, i32)) -> i32 {
    (a.0 - b.0).abs().max((a.1 - b.1).abs())
}

/// Leaving both anchors' radius restarts the timer; otherwise it expires after the timer.
pub fn update_aggression_state(
    s: AggressionState,
    tick: i64,
    x: i32,
    y: i32,
    rules: &AggressionRules,
) -> AggressionState {
    let radius = rules.tolerance_radius;
    if chebyshev((x, y), s.tile1) > radius && chebyshev((x, y), s.tile2) > radius {
        return AggressionState {
            entry_tick: tick,
            expired: false,
            tile1: s.tile2,
            tile2: (x, y),
        };
    }
    if !s.expired && tick - s.entry_tick >= rules.timer_ticks {
        return AggressionState { expired: true, ..s };
    }
    s
}

/// The standard combat-level gate outside the Wilderness.
pub fn is_safe_from_aggression(player_level: i32, npc_level: i32, rules: &AggressionRules) -> bool {
    let (p, n) = (player_level.max(0), npc_level.max(0));
    n < rules.safe_level_cap && p > n * rules.safe_level_ratio
}

pub struct AggroNpc {
    pub x: i32,
    pub y: i32,
    pub level: i32,
    pub spawn: (i32, i32),
    pub combat_level: i32,
    pub radius: i32,
    /// `i32::MAX` never tolerates, `i32::MIN` always does.
    pub tolerance_ticks: i32,
    /// In a PvP zone, where tolerance and the level rule do not apply.
    pub pvp: bool,
    pub multi: bool,
}

pub struct AggroCandidate {
    pub id: u32,
    pub x: i32,
    pub y: i32,
    pub level: i32,
    pub combat_level: i32,
    pub in_combat: bool,
    pub entry_tick: i64,
    /// Same world view and not hidden from the NPC.
    pub visible: bool,
}

fn can_aggro(npc: &AggroNpc, p: &AggroCandidate, tick: i64, rules: &CombatConstants) -> bool {
    if !p.visible || chebyshev((p.x, p.y), (npc.x, npc.y)) > npc.radius {
        return false;
    }
    if chebyshev((p.x, p.y), npc.spawn) > rules.npc_retreat_range {
        return false;
    }
    let tolerant = match npc.tolerance_ticks {
        i32::MAX => false,
        i32::MIN => true,
        t => tick - p.entry_tick >= i64::from(t),
    };
    if !npc.pvp
        && (is_safe_from_aggression(p.combat_level, npc.combat_level, &rules.aggression)
            || tolerant)
    {
        return false;
    }
    npc.multi || !p.in_combat
}

/// Scans the square around the NPC in x-major tile order and picks uniformly among the
/// valid players on the first tile that has any (one draw, only when a target exists).
pub fn select_aggression_target(
    npc: &AggroNpc,
    players: &[AggroCandidate],
    tick: i64,
    rng: &mut Mulberry32,
    rules: &CombatConstants,
) -> Option<u32> {
    if npc.combat_level <= 0 {
        return None;
    }
    let r = npc.radius.max(0);
    for dx in -r..=r {
        for dy in -r..=r {
            let (x, y) = (npc.x + dx, npc.y + dy);
            let at = |p: &&AggroCandidate| p.level == npc.level && p.x == x && p.y == y;
            let valid = players
                .iter()
                .filter(at)
                .filter(|p| can_aggro(npc, p, tick, rules))
                .count();
            if valid > 0 {
                let pick = floor(rng.random() * valid as f64) as usize;
                return players
                    .iter()
                    .filter(at)
                    .filter(|p| can_aggro(npc, p, tick, rules))
                    .nth(pick)
                    .map(|p| p.id);
            }
        }
    }
    None
}
