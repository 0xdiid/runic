//! The Store port: player saves, the world row and the journal. [`MemStore`] keeps them in
//! memory; kit-server's `SqliteStore` keeps them in the world's database.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use kit_core::JournalEntry;
use kit_core::journal::JournalError;
use serde_json::Value;

/// The `world_state` row.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorldState {
    pub world: String,
    /// The last journaled tick.
    pub tick: u64,
    pub genesis_ms: u64,
    /// Milliseconds per tick: `T(t) = genesis_ms + tick_ms * t`. Fixed at genesis.
    pub tick_ms: u64,
    pub secret: [u8; 32],
}

#[derive(Debug)]
pub enum StoreError {
    /// The storage behind the port failed (kit-server's SQLite).
    Backend(Box<dyn std::error::Error + Send + Sync>),
    Journal {
        tick: u64,
        error: JournalError,
    },
    Json(serde_json::Error),
    BadSecret,
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Backend(e) => write!(f, "store: {e}"),
            Self::Journal { tick, error } => write!(f, "store: journal tick {tick}: {error}"),
            Self::Json(e) => write!(f, "store: save json: {e}"),
            Self::BadSecret => f.write_str("store: world secret is not 32 bytes"),
        }
    }
}

impl std::error::Error for StoreError {}

pub trait Store {
    fn world_state(&mut self, world: &str) -> Result<Option<WorldState>, StoreError>;
    fn put_world_state(&mut self, state: &WorldState) -> Result<(), StoreError>;
    /// A player's save JSON (the `player_states.state_json` format), by account name.
    fn load_player(&mut self, account: &str) -> Result<Option<Value>, StoreError>;
    fn save_player(&mut self, account: &str, save: &Value) -> Result<(), StoreError>;
    /// Journal tick `entry.tick` and make it the world's last tick, atomically.
    fn append_journal(&mut self, entry: &JournalEntry) -> Result<(), StoreError>;
    fn read_journal(
        &mut self,
        world: &str,
        from_tick: u64,
    ) -> Result<Vec<JournalEntry>, StoreError>;
    /// The save key of the account currently named `name` (any case), if the store knows it.
    fn account_by_name(&mut self, _name: &str) -> Result<Option<String>, StoreError> {
        Ok(None)
    }
    /// Account `key` is now named `name`.
    fn rename_account(&mut self, _key: &str, _name: &str) -> Result<(), StoreError> {
        Ok(())
    }
}

#[derive(Default)]
pub struct MemStore {
    pub worlds: BTreeMap<String, WorldState>,
    pub players: BTreeMap<String, Value>,
    pub journal: BTreeMap<(String, u64), JournalEntry>,
    /// Accounts saved since the owner last took this set.
    pub written: BTreeSet<String>,
    /// Account directory: lowercased display name -> save key.
    pub names: BTreeMap<String, String>,
}

impl Store for MemStore {
    fn world_state(&mut self, world: &str) -> Result<Option<WorldState>, StoreError> {
        Ok(self.worlds.get(world).cloned())
    }

    fn put_world_state(&mut self, state: &WorldState) -> Result<(), StoreError> {
        self.worlds.insert(state.world.clone(), state.clone());
        Ok(())
    }

    fn load_player(&mut self, account: &str) -> Result<Option<Value>, StoreError> {
        Ok(self.players.get(account).cloned())
    }

    fn save_player(&mut self, account: &str, save: &Value) -> Result<(), StoreError> {
        self.players.insert(account.into(), save.clone());
        self.written.insert(account.into());
        Ok(())
    }

    fn append_journal(&mut self, entry: &JournalEntry) -> Result<(), StoreError> {
        self.journal
            .insert((entry.world.clone(), entry.tick), entry.clone());
        if let Some(w) = self.worlds.get_mut(&entry.world) {
            w.tick = entry.tick;
        }
        Ok(())
    }

    fn read_journal(
        &mut self,
        world: &str,
        from_tick: u64,
    ) -> Result<Vec<JournalEntry>, StoreError> {
        Ok(self
            .journal
            .range((world.to_string(), from_tick)..=(world.to_string(), u64::MAX))
            .map(|(_, e)| e.clone())
            .collect())
    }

    /// The directory, else a save with that name: the directory is from boot, and an account
    /// made since is known by its save, which every runner of this tick holds the same.
    /// ponytail: a scan of every save on a miss; misses are rare, operator and friend lookups.
    fn account_by_name(&mut self, name: &str) -> Result<Option<String>, StoreError> {
        let wanted = crate::world::account_key(name);
        if let Some(key) = self.names.get(&wanted) {
            return Ok(Some(key.clone()));
        }
        let saved = |save: &Value| {
            (save["name"].as_str()).is_some_and(|n| crate::world::account_key(n) == wanted)
        };
        Ok((self.players.iter())
            .find(|(_, save)| saved(save))
            .map(|(key, _)| key.clone()))
    }

    fn rename_account(&mut self, key: &str, name: &str) -> Result<(), StoreError> {
        self.names.retain(|_, k| k != key);
        self.names
            .insert(crate::world::account_key(name), key.to_string());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_account_made_since_boot_is_found_by_its_save() {
        let mut s = MemStore::default();
        s.names.insert("old".into(), "#1".into());
        s.players
            .insert("#1".into(), serde_json::json!({"name": "Old"}));
        s.players
            .insert("#2".into(), serde_json::json!({"name": "Newbie"}));
        s.players.insert("#3".into(), serde_json::json!({}));
        let find = |s: &mut MemStore, n: &str| s.account_by_name(n).unwrap();
        assert_eq!(find(&mut s, "old").as_deref(), Some("#1"));
        assert_eq!(
            find(&mut s, "NEWBIE").as_deref(),
            Some("#2"),
            "any letter case"
        );
        assert_eq!(find(&mut s, "nobody"), None);
    }
}
