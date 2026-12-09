//! Content-selected finite damage clocks. Channel names and all magnitudes are game data.
use crate::{StatusHit, StatusKind};
use alloc::{collections::BTreeMap, string::String, vec::Vec};

/// A single clock. The end is exclusive. Late observation delivers one pulse,
/// never a backlog. Movement changes cadence from the last delivered pulse;
/// returning to rest retains the ordinary deadline.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct DamageChannel {
    pub damage: i64,
    pub interval: i64,
    pub moving_interval: Option<i64>,
    pub running_interval: Option<i64>,
    pub started_at: i64,
    pub expires_at: i64,
    pub next_tick: i64,
    pub last_pulse: Option<i64>,
}

impl DamageChannel {
    pub fn valid(&self) -> bool {
        self.damage > 0
            && self.interval > 0
            && self.moving_interval.is_none_or(|n| n > 0)
            && self.running_interval.is_none_or(|n| n > 0)
            && self.started_at < self.expires_at
            && self.next_tick >= self.started_at
            && self
                .last_pulse
                .is_none_or(|n| n >= self.started_at && n < self.expires_at)
    }
}

pub(crate) fn tick_channels(
    channels: &mut BTreeMap<String, DamageChannel>,
    tick: i64,
    hp: &mut i32,
    moving: bool,
    running: bool,
    deferred: bool,
) -> Vec<StatusHit> {
    let mut hits = Vec::new();
    channels.retain(|_, channel| {
        if *hp <= 0 || tick >= channel.expires_at || !channel.valid() {
            return false;
        }
        if deferred || tick < channel.started_at {
            return true;
        }
        let cadence = if running {
            channel.running_interval.or(if moving {
                channel.moving_interval
            } else {
                None
            })
        } else if moving {
            channel.moving_interval
        } else {
            None
        };
        let due = cadence.map_or(channel.next_tick, |interval| {
            channel.next_tick.min(
                channel
                    .last_pulse
                    .unwrap_or(channel.started_at)
                    .saturating_add(interval),
            )
        });
        if tick >= due {
            let amount = channel.damage.min(i64::from(*hp));
            *hp -= amount as i32;
            channel.last_pulse = Some(tick);
            channel.next_tick = tick.saturating_add(channel.interval);
            hits.push(StatusHit {
                kind: StatusKind::Damage,
                amount,
                hp: *hp,
            });
        }
        *hp > 0
    });
    if *hp <= 0 {
        channels.clear();
    }
    hits
}

#[cfg(test)]
mod tests {
    use super::*;
    fn clock() -> DamageChannel {
        DamageChannel {
            damage: 3,
            interval: 3,
            moving_interval: None,
            running_interval: Some(1),
            started_at: 10,
            expires_at: 24,
            next_tick: 10,
            last_pulse: None,
        }
    }
    fn channels() -> BTreeMap<String, DamageChannel> {
        BTreeMap::from([(String::from("game.wound"), clock())])
    }
    #[test]
    fn finite_clock_delivers_only_due_pulses_and_expires_without_final_hit() {
        let mut c = channels();
        let mut hp = 99;
        let mut times = Vec::new();
        for tick in 9..=25 {
            if !tick_channels(&mut c, tick, &mut hp, false, false, false).is_empty() {
                times.push(tick);
            }
        }
        assert_eq!(times, [10, 13, 16, 19, 22]);
        assert_eq!(hp, 84);
        assert!(c.is_empty());
    }
    #[test]
    fn movement_and_running_are_distinct_and_rest_resumes_ordinary_deadline() {
        let mut c = channels();
        let mut hp = 99;
        assert_eq!(
            tick_channels(&mut c, 10, &mut hp, false, false, false).len(),
            1
        );
        assert!(tick_channels(&mut c, 11, &mut hp, true, false, false).is_empty());
        assert_eq!(
            tick_channels(&mut c, 11, &mut hp, true, true, false).len(),
            1
        );
        assert!(tick_channels(&mut c, 12, &mut hp, false, false, false).is_empty());
        assert_eq!(
            tick_channels(&mut c, 14, &mut hp, false, false, false).len(),
            1
        );
        c.values_mut().next().unwrap().moving_interval = Some(1);
        assert_eq!(
            tick_channels(&mut c, 15, &mut hp, true, false, false).len(),
            1
        );
    }
    #[test]
    fn deferred_or_late_clocks_do_not_catch_up_and_expiry_keeps_advancing() {
        let mut c = channels();
        let mut hp = 99;
        assert!(tick_channels(&mut c, 10, &mut hp, false, false, true).is_empty());
        assert_eq!(
            tick_channels(&mut c, 18, &mut hp, false, false, false).len(),
            1
        );
        assert_eq!(c.values().next().unwrap().next_tick, 21);
        assert!(tick_channels(&mut c, 24, &mut hp, false, false, true).is_empty());
        assert!(c.is_empty());
        assert_eq!(hp, 96);
    }
    #[test]
    fn simultaneous_channels_are_bounded_by_health_and_retired_on_death() {
        let mut c = channels();
        c.insert(String::from("game.other"), clock());
        let mut hp = 4;
        let hits = tick_channels(&mut c, 10, &mut hp, false, false, false);
        assert_eq!(hits.iter().map(|h| h.amount).collect::<Vec<_>>(), [3, 1]);
        assert_eq!(hp, 0);
        assert!(c.is_empty());
    }
    #[test]
    fn malformed_restored_clock_cannot_heal_or_repeat_damage() {
        for damage in [0, -1] {
            let mut c = channels();
            c.values_mut().next().unwrap().damage = damage;
            let mut hp = 99;
            assert!(tick_channels(&mut c, 10, &mut hp, false, false, false).is_empty());
            assert_eq!(hp, 99);
            assert!(c.is_empty());
        }
    }
    #[cfg(feature = "serde")]
    #[test]
    fn channel_serialization_preserves_phase_and_old_statuses_default_to_no_channels() {
        let mut status = crate::StatusEffects::default();
        let old = serde_json::to_string(&status).unwrap();
        assert!(!old.contains("damage_channels"));
        assert!(
            serde_json::from_str::<crate::StatusEffects>(&old)
                .unwrap()
                .damage_channels
                .is_empty()
        );
        status.damage_channels = channels();
        let mut hp = 99;
        status.tick_damage_channels(11, &mut hp, false, true, false);
        let restored: crate::StatusEffects =
            serde_json::from_str(&serde_json::to_string(&status).unwrap()).unwrap();
        assert_eq!(restored, status);
    }
}
