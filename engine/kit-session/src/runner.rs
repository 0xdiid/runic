//! The example minigame: a three-lane runner. Every third row has a wall in one lane and
//! sometimes a coin in another; a frame's input moves one lane, then the next row arrives.
//! Hitting a wall ends the run. Score: frames survived plus 10 per coin.

use kit_core::Mulberry32;

use crate::Minigame;

const LANES: u8 = 3;
const AHEAD: usize = 8;
const COIN: u32 = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Input {
    Stay,
    Left,
    Right,
}

#[derive(Clone, Debug)]
pub struct Runner {
    rng: Mulberry32,
    lane: u8,
    /// Rows ahead, nearest first: bits 0-2 walls by lane, bits 3-5 coins.
    rows: [u8; AHEAD],
    frames: u32,
    coins: u32,
    crashed: bool,
}

impl Runner {
    fn moved(&self, input: Input) -> u8 {
        match input {
            Input::Stay => self.lane,
            Input::Left => self.lane.saturating_sub(1),
            Input::Right => (self.lane + 1).min(LANES - 1),
        }
    }

    /// A safe input for the next row, taking a coin when one is in reach: a perfect player.
    pub fn autopilot(&self) -> Input {
        let row = self.rows[0];
        let safe = |i: &Input| row & (1 << self.moved(*i)) == 0;
        let coin = |i: &Input| row & (8 << self.moved(*i)) != 0;
        let all = [Input::Stay, Input::Left, Input::Right];
        let pick = all.iter().find(|i| safe(i) && coin(i));
        *pick
            .or_else(|| all.iter().find(|i| safe(i)))
            .unwrap_or(&Input::Stay)
    }
}

impl Minigame for Runner {
    type Input = Input;
    const HZ: u32 = 30;
    const MAX_FRAMES: u32 = 30 * 120;

    fn new(seed: u32) -> Self {
        Self {
            rng: Mulberry32::new(seed),
            lane: 1,
            rows: [0; AHEAD],
            frames: 0,
            coins: 0,
            crashed: false,
        }
    }

    fn decode(byte: u8) -> Option<Input> {
        [Input::Stay, Input::Left, Input::Right]
            .get(usize::from(byte))
            .copied()
    }

    fn encode(input: Input) -> u8 {
        input as u8
    }

    fn step(&mut self, input: Input) {
        self.lane = self.moved(input);
        let row = self.rows[0];
        self.rows.copy_within(1.., 0);
        let mut next = 0;
        if self.frames.is_multiple_of(3) {
            let wall = self.rng.int(u64::from(LANES)) as u8;
            next = 1 << wall;
            if self.rng.int(4) == 0 {
                let coin = (wall + 1 + self.rng.int(2) as u8) % LANES;
                next |= 8 << coin;
            }
        }
        self.rows[AHEAD - 1] = next;
        self.frames += 1;
        if row & (1 << self.lane) != 0 {
            self.crashed = true;
        } else if row & (8 << self.lane) != 0 {
            self.coins += 1;
        }
    }

    fn over(&self) -> bool {
        self.crashed || self.frames >= Self::MAX_FRAMES
    }

    fn score(&self) -> u32 {
        self.frames + COIN * self.coins
    }
}
