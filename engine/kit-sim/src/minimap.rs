//! Session-owned minimap presentation. Content supplies opaque byte states;
//! priorities and receipts compose independent area/cutscene lifetimes.
use crate::World;
use kit_protocol::wire::ServerMessage;
use std::collections::BTreeMap;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct Claim {
    state: i64,
    priority: i32,
    serial: u64,
    token: String,
}
#[derive(Debug, Default, serde::Serialize, serde::Deserialize)]
pub(crate) struct Minimap {
    legacy: Option<i64>,
    claims: BTreeMap<String, Claim>,
    serial: u64,
    presented: i64,
    #[serde(skip)]
    deferred: bool,
}
impl Minimap {
    pub(crate) fn current(&self) -> i64 {
        self.legacy.unwrap_or_else(|| {
            self.claims
                .values()
                .max_by_key(|c| (c.priority, c.serial))
                .map_or(0, |c| c.state)
        })
    }
    pub(crate) fn legacy(&mut self, state: i64) {
        self.legacy = (state != 0).then_some(state);
    }
    pub(crate) fn claim(
        &mut self,
        key: &str,
        state: i64,
        priority: i32,
        session: &str,
    ) -> Result<String, String> {
        if !kit_core::bounded_key(key) || !(0..=255).contains(&state) {
            return Err("Invalid minimap claim".into());
        }
        let serial = self
            .serial
            .checked_add(1)
            .ok_or("Minimap claim identity exhausted")?;
        let token = format!("{session}/{serial}");
        self.claims.insert(
            key.to_owned(),
            Claim {
                state,
                priority,
                serial,
                token: token.clone(),
            },
        );
        self.serial = serial;
        Ok(token)
    }
    pub(crate) fn release(&mut self, key: &str, token: &str) -> bool {
        if self.claims.get(key).is_none_or(|c| c.token != token) {
            return false;
        }
        self.claims.remove(key);
        true
    }
    fn update(&mut self, force: bool) -> Option<i64> {
        let state = self.current();
        if self.deferred || (!force && state == self.presented) {
            return None;
        }
        self.presented = state;
        Some(state)
    }
    fn begin_sync(&mut self, clear: bool) {
        self.deferred = true;
        if clear {
            self.legacy = None;
            self.claims.clear();
        }
        // Keep the serial across content epochs: an old receipt must not alias
        // a reattached declaration, even in the same player session.
    }
}
pub(crate) fn publish(world: &mut World, player: u32, force: bool) {
    if let Some(state) = world.content.player(player).minimap.update(force) {
        world
            .content
            .out(player)
            .misc
            .push(("minimap_state", ServerMessage::MinimapState { state }));
    }
}
pub(crate) fn begin_sync(world: &mut World, player: u32, clear: bool) {
    world.content.player(player).minimap.begin_sync(clear);
}
pub(crate) fn finish_sync(world: &mut World, player: u32) {
    world.content.player(player).minimap.deferred = false;
    publish(world, player, true);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn priorities_receipts_and_legacy_reset_compose_without_clobbering() {
        let mut m = Minimap::default();
        let area = m.claim("area", 2, 0, "1:0").unwrap();
        assert_eq!(m.update(false), Some(2));
        let scene = m.claim("scene", 5, 10, "1:0").unwrap();
        assert_eq!(m.update(false), Some(5));
        assert!(m.release("area", &area));
        assert_eq!(m.update(false), None);
        let area = m.claim("area", 2, 0, "1:0").unwrap();
        assert_eq!(m.update(false), None);
        m.legacy(3);
        assert_eq!(m.update(false), Some(3));
        m.legacy(0);
        assert_eq!(m.update(false), Some(5));
        assert!(m.release("scene", &scene));
        assert_eq!(m.update(false), Some(2));
        assert!(m.release("area", &area));
        assert_eq!(m.update(false), Some(0));
    }
    #[test]
    fn newest_equal_priority_wins_and_stale_same_key_cleanup_is_harmless() {
        let mut m = Minimap::default();
        let old = m.claim("one", 2, 0, "1:0").unwrap();
        let two = m.claim("two", 5, 0, "1:0").unwrap();
        assert_eq!(m.current(), 5);
        let new = m.claim("one", 2, 0, "1:0").unwrap();
        assert_eq!(m.current(), 2);
        assert!(!m.release("one", &old));
        assert!(m.release("one", &new));
        assert_eq!(m.current(), 5);
        assert!(m.release("two", &two));
        assert_eq!(m.current(), 0);
    }
    #[test]
    fn explicit_normal_claim_can_override_an_area_and_release_to_it() {
        let mut m = Minimap::default();
        m.claim("area", 2, -10, "1:0").unwrap();
        let normal = m.claim("normal", 0, 10, "1:0").unwrap();
        assert_eq!(m.current(), 0);
        m.release("normal", &normal);
        assert_eq!(m.current(), 2);
    }
    #[test]
    fn reattachment_batches_one_authoritative_value_and_never_reuses_receipts() {
        let mut m = Minimap::default();
        let old = m.claim("area", 2, 0, "1:0").unwrap();
        m.update(false);
        m.begin_sync(true);
        assert_eq!(m.update(false), None);
        let new = m.claim("area", 2, 0, "1:0").unwrap();
        assert_ne!(old, new);
        assert!(!m.release("area", &old));
        assert_eq!(m.update(false), None);
        m.deferred = false;
        assert_eq!(m.update(true), Some(2));
        m.begin_sync(true);
        m.deferred = false;
        assert_eq!(m.update(true), Some(0));
    }
    #[test]
    fn transport_reconnect_preserves_layers_and_checkpoint_restores_order() {
        let mut m = Minimap::default();
        m.claim("area", 2, 0, "1:0").unwrap();
        m.legacy(5);
        m.update(false);
        let mut copy: Minimap = serde_json::from_value(serde_json::to_value(&m).unwrap()).unwrap();
        copy.begin_sync(false);
        copy.legacy(0);
        assert_eq!(copy.update(false), None);
        copy.deferred = false;
        assert_eq!(copy.update(true), Some(2));
        assert_eq!(copy.update(false), None);
    }
    #[test]
    fn invalid_claims_and_exhaustion_leave_existing_values_untouched() {
        let mut m = Minimap::default();
        let token = m.claim("area", 2, 0, "1:0").unwrap();
        for (key, state) in [("", 2), ("bad\0key", 2), ("a", -1), ("a", 256)] {
            assert!(m.claim(key, state, 0, "1:0").is_err());
        }
        assert!(m.claim(&"é".repeat(257), 2, 0, "1:0").is_err());
        assert_eq!(m.current(), 2);
        m.serial = u64::MAX;
        assert!(m.claim("area", 5, 0, "1:0").is_err());
        assert!(m.release("area", &token));
    }
}
