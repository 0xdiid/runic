//! The chat Huffman coder (`apps/client/rs/chat/Huffman.ts`), compress side. The table is the
//! 256-byte bit-length file from the cache's binary index.

pub struct Huffman {
    masks: Vec<u32>,
    bits: Vec<u8>,
}

impl Huffman {
    pub fn new(bits: &[u8]) -> Self {
        let mut masks = vec![0u32; bits.len()];
        let mut next = [0u32; 33];
        for (symbol, &len) in bits.iter().enumerate() {
            let len = len as usize;
            if len == 0 {
                continue;
            }
            let bit = 1u32 << (32 - len);
            let code = next[len];
            masks[symbol] = code;
            let after = if code & bit != 0 {
                next[len - 1]
            } else {
                for i in (1..len).rev() {
                    let prev = next[i];
                    if prev != code {
                        break;
                    }
                    let prev_bit = 1u32 << (32 - i);
                    if prev & prev_bit != 0 {
                        next[i] = next[i - 1];
                        break;
                    }
                    next[i] = prev | prev_bit;
                }
                code | bit
            };
            next[len] = after;
            for n in next.iter_mut().skip(len + 1) {
                if *n == code {
                    *n = after;
                }
            }
        }
        Self {
            masks,
            bits: bits.to_vec(),
        }
    }

    /// Appends the code for `src` to `dst`, returning `None` for a symbol without a code.
    pub fn compress(&self, src: &[u8], dst: &mut Vec<u8>) -> Option<()> {
        let start = dst.len();
        let mut bit_pos = 0usize;
        for &s in src {
            let mask = self.masks[s as usize];
            let len = self.bits[s as usize] as usize;
            if len == 0 {
                return None;
            }
            let end = start + (bit_pos + len).div_ceil(8);
            dst.resize(end, 0);
            // A code spans at most five bytes of the 32-bit mask, shifted to the bit offset.
            let wide = (mask as u64) << 32 >> (bit_pos & 7);
            let first = start + (bit_pos >> 3);
            for (k, byte) in dst[first..end].iter_mut().enumerate() {
                *byte |= (wide >> (56 - 8 * k)) as u8;
            }
            bit_pos += len;
        }
        Some(())
    }
}
