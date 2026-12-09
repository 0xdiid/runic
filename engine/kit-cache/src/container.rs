//! Containers: optional XTEA, then none/bzip2/gzip compression.

use std::io::{self, Read, Write};

use crate::invalid;

/// A 128-bit XTEA key as stored in `keys.json`.
pub type XteaKey = [i32; 4];

pub fn decode(mut data: Vec<u8>, key: Option<&XteaKey>) -> io::Result<Vec<u8>> {
    if data.len() < 5 {
        return Err(invalid("container too short"));
    }
    let compression = data[0];
    let size = be_u32(&data[1..5]) as usize;
    if let Some(key) = key.filter(|k| k.iter().any(|&v| v != 0)) {
        let end = (5 + 4 + size).min(data.len());
        xtea_decrypt(&mut data[5..end], key);
    }
    let body = |from: usize, len: usize| {
        data.get(from..from + len)
            .ok_or_else(|| invalid("container body truncated"))
    };
    match compression {
        0 => Ok(body(5, size)?.to_vec()),
        1 | 2 => {
            let actual = be_u32(body(5, 4)?) as usize;
            let compressed = body(9, size)?;
            let mut out = Vec::with_capacity(actual);
            if compression == 1 {
                // The cache strips the "BZh1" stream header.
                let stream = b"BZh1".chain(compressed);
                bzip2::read::BzDecoder::new(stream).read_to_end(&mut out)?;
            } else {
                flate2::read::GzDecoder::new(compressed).read_to_end(&mut out)?;
            }
            if out.len() != actual {
                return Err(invalid(format!(
                    "container size mismatch: expected {actual}, got {}",
                    out.len()
                )));
            }
            Ok(out)
        }
        other => Err(invalid(format!("unsupported compression {other}"))),
    }
}

/// A gzip container (deterministic: no timestamp), XTEA-encrypted when `key` is non-zero.
pub fn encode(data: &[u8], key: Option<&XteaKey>) -> Vec<u8> {
    let mut gz = flate2::GzBuilder::new().write(Vec::new(), flate2::Compression::default());
    gz.write_all(data).expect("write to a Vec");
    let compressed = gz.finish().expect("write to a Vec");
    let mut out = vec![2];
    out.extend((compressed.len() as u32).to_be_bytes());
    out.extend((data.len() as u32).to_be_bytes());
    out.extend(compressed);
    if let Some(key) = key.filter(|k| k.iter().any(|&v| v != 0)) {
        xtea_encrypt(&mut out[5..], key);
    }
    out
}

fn xtea_encrypt(buf: &mut [u8], key: &XteaKey) {
    const GOLDEN_RATIO: u32 = 0x9e37_79b9;
    let key = key.map(|k| k as u32);
    for block in buf.as_chunks_mut::<8>().0 {
        let mut v0 = be_u32(&block[0..4]);
        let mut v1 = be_u32(&block[4..8]);
        let mut sum = 0u32;
        for _ in 0..32 {
            v0 = v0.wrapping_add(
                (((v1 << 4) ^ (v1 >> 5)).wrapping_add(v1))
                    ^ sum.wrapping_add(key[(sum & 3) as usize]),
            );
            sum = sum.wrapping_add(GOLDEN_RATIO);
            v1 = v1.wrapping_add(
                (((v0 << 4) ^ (v0 >> 5)).wrapping_add(v0))
                    ^ sum.wrapping_add(key[((sum >> 11) & 3) as usize]),
            );
        }
        block[0..4].copy_from_slice(&v0.to_be_bytes());
        block[4..8].copy_from_slice(&v1.to_be_bytes());
    }
}

/// Container length without the optional 2-byte version trailer; the CRC covers this much.
pub fn len_without_version(data: &[u8]) -> usize {
    let size = data.get(1..5).map_or(0, |b| be_u32(b) as usize);
    let header = if data.first() == Some(&0) { 5 } else { 9 };
    (header + size).min(data.len())
}

fn xtea_decrypt(buf: &mut [u8], key: &XteaKey) {
    const GOLDEN_RATIO: u32 = 0x9e37_79b9;
    const ROUNDS: u32 = 32;
    let key = key.map(|k| k as u32);
    for block in buf.as_chunks_mut::<8>().0 {
        let mut v0 = be_u32(&block[0..4]);
        let mut v1 = be_u32(&block[4..8]);
        let mut sum = GOLDEN_RATIO.wrapping_mul(ROUNDS);
        for _ in 0..ROUNDS {
            v1 = v1.wrapping_sub(
                (((v0 << 4) ^ (v0 >> 5)).wrapping_add(v0))
                    ^ sum.wrapping_add(key[((sum >> 11) & 3) as usize]),
            );
            sum = sum.wrapping_sub(GOLDEN_RATIO);
            v0 = v0.wrapping_sub(
                (((v1 << 4) ^ (v1 >> 5)).wrapping_add(v1))
                    ^ sum.wrapping_add(key[(sum & 3) as usize]),
            );
        }
        block[0..4].copy_from_slice(&v0.to_be_bytes());
        block[4..8].copy_from_slice(&v1.to_be_bytes());
    }
}

fn be_u32(b: &[u8]) -> u32 {
    u32::from_be_bytes([b[0], b[1], b[2], b[3]])
}
