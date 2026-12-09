//! Byte and bit buffers with the OSRS byte transforms. Values are taken as `i64` and truncated,
//! which is what the TypeScript `& 0xff` / `>> 8` writes do to any integer.

/// Byte writer (`ServerPacketBuffer`, `ClientPacketBuffer`, `BitWriter` byte ops).
#[derive(Default)]
pub struct Writer {
    pub buf: Vec<u8>,
}

impl Writer {
    pub fn u8(&mut self, v: i64) {
        self.buf.push(v as u8);
    }
    pub fn bool(&mut self, v: bool) {
        self.u8(v as i64);
    }
    pub fn u16(&mut self, v: i64) {
        self.u8(v >> 8);
        self.u8(v);
    }
    pub fn u16_le(&mut self, v: i64) {
        self.u8(v);
        self.u8(v >> 8);
    }
    pub fn u32(&mut self, v: i64) {
        self.buf.extend_from_slice(&(v as u32).to_be_bytes());
    }
    /// Byte order 8, 0, 24, 16.
    pub fn u32_me(&mut self, v: i64) {
        let b = (v as u32).to_be_bytes();
        self.buf.extend_from_slice(&[b[2], b[3], b[0], b[1]]);
    }
    /// `v + 128`.
    pub fn u8_add(&mut self, v: i64) {
        self.u8(v + 128);
    }
    /// `-v`.
    pub fn u8_neg(&mut self, v: i64) {
        self.u8(-v);
    }
    /// `128 - v`.
    pub fn u8_sub(&mut self, v: i64) {
        self.u8(128 - v);
    }
    /// `[low + 128, high]`.
    pub fn u16_le_add(&mut self, v: i64) {
        self.u8(v + 128);
        self.u8(v >> 8);
    }
    /// `[high, low + 128]`.
    pub fn u16_be_add(&mut self, v: i64) {
        self.u8(v >> 8);
        self.u8(v + 128);
    }
    /// UTF-16 code units truncated to bytes, NUL-terminated (`writeString`).
    pub fn str(&mut self, s: &str) {
        self.buf.extend(s.encode_utf16().map(|c| c as u8));
        self.buf.push(0);
    }
    /// CP1252, NUL-terminated.
    pub fn str_cp1252(&mut self, s: &str) {
        self.buf.extend(cp1252(s));
        self.buf.push(0);
    }
    /// One byte below 128, else a short with the top bit set.
    pub fn smart(&mut self, v: i64) {
        if v < 128 {
            self.u8(v);
        } else {
            self.u16(v + 32768);
        }
    }
}

/// `encodeCp1252`: Latin-1 passes through, the 0x80-0x9f punctuation is mapped, the rest is `?`.
pub fn cp1252(s: &str) -> impl Iterator<Item = u8> + '_ {
    const MAP: [(u32, u8); 27] = [
        (0x20ac, 0x80),
        (0x201a, 0x82),
        (0x0192, 0x83),
        (0x201e, 0x84),
        (0x2026, 0x85),
        (0x2020, 0x86),
        (0x2021, 0x87),
        (0x02c6, 0x88),
        (0x2030, 0x89),
        (0x0160, 0x8a),
        (0x2039, 0x8b),
        (0x0152, 0x8c),
        (0x017d, 0x8e),
        (0x2018, 0x91),
        (0x2019, 0x92),
        (0x201c, 0x93),
        (0x201d, 0x94),
        (0x2022, 0x95),
        (0x2013, 0x96),
        (0x2014, 0x97),
        (0x02dc, 0x98),
        (0x2122, 0x99),
        (0x0161, 0x9a),
        (0x203a, 0x9b),
        (0x0153, 0x9c),
        (0x017e, 0x9e),
        (0x0178, 0x9f),
    ];
    s.chars().map(|c| {
        let cp = c as u32;
        if cp <= 0x7f || (0xa0..=0xff).contains(&cp) {
            cp as u8
        } else {
            MAP.iter().find(|m| m.0 == cp).map_or(b'?', |m| m.1)
        }
    })
}

/// MSB-first bit writer; byte writes align first (`network/BitWriter.ts`).
#[derive(Default)]
pub struct BitWriter {
    pub w: Writer,
    cur: u8,
    bits: u32,
}

impl BitWriter {
    pub fn bits(&mut self, count: u32, value: u32) {
        let mut remaining = count;
        while remaining > 0 {
            let free = 8 - self.bits;
            let n = free.min(remaining);
            let shift = remaining - n;
            self.cur |= (((value >> shift) & ((1 << n) - 1)) << (free - n)) as u8;
            self.bits += n;
            remaining -= n;
            if self.bits == 8 {
                self.align();
            }
        }
    }
    pub fn align(&mut self) {
        if self.bits > 0 {
            self.w.buf.push(self.cur);
            self.cur = 0;
            self.bits = 0;
        }
    }
    /// The byte writer, after aligning.
    pub fn bytes(&mut self) -> &mut Writer {
        self.align();
        &mut self.w
    }
    pub fn finish(mut self) -> Vec<u8> {
        self.align();
        self.w.buf
    }
}

/// Byte reader; reads past the end yield 0 so a short packet cannot panic.
pub struct Reader<'a> {
    pub data: &'a [u8],
    pub pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }
    pub fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }
    pub fn u8(&mut self) -> u8 {
        let v = self.data.get(self.pos).copied().unwrap_or(0);
        self.pos += 1;
        v
    }
    pub fn i8(&mut self) -> i8 {
        self.u8() as i8
    }
    pub fn bool(&mut self) -> bool {
        self.u8() != 0
    }
    pub fn u8_add(&mut self) -> u8 {
        self.u8().wrapping_sub(128)
    }
    pub fn u8_neg(&mut self) -> u8 {
        self.u8().wrapping_neg()
    }
    pub fn u8_sub(&mut self) -> u8 {
        128u8.wrapping_sub(self.u8())
    }
    pub fn u16(&mut self) -> u16 {
        u16::from_be_bytes([self.u8(), self.u8()])
    }
    pub fn u16_le(&mut self) -> u16 {
        u16::from_le_bytes([self.u8(), self.u8()])
    }
    /// `[low + 128, high]`.
    pub fn u16_le_add(&mut self) -> u16 {
        let lo = self.u8_add();
        u16::from_le_bytes([lo, self.u8()])
    }
    /// `[high, low + 128]`.
    pub fn u16_be_add(&mut self) -> u16 {
        let hi = self.u8();
        u16::from_be_bytes([hi, self.u8_add()])
    }
    pub fn u32(&mut self) -> u32 {
        u32::from_be_bytes([self.u8(), self.u8(), self.u8(), self.u8()])
    }
    /// Byte order 8, 0, 24, 16.
    pub fn u32_me(&mut self) -> u32 {
        let [b2, b3, b0, b1] = [self.u8(), self.u8(), self.u8(), self.u8()];
        u32::from_be_bytes([b0, b1, b2, b3])
    }
    /// NUL-terminated, one char per byte (`String.fromCharCode`).
    pub fn str(&mut self) -> String {
        let mut s = String::new();
        loop {
            match self.data.get(self.pos) {
                Some(0) | None => break,
                Some(&b) => s.push(b as char),
            }
            self.pos += 1;
        }
        self.pos += 1;
        s
    }
    pub fn bytes(&mut self, n: usize) -> Vec<u8> {
        let end = (self.pos + n).min(self.data.len());
        let v = self.data[self.pos.min(end)..end].to_vec();
        self.pos += n;
        v
    }
}
