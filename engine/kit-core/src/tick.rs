use sha2::{Digest, Sha256};

use crate::journal::{InputRecord, encode_records};
use crate::rng::Mulberry32;

/// The OSRS cadence; a world's own `tick_ms` lives in its `world_state` row.
pub const DEFAULT_TICK_MS: u64 = 600;

/// `T(t) = genesis_ms + t * tick_ms`.
pub fn tick_time(genesis_ms: u64, tick_ms: u64, tick: u64) -> u64 {
    genesis_ms + tick * tick_ms
}

/// SHA-256 of the tick's records concatenated in drain order.
pub fn inputs_root(records: &[InputRecord]) -> [u8; 32] {
    payload_root(&encode_records(records))
}

/// SHA-256 of a tick's stored payload; equal to [`inputs_root`] when nothing is sealed.
pub fn payload_root(payload: &[u8]) -> [u8; 32] {
    Sha256::digest(payload).into()
}

/// First 4 bytes, big-endian, of `SHA-256(secret ‖ u64be(tick) ‖ inputs_root)`.
pub fn seed(secret: &[u8; 32], tick: u64, inputs_root: &[u8; 32]) -> u32 {
    let digest = Sha256::new()
        .chain_update(secret)
        .chain_update(tick.to_be_bytes())
        .chain_update(inputs_root)
        .finalize();
    u32::from_be_bytes([digest[0], digest[1], digest[2], digest[3]])
}

/// Everything a tick may read that is not world state. Passed explicitly; there are no globals.
#[derive(Clone, Debug)]
pub struct TickContext {
    pub tick: u64,
    pub time: u64,
    pub rng: Mulberry32,
}

impl TickContext {
    /// A context at the default 600 ms cadence.
    pub fn new(genesis_ms: u64, tick: u64, secret: &[u8; 32], inputs_root: &[u8; 32]) -> Self {
        Self::timed(genesis_ms, DEFAULT_TICK_MS, tick, secret, inputs_root)
    }

    pub fn timed(
        genesis_ms: u64,
        tick_ms: u64,
        tick: u64,
        secret: &[u8; 32],
        inputs_root: &[u8; 32],
    ) -> Self {
        Self {
            tick,
            time: tick_time(genesis_ms, tick_ms, tick),
            rng: Mulberry32::new(seed(secret, tick, inputs_root)),
        }
    }
}
