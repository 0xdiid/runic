//! `ScriptScheduler` (ScriptScheduler.ts): one-shot and repeating script tasks by tick.
//! The tick calls `process` three times (scripts, post_scripts, scheduled_scripts phases), so a
//! task scheduled for the current tick by a handler runs at the next call point.

use alloc::{string::String, vec::Vec};

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Owner {
    Player(u32),
    Npc(u32),
    Quest(String),
}

#[derive(Clone, Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
struct Task {
    id: u64,
    execute_tick: i64,
    repeat: Option<i64>,
    owner: Option<Owner>,
    script: u64,
    cancelled: bool,
    /// Ran this pass; no longer reachable through the active set.
    done: bool,
}

#[derive(Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct ScriptScheduler {
    next_id: u64,
    queue: Vec<Task>,
    active: Vec<Task>,
}

impl Default for ScriptScheduler {
    fn default() -> Self {
        Self {
            next_id: 1,
            queue: Vec::new(),
            active: Vec::new(),
        }
    }
}

impl ScriptScheduler {
    /// Drops the queue and cancels the tasks of the pass in progress. Ids keep counting.
    pub fn clear(&mut self) {
        self.queue.clear();
        for t in self.active.iter_mut().filter(|t| !t.done) {
            t.cancelled = true;
        }
    }

    pub fn schedule_at(
        &mut self,
        tick: i64,
        script: u64,
        repeat: Option<i64>,
        owner: Option<Owner>,
    ) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        self.queue.push(Task {
            id,
            execute_tick: tick.max(0),
            repeat: repeat.map(|r| r.max(1)),
            owner,
            script,
            cancelled: false,
            done: false,
        });
        id
    }

    pub fn cancel(&mut self, id: u64) {
        if let Some(i) = self.queue.iter().position(|t| t.id == id) {
            self.queue.remove(i);
        }
        if let Some(t) = self.active.iter_mut().find(|t| t.id == id && !t.done) {
            t.cancelled = true;
        }
    }

    pub fn cancel_owner(&mut self, owner: &Owner) -> usize {
        let before = self.queue.len();
        self.queue.retain(|t| t.owner.as_ref() != Some(owner));
        let mut removed = before - self.queue.len();
        for t in &mut self.active {
            if !t.done && !t.cancelled && t.owner.as_ref() == Some(owner) {
                t.cancelled = true;
                removed += 1;
            }
        }
        removed
    }

    /// Runs the due tasks in (tick, id) order. `run(sched, task_id, script, tick)` may schedule
    /// and cancel; repeating tasks are requeued right after they run.
    pub fn process(&mut self, tick: i64, run: &mut impl FnMut(&mut Self, u64, u64, i64)) {
        let mut due = Vec::new();
        for i in (0..self.queue.len()).rev() {
            if self.queue[i].execute_tick <= tick {
                due.push(self.queue.remove(i));
            }
        }
        if due.is_empty() {
            return;
        }
        due.sort_by_key(|t| (t.execute_tick, t.id));
        self.active = due;
        for i in 0..self.active.len() {
            let (id, script) = (self.active[i].id, self.active[i].script);
            if !self.active[i].cancelled {
                run(self, id, script, tick);
            }
            let task = &mut self.active[i];
            task.done = true;
            if let (false, Some(repeat)) = (task.cancelled, task.repeat) {
                let mut next = task.clone();
                next.execute_tick = tick + repeat;
                next.done = false;
                self.queue.push(next);
            }
        }
        self.active.clear();
    }

    /// `(id, execute_tick)` in queue order.
    pub fn queued(&self) -> impl Iterator<Item = (u64, i64)> + '_ {
        self.queue.iter().map(|t| (t.id, t.execute_tick))
    }
}
