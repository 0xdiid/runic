//! Obj decoding of hand-built records.

use kit_cache::ObjType;

#[test]
fn current_item_markers_and_submenus_preserve_following_fields() {
    let raw = [
        11, 65, 15, 160, 43, 3, 1, b'A', 0, 2, b'B', 0, 0, 2, b'T', 0, 249, 1, 1, 0, 0, 99, b'C',
        0, 0,
    ];
    let obj = ObjType::decode(Some(&raw));
    assert!(!obj.stackable);
    assert!(!obj.tradable);
    assert_eq!(obj.name, "T");
    assert_eq!(obj.subops[3][0].as_deref(), Some("A"));
    assert_eq!(obj.subops[3][1].as_deref(), Some("B"));
    assert_eq!(
        obj.params.get(&99),
        Some(&kit_cache::Param::Str("C".into()))
    );
    let raw = [43, 9, 1, b'X', 0, 0, 43, 0, 21, b'Y', 0, 0, 2, b'Z', 0, 0];
    let obj = ObjType::decode(Some(&raw));
    assert_eq!(obj.name, "Z");
    assert!(obj.subops.iter().all(|v| v.is_empty()));
}
