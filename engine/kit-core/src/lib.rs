//! Content-agnostic deterministic core: tick time, seeds, RNG, journal and state roots.
//! The contract is specified in docs/DETERMINISM.md.
#![no_std]

extern crate alloc;

pub mod combat;
pub mod journal;
#[cfg(feature = "serde")]
pub mod pairs;
pub mod rng;
pub mod state;
pub mod tick;

pub use combat::{AttackType, EntityRef, Lethal, bonus};
pub use journal::{InputKind, InputRecord, JournalEntry, JournalError};
pub use rng::Mulberry32;
pub use state::{CanonicalEncode, state_root};
pub use tick::{DEFAULT_TICK_MS, TickContext, inputs_root, payload_root, seed, tick_time};

/// JavaScript's `Number.MAX_SAFE_INTEGER`: the largest integer content holds exactly.
pub const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

/// A content key or name: 1 to `max` UTF-16 units (JavaScript's `length`), no NUL. The kit
/// checks the same rule (`boundedText` in packages/kit).
pub fn bounded_text(s: &str, max: usize) -> bool {
    !s.is_empty() && s.encode_utf16().count() <= max && !s.contains('\0')
}

/// The longest content key or name, in UTF-16 units (the kit's `MAX_KEY_UNITS`, carried in
/// host-methods.json `limits.keyUnits`).
pub const MAX_KEY_UNITS: usize = 256;

/// [`bounded_text`] at [`MAX_KEY_UNITS`].
pub fn bounded_key(s: &str) -> bool {
    bounded_text(s, MAX_KEY_UNITS)
}

/// Lowercase hex of `bytes`.
pub fn hex(bytes: &[u8]) -> alloc::string::String {
    bytes.iter().map(|b| alloc::format!("{b:02x}")).collect()
}
