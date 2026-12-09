//! Pawn queues (QueueTaskSet.ts, QueueTask.ts): suspended scripts with weak, standard and strong
//! priority. Weak tasks die on player input and when a strong task is queued; standard tasks
//! pause while a modal is open; death and logout terminate everything.

use alloc::vec::Vec;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum TaskPriority {
    Weak,
    Standard,
    Strong,
}

/// The chatbox prompts that resume a task (count, name and string dialogs).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum PromptKind {
    Count,
    Name,
    String,
}

/// What a script yielded.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Wait {
    /// Resume after this many cycles; 0 or less is a script error, like `TaskConditions.wait`.
    Ticks(i32),
    /// Resume once the host's predicate holds.
    Until(u64),
    /// Resume when a reply to this prompt is submitted.
    Prompt(PromptKind),
}

pub trait QueueHost<V> {
    /// Whether the pawn has a modal open (pauses standard tasks).
    fn menu_open(&mut self) -> bool;
    /// Whether `predicate` holds. The queue is passed so a predicate that queues lands in it.
    fn check(&mut self, queue: &mut QueueTaskSet<V>, predicate: u64) -> bool;
    /// Advances `script` with the pending reply as the `yield` value. `None` when it finished or
    /// threw. The queue is passed back so the script can queue and terminate tasks.
    fn resume(
        &mut self,
        queue: &mut QueueTaskSet<V>,
        script: u64,
        input: Option<V>,
    ) -> Option<Wait>;
}

#[derive(Clone, Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct QueueTask<V> {
    /// The script handle; it identifies the task.
    pub script: u64,
    pub priority: TaskPriority,
    invoked: bool,
    pub return_value: Option<V>,
    pub awaiting_prompt: Option<PromptKind>,
    condition: Option<Wait>,
    completed: bool,
}

impl<V> QueueTask<V> {
    pub fn suspended(&self) -> bool {
        self.condition.is_some()
    }

    /// The predicate an `until` wait polls.
    pub fn until(&self) -> Option<u64> {
        match self.condition {
            Some(Wait::Until(p)) => Some(p),
            _ => None,
        }
    }
}

#[derive(Clone, Debug)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct QueueTaskSet<V> {
    tasks: Vec<QueueTask<V>>,
    /// Scripts terminated before finishing, for the engine to drop.
    pub terminated: Vec<u64>,
}

impl<V> Default for QueueTaskSet<V> {
    fn default() -> Self {
        Self {
            tasks: Vec::new(),
            terminated: Vec::new(),
        }
    }
}

impl<V: Clone> QueueTaskSet<V> {
    pub fn queue(&mut self, priority: TaskPriority, script: u64) {
        if priority == TaskPriority::Strong {
            self.terminate_weak_tasks();
        }
        self.tasks.push(QueueTask {
            script,
            priority,
            invoked: false,
            return_value: None,
            awaiting_prompt: None,
            condition: None,
            completed: false,
        });
    }

    fn task(&mut self, script: u64) -> Option<&mut QueueTask<V>> {
        self.tasks.iter_mut().find(|t| t.script == script)
    }

    /// One game cycle. Tasks queued meanwhile start next cycle; a new task is invoked and then
    /// cycled in the same pass, so `wait(1)` resumes on the cycle it was queued.
    pub fn cycle(&mut self, host: &mut impl QueueHost<V>) {
        let snapshot: Vec<_> = self.tasks.iter().map(|t| t.script).collect();
        for script in snapshot {
            // A task missing from the set was terminated.
            let Some(t) = self.task(script) else { continue };
            if t.completed {
                continue;
            }
            let priority = t.priority;
            if priority == TaskPriority::Standard && host.menu_open() {
                continue;
            }
            let t = self.task(script).unwrap();
            if !t.invoked {
                t.invoked = true;
                self.run(script, host);
            }
            self.cycle_task(script, host);
        }
        self.tasks.retain(|t| !t.completed);
    }

    fn cycle_task(&mut self, script: u64, host: &mut impl QueueHost<V>) {
        let Some(t) = self.task(script) else { return };
        let ready = match &mut t.condition {
            _ if t.completed => return,
            None => return,
            Some(Wait::Ticks(n)) => {
                *n -= 1;
                *n <= 0
            }
            Some(Wait::Prompt(_)) => t.return_value.is_some(),
            &mut Some(Wait::Until(p)) => host.check(self, p),
        };
        if !ready {
            return;
        }
        let t = self.task(script).unwrap();
        t.condition = None;
        t.awaiting_prompt = None;
        self.run(script, host);
    }

    fn run(&mut self, script: u64, host: &mut impl QueueHost<V>) {
        let input = self.task(script).and_then(|t| t.return_value.clone());
        let wait = host.resume(self, script, input);
        let Some(t) = self.task(script) else { return };
        if t.completed {
            return;
        }
        match wait {
            None | Some(Wait::Ticks(..=0)) => t.completed = true,
            Some(w) => {
                if let Wait::Prompt(kind) = w {
                    t.awaiting_prompt = Some(kind);
                }
                t.condition = Some(w);
                t.return_value = None;
            }
        }
    }

    /// Delivers a reply to `script` alone, if it waits on that kind of prompt with no reply yet.
    pub fn submit_return_value_to(&mut self, script: u64, prompt: PromptKind, value: V) -> bool {
        let Some(t) = self.task(script).filter(|t| {
            !t.completed && t.awaiting_prompt == Some(prompt) && t.return_value.is_none()
        }) else {
            return false;
        };
        t.return_value = Some(value);
        true
    }

    fn terminate(task: &mut QueueTask<V>, terminated: &mut Vec<u64>) {
        if task.completed {
            return;
        }
        task.condition = None;
        task.return_value = None;
        task.awaiting_prompt = None;
        task.completed = true;
        terminated.push(task.script);
    }

    /// `task.terminate()`: ends one task now. False when it is not queued.
    pub fn terminate_script(&mut self, script: u64) -> bool {
        let Some(t) = self
            .tasks
            .iter_mut()
            .find(|t| t.script == script && !t.completed)
        else {
            return false;
        };
        Self::terminate(t, &mut self.terminated);
        true
    }

    /// Death and logout.
    pub fn terminate_tasks(&mut self) {
        for t in &mut self.tasks {
            Self::terminate(t, &mut self.terminated);
        }
        self.tasks.clear();
    }

    /// Player input: walk clicks, new interactions, teleport requests.
    pub fn terminate_weak_tasks(&mut self) {
        let terminated = &mut self.terminated;
        self.tasks.retain_mut(|t| {
            if t.priority != TaskPriority::Weak {
                return true;
            }
            Self::terminate(t, terminated);
            false
        });
    }

    pub fn tasks(&self) -> &[QueueTask<V>] {
        &self.tasks
    }

    pub fn len(&self) -> usize {
        self.tasks.len()
    }

    pub fn is_empty(&self) -> bool {
        self.tasks.is_empty()
    }
}
