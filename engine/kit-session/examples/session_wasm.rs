//! The runner as a wasm module: what a browser client loads to play a session locally (the
//! autopilot stands in for the player) and to check a log the way the server will.

use kit_session::Minigame;
use kit_session::runner::Runner;

/// A buffer of `len` bytes the host writes a log into.
#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    Box::leak(vec![0u8; len].into_boxed_slice()).as_mut_ptr()
}

/// Plays up to `frames` frames from `seed` into `out`; returns the frames played.
///
/// # Safety
/// `out` must hold `frames` bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn play(seed: u32, frames: u32, out: *mut u8) -> u32 {
    let mut g = Runner::new(seed);
    let mut n = 0;
    while n < frames && !g.over() {
        let i = g.autopilot();
        // SAFETY: the caller sized `out` for `frames` bytes.
        unsafe { *out.add(n as usize) = Runner::encode(i) };
        g.step(i);
        n += 1;
    }
    n
}

/// The server's check: the replayed score, or -1 when the log or the claim is refused.
///
/// # Safety
/// `log` must point at `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn verify(seed: u32, log: *const u8, len: usize, claimed: u32) -> i64 {
    // SAFETY: the caller passes a live buffer of `len` bytes.
    let log = unsafe { std::slice::from_raw_parts(log, len) };
    kit_session::verify::<Runner>(seed, log, claimed).map_or(-1, |o| i64::from(o.score))
}
