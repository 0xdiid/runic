//! The live poison, venom and burn state machines.

use alloc::{collections::BTreeMap, string::String, vec::Vec};

use kit_core::AttackType;

/// Ticks between poison and venom hits.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct PoisonRules {
    pub poison_interval: i64,
    pub venom_interval: i64,
}

/// Stacked damage over time: every `interval` ticks each stack deals `damage`, for `hits`
/// hits; at most `max_stacks` at once, more are dropped (0 turns it off). `damage_type` is
/// the style the target's damage reductions see, none for plain hitpoint loss. Independent
/// stack clocks are an explicit game opt-in.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct BurnRules {
    pub interval: i64,
    pub damage: i64,
    pub hits: i64,
    pub max_stacks: usize,
    /// Each newly applied stack waits a full interval instead of joining one shared clock.
    pub independent_stacks: bool,
    pub damage_type: Option<AttackType>,
}

/// Stacked periodic damage, with a shared clock or one clock per stack.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Burn {
    pub next_tick: i64,
    pub interval: i64,
    pub damage: i64,
    pub stacks: Vec<i64>,
    /// Absent in legacy/shared-clock states. Cursors correspond to `stacks` by index.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub stack_next_ticks: Option<Vec<i64>>,
}

impl Burn {
    /// Undelivered damage budget, independent of the pulse phase.
    pub fn remaining_damage(&self) -> i64 {
        self.stacks
            .iter()
            .fold(0_i64, |sum, hits| sum.saturating_add((*hits).max(0)))
            .saturating_mul(self.damage.max(0))
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Poison {
    pub potency: i64,
    pub hits_since_decrease: i64,
    pub next_tick: i64,
    pub interval: i64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Venom {
    pub stage: i64,
    /// Most recent delivered pulse, distinct from the next ramped magnitude.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub last_damage: Option<i64>,
    pub next_tick: i64,
    pub interval: i64,
    pub ramp: i64,
    pub cap: i64,
}

/// How a target answers venom: content decides from equipment or NPC data.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VenomImmunity {
    None,
    Immune,
    /// Venom-resistant NPCs take poison 6 with four hits already counted instead.
    ConvertToPoison,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Serialize, serde::Deserialize),
    serde(rename_all = "camelCase")
)]
pub enum StatusKind {
    Poison,
    Venom,
    Burn,
    /// Ordinary hitsplat damage from a content-defined clock.
    Damage,
}

/// One status damage hitsplat; the caller maps `kind` to its hitsplat id.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StatusHit {
    pub kind: StatusKind,
    pub amount: i64,
    pub hp: i32,
}

/// Game-selected control of periodic status clocks. Deferred damage remains due,
/// so resuming delivers one pulse and starts a fresh interval, without a backlog.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StatusTickPolicy {
    pub defer_poison: bool,
    pub defer_venom: bool,
    pub defer_burn: bool,
    pub hold_immunity: bool,
    pub defer_damage_channels: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct StatusEffects {
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "BTreeMap::is_empty")
    )]
    pub damage_channels: BTreeMap<String, crate::DamageChannel>,
    /// Prevention of new applications, separate from immunity and existing effects.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "BTreeMap::is_empty")
    )]
    pub application_blocks: BTreeMap<StatusKind, i64>,
    pub poison: Option<Poison>,
    pub venom: Option<Venom>,
    pub immunity_until: i64,
    /// Timed prevention of new venom applications; granting it does not cure
    /// an already active status. Independent of poison protection.
    #[cfg_attr(feature = "serde", serde(default))]
    pub venom_immunity_until: i64,
    /// Last tick whose elapsed time was added to an actively held immunity.
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub immunity_hold_tick: Option<i64>,
    #[cfg_attr(
        feature = "serde",
        serde(default, skip_serializing_if = "Option::is_none")
    )]
    pub burn: Option<Burn>,
}

impl StatusEffects {
    /// Advance content-selected clocks independently of poison, venom and burn.
    pub fn tick_damage_channels(
        &mut self,
        tick: i64,
        hp: &mut i32,
        moving: bool,
        running: bool,
        deferred: bool,
    ) -> Vec<StatusHit> {
        crate::damage_channel::tick_channels(
            &mut self.damage_channels,
            tick,
            hp,
            moving,
            running,
            deferred,
        )
    }

    pub fn application_blocked(&self, kind: StatusKind, tick: i64) -> bool {
        self.application_blocks
            .get(&kind)
            .is_some_and(|until| tick < *until)
    }

    /// Only prevent new applications: never clear a channel or grant immunity.
    pub fn prevent_applications(&mut self, kinds: &[StatusKind], tick: i64, duration: i64) -> bool {
        if duration <= 0 {
            return false;
        }
        let until = tick.saturating_add(duration);
        let mut changed = false;
        for &kind in kinds {
            let prior = self.application_blocks.entry(kind).or_default();
            if until > *prior {
                *prior = until;
                changed = true;
            }
        }
        changed
    }

    /// `inflictPoison`: a stronger potency replaces, a weaker one only pulls the next hit in.
    pub fn inflict_poison(
        &mut self,
        potency: i64,
        tick: i64,
        interval: i64,
        hits: i64,
        immune: bool,
    ) {
        if self.application_blocked(StatusKind::Poison, tick)
            || immune
            || self.venom.is_some()
            || tick < self.immunity_until
        {
            return;
        }
        let potency = potency.max(1);
        let interval = interval.max(1);
        match &mut self.poison {
            Some(p) if potency <= p.potency => p.next_tick = p.next_tick.min(tick + interval),
            _ => {
                self.poison = Some(Poison {
                    potency,
                    hits_since_decrease: hits,
                    next_tick: tick + interval,
                    interval,
                })
            }
        }
    }

    /// Inflicts poison and refreshes decay progress when the new application has
    /// the same damage but more hits remaining in that damage tier. Weaker
    /// applications cannot shorten a stronger status. Uses the existing timer policy.
    pub fn inflict_poison_with_progress(
        &mut self,
        potency: i64,
        tick: i64,
        interval: i64,
        hits: i64,
        immune: bool,
    ) {
        if self.application_blocked(StatusKind::Poison, tick)
            || immune
            || self.venom.is_some()
            || tick < self.immunity_until
        {
            return;
        }
        let hits = hits.clamp(0, 4);
        self.inflict_poison(potency, tick, interval, hits, false);
        if let Some(poison) = &mut self.poison
            && poison.potency == potency.max(1)
        {
            poison.hits_since_decrease = poison.hits_since_decrease.min(hits);
        }
    }

    /// Ramp and cap default to 2 and 20 in content.
    pub fn inflict_venom(
        &mut self,
        stage: i64,
        tick: i64,
        intervals: &PoisonRules,
        ramp: i64,
        cap: i64,
        immunity: VenomImmunity,
    ) {
        if self.application_blocked(StatusKind::Venom, tick) || tick < self.venom_immunity_until {
            return;
        }
        let interval = intervals.venom_interval;
        match immunity {
            VenomImmunity::Immune => return,
            VenomImmunity::ConvertToPoison => {
                return self.inflict_poison(6, tick, intervals.poison_interval, 4, false);
            }
            VenomImmunity::None => {}
        }
        self.poison = None;
        let stage = stage.max(1);
        let (interval, ramp, cap) = (interval.max(1), ramp.max(1), cap.max(stage));
        match &mut self.venom {
            Some(v) if stage <= v.stage => {
                v.next_tick = v.next_tick.min(tick + interval);
                v.ramp = ramp;
                v.cap = cap;
            }
            _ => {
                self.venom = Some(Venom {
                    stage,
                    last_damage: None,
                    next_tick: tick + interval,
                    interval,
                    ramp,
                    cap,
                })
            }
        }
    }

    /// Convert an active venom channel to poison, retaining its current damage
    /// and next deadline. The caller chooses the new channel's interval; no
    /// immunity or additional potency reduction is implied.
    pub fn downgrade_venom(&mut self, poison_interval: i64) -> bool {
        self.convert_venom(poison_interval, false)
    }

    /// Use the most recent pulse, or the initial magnitude before any pulse.
    pub fn downgrade_venom_last_pulse(&mut self, poison_interval: i64) -> bool {
        self.convert_venom(poison_interval, true)
    }

    fn convert_venom(&mut self, poison_interval: i64, last_pulse: bool) -> bool {
        let Some(v) = self.venom.take() else {
            return false;
        };
        self.poison = Some(Poison {
            potency: if last_pulse {
                v.last_damage.unwrap_or(v.stage)
            } else {
                v.stage
            }
            .max(1),
            hits_since_decrease: 0,
            next_tick: v.next_tick,
            interval: poison_interval.max(1),
        });
        true
    }

    /// Lower only poison potency, preserving its decay progress and clock.
    /// Exhausting potency retires the channel; this does not affect venom or immunity.
    pub fn reduce_poison(&mut self, amount: i64) -> bool {
        if amount <= 0 {
            return false;
        }
        let Some(poison) = self.poison.as_mut() else {
            return false;
        };
        poison.potency = poison.potency.saturating_sub(amount);
        if poison.potency <= 0 {
            self.poison = None;
        }
        true
    }

    /// `drinkAntipoison`: venom becomes poison at its stage, poison is cured, immunity extends.
    pub fn antipoison(&mut self, tick: i64, immunity_ticks: i64, poison_interval: i64) {
        if !self.downgrade_venom(poison_interval) {
            self.poison = None;
        }
        self.immunity_until = self.immunity_until.max(tick + immunity_ticks);
    }

    /// Extend prevention of new venom, without curing or converting active
    /// channels. Nonpositive grants cannot revoke protection; expiry is exclusive.
    pub fn protect_venom(&mut self, tick: i64, duration: i64) -> bool {
        if duration <= 0 {
            return false;
        }
        let until = tick.saturating_add(duration);
        if until <= self.venom_immunity_until {
            return false;
        }
        self.venom_immunity_until = until;
        true
    }

    /// Adds a periodic stack; applications past the cap never refresh existing clocks.
    pub fn inflict_burn(&mut self, tick: i64, rules: &BurnRules) {
        if self.application_blocked(StatusKind::Burn, tick)
            || rules.max_stacks == 0
            || rules.hits <= 0
        {
            return;
        }
        let b = self.burn.get_or_insert_with(|| Burn {
            next_tick: tick + rules.interval.max(1),
            interval: rules.interval.max(1),
            damage: rules.damage.max(1),
            stacks: Vec::new(),
            stack_next_ticks: rules.independent_stacks.then(Vec::new),
        });
        if b.stacks.len() < rules.max_stacks {
            if rules.independent_stacks && b.stack_next_ticks.is_none() {
                // Legacy checkpoints retain their known cursor; only the new stack
                // receives a new independent deadline.
                b.stack_next_ticks = Some(alloc::vec![b.next_tick; b.stacks.len()]);
            }
            b.stacks.push(rules.hits);
            if let Some(cursors) = &mut b.stack_next_ticks {
                cursors.push(tick + b.interval);
                b.next_tick = *cursors.iter().min().unwrap();
            }
        }
    }

    /// Whether any status is still ticking.
    pub fn active(&self) -> bool {
        self.poison.is_some()
            || self.venom.is_some()
            || self.burn.is_some()
            || !self.damage_channels.is_empty()
    }

    /// One tick: poison, venom then burn, each damaging `hp` when due. `burn_taken` maps a
    /// burn hit to what the target takes of it (its reductions for the burn's damage type).
    pub fn tick(
        &mut self,
        tick: i64,
        hp: &mut i32,
        burn_taken: impl FnOnce(i64) -> i64,
    ) -> [Option<StatusHit>; 3] {
        self.tick_with_policy(tick, hp, burn_taken, StatusTickPolicy::default())
    }

    /// The caller advances once per world tick. A held immunity retains its remaining
    /// duration, including the first held tick; repeated observations of that tick
    /// do not extend it again. Already expired immunity is never revived.
    pub fn tick_with_policy(
        &mut self,
        tick: i64,
        hp: &mut i32,
        burn_taken: impl FnOnce(i64) -> i64,
        policy: StatusTickPolicy,
    ) -> [Option<StatusHit>; 3] {
        let previous = self.immunity_hold_tick.unwrap_or(tick.saturating_sub(1));
        if policy.hold_immunity && self.immunity_until > 0 && self.immunity_until > previous {
            self.immunity_until = self
                .immunity_until
                .saturating_add(tick.saturating_sub(previous).max(0));
            self.immunity_hold_tick = Some(previous.max(tick));
        } else {
            self.immunity_hold_tick = None;
        }
        [
            if policy.defer_poison && *hp > 0 {
                None
            } else {
                self.tick_poison(tick, hp)
            },
            if policy.defer_venom && *hp > 0 {
                None
            } else {
                self.tick_venom(tick, hp)
            },
            if policy.defer_burn && *hp > 0 {
                None
            } else {
                self.tick_burn(tick, hp, burn_taken)
            },
        ]
    }

    fn tick_burn(
        &mut self,
        tick: i64,
        hp: &mut i32,
        taken: impl FnOnce(i64) -> i64,
    ) -> Option<StatusHit> {
        let b = self.burn.as_mut()?;
        if *hp <= 0 {
            self.burn = None;
            return None;
        }
        if tick < b.next_tick {
            return None;
        }
        let due = if let Some(cursors) = &mut b.stack_next_ticks {
            // Public/restored status data may predate the per-stack cursor vector.
            cursors.resize(b.stacks.len(), b.next_tick);
            let mut due = 0;
            for (remaining, next) in b.stacks.iter_mut().zip(cursors.iter_mut()) {
                if tick >= *next {
                    due += 1;
                    *remaining -= 1;
                    *next = tick + b.interval;
                }
            }
            let mut i = 0;
            while i < b.stacks.len() {
                if b.stacks[i] <= 0 {
                    b.stacks.remove(i);
                    cursors.remove(i);
                } else {
                    i += 1;
                }
            }
            if let Some(next) = cursors.iter().min() {
                b.next_tick = *next;
            }
            due
        } else {
            let due = b.stacks.len();
            b.stacks.iter_mut().for_each(|h| *h -= 1);
            b.stacks.retain(|&h| h > 0);
            b.next_tick = tick + b.interval;
            due
        };
        if due == 0 {
            return None;
        }
        let amount = taken(b.damage * due as i64).max(0);
        *hp = (i64::from(*hp) - amount).max(0) as i32;
        if b.stacks.is_empty() || *hp <= 0 {
            self.burn = None;
        }
        Some(StatusHit {
            kind: StatusKind::Burn,
            amount,
            hp: *hp,
        })
    }

    fn tick_poison(&mut self, tick: i64, hp: &mut i32) -> Option<StatusHit> {
        let p = self.poison.as_mut()?;
        if *hp <= 0 {
            self.poison = None;
            return None;
        }
        if tick < p.next_tick {
            return None;
        }
        let amount = p.potency.max(1);
        *hp = (i64::from(*hp) - amount).max(0) as i32;
        p.hits_since_decrease += 1;
        if p.hits_since_decrease >= 5 {
            p.potency = (p.potency - 1).max(0);
            p.hits_since_decrease = 0;
        }
        if p.potency <= 0 || *hp <= 0 {
            self.poison = None;
        } else {
            p.next_tick = tick + p.interval;
        }
        Some(StatusHit {
            kind: StatusKind::Poison,
            amount,
            hp: *hp,
        })
    }

    fn tick_venom(&mut self, tick: i64, hp: &mut i32) -> Option<StatusHit> {
        let v = self.venom.as_mut()?;
        if *hp <= 0 {
            self.venom = None;
            return None;
        }
        if tick < v.next_tick {
            return None;
        }
        let amount = v.stage.max(1);
        v.last_damage = Some(amount);
        *hp = (i64::from(*hp) - amount).max(0) as i32;
        if *hp <= 0 {
            self.venom = None;
        } else {
            v.stage = v.cap.min(v.stage + v.ramp);
            v.next_tick = tick + v.interval;
        }
        Some(StatusHit {
            kind: StatusKind::Venom,
            amount,
            hp: *hp,
        })
    }
}

/// The OSRS tunables the tests were written against.
#[cfg(test)]
const OSRS_POISON: PoisonRules = PoisonRules {
    poison_interval: 30,
    venom_interval: 30,
};
#[cfg(test)]
const OSRS_BURN: BurnRules = BurnRules {
    interval: 4,
    damage: 1,
    hits: 10,
    max_stacks: 5,
    independent_stacks: false,
    damage_type: Some(AttackType::Ranged),
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_refresh_preserves_stronger_poison_and_existing_timer() {
        let mut status = StatusEffects::default();
        status.inflict_poison_with_progress(3, 0, 30, 4, false);
        status.inflict_poison_with_progress(3, 1, 30, 2, false);
        let poison = status.poison.unwrap();
        assert_eq!(
            (poison.potency, poison.hits_since_decrease, poison.next_tick),
            (3, 2, 30)
        );
        status.inflict_poison_with_progress(3, 2, 30, 4, false);
        status.inflict_poison_with_progress(2, 3, 30, 0, false);
        assert_eq!(status.poison, Some(poison));
        status.immunity_until = 100;
        status.inflict_poison_with_progress(3, 4, 30, 0, false);
        assert_eq!(status.poison, Some(poison));
        status.immunity_until = 0;
        status.inflict_poison_with_progress(3, 5, 30, 0, true);
        assert_eq!(status.poison, Some(poison));
        let mut hp = 100;
        let mut hits = Vec::new();
        for tick in 0..=90 {
            if let Some(hit) = status.tick(tick, &mut hp, |amount| amount)[0] {
                hits.push(hit.amount);
            }
        }
        assert_eq!(hits, [3, 3, 3]);
        assert_eq!(status.poison.unwrap().potency, 2);
    }

    #[test]
    fn burn_stacks_tick_together_up_to_the_cap() {
        let rules = OSRS_BURN;
        let mut s = StatusEffects::default();
        for _ in 0..7 {
            s.inflict_burn(0, &rules);
        }
        assert_eq!(s.burn.as_ref().unwrap().stacks.len(), 5, "capped at five");
        let mut hp = 99;
        let mut dealt = Vec::new();
        for t in 0..=60 {
            if t == 22 {
                s.inflict_burn(t, &rules);
            }
            if let [_, _, Some(h)] = s.tick(t, &mut hp, |d| d) {
                dealt.push((t, h.amount));
            }
        }
        // Five stacks for ten hits every four ticks; the stack added at 22 was dropped.
        assert_eq!(dealt.len(), 10);
        assert!(
            dealt.iter().all(|&(t, a)| t % 4 == 0 && a == 5),
            "{dealt:?}"
        );
        assert_eq!(hp, 49);
        assert!(s.burn.is_none());
        // A later stack, alone, deals its ten.
        s.inflict_burn(61, &rules);
        let total: i64 = (61..=110)
            .filter_map(|t| s.tick(t, &mut hp, |d| d)[2].map(|h| h.amount))
            .sum();
        assert_eq!((total, hp), (10, 39));
    }
}

#[cfg(test)]
mod independent_burn_tests {
    use super::*;

    #[test]
    fn staggered_stacks_receive_their_full_duration_and_checkpoint_cursors() {
        let rules = BurnRules {
            independent_stacks: true,
            ..OSRS_BURN
        };
        let mut status = StatusEffects::default();
        let mut hp = 100;
        status.inflict_burn(0, &rules);
        let mut hits = Vec::new();
        for tick in 0..=43 {
            if tick == 3 {
                status.inflict_burn(tick, &rules);
            }
            if let Some(hit) = status.tick(tick, &mut hp, |d| d)[2] {
                hits.push((tick, hit.amount));
            }
            #[cfg(feature = "serde")]
            if tick == 15 {
                let restored: StatusEffects =
                    serde_json::from_slice(&serde_json::to_vec(&status).unwrap()).unwrap();
                assert_eq!(restored, status);
                status = restored;
            }
        }
        let mut expected: Vec<_> = (1..=10)
            .flat_map(|n| [(n * 4, 1), (3 + n * 4, 1)])
            .collect();
        expected.sort();
        assert_eq!(hits, expected);
        assert_eq!(hp, 80);
        assert!(status.burn.is_none());
    }

    #[test]
    fn cap_refuses_new_stacks_without_refreshing_existing_clocks() {
        let rules = BurnRules {
            independent_stacks: true,
            max_stacks: 2,
            hits: 2,
            ..OSRS_BURN
        };
        let mut status = StatusEffects::default();
        status.inflict_burn(0, &rules);
        status.inflict_burn(1, &rules);
        let before = status.clone();
        status.inflict_burn(3, &rules);
        assert_eq!(status, before);
        let mut hp = 100;
        for tick in 0..=8 {
            status.tick(tick, &mut hp, |d| d);
        }
        assert_eq!(
            status.burn.as_ref().unwrap().stack_next_ticks,
            Some(alloc::vec![9])
        );
        status.inflict_burn(8, &rules);
        assert_eq!(
            status.burn.as_ref().unwrap().stack_next_ticks,
            Some(alloc::vec![9, 12])
        );
        for tick in 9..=16 {
            status.tick(tick, &mut hp, |d| d);
        }
        assert_eq!(hp, 94);
        assert!(status.burn.is_none());
    }

    #[cfg(feature = "serde")]
    #[test]
    fn legacy_shared_checkpoints_keep_known_cursors_when_an_independent_stack_is_added() {
        let old: Burn =
            serde_json::from_str(r#"{"next_tick":4,"interval":4,"damage":1,"stacks":[10,9]}"#)
                .unwrap();
        assert!(old.stack_next_ticks.is_none());
        let mut status = StatusEffects {
            burn: Some(old),
            ..StatusEffects::default()
        };
        status.inflict_burn(
            3,
            &BurnRules {
                independent_stacks: true,
                ..OSRS_BURN
            },
        );
        let burn = status.burn.as_ref().unwrap();
        assert_eq!(burn.stacks, alloc::vec![10, 9, 10]);
        assert_eq!(burn.stack_next_ticks, Some(alloc::vec![4, 4, 7]));
        assert_eq!(burn.next_tick, 4);
    }
}

#[cfg(test)]
mod tick_policy_tests {
    use super::*;

    fn held() -> StatusTickPolicy {
        StatusTickPolicy {
            defer_poison: true,
            hold_immunity: true,
            ..Default::default()
        }
    }

    #[test]
    fn deferred_poison_keeps_severity_then_resumes_one_pulse_without_backlog() {
        let mut status = StatusEffects::default();
        status.inflict_poison(6, 0, 30, 0, false);
        let original = status.poison;
        let mut hp = 100;
        for tick in 1..=100 {
            assert_eq!(
                status.tick_with_policy(tick, &mut hp, |d| d, held()),
                [None; 3]
            );
        }
        assert_eq!(hp, 100);
        assert_eq!(status.poison, original);
        assert_eq!(status.tick(101, &mut hp, |d| d)[0].unwrap().amount, 6);
        assert_eq!(hp, 94);
        assert_eq!(status.poison.unwrap().next_tick, 131);
        assert_eq!(status.poison.unwrap().hits_since_decrease, 1);
        assert_eq!(status.tick(130, &mut hp, |d| d), [None; 3]);
        assert_eq!(status.tick(131, &mut hp, |d| d)[0].unwrap().amount, 6);
    }

    #[test]
    fn held_immunity_preserves_remaining_time_and_is_idempotent_at_the_boundary() {
        let mut status = StatusEffects {
            immunity_until: 10,
            ..Default::default()
        };
        let mut hp = 100;
        for tick in 10..=100 {
            status.tick_with_policy(tick, &mut hp, |d| d, held());
            assert_eq!(status.immunity_until, tick + 1);
        }
        for tick in [100, 99, 100] {
            status.tick_with_policy(tick, &mut hp, |d| d, held());
            assert_eq!(status.immunity_until, 101);
        }
        status.tick(101, &mut hp, |d| d);
        assert_eq!(status.immunity_hold_tick, None);
        assert_eq!(status.immunity_until, 101);
        status.inflict_poison(4, 101, 30, 0, false);
        assert!(
            status.poison.is_some(),
            "immunity expires on the first resumed tick"
        );
        let mut expired = StatusEffects {
            immunity_until: 9,
            ..Default::default()
        };
        expired.tick_with_policy(10, &mut hp, |d| d, held());
        assert_eq!(expired.immunity_until, 9);
        assert_eq!(expired.immunity_hold_tick, None);
        let mut empty = StatusEffects::default();
        empty.tick_with_policy(0, &mut hp, |d| d, held());
        assert_eq!(empty, StatusEffects::default());
    }

    #[test]
    fn deferral_is_selected_per_channel_and_neutral_tick_remains_unchanged() {
        let mut status = StatusEffects::default();
        status.inflict_venom(6, 0, &OSRS_POISON, 2, 20, VenomImmunity::None);
        status.inflict_burn(26, &OSRS_BURN);
        let mut hp = 100;
        let hits = status.tick_with_policy(30, &mut hp, |d| d, held());
        assert_eq!(hits[1].unwrap().amount, 6);
        assert_eq!(hits[2].unwrap().amount, 1);
        assert_eq!(hp, 93);
        let frozen = status.clone();
        let all = StatusTickPolicy {
            defer_poison: true,
            defer_venom: true,
            defer_burn: true,
            hold_immunity: false,
            ..Default::default()
        };
        assert_eq!(status.tick_with_policy(100, &mut hp, |d| d, all), [None; 3]);
        assert_eq!(status, frozen);
        let hits = status.tick(101, &mut hp, |d| d);
        assert_eq!(hits[1].unwrap().amount, 8);
        assert_eq!(hits[2].unwrap().amount, 1);
    }

    #[test]
    fn deferral_does_not_prevent_dead_actor_status_cleanup() {
        let mut status = StatusEffects::default();
        status.inflict_poison(4, 0, 30, 0, false);
        status.inflict_burn(0, &OSRS_BURN);
        let mut hp = 0;
        let policy = StatusTickPolicy {
            defer_poison: true,
            defer_venom: true,
            defer_burn: true,
            hold_immunity: false,
            ..Default::default()
        };
        assert_eq!(
            status.tick_with_policy(1, &mut hp, |d| d, policy),
            [None; 3]
        );
        assert_eq!(status, StatusEffects::default());
        status.inflict_venom(6, 0, &OSRS_POISON, 2, 20, VenomImmunity::None);
        assert_eq!(
            status.tick_with_policy(1, &mut hp, |d| d, policy),
            [None; 3]
        );
        assert_eq!(status, StatusEffects::default());
    }

    #[cfg(feature = "serde")]
    #[test]
    fn held_clock_checkpoint_round_trips_and_legacy_states_default_to_no_hold() {
        let mut status = StatusEffects {
            immunity_until: 150,
            ..Default::default()
        };
        let mut hp = 100;
        status.tick_with_policy(100, &mut hp, |d| d, held());
        let bytes = serde_json::to_vec(&status).unwrap();
        let mut restored: StatusEffects = serde_json::from_slice(&bytes).unwrap();
        restored.tick_with_policy(105, &mut hp, |d| d, held());
        assert_eq!(restored.immunity_until, 156);
        let legacy: StatusEffects =
            serde_json::from_str(r#"{"poison":null,"venom":null,"immunity_until":150}"#).unwrap();
        assert_eq!(legacy.immunity_hold_tick, None);
    }
}

#[cfg(test)]
mod reduction_tests {
    use super::*;

    #[test]
    fn poison_reduction_preserves_partial_decay_phase_and_does_not_grant_immunity() {
        let mut status = StatusEffects::default();
        status.inflict_poison(6, 100, 30, 3, false);
        let old = status.poison.unwrap();
        assert!(status.reduce_poison(1));
        assert_eq!(status.poison, Some(Poison { potency: 5, ..old }));
        assert_eq!(status.immunity_until, 0);
        assert!(!status.reduce_poison(0));
        assert!(!status.reduce_poison(-1));
        assert!(status.reduce_poison(5));
        assert!(status.poison.is_none());
        assert!(!status.reduce_poison(1));
    }

    #[test]
    fn venom_conversion_keeps_its_damage_and_deadline_without_also_reducing_poison() {
        let mut status = StatusEffects::default();
        status.inflict_venom(10, 100, &OSRS_POISON, 2, 20, VenomImmunity::None);
        assert!(!status.reduce_poison(1));
        assert!(status.downgrade_venom(7));
        assert_eq!(
            status.poison,
            Some(Poison {
                potency: 10,
                hits_since_decrease: 0,
                next_tick: 130,
                interval: 7
            })
        );
        assert!(status.venom.is_none());
        assert_eq!(status.immunity_until, 0);
        assert!(!status.downgrade_venom(30));
        assert!(status.reduce_poison(1));
        assert_eq!(status.poison.unwrap().potency, 9);
        status.antipoison(101, 150, 30);
        assert!(status.poison.is_none());
        assert_eq!(status.immunity_until, 251);
    }
}

#[cfg(test)]
mod venom_protection_tests {
    use super::*;

    #[test]
    fn protection_blocks_every_venom_answer_until_the_exclusive_deadline() {
        for immunity in [VenomImmunity::None, VenomImmunity::ConvertToPoison] {
            let mut s = StatusEffects::default();
            assert!(s.protect_venom(10, 5));
            s.inflict_venom(6, 14, &OSRS_POISON, 2, 20, immunity);
            assert!(s.venom.is_none() && s.poison.is_none());
            s.inflict_venom(6, 15, &OSRS_POISON, 2, 20, immunity);
            assert!(s.active());
            assert_eq!(s.venom.is_some(), immunity == VenomImmunity::None);
        }
    }

    #[test]
    fn granting_prevention_is_independent_of_cure_poison_and_burn() {
        let mut s = StatusEffects::default();
        s.inflict_venom(8, 0, &OSRS_POISON, 2, 20, VenomImmunity::None);
        s.inflict_burn(0, &OSRS_BURN);
        let active = (s.venom, s.burn.clone());
        assert!(s.protect_venom(1, 10));
        assert_eq!((s.venom, s.burn.clone()), active);
        assert_eq!(s.immunity_until, 0);
        s.venom = None;
        s.inflict_poison(6, 2, 30, 0, false);
        assert!(s.poison.is_some(), "venom protection alone permits poison");
        s.inflict_venom(6, 3, &OSRS_POISON, 2, 20, VenomImmunity::None);
        assert!(s.poison.is_some(), "blocked venom cannot displace poison");
    }

    #[test]
    fn grants_only_extend_and_saturate_without_overflow() {
        let mut s = StatusEffects::default();
        assert!(!s.protect_venom(10, 0));
        assert!(!s.protect_venom(10, -5));
        assert!(s.protect_venom(10, 20));
        assert!(!s.protect_venom(11, 5));
        assert!(!s.protect_venom(15, 15));
        assert!(s.protect_venom(20, 20));
        assert_eq!(s.venom_immunity_until, 40);
        assert!(s.protect_venom(i64::MAX - 1, 20));
        assert_eq!(s.venom_immunity_until, i64::MAX);
    }

    #[cfg(feature = "serde")]
    #[test]
    fn checkpoint_retains_deadline_and_old_states_have_no_venom_immunity() {
        let old: StatusEffects =
            serde_json::from_str(r#"{"poison":null,"venom":null,"immunity_until":150}"#).unwrap();
        assert_eq!(old.venom_immunity_until, 0);
        let mut s = old;
        s.protect_venom(100, 50);
        let restored: StatusEffects =
            serde_json::from_slice(&serde_json::to_vec(&s).unwrap()).unwrap();
        assert_eq!(restored, s);
    }
}

#[cfg(test)]
mod application_block_tests {
    use super::*;
    #[test]
    fn selected_applications_are_blocked_without_cure_or_immunity_until_expiry() {
        let mut s = StatusEffects::default();
        let rules = OSRS_POISON;
        s.inflict_poison(6, 0, 30, 0, false);
        let old = s.poison;
        assert!(s.prevent_applications(&[StatusKind::Poison, StatusKind::Venom], 1, 3));
        assert_eq!(s.poison, old);
        assert_eq!(s.immunity_until, 0);
        assert_eq!(s.venom_immunity_until, 0);
        s.poison = None;
        s.inflict_poison(6, 3, 30, 0, false);
        s.inflict_venom(6, 3, &rules, 2, 20, VenomImmunity::None);
        assert!(!s.active());
        s.inflict_burn(3, &OSRS_BURN);
        assert!(s.burn.is_some());
        assert!(!s.prevent_applications(&[StatusKind::Poison], 2, 1));
        assert!(!s.prevent_applications(&[StatusKind::Burn], 2, 0));
        s.inflict_poison(6, 4, 30, 0, false);
        assert!(s.poison.is_some());
        s.inflict_venom(6, 4, &rules, 2, 20, VenomImmunity::None);
        assert!(s.venom.is_some());
    }
    #[cfg(feature = "serde")]
    #[test]
    fn blocks_round_trip_and_legacy_states_remain_unblocked() {
        let mut s: StatusEffects =
            serde_json::from_str(r#"{"poison":null,"venom":null,"immunity_until":0}"#).unwrap();
        assert!(s.application_blocks.is_empty());
        s.prevent_applications(&[StatusKind::Burn], 4, 8);
        let restored: StatusEffects =
            serde_json::from_slice(&serde_json::to_vec(&s).unwrap()).unwrap();
        assert_eq!(s, restored);
        let mut restored = restored;
        restored.inflict_burn(11, &OSRS_BURN);
        assert!(restored.burn.is_none());
        restored.inflict_burn(12, &OSRS_BURN);
        assert!(restored.burn.is_some());
    }
}

#[cfg(test)]
mod conversion_history_tests {
    use super::*;
    #[test]
    fn last_pulse_conversion_is_distinct_from_next_pulse_and_keeps_the_clock() {
        let mut s = StatusEffects::default();
        let rules = OSRS_POISON;
        let mut hp = 100;
        s.inflict_venom(6, 0, &rules, 2, 20, VenomImmunity::None);
        s.tick(30, &mut hp, |d| d);
        assert_eq!(s.venom.unwrap().stage, 8);
        assert_eq!(s.venom.unwrap().last_damage, Some(6));
        let mut next = s.clone();
        assert!(next.downgrade_venom(30));
        assert_eq!(next.poison.unwrap().potency, 8);
        assert!(s.downgrade_venom_last_pulse(30));
        assert_eq!(s.poison.unwrap().potency, 6);
        assert_eq!(s.poison.unwrap().next_tick, 60);
        assert!(!s.downgrade_venom_last_pulse(30));
    }
    #[cfg(feature = "serde")]
    #[test]
    fn history_survives_checkpoint_and_legacy_or_unpulsed_venom_falls_back_to_stage() {
        let mut s = StatusEffects::default();
        s.inflict_venom(8, 0, &OSRS_POISON, 2, 20, VenomImmunity::None);
        let mut first = s.clone();
        first.downgrade_venom_last_pulse(30);
        assert_eq!(first.poison.unwrap().potency, 8);
        let old: Venom =
            serde_json::from_str(r#"{"stage":8,"next_tick":30,"interval":30,"ramp":2,"cap":20}"#)
                .unwrap();
        assert_eq!(old.last_damage, None);
        s.tick(30, &mut 100, |d| d);
        let mut copy: StatusEffects =
            serde_json::from_slice(&serde_json::to_vec(&s).unwrap()).unwrap();
        copy.downgrade_venom_last_pulse(30);
        assert_eq!(copy.poison.unwrap().potency, 8);
    }
}
