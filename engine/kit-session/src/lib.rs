//! Nested deterministic sessions: a minigame runs at its own clock on the client, which sends
//! its input log; the server replays the log with the same code and pays from the replayed
//! result, never from one the client claims. Integer state only, so a wasm client and the
//! native server agree bit for bit.
#![no_std]

pub mod runner;

/// A deterministic game: `step` is a pure function of the state and one frame's input.
pub trait Minigame: Sized {
    /// One frame's input, one byte in the log.
    type Input: Copy;
    /// Frames per second the client steps at.
    const HZ: u32;
    /// The longest session in frames (a plausibility cap).
    const MAX_FRAMES: u32;
    fn new(seed: u32) -> Self;
    fn decode(byte: u8) -> Option<Self::Input>;
    fn encode(input: Self::Input) -> u8;
    fn step(&mut self, input: Self::Input);
    fn over(&self) -> bool;
    fn score(&self) -> u32;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Outcome {
    pub score: u32,
    pub frames: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The log is longer than the game allows.
    TooLong { frames: usize, max: u32 },
    /// A byte that is no input.
    BadInput { frame: u32, byte: u8 },
    /// Inputs after the game ended.
    AfterEnd { frame: u32 },
    /// The client's score is not the replayed one.
    Mismatch { claimed: u32, replayed: u32 },
}

impl core::fmt::Display for Refusal {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::TooLong { frames, max } => write!(f, "{frames} frames is over {max}"),
            Self::BadInput { frame, byte } => write!(f, "frame {frame}: {byte} is no input"),
            Self::AfterEnd { frame } => write!(f, "frame {frame} is after the end"),
            Self::Mismatch { claimed, replayed } => {
                write!(f, "claimed {claimed}, replayed {replayed}")
            }
        }
    }
}

/// Replays `log` (one byte per frame) from `seed`. A log may stop before the game is over (the
/// player quit); its score is what was reached.
pub fn replay<G: Minigame>(seed: u32, log: &[u8]) -> Result<Outcome, Refusal> {
    if log.len() > G::MAX_FRAMES as usize {
        return Err(Refusal::TooLong {
            frames: log.len(),
            max: G::MAX_FRAMES,
        });
    }
    let mut game = G::new(seed);
    for (frame, &byte) in (0u32..).zip(log) {
        if game.over() {
            return Err(Refusal::AfterEnd { frame });
        }
        let input = G::decode(byte).ok_or(Refusal::BadInput { frame, byte })?;
        game.step(input);
    }
    Ok(Outcome {
        score: game.score(),
        frames: log.len() as u32,
    })
}

/// [`replay`], refused unless the client's `claimed` score is the replayed one.
pub fn verify<G: Minigame>(seed: u32, log: &[u8], claimed: u32) -> Result<Outcome, Refusal> {
    let out = replay::<G>(seed, log)?;
    if out.score != claimed {
        return Err(Refusal::Mismatch {
            claimed,
            replayed: out.score,
        });
    }
    Ok(out)
}

/// A game's [`verify`] behind a name.
pub type Verifier = fn(u32, &[u8], u32) -> Result<Outcome, Refusal>;
