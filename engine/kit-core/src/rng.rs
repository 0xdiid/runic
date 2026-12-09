/// Mulberry32, bit-for-bit with the TypeScript server's `createReplayRuntime`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mulberry32 {
    state: u32,
}

impl Mulberry32 {
    pub fn new(seed: u32) -> Self {
        Self { state: seed }
    }

    pub fn state(&self) -> u32 {
        self.state
    }

    pub fn next_u32(&mut self) -> u32 {
        self.state = self.state.wrapping_add(0x6d2b_79f5);
        let s = self.state;
        let mut v = (s ^ (s >> 15)).wrapping_mul(s | 1);
        v ^= v.wrapping_add((v ^ (v >> 7)).wrapping_mul(v | 61));
        v ^ (v >> 14)
    }

    /// `random()`: uniform in [0, 1), exactly `u32 / 2^32`.
    pub fn random(&mut self) -> f64 {
        f64::from(self.next_u32()) / 4_294_967_296.0
    }

    /// `gameRandomInt(limit)`: unbiased draw in [0, limit) by rejecting the incomplete bucket.
    /// `floor(random() * 2^32)` in TypeScript is exactly `next_u32`, so no float is involved.
    ///
    /// # Panics
    /// If `limit` is outside 1..=2^32, matching the TypeScript `RangeError`.
    pub fn int(&mut self, limit: u64) -> u32 {
        assert!(
            (1..=1 << 32).contains(&limit),
            "random integer limit must be between 1 and 2^32"
        );
        let cutoff = ((1u64 << 32) / limit) * limit;
        loop {
            let v = u64::from(self.next_u32());
            if v < cutoff {
                return (v % limit) as u32;
            }
        }
    }
}
