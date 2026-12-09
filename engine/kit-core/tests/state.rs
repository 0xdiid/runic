use std::collections::BTreeMap;

use kit_core::{CanonicalEncode, state_root};

#[test]
fn encoding_is_canonical() {
    let a: BTreeMap<u32, String> = [(2, "b".into()), (1, "a".into())].into();
    let b: BTreeMap<u32, String> = [(1, "a".into()), (2, "b".into())].into();
    assert_eq!(state_root(&a), state_root(&b));

    let mut out = Vec::new();
    a.encode(&mut out);
    assert_eq!(
        out,
        [
            0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 1, b'a', 0, 0, 0, 2, 0, 0, 0, 1, b'b'
        ]
    );

    // Length prefixes keep adjacent fields from aliasing.
    assert_ne!(
        state_root(&("ab".to_string(), "c".to_string())),
        state_root(&("a".to_string(), "bc".to_string()))
    );
    assert_ne!(state_root(&Some(0u8)), state_root(&None::<u8>));
}
