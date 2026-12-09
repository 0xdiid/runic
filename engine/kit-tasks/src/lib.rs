//! Scheduling: the action scheduler, the script scheduler, pawn queues and lock state.
//! Scripts are opaque `u64` handles the engine resumes (kit-content's `Outcome::Script`).
#![no_std]

extern crate alloc;

pub mod actions;
pub mod lock;
pub mod queue;
pub mod scripts;

pub use actions::{Action, ActionHost, ActionScheduler, Done, Interruption, Reject, Request};
pub use lock::LockState;
pub use queue::{PromptKind, QueueHost, QueueTask, QueueTaskSet, TaskPriority, Wait};
pub use scripts::{Owner, ScriptScheduler};
