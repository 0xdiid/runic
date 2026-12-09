//! Differential tests against fixtures dumped from the TypeScript runtime and Node crypto.

use kit_core::{
    InputKind, InputRecord, JournalEntry, Mulberry32, TickContext, inputs_root, journal, seed,
};
use serde_json::Value;

fn fixture(name: &str) -> Value {
    let path = format!("{}/../fixtures/{name}", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn u32_of(v: &Value) -> u32 {
    v.as_u64().unwrap().try_into().unwrap()
}

#[test]
fn mulberry32_matches_typescript() {
    for case in fixture("mulberry32.json").as_array().unwrap() {
        let seed = u32_of(&case["seed"]);

        let mut rng = Mulberry32::new(seed);
        for expected in case["random"].as_array().unwrap() {
            assert_eq!(
                rng.random().to_bits(),
                expected.as_f64().unwrap().to_bits(),
                "seed {seed}"
            );
        }
        assert_eq!(rng.state(), u32_of(&case["randomEndState"]));

        let mut rng = Mulberry32::new(seed);
        for draw in case["ints"].as_array().unwrap() {
            assert_eq!(
                rng.int(draw["limit"].as_u64().unwrap()),
                u32_of(&draw["value"]),
                "seed {seed}"
            );
        }
        assert_eq!(rng.state(), u32_of(&case["intEndState"]));
    }
}

#[test]
fn seeds_and_inputs_roots_match_node_crypto() {
    let fixture = fixture("seeds.json");
    let secret: [u8; 32] = unhex(fixture["secret"].as_str().unwrap())
        .try_into()
        .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let tick: u64 = case["tick"].as_str().unwrap().parse().unwrap();
        let records: Vec<InputRecord> = case["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| InputRecord {
                kind: InputKind::try_from(r["kind"].as_u64().unwrap() as u8).unwrap(),
                player_id: u32_of(&r["playerId"]),
                bytes: unhex(r["bytes"].as_str().unwrap()),
            })
            .collect();
        let encoded = unhex(case["encoded"].as_str().unwrap());
        assert_eq!(journal::encode_records(&records), encoded);
        assert_eq!(journal::decode_records(&encoded).unwrap(), records);

        let root = inputs_root(&records);
        assert_eq!(root.to_vec(), unhex(case["inputsRoot"].as_str().unwrap()));
        assert_eq!(
            seed(&secret, tick, &root),
            u32_of(&case["seed"]),
            "tick {tick}"
        );

        let ctx = TickContext::new(1_000, tick % 1_000_000, &secret, &root);
        assert_eq!(ctx.time, 1_000 + (tick % 1_000_000) * 600);
        assert_eq!(
            JournalEntry::new("vanilla".into(), tick, records).inputs_root,
            root
        );
    }
}
