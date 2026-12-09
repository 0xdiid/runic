//! `ActionScheduler` (ActionScheduler.ts): per-player delayed actions with group cooldowns,
//! run once a tick in (execute tick, PID priority, request tick, id) order.

use alloc::{
    collections::{BTreeMap, BTreeSet},
    string::String,
    vec::Vec,
};

use crate::LockState;

const MAX_QUEUE_LENGTH: usize = 50;

/// Which actions player input cancels (ActionInterruptionRegistry.ts): kinds or groups with a
/// pattern prefix, minus excluded kinds and groups.
#[derive(Clone, Debug, Default)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Interruption {
    pub patterns: Vec<String>,
    pub exclusions: Vec<String>,
}

impl Interruption {
    pub fn is_interruptible(&self, kind: &str, groups: &[String]) -> bool {
        if self.exclusions.iter().any(|e| e == kind) {
            return false;
        }
        let matches = |s: &str| self.patterns.iter().any(|p| s.starts_with(p.as_str()));
        matches(kind)
            || groups
                .iter()
                .any(|g| !self.exclusions.contains(g) && matches(g))
    }
}

#[derive(Clone, Debug)]
pub struct Request<D> {
    pub kind: String,
    pub data: D,
    pub groups: Vec<String>,
    pub delay_ticks: Option<i64>,
    pub cooldown_ticks: Option<i64>,
    pub reject_if_group_pending: bool,
    /// Replace queued actions in these groups, keeping cooldowns of ones that already ran.
    pub replace_pending_in_groups: bool,
    /// Owns the teleport `DelayActions` lock: cancelling the last such action releases it.
    pub releases_lock: bool,
}

#[derive(Clone, Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Action<D> {
    pub id: u64,
    pub kind: String,
    pub execute_tick: i64,
    pub data: D,
    pub groups: Vec<String>,
    pub cooldown_ticks: i64,
    pub request_tick: i64,
    pub releases_lock: bool,
}

/// What the performer returned.
#[derive(Clone, Debug, Default)]
pub struct Done {
    pub ok: bool,
    pub cooldown_ticks: Option<i64>,
    /// Extra groups the cooldown applies to.
    pub groups: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reject {
    NotRegistered,
    /// An interruptible request from an action whose player was interrupted while it ran.
    Interrupted,
    GroupPending,
    QueueFull,
}

pub trait ActionHost<D> {
    /// Same-tick order; lower first. TS defaults to the player id.
    fn priority(&mut self, player: u32) -> i64;
    /// A modal open pauses interruptible actions (kept queued).
    fn has_modal(&mut self, player: u32) -> bool;
    /// Dead players skip (and lose) their matured actions.
    fn is_dead(&mut self, player: u32) -> bool;
    fn perform(
        &mut self,
        sched: &mut ActionScheduler<D>,
        player: u32,
        action: &Action<D>,
        tick: i64,
    ) -> Done;
}

#[derive(Clone, Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct PlayerActions<D> {
    /// Sorted by (execute tick, id).
    pub queue: Vec<Action<D>>,
    /// Earliest tick a new action in the group may run.
    pub group_locks: BTreeMap<String, i64>,
    /// Cooldowns of actions that ran, which replacement must not erase.
    pub completed_group_locks: BTreeMap<String, i64>,
    epoch: u64,
}

#[derive(Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ActionScheduler<D> {
    pub interruption: Interruption,
    players: BTreeMap<u32, PlayerActions<D>>,
    next_id: u64,
    executing: Option<(u32, u64)>,
}

impl<D> Default for ActionScheduler<D> {
    fn default() -> Self {
        Self::new(Interruption::default())
    }
}

impl<D> ActionScheduler<D> {
    pub fn new(interruption: Interruption) -> Self {
        Self {
            interruption,
            players: BTreeMap::new(),
            next_id: 1,
            executing: None,
        }
    }

    /// Stage one player's scheduler changes and publish only on success. The closure
    /// may mutate only this player; other queues are deliberately unavailable. Use
    /// for synchronous native commits, never callbacks that can yield or re-enter.
    pub fn transact_player<R, E>(
        &mut self,
        player: u32,
        lock: &mut LockState,
        work: impl FnOnce(&mut Self, &mut LockState) -> Result<R, E>,
    ) -> Result<R, E>
    where
        D: Clone,
    {
        let mut staged = Self {
            interruption: self.interruption.clone(),
            players: self
                .players
                .get(&player)
                .map(|state| (player, state.clone()))
                .into_iter()
                .collect(),
            next_id: self.next_id,
            executing: self.executing,
        };
        let mut staged_lock = *lock;
        let result = work(&mut staged, &mut staged_lock)?;
        match staged.players.remove(&player) {
            Some(state) => {
                self.players.insert(player, state);
            }
            None => {
                self.players.remove(&player);
            }
        }
        self.next_id = staged.next_id;
        *lock = staged_lock;
        Ok(result)
    }

    pub fn register(&mut self, player: u32) {
        self.players.entry(player).or_insert_with(|| PlayerActions {
            queue: Vec::new(),
            group_locks: BTreeMap::new(),
            completed_group_locks: BTreeMap::new(),
            epoch: 0,
        });
    }

    pub fn unregister(&mut self, player: u32) {
        self.players.remove(&player);
    }

    pub fn player(&self, player: u32) -> Option<&PlayerActions<D>> {
        self.players.get(&player)
    }

    fn epoch(&self, player: u32) -> u64 {
        self.players.get(&player).map_or(0, |s| s.epoch)
    }

    /// Removes matching queued actions and recomputes the touched groups' reservations.
    pub fn cancel_actions(
        &mut self,
        player: u32,
        lock: &mut LockState,
        mut pred: impl FnMut(&Action<D>) -> bool,
    ) -> usize {
        let Some(state) = self.players.get_mut(&player) else {
            return 0;
        };
        let (removed, kept): (Vec<_>, Vec<_>) = core::mem::take(&mut state.queue)
            .into_iter()
            .partition(|a| pred(a));
        state.queue = kept;
        let touched: BTreeSet<&String> = removed.iter().flat_map(|a| &a.groups).collect();
        for group in touched {
            let unlock = state
                .queue
                .iter()
                .filter(|a| a.groups.contains(group))
                .map(|a| a.execute_tick + a.cooldown_ticks.max(0))
                .max();
            // Cancelling queued work must not erase cooldown earned by completed work.
            let unlock = unlock
                .into_iter()
                .chain(state.completed_group_locks.get(group).copied())
                .max();
            match unlock {
                Some(t) => state.group_locks.insert(group.clone(), t),
                None => state.group_locks.remove(group),
            };
        }
        if *lock == LockState::DelayActions
            && removed.iter().any(|a| a.releases_lock)
            && !state.queue.iter().any(|a| a.releases_lock)
        {
            *lock = LockState::None;
        }
        removed.len()
    }

    pub fn clear_actions_in_group(
        &mut self,
        player: u32,
        group: &str,
        lock: &mut LockState,
    ) -> usize {
        self.cancel_actions(player, lock, |a| a.groups.iter().any(|g| g == group))
    }

    pub fn has_pending_action_in_group(&self, player: u32, group: &str) -> bool {
        self.players
            .get(&player)
            .is_some_and(|s| s.queue.iter().any(|a| a.groups.iter().any(|g| g == group)))
    }

    /// Walk, new interaction, teleport: cancels interruptible actions, including ones matured
    /// this tick but not yet run.
    pub fn cancel_interruptible_actions(&mut self, player: u32, lock: &mut LockState) -> usize {
        if let Some(s) = self.players.get_mut(&player) {
            s.epoch += 1;
        }
        let interruption = core::mem::take(&mut self.interruption);
        let n = self.cancel_actions(player, lock, |a| {
            interruption.is_interruptible(&a.kind, &a.groups)
        });
        self.interruption = interruption;
        n
    }

    pub fn request_action(
        &mut self,
        player: u32,
        req: Request<D>,
        tick: i64,
        lock: &mut LockState,
    ) -> Result<u64, Reject> {
        if !self.players.contains_key(&player) {
            return Err(Reject::NotRegistered);
        }
        let groups = req.groups;
        if let Some((p, epoch)) = self.executing
            && p == player
            && epoch != self.epoch(player)
            && self.interruption.is_interruptible(&req.kind, &groups)
        {
            return Err(Reject::Interrupted);
        }
        let in_groups = |a: &Action<D>| a.groups.iter().any(|g| groups.contains(g));
        if req.reject_if_group_pending && self.players[&player].queue.iter().any(in_groups) {
            return Err(Reject::GroupPending);
        }
        if req.replace_pending_in_groups && !groups.is_empty() {
            let replaced: Vec<u64> = self.players[&player]
                .queue
                .iter()
                .filter(|a| in_groups(a))
                .map(|a| a.id)
                .collect();
            let mut touched: BTreeSet<String> = groups.iter().cloned().collect();
            for a in self.players[&player]
                .queue
                .iter()
                .filter(|a| replaced.contains(&a.id))
            {
                touched.extend(a.groups.iter().cloned());
            }
            self.cancel_actions(player, lock, |a| replaced.contains(&a.id));
            let state = self.players.get_mut(&player).unwrap();
            for group in touched {
                if let Some(&done) = state.completed_group_locks.get(&group) {
                    let at = state.group_locks.get(&group).copied().unwrap_or(tick);
                    state.group_locks.insert(group, at.max(done));
                }
            }
        }
        let state = self.players.get_mut(&player).unwrap();
        if state.queue.len() >= MAX_QUEUE_LENGTH {
            return Err(Reject::QueueFull);
        }
        let mut execute_tick = tick + req.delay_ticks.unwrap_or(0).max(0);
        for g in &groups {
            if let Some(&t) = state.group_locks.get(g) {
                execute_tick = execute_tick.max(t);
            }
        }
        let id = self.next_id;
        self.next_id += 1;
        let cooldown_ticks = req.cooldown_ticks.unwrap_or(0).max(0);
        let reserve = execute_tick + cooldown_ticks;
        for g in &groups {
            let at = state.group_locks.entry(g.clone()).or_insert(reserve);
            *at = (*at).max(reserve);
        }
        state.queue.push(Action {
            id,
            kind: req.kind,
            execute_tick,
            data: req.data,
            groups,
            cooldown_ticks,
            request_tick: tick,
            releases_lock: req.releases_lock,
        });
        state.queue.sort_by_key(|a| (a.execute_tick, a.id));
        Ok(id)
    }

    pub fn process_tick(&mut self, tick: i64, host: &mut impl ActionHost<D>) {
        let mut matured = Vec::new();
        for (&player, state) in &mut self.players {
            let modal = host.has_modal(player);
            for action in core::mem::take(&mut state.queue) {
                let paused = modal
                    && self
                        .interruption
                        .is_interruptible(&action.kind, &action.groups);
                if action.execute_tick <= tick && !paused {
                    matured.push((player, state.epoch, action));
                } else {
                    state.queue.push(action);
                }
            }
        }
        let mut matured: Vec<_> = matured
            .into_iter()
            .map(|m| (host.priority(m.0), m))
            .collect();
        matured.sort_by_key(|(pri, (_, _, a))| (a.execute_tick, *pri, a.request_tick, a.id));

        for (_, (player, epoch, action)) in matured {
            if epoch != self.epoch(player)
                && self
                    .interruption
                    .is_interruptible(&action.kind, &action.groups)
            {
                continue;
            }
            if host.is_dead(player) {
                continue;
            }
            self.executing = Some((player, epoch));
            let done = host.perform(self, player, &action, tick);
            self.executing = None;
            if let Some(state) = self.players.get_mut(&player) {
                apply_result(state, &action, done, tick);
            }
        }

        for state in self.players.values_mut() {
            state.completed_group_locks.retain(|_, t| *t > tick);
            state.group_locks.retain(|_, t| *t > tick);
        }
    }
}

fn apply_result<D>(state: &mut PlayerActions<D>, action: &Action<D>, done: Done, tick: i64) {
    let groups: BTreeSet<&String> = action.groups.iter().chain(&done.groups).collect();
    if !done.ok {
        for g in groups {
            state.group_locks.insert(g.clone(), tick);
        }
        return;
    }
    let unlock = tick + action.cooldown_ticks.max(done.cooldown_ticks.unwrap_or(0));
    for g in groups {
        let c = state.completed_group_locks.entry(g.clone()).or_insert(tick);
        *c = (*c).max(unlock);
        let l = state.group_locks.entry(g.clone()).or_insert(tick);
        *l = (*l).max(unlock);
    }
}
