use kit_core::journal::decode_records;
use kit_core::{InputKind, InputRecord, JournalEntry, JournalError};

fn sample(tick: u64) -> JournalEntry {
    JournalEntry::new(
        "vanilla".into(),
        tick,
        vec![
            InputRecord {
                kind: InputKind::WorldEntry,
                player_id: 4,
                bytes: vec![],
            },
            InputRecord {
                kind: InputKind::ClientPacket,
                player_id: 4,
                bytes: vec![1, 2, 3],
            },
            InputRecord {
                kind: InputKind::Disconnect,
                player_id: u32::MAX,
                bytes: vec![],
            },
        ],
    )
}

#[test]
fn entry_round_trips() {
    for entry in [
        sample(0),
        sample(u64::MAX),
        JournalEntry::new(String::new(), 5, vec![]),
    ] {
        assert_eq!(JournalEntry::decode(&entry.encode()).unwrap(), entry);
    }
}

#[test]
fn decode_rejects_bad_bytes() {
    let bytes = sample(1).encode();
    assert_eq!(
        JournalEntry::decode(&bytes[..bytes.len() - 1]),
        Err(JournalError::Truncated)
    );
    assert_eq!(
        JournalEntry::decode(&bytes[..10]),
        Err(JournalError::Truncated)
    );

    let mut tampered = bytes.clone();
    tampered[1 + 7 + 8 + 32 + 9 + 9 + 2] ^= 1; // a client packet body byte, after the "vanilla" header
    assert_eq!(
        JournalEntry::decode(&tampered),
        Err(JournalError::RootMismatch)
    );

    assert_eq!(
        decode_records(&[4, 0, 0, 0, 0, 0, 0, 0, 0]),
        Err(JournalError::UnknownKind(4))
    );
}
