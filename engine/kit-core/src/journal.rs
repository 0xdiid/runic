use alloc::string::String;
use alloc::vec::Vec;
use core::fmt;

use crate::tick::inputs_root;

/// What a drained input is. The wire value is the `u8` discriminant.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum InputKind {
    ClientPacket = 0,
    WorldEntry = 1,
    Disconnect = 2,
    /// An operator action from outside the world (`kit-server operator`); player id 0.
    Operator = 3,
}

impl TryFrom<u8> for InputKind {
    type Error = JournalError;

    fn try_from(v: u8) -> Result<Self, JournalError> {
        match v {
            0 => Ok(Self::ClientPacket),
            1 => Ok(Self::WorldEntry),
            2 => Ok(Self::Disconnect),
            3 => Ok(Self::Operator),
            _ => Err(JournalError::UnknownKind(v)),
        }
    }
}

/// One drained input: `u8 kind ‖ u32be player_id ‖ u32be len ‖ bytes`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InputRecord {
    pub kind: InputKind,
    pub player_id: u32,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum JournalError {
    Truncated,
    UnknownKind(u8),
    RootMismatch,
    /// A sealed record whose key was destroyed (an erased account).
    Erased(u32),
    /// Record `n` of a tick fails its authentication tag (tampered, or the wrong key).
    Forged(u32),
}

impl fmt::Display for JournalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Truncated => f.write_str("journal bytes are truncated"),
            Self::UnknownKind(k) => write!(f, "unknown input kind {k}"),
            Self::RootMismatch => f.write_str("inputs_root does not match the records"),
            Self::Erased(k) => write!(f, "a sealed record's key {k} was erased"),
            Self::Forged(n) => write!(f, "sealed record {n} fails authentication"),
        }
    }
}

impl core::error::Error for JournalError {}

/// Concatenated records in drain order; exactly the bytes `inputs_root` hashes.
pub fn encode_records(records: &[InputRecord]) -> Vec<u8> {
    let mut out = Vec::with_capacity(records.iter().map(|r| 9 + r.bytes.len()).sum());
    for r in records {
        let len = u32::try_from(r.bytes.len()).expect("input record longer than u32::MAX bytes");
        out.push(r.kind as u8);
        out.extend_from_slice(&r.player_id.to_be_bytes());
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(&r.bytes);
    }
    out
}

pub fn decode_records(bytes: &[u8]) -> Result<Vec<InputRecord>, JournalError> {
    open_records(bytes, "", 0, |k| Err(JournalError::Erased(k)))
}

/// The kind byte of a sealed record: its input kind with this bit set. Its body is
/// `u32be key_id ‖ ChaCha20-Poly1305 ciphertext and tag`.
pub const SEALED: u8 = 0x80;

/// The record key: HKDF-SHA256 of the account's journal key, salted with the world id.
fn cipher(key: &[u8; 32], world: &str) -> chacha20poly1305::ChaCha20Poly1305 {
    use chacha20poly1305::KeyInit;
    let mut okm = [0u8; 32];
    hkdf::Hkdf::<sha2::Sha256>::new(Some(world.as_bytes()), key)
        .expand(b"kit-journal record key v1", &mut okm)
        .expect("32 bytes is a valid HKDF length");
    chacha20poly1305::ChaCha20Poly1305::new(&okm.into())
}

/// The nonce of record `index` of tick `tick`: unique per key, since a tick journals once.
fn nonce(tick: u64, index: u32) -> chacha20poly1305::Nonce {
    let mut n = [0u8; 12];
    n[..8].copy_from_slice(&tick.to_be_bytes());
    n[8..].copy_from_slice(&index.to_be_bytes());
    n.into()
}

/// The record header the tag authenticates: world, tick, index, kind, player and key id.
fn aad(world: &str, tick: u64, index: u32, kind: u8, player: u32, key_id: u32) -> Vec<u8> {
    let mut a = Vec::with_capacity(world.len() + 21);
    a.extend_from_slice(world.as_bytes());
    a.extend_from_slice(&tick.to_be_bytes());
    a.extend_from_slice(&index.to_be_bytes());
    a.push(kind);
    a.extend_from_slice(&player.to_be_bytes());
    a.extend_from_slice(&key_id.to_be_bytes());
    a
}

/// The stored payload of a tick: the records in drain order, each one `key` names
/// (`(key_id, key)`) sealed. `inputs_root` hashes exactly these bytes, so destroying a key
/// leaves every root as it was. Deterministic: the same records and keys seal to the same bytes.
pub fn seal_records(
    records: &[InputRecord],
    world: &str,
    tick: u64,
    mut key: impl FnMut(usize, &InputRecord) -> Option<(u32, [u8; 32])>,
) -> Vec<u8> {
    use chacha20poly1305::aead::{Aead, Payload};
    let mut out = Vec::new();
    for (i, r) in records.iter().enumerate() {
        let (kind, body) = match key(i, r) {
            Some((id, k)) => {
                let kind = r.kind as u8 | SEALED;
                let aad = aad(world, tick, i as u32, kind, r.player_id, id);
                let sealed = cipher(&k, world)
                    .encrypt(
                        &nonce(tick, i as u32),
                        Payload {
                            msg: &r.bytes,
                            aad: &aad,
                        },
                    )
                    .expect("in-memory encryption");
                let mut body = id.to_be_bytes().to_vec();
                body.extend_from_slice(&sealed);
                (kind, body)
            }
            None => (r.kind as u8, r.bytes.clone()),
        };
        let len = u32::try_from(body.len()).expect("input record longer than u32::MAX bytes");
        out.push(kind);
        out.extend_from_slice(&r.player_id.to_be_bytes());
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(&body);
    }
    out
}

/// Decodes a stored payload, unsealing sealed records with `key(key_id)`.
pub fn open_records(
    mut bytes: &[u8],
    world: &str,
    tick: u64,
    mut key: impl FnMut(u32) -> Result<[u8; 32], JournalError>,
) -> Result<Vec<InputRecord>, JournalError> {
    let mut records = Vec::new();
    while !bytes.is_empty() {
        let byte = take::<1>(&mut bytes)?[0];
        let kind = InputKind::try_from(byte & !SEALED)?;
        let player_id = u32::from_be_bytes(take(&mut bytes)?);
        let len = u32::from_be_bytes(take(&mut bytes)?) as usize;
        let mut body = bytes.get(..len).ok_or(JournalError::Truncated)?;
        bytes = &bytes[len..];
        let bytes = if byte & SEALED == 0 {
            body.to_vec()
        } else {
            use chacha20poly1305::aead::{Aead, Payload};
            let id = u32::from_be_bytes(take(&mut body)?);
            let i = records.len() as u32;
            let aad = aad(world, tick, i, byte, player_id, id);
            cipher(&key(id)?, world)
                .decrypt(
                    &nonce(tick, i),
                    Payload {
                        msg: body,
                        aad: &aad,
                    },
                )
                .map_err(|_| JournalError::Forged(i))?
        };
        records.push(InputRecord {
            kind,
            player_id,
            bytes,
        });
    }
    Ok(records)
}

fn take<const N: usize>(bytes: &mut &[u8]) -> Result<[u8; N], JournalError> {
    let (head, rest) = bytes
        .split_first_chunk::<N>()
        .ok_or(JournalError::Truncated)?;
    *bytes = rest;
    Ok(*head)
}

/// One tick of one world's journal.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct JournalEntry {
    /// The world id (the gamemode id, e.g. `vanilla`).
    pub world: String,
    pub tick: u64,
    pub records: Vec<InputRecord>,
    pub inputs_root: [u8; 32],
}

impl JournalEntry {
    /// An entry whose records are stored as `payload` (sealed or not, [`seal_records`]): the
    /// root hashes the stored bytes.
    pub fn stored(world: String, tick: u64, records: Vec<InputRecord>, payload: &[u8]) -> Self {
        Self {
            world,
            tick,
            records,
            inputs_root: crate::tick::payload_root(payload),
        }
    }

    pub fn new(world: String, tick: u64, records: Vec<InputRecord>) -> Self {
        let inputs_root = inputs_root(&records);
        Self {
            world,
            tick,
            records,
            inputs_root,
        }
    }

    /// `u8 len ‖ world utf8 ‖ u64be tick ‖ inputs_root ‖ records`.
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.push(self.world.len() as u8);
        out.extend_from_slice(self.world.as_bytes());
        out.extend_from_slice(&self.tick.to_be_bytes());
        out.extend_from_slice(&self.inputs_root);
        out.extend_from_slice(&encode_records(&self.records));
        out
    }

    /// Rejects an entry whose stored root does not hash its records.
    pub fn decode(mut bytes: &[u8]) -> Result<Self, JournalError> {
        let [len] = take::<1>(&mut bytes)?;
        let (name, rest) = bytes
            .split_at_checked(len as usize)
            .ok_or(JournalError::Truncated)?;
        let world = String::from_utf8(name.to_vec()).map_err(|_| JournalError::Truncated)?;
        bytes = rest;
        let tick = u64::from_be_bytes(take(&mut bytes)?);
        let root = take::<32>(&mut bytes)?;
        let entry = Self::new(world, tick, decode_records(bytes)?);
        if entry.inputs_root != root {
            return Err(JournalError::RootMismatch);
        }
        Ok(entry)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tick::payload_root;

    fn records() -> Vec<InputRecord> {
        let r = |kind, player_id, bytes: &[u8]| InputRecord {
            kind,
            player_id,
            bytes: bytes.to_vec(),
        };
        alloc::vec![
            r(InputKind::WorldEntry, 0, b"alice"),
            r(InputKind::ClientPacket, 3, b"say: my secret"),
            r(InputKind::Disconnect, 4, b""),
        ]
    }

    const KEY: [u8; 32] = [7; 32];

    fn seal(rs: &[InputRecord]) -> Vec<u8> {
        seal_records(rs, "vanilla", 9, |_, r| {
            (r.kind != InputKind::Disconnect).then_some((5, KEY))
        })
    }

    #[test]
    fn sealed_records_open_and_seal_deterministically() {
        let rs = records();
        let payload = seal(&rs);
        assert_eq!(payload, seal(&rs), "replays seal byte for byte");
        assert!(!payload.windows(6).any(|w| w == b"secret"));
        let opened = open_records(&payload, "vanilla", 9, |id| {
            assert_eq!(id, 5);
            Ok(KEY)
        });
        assert_eq!(opened, Ok(rs.clone()));
        // Unsealed payloads (every journal before sealing) decode as before.
        assert_eq!(decode_records(&encode_records(&rs)), Ok(rs));
    }

    #[test]
    fn tampered_or_misplaced_ciphertext_fails_to_open() {
        let payload = seal(&records());
        let mut tampered = payload.clone();
        let last = tampered.len() - 10;
        tampered[last] ^= 1;
        let open = |p: &[u8], tick| open_records(p, "vanilla", tick, |_| Ok(KEY));
        assert!(matches!(open(&tampered, 9), Err(JournalError::Forged(_))));
        // The tag binds the tick, so a record moved to another tick does not open.
        assert_eq!(open(&payload, 10), Err(JournalError::Forged(0)));
    }

    #[test]
    fn erasure_keeps_the_root_and_reports_the_erased_key() {
        let payload = seal(&records());
        let root = payload_root(&payload);
        let erased = open_records(&payload, "vanilla", 9, |id| Err(JournalError::Erased(id)));
        assert_eq!(erased, Err(JournalError::Erased(5)));
        // The stored bytes are untouched, so the root still verifies.
        assert_eq!(payload_root(&payload), root);
    }
}
