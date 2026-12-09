//! Reads of a saved player's JSON for code outside the simulation (the server's accounts and
//! character metadata), so the save's layout has one owner.

use serde_json::Value;

/// The display name the save carries.
pub fn name(save: &Value) -> Option<&str> {
    save["name"].as_str()
}

/// The tick a ban ends (`u64::MAX`: for good), if the save carries one.
pub fn banned_until(save: &Value) -> Option<u64> {
    save["content"]["props"][crate::BANNED_UNTIL].as_u64()
}

/// The item worn in equipment slot `slot`.
pub fn equipped(save: &Value, slot: i64) -> Option<u64> {
    save["equipment"]
        .as_array()?
        .iter()
        .find(|s| s["slot"] == slot)?["itemId"]
        .as_u64()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_save_reads_its_name_ban_and_worn_items() {
        let save = json!({
            "name": "Pip",
            "content": { "props": { crate::BANNED_UNTIL: 40 } },
            "equipment": [{ "slot": 1, "itemId": 7 }, { "slot": 0, "itemId": 1015 }],
        });
        assert_eq!(name(&save), Some("Pip"));
        assert_eq!(banned_until(&save), Some(40));
        assert_eq!(equipped(&save, 0), Some(1015));
        assert_eq!(equipped(&save, 2), None);
        assert_eq!(equipped(&json!({}), 0), None);
    }
}
