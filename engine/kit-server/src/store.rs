//! The world's database behind kit-sim's Store port: saves, the world row, the journal and its
//! keys, checkpoints, epochs and stored packs, whose tables this module owns
//! (docs/DETERMINISM.md section 6 for the journal).

use std::collections::BTreeMap;
use std::path::Path;

use kit_core::JournalEntry;
use kit_core::journal::{JournalError, encode_records, open_records};
use kit_sim::{Store, StoreError, WorldState};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde_json::Value;

/// A SQLite failure as the port reports it.
trait Db<T> {
    fn db(self) -> Result<T, StoreError>;
}

impl<T> Db<T> for rusqlite::Result<T> {
    fn db(self) -> Result<T, StoreError> {
        self.map_err(|e| StoreError::Backend(Box::new(e)))
    }
}

/// A content epoch (docs/DETERMINISM.md section 9): after tick `start` the world is
/// `snapshot` with a fresh sandbox of pack `pack`, until the next epoch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Epoch {
    pub start: u64,
    /// The pack id, `<contentHash>:<dataHash>` (`none` without a pack).
    pub pack: String,
    /// `boot` or `rebuild`.
    pub reason: String,
    pub snapshot: Vec<u8>,
}

/// A pack as journaled: the bundle, its manifest and its content data (zlib JSON).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoredPack {
    pub id: String,
    pub bundle: String,
    pub manifest: String,
    pub data: Vec<u8>,
}

/// A checkpoint row: tick, state root and the world snapshot, if it carries one.
pub type Checkpoint<'a> = (u64, &'a [u8; 32], Option<&'a [u8]>);

/// Checkpoint snapshots kept (newest first); older checkpoints keep only their root. Each one
/// carries every save, so this bounds the database, and rollback points finer than the
/// checkpoint cadence come from the save history.
pub const SNAPSHOTS_KEPT: u32 = 4;
/// Validated saves kept per account in `save_history`, the rollback points of one account.
pub const SAVES_KEPT: u32 = 64;

/// A journal row's tick and state root (`None` until the tick has run).
pub type RootRow = (u64, Option<Vec<u8>>);

pub struct SqliteStore {
    conn: Connection,
}

/// How long a write waits for another connection's lock before the store gives up.
const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(60);

impl SqliteStore {
    /// Opens (or creates) the database with the tables this port uses.
    pub fn open(path: &Path) -> Result<Self, StoreError> {
        let conn = Connection::open(path).db()?;
        // The server binary shares the file with its account connection. Transactions here
        // begin IMMEDIATE: a deferred one that reads before it writes can't wait out the other
        // connection's lock (SQLite returns BUSY at once rather than deadlock), killing the tick.
        // The wait is long because a commit's fsync can stall for seconds while the disk is busy
        // (a build on the same machine): a late tick is better than a server that exits.
        conn.busy_timeout(LOCK_WAIT).db()?;
        // WAL lets the validator thread and console read while the tick writes.
        conn.execute_batch("PRAGMA journal_mode = WAL").db()?;
        Self::create_tables(&conn).db()?;
        Ok(Self { conn })
    }

    /// Creates the tables this port owns on any connection to a world's database.
    pub fn create_tables(conn: &Connection) -> rusqlite::Result<()> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS player_states (
                account_name TEXT PRIMARY KEY, state_json TEXT NOT NULL, updated_at TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS world_state (
                world_id TEXT PRIMARY KEY, tick INTEGER NOT NULL, genesis_ms INTEGER NOT NULL,
                secret BLOB NOT NULL CHECK (length(secret) = 32),
                tick_ms INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS journal (
                world_id TEXT NOT NULL, tick INTEGER NOT NULL, inputs_root BLOB NOT NULL,
                payload BLOB NOT NULL, state_root BLOB, PRIMARY KEY (world_id, tick));
             CREATE TABLE IF NOT EXISTS checkpoints (
                world_id TEXT NOT NULL, tick INTEGER NOT NULL, state_root BLOB NOT NULL,
                snapshot BLOB, PRIMARY KEY (world_id, tick));
             CREATE TABLE IF NOT EXISTS epochs (
                id INTEGER PRIMARY KEY AUTOINCREMENT, world_id TEXT NOT NULL,
                start_tick INTEGER NOT NULL, pack TEXT NOT NULL, reason TEXT NOT NULL,
                snapshot BLOB NOT NULL);
             CREATE TABLE IF NOT EXISTS journal_keys (
                id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT NOT NULL UNIQUE,
                key BLOB NOT NULL CHECK (length(key) = 32), last_tick INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS packs (
                id TEXT PRIMARY KEY, bundle TEXT NOT NULL, manifest TEXT NOT NULL, data BLOB NOT NULL);
             CREATE TABLE IF NOT EXISTS save_history (
                world_id TEXT NOT NULL, account TEXT NOT NULL, tick INTEGER NOT NULL,
                state_json TEXT NOT NULL, PRIMARY KEY (world_id, account, tick));
             CREATE TABLE IF NOT EXISTS operator_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT, world_id TEXT NOT NULL,
                record BLOB NOT NULL, taken_tick INTEGER);
             CREATE TABLE IF NOT EXISTS pack_upgrades (
                id INTEGER PRIMARY KEY AUTOINCREMENT, world_id TEXT NOT NULL,
                pack TEXT NOT NULL, taken_tick INTEGER, operator TEXT);
             CREATE TABLE IF NOT EXISTS ledger (
                seq INTEGER PRIMARY KEY AUTOINCREMENT, world_id TEXT NOT NULL,
                tick INTEGER NOT NULL, entry TEXT NOT NULL);",
        )?;
        let has_operator = conn
            .prepare("SELECT 1 FROM pragma_table_info('pack_upgrades') WHERE name = 'operator'")?
            .exists([])?;
        if !has_operator {
            conn.execute_batch("ALTER TABLE pack_upgrades ADD COLUMN operator TEXT")?;
        }
        Ok(())
    }

    /// The save under `account`'s key, read on any connection to a world's database.
    pub fn read_save(conn: &Connection, account: &str) -> Result<Option<Value>, StoreError> {
        let json: Option<String> = conn
            .query_row(
                "SELECT state_json FROM player_states WHERE account_name = ?1",
                [account],
                |r| r.get(0),
            )
            .optional()
            .db()?;
        json.map(|j| serde_json::from_str(&j).map_err(StoreError::Json))
            .transpose()
    }

    /// Appends one of a pack's ledger entries (ledger.rs), as it was logged in tick `tick`. The
    /// table is only ever appended to, in the order written, so it reads exactly as the ledger's
    /// files do; being in the database, it is in the database's backup.
    pub fn put_ledger(&mut self, world: &str, tick: u64, entry: &str) -> Result<(), StoreError> {
        self.conn
            .execute(
                "INSERT INTO ledger (world_id, tick, entry) VALUES (?1, ?2, ?3)",
                (world, tick, entry),
            )
            .db()?;
        Ok(())
    }

    /// Every ledger entry of `world`, in the order written.
    pub fn ledger(&mut self, world: &str) -> Result<Vec<(u64, String)>, StoreError> {
        let mut q = self
            .conn
            .prepare("SELECT tick, entry FROM ledger WHERE world_id = ?1 ORDER BY seq")
            .db()?;
        let rows = q.query_map([world], |r| Ok((r.get(0)?, r.get(1)?))).db()?;
        rows.collect::<Result<_, _>>().db()
    }

    /// Records the state root tick `tick` ended with.
    pub fn put_state_root(
        &mut self,
        world: &str,
        tick: u64,
        root: &[u8; 32],
    ) -> Result<(), StoreError> {
        self.conn
            .execute(
                "UPDATE journal SET state_root = ?1 WHERE world_id = ?2 AND tick = ?3",
                (&root[..], world, tick),
            )
            .db()?;
        Ok(())
    }

    /// The journaled state roots from `from_tick` on, in tick order.
    pub fn state_roots(&mut self, world: &str, from_tick: u64) -> Result<Vec<RootRow>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT tick, state_root FROM journal WHERE world_id = ?1 AND tick >= ?2 ORDER BY tick",
        ).db()?;
        let rows = stmt
            .query_map((world, from_tick), |r| Ok((r.get(0)?, r.get(1)?)))
            .db()?;
        rows.collect::<Result<_, _>>().db()
    }

    /// Validated state as of `tick`, in one transaction: saves (also appended to the bounded
    /// save history), and a checkpoint row (tick, root, snapshot) if given. The newest
    /// [`SNAPSHOTS_KEPT`] checkpoints keep their snapshots (epochs keep their own).
    pub fn put_validated(
        &mut self,
        world: &str,
        tick: u64,
        saves: &[(&str, &Value)],
        checkpoint: Option<Checkpoint<'_>>,
    ) -> Result<(), StoreError> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .db()?;
        for (account, save) in saves {
            let json = save.to_string();
            tx.execute(
                "INSERT OR REPLACE INTO player_states (account_name, state_json, updated_at) VALUES (?1, ?2, '')",
                (account, &json),
            ).db()?;
            tx.execute(
                "INSERT OR REPLACE INTO save_history (world_id, account, tick, state_json) VALUES (?1, ?2, ?3, ?4)",
                (world, account, tick, &json),
            ).db()?;
            tx.execute(
                "DELETE FROM save_history WHERE world_id = ?1 AND account = ?2 AND tick NOT IN \
                 (SELECT tick FROM save_history WHERE world_id = ?1 AND account = ?2 ORDER BY tick DESC LIMIT ?3)",
                (world, account, SAVES_KEPT),
            ).db()?;
        }
        if let Some((tick, root, snapshot)) = checkpoint {
            if snapshot.is_some() {
                tx.execute(
                    "UPDATE checkpoints SET snapshot = NULL WHERE world_id = ?1 AND snapshot IS NOT NULL \
                     AND tick NOT IN (SELECT tick FROM checkpoints WHERE world_id = ?1 AND snapshot IS NOT NULL \
                     AND tick < ?2 ORDER BY tick DESC LIMIT ?3)",
                    (world, tick, SNAPSHOTS_KEPT - 1),
                ).db()?;
            }
            tx.execute(
                "INSERT OR REPLACE INTO checkpoints (world_id, tick, state_root, snapshot) VALUES (?1, ?2, ?3, ?4)",
                (world, tick, &root[..], snapshot),
            ).db()?;
        }
        tx.commit().db()?;
        Ok(())
    }

    /// The validated checkpoints: (tick, root), in tick order.
    pub fn checkpoints(&mut self, world: &str) -> Result<Vec<(u64, Vec<u8>)>, StoreError> {
        let mut stmt = self
            .conn
            .prepare("SELECT tick, state_root FROM checkpoints WHERE world_id = ?1 ORDER BY tick")
            .db()?;
        let rows = stmt
            .query_map([world], |r| Ok((r.get(0)?, r.get(1)?)))
            .db()?;
        rows.collect::<Result<_, _>>().db()
    }

    /// The first validated checkpoint after `tick` (the first of all with `None`): (tick, root).
    pub fn next_checkpoint(
        &mut self,
        world: &str,
        tick: Option<u64>,
    ) -> Result<Option<(u64, Vec<u8>)>, StoreError> {
        self.conn
            .query_row(
                "SELECT tick, state_root FROM checkpoints WHERE world_id = ?1 AND tick > ?2 \
                 ORDER BY tick LIMIT 1",
                (world, tick.map_or(-1, |t| t as i64)),
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .db()
    }

    /// The journal's stored inputs roots for ticks `from..=to`: (tick, root), in tick order.
    /// They hash the sealed payloads, so erasing an account's key does not change them.
    pub fn inputs_roots(
        &mut self,
        world: &str,
        from: u64,
        to: u64,
    ) -> Result<Vec<(u64, Vec<u8>)>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT tick, inputs_root FROM journal WHERE world_id = ?1 AND tick >= ?2 AND tick <= ?3 \
             ORDER BY tick",
        ).db()?;
        let rows = stmt
            .query_map((world, from, to), |r| Ok((r.get(0)?, r.get(1)?)))
            .db()?;
        rows.collect::<Result<_, _>>().db()
    }

    /// A checkpoint's root, if `tick` has a row.
    pub fn checkpoint_root(
        &mut self,
        world: &str,
        tick: u64,
    ) -> Result<Option<Vec<u8>>, StoreError> {
        self.conn
            .query_row(
                "SELECT state_root FROM checkpoints WHERE world_id = ?1 AND tick = ?2",
                (world, tick),
                |r| r.get(0),
            )
            .optional()
            .db()
    }

    /// The content epochs whose first tick falls in `from..=to`, in the order they began:
    /// (start tick, pack id, snapshot).
    pub fn epochs_beginning_in(
        &mut self,
        world: &str,
        from: u64,
        to: u64,
    ) -> Result<Vec<(u64, String, Vec<u8>)>, StoreError> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT start_tick, pack, snapshot FROM epochs WHERE world_id = ?1 \
             AND start_tick + 1 >= ?2 AND start_tick + 1 <= ?3 ORDER BY id",
            )
            .db()?;
        let rows = stmt
            .query_map((world, from, to), |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .db()?;
        rows.collect::<Result<_, _>>().db()
    }

    /// The pack that ran tick `tick`: the latest content epoch starting before it.
    pub fn pack_at(&mut self, world: &str, tick: u64) -> Result<Option<String>, StoreError> {
        self.conn
            .query_row(
                "SELECT pack FROM epochs WHERE world_id = ?1 AND start_tick < ?2 \
                 ORDER BY id DESC LIMIT 1",
                (world, tick),
                |r| r.get(0),
            )
            .optional()
            .db()
    }

    /// The latest checkpoint at or before `tick` that has a snapshot: (tick, snapshot).
    pub fn snapshot_at(
        &mut self,
        world: &str,
        tick: u64,
    ) -> Result<Option<(u64, Vec<u8>)>, StoreError> {
        self.conn
            .query_row(
                "SELECT tick, snapshot FROM checkpoints WHERE world_id = ?1 AND tick <= ?2 \
                 AND snapshot IS NOT NULL ORDER BY tick DESC LIMIT 1",
                (world, tick),
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .db()
    }

    /// `account`'s latest validated save at or before `tick` in the save history: (tick, save).
    pub fn save_at(
        &mut self,
        world: &str,
        account: &str,
        tick: u64,
    ) -> Result<Option<(u64, Value)>, StoreError> {
        let row: Option<(u64, String)> = self
            .conn
            .query_row(
                "SELECT tick, state_json FROM save_history WHERE world_id = ?1 AND account = ?2 \
                 AND tick <= ?3 ORDER BY tick DESC LIMIT 1",
                (world, account, tick),
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .db()?;
        row.map(|(t, s)| Ok((t, serde_json::from_str(&s).map_err(StoreError::Json)?)))
            .transpose()
    }

    /// Every snapshot kept (epoch starts and the kept checkpoints) as (tick, snapshot), the
    /// latest at or before `tick` last.
    pub fn snapshots_until(
        &mut self,
        world: &str,
        tick: u64,
    ) -> Result<Vec<(u64, Vec<u8>)>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT tick, snapshot FROM checkpoints WHERE world_id = ?1 AND tick <= ?2 AND snapshot IS NOT NULL \
             UNION ALL SELECT start_tick, snapshot FROM epochs WHERE world_id = ?1 AND start_tick <= ?2 \
             ORDER BY 1",
        ).db()?;
        let rows = stmt
            .query_map((world, tick), |r| Ok((r.get(0)?, r.get(1)?)))
            .db()?;
        rows.collect::<Result<_, _>>().db()
    }

    /// Forgets checkpoints and save history after `tick` (a new epoch replaces what followed it).
    pub fn drop_checkpoints_after(&mut self, world: &str, tick: u64) -> Result<(), StoreError> {
        self.conn
            .execute(
                "DELETE FROM checkpoints WHERE world_id = ?1 AND tick > ?2",
                (world, tick),
            )
            .db()?;
        self.conn
            .execute(
                "DELETE FROM save_history WHERE world_id = ?1 AND tick > ?2",
                (world, tick),
            )
            .db()?;
        Ok(())
    }

    /// Records a content epoch: from after `start` the world runs pack `pack` from `snapshot`.
    pub fn put_epoch(&mut self, world: &str, epoch: &Epoch) -> Result<(), StoreError> {
        self.conn
            .execute(
                "INSERT INTO epochs (world_id, start_tick, pack, reason, snapshot) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
                (
                    world,
                    epoch.start,
                    &epoch.pack,
                    &epoch.reason,
                    &epoch.snapshot,
                ),
            )
            .db()?;
        Ok(())
    }

    /// The world's epochs in the order they began. A later epoch starting at or before an
    /// earlier one's ticks replaces it from its start on.
    pub fn epochs(&mut self, world: &str) -> Result<Vec<Epoch>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT start_tick, pack, reason, snapshot FROM epochs WHERE world_id = ?1 ORDER BY id",
        ).db()?;
        let rows = stmt
            .query_map([world], |r| {
                Ok(Epoch {
                    start: r.get(0)?,
                    pack: r.get(1)?,
                    reason: r.get(2)?,
                    snapshot: r.get(3)?,
                })
            })
            .db()?;
        rows.collect::<Result<_, _>>().db()
    }

    /// The account directory (login name -> `#<id>` save key), empty without an accounts
    /// table with ids.
    pub fn account_names(&mut self) -> Result<BTreeMap<String, String>, StoreError> {
        let has_ids: bool = self
            .conn
            .prepare("SELECT 1 FROM pragma_table_info('accounts') WHERE name = 'id'")
            .db()?
            .exists([])
            .db()?;
        if !has_ids {
            return Ok(BTreeMap::new());
        }
        let mut stmt = self
            .conn
            .prepare("SELECT username, id FROM accounts")
            .db()?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    kit_sim::account_store_key(r.get(1)?),
                ))
            })
            .db()?;
        rows.collect::<Result<_, _>>().db()
    }

    /// Keeps a pack by id (`<contentHash>:<dataHash>`), once.
    pub fn put_pack(&mut self, pack: &StoredPack) -> Result<(), StoreError> {
        self.conn
            .execute(
                "INSERT OR IGNORE INTO packs (id, bundle, manifest, data) VALUES (?1, ?2, ?3, ?4)",
                (&pack.id, &pack.bundle, &pack.manifest, &pack.data),
            )
            .db()?;
        Ok(())
    }

    pub fn pack(&mut self, id: &str) -> Result<Option<StoredPack>, StoreError> {
        self.conn
            .query_row(
                "SELECT id, bundle, manifest, data FROM packs WHERE id = ?1",
                [id],
                |r| {
                    Ok(StoredPack {
                        id: r.get(0)?,
                        bundle: r.get(1)?,
                        manifest: r.get(2)?,
                        data: r.get(3)?,
                    })
                },
            )
            .optional()
            .db()
    }

    /// Every save, for seeding an in-memory replay.
    pub fn all_players(&mut self) -> Result<BTreeMap<String, Value>, StoreError> {
        let mut stmt = self
            .conn
            .prepare("SELECT account_name, state_json FROM player_states ORDER BY account_name")
            .db()?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .db()?;
        let mut out = BTreeMap::new();
        for row in rows {
            let (name, json) = row.db()?;
            out.insert(name, serde_json::from_str(&json).map_err(StoreError::Json)?);
        }
        Ok(out)
    }
}

impl SqliteStore {
    /// The journal key of `account` (id, key), made with `fresh` the first time, marked used
    /// by `tick`.
    pub fn journal_key(
        &mut self,
        account: &str,
        tick: u64,
        fresh: impl FnOnce() -> [u8; 32],
    ) -> Result<(u32, [u8; 32]), StoreError> {
        let row = |c: &Connection| {
            c.query_row(
                "SELECT id, key FROM journal_keys WHERE account = ?1",
                [account],
                |r| Ok((r.get::<_, u32>(0)?, r.get::<_, Vec<u8>>(1)?)),
            )
            .optional()
        };
        let (id, key) =
            match row(&self.conn).db()? {
                Some(k) => k,
                None => {
                    self.conn.execute(
                    "INSERT INTO journal_keys (account, key, last_tick) VALUES (?1, ?2, ?3)",
                    (account, &fresh()[..], tick),
                ).db()?;
                    row(&self.conn).db()?.expect("just inserted")
                }
            };
        self.conn
            .execute(
                "UPDATE journal_keys SET last_tick = ?1 WHERE id = ?2",
                (tick, id),
            )
            .db()?;
        Ok((id, key.try_into().map_err(|_| StoreError::BadSecret)?))
    }

    /// Erasure: destroys `account`'s journal key, so its sealed records can never be read
    /// again. Refused while the key sealed a record after the latest snapshot, which every
    /// replay starts from: the validator still replays everything it may need.
    pub fn erase_account(&mut self, world: &str, account: &str) -> Result<bool, StoreError> {
        let last: Option<u64> = self
            .conn
            .query_row(
                "SELECT last_tick FROM journal_keys WHERE account = ?1",
                [account],
                |r| r.get(0),
            )
            .optional()
            .db()?;
        let Some(last) = last else {
            return Ok(true);
        };
        let snapshot = self.snapshot_at(world, i64::MAX as u64)?.map(|s| s.0);
        if snapshot.is_none_or(|s| s < last) {
            return Ok(false);
        }
        self.conn
            .execute("DELETE FROM journal_keys WHERE account = ?1", [account])
            .db()?;
        Ok(true)
    }

    /// Journals tick `entry.tick` as its stored (sealed) `payload` and makes it the world's
    /// last tick, atomically. `entry.inputs_root` must hash `payload`.
    pub fn append_sealed(&mut self, e: &JournalEntry, payload: &[u8]) -> Result<(), StoreError> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .db()?;
        tx.execute(
            "INSERT INTO journal (world_id, tick, inputs_root, payload) VALUES (?1, ?2, ?3, ?4)",
            (&e.world, e.tick, &e.inputs_root[..], payload),
        )
        .db()?;
        tx.execute(
            "UPDATE world_state SET tick = ?1 WHERE world_id = ?2",
            (e.tick, &e.world),
        )
        .db()?;
        tx.commit().db()?;
        Ok(())
    }

    /// Queues an off-world operator record (`console_record`) for the world's next tick.
    pub fn queue_operator(&mut self, world: &str, record: &[u8]) -> Result<(), StoreError> {
        self.conn
            .execute(
                "INSERT INTO operator_requests (world_id, record) VALUES (?1, ?2)",
                (world, record),
            )
            .db()?;
        Ok(())
    }

    /// Asks the running world to switch to pack `pack` (already in `packs`) at a tick boundary,
    /// on behalf of operator `operator`.
    pub fn queue_upgrade(
        &mut self,
        world: &str,
        pack: &str,
        operator: &str,
    ) -> Result<(), StoreError> {
        self.conn
            .execute(
                "INSERT INTO pack_upgrades (world_id, pack, operator) VALUES (?1, ?2, ?3)",
                (world, pack, operator),
            )
            .db()?;
        Ok(())
    }

    /// The newest queued pack upgrade and who queued it, if any; every queued one is marked
    /// taken by `tick`.
    pub fn take_upgrade(
        &mut self,
        world: &str,
        tick: u64,
    ) -> Result<Option<(String, Option<String>)>, StoreError> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .db()?;
        let pack = tx
            .query_row(
                "SELECT pack, operator FROM pack_upgrades WHERE world_id = ?1 \
                 AND taken_tick IS NULL ORDER BY id DESC LIMIT 1",
                [world],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .db()?;
        tx.execute(
            "UPDATE pack_upgrades SET taken_tick = ?1 WHERE world_id = ?2 AND taken_tick IS NULL",
            (tick, world),
        )
        .db()?;
        tx.commit().db()?;
        Ok(pack)
    }

    /// The queued operator records, oldest first, marked taken by `tick`.
    pub fn take_operator_requests(
        &mut self,
        world: &str,
        tick: u64,
    ) -> Result<Vec<Vec<u8>>, StoreError> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .db()?;
        let rows: Vec<(i64, Vec<u8>)> = {
            let mut q = tx
                .prepare(
                    "SELECT id, record FROM operator_requests \
                 WHERE world_id = ?1 AND taken_tick IS NULL ORDER BY id",
                )
                .db()?;
            q.query_map([world], |r| Ok((r.get(0)?, r.get(1)?)))
                .db()?
                .collect::<Result<_, _>>()
                .db()?
        };
        for (id, _) in &rows {
            tx.execute(
                "UPDATE operator_requests SET taken_tick = ?1 WHERE id = ?2",
                (tick, id),
            )
            .db()?;
        }
        tx.commit().db()?;
        Ok(rows.into_iter().map(|r| r.1).collect())
    }
}

impl Store for SqliteStore {
    fn world_state(&mut self, world: &str) -> Result<Option<WorldState>, StoreError> {
        let row = self
            .conn
            .query_row(
                "SELECT tick, genesis_ms, secret, tick_ms FROM world_state WHERE world_id = ?1",
                [world],
                |r| {
                    Ok((
                        r.get::<_, u64>(0)?,
                        r.get::<_, u64>(1)?,
                        r.get::<_, Vec<u8>>(2)?,
                        r.get::<_, u64>(3)?,
                    ))
                },
            )
            .optional()
            .db()?;
        row.map(|(tick, genesis_ms, secret, tick_ms)| {
            Ok(WorldState {
                world: world.into(),
                tick,
                genesis_ms,
                tick_ms,
                secret: secret.try_into().map_err(|_| StoreError::BadSecret)?,
            })
        })
        .transpose()
    }

    fn put_world_state(&mut self, s: &WorldState) -> Result<(), StoreError> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO world_state (world_id, tick, genesis_ms, secret, tick_ms) \
             VALUES (?1, ?2, ?3, ?4, ?5)",
                (&s.world, s.tick, s.genesis_ms, &s.secret[..], s.tick_ms),
            )
            .db()?;
        Ok(())
    }

    fn load_player(&mut self, account: &str) -> Result<Option<Value>, StoreError> {
        Self::read_save(&self.conn, account)
    }

    fn save_player(&mut self, account: &str, save: &Value) -> Result<(), StoreError> {
        // updated_at is operator metadata, never read by the simulation.
        self.conn.execute(
            "INSERT OR REPLACE INTO player_states (account_name, state_json, updated_at) VALUES (?1, ?2, '')",
            (account, save.to_string()),
        ).db()?;
        Ok(())
    }

    fn append_journal(&mut self, e: &JournalEntry) -> Result<(), StoreError> {
        self.append_sealed(e, &encode_records(&e.records))
    }

    fn read_journal(
        &mut self,
        world: &str,
        from_tick: u64,
    ) -> Result<Vec<JournalEntry>, StoreError> {
        read_journal(&self.conn, world, from_tick)
    }
}

/// The live journal keys by id; empty before any record was sealed.
fn keys(conn: &Connection) -> Result<BTreeMap<u32, [u8; 32]>, StoreError> {
    let exists = conn
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'journal_keys'")
        .db()?
        .exists([])
        .db()?;
    if !exists {
        return Ok(BTreeMap::new());
    }
    let mut stmt = conn.prepare("SELECT id, key FROM journal_keys").db()?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, u32>(0)?, r.get::<_, Vec<u8>>(1)?)))
        .db()?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (id, key) = row.db()?;
        if let Ok(key) = key.try_into() {
            out.insert(id, key);
        }
    }
    Ok(out)
}

/// A world's entries with `tick >= from_tick`, in tick order, unsealed. A record sealed with
/// an erased key fails the read with [`JournalError::Erased`].
fn read_journal(
    conn: &Connection,
    world: &str,
    from_tick: u64,
) -> Result<Vec<JournalEntry>, StoreError> {
    let keys = keys(conn)?;
    let mut stmt = conn.prepare(
        "SELECT tick, inputs_root, payload FROM journal WHERE world_id = ?1 AND tick >= ?2 ORDER BY tick",
    ).db()?;
    let rows = stmt
        .query_map((world, from_tick), |row| {
            Ok((
                row.get::<_, u64>(0)?,
                row.get::<_, Vec<u8>>(1)?,
                row.get::<_, Vec<u8>>(2)?,
            ))
        })
        .db()?;
    rows.map(|row| {
        let (tick, root, payload) = row.db()?;
        let key = |id| keys.get(&id).copied().ok_or(JournalError::Erased(id));
        let records = open_records(&payload, world, tick, key)
            .map_err(|error| StoreError::Journal { tick, error })?;
        let entry = JournalEntry::stored(world.into(), tick, records, &payload);
        if entry.inputs_root[..] != root[..] {
            return Err(StoreError::Journal {
                tick,
                error: JournalError::RootMismatch,
            });
        }
        Ok(entry)
    })
    .collect()
}

/// A world to replay from its database: `world_state`, `journal` and `player_states` for
/// `world_id`, with the content data (`rules`, `npcs`) from `content`. The saves must be the
/// checkpoint the journal starts from.
pub fn replay(
    db: &Path,
    world_id: &str,
    content: &Value,
    collision: kit_world::CollisionWorld,
    ruleset: kit_sim::SharedRuleset,
) -> Result<kit_sim::replay::Replay, String> {
    let (rules, npcs) = kit_sim::replay::content_of(content)?;
    let mut sqlite = SqliteStore::open(db).map_err(|e| e.to_string())?;
    let state = sqlite
        .world_state(world_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("no world_state row for {world_id}"))?;
    let journal = sqlite
        .read_journal(world_id, 0)
        .map_err(|e| e.to_string())?;
    let mut store = kit_sim::MemStore {
        players: sqlite.all_players().map_err(|e| e.to_string())?,
        names: sqlite.account_names().map_err(|e| e.to_string())?,
        ..kit_sim::MemStore::default()
    };
    let start = journal
        .first()
        .map_or(state.tick, |e| e.tick.saturating_sub(1));
    store.worlds.insert(
        world_id.into(),
        WorldState {
            tick: start,
            ..state.clone()
        },
    );
    let mut world = kit_sim::World::new(
        world_id.into(),
        state.genesis_ms,
        state.secret,
        start,
        rules,
        collision,
        npcs,
        ruleset,
    );
    world.tick_ms = state.tick_ms;
    world.load_ruleset(&kit_sim::replay::files_of(content)?)?;
    Ok(kit_sim::replay::Replay {
        world,
        store,
        journal,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use kit_core::{InputKind, InputRecord};

    #[test]
    fn ledger_entries_are_kept_in_the_order_written_for_each_world_across_reopens() {
        let dir = std::env::temp_dir().join(format!("kit-sim-store-ledger-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&path);
        let mut s = SqliteStore::open(&path).unwrap();
        s.put_ledger("w", 5, "{\"id\":1}").unwrap();
        s.put_ledger("other", 5, "{\"id\":1}").unwrap();
        s.put_ledger("w", 9, "{\"id\":2}").unwrap();
        drop(s);
        let mut s = SqliteStore::open(&path).unwrap();
        // a world wound back tells tick 9 again under the same id: both tellings are kept, in order
        s.put_ledger("w", 9, "{\"id\":2,\"again\":true}").unwrap();
        let rows = s.ledger("w").unwrap();
        assert_eq!(
            rows,
            [
                (5, "{\"id\":1}".to_string()),
                (9, "{\"id\":2}".to_string()),
                (9, "{\"id\":2,\"again\":true}".to_string())
            ]
        );
        assert_eq!(s.ledger("other").unwrap().len(), 1);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn checkpoints_and_epochs_are_found_by_tick() {
        let dir = std::env::temp_dir().join(format!("kit-sim-store-ticks-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&path);
        let mut s = SqliteStore::open(&path).unwrap();
        for tick in [0, 100] {
            let root = [tick as u8; 32];
            s.put_validated("w", tick, &[], Some((tick, &root, None)))
                .unwrap();
        }
        let first = s.next_checkpoint("w", None).unwrap().unwrap();
        assert_eq!(first.0, 0, "the first of all includes tick 0");
        assert_eq!(s.next_checkpoint("w", Some(0)).unwrap().unwrap().0, 100);
        assert_eq!(s.next_checkpoint("w", Some(100)).unwrap(), None);
        assert_eq!(s.checkpoint_root("w", 100).unwrap(), Some(vec![100; 32]));
        assert_eq!(s.checkpoint_root("w", 50).unwrap(), None);

        for (start, pack) in [(0, "a"), (150, "b")] {
            let epoch = Epoch {
                start,
                pack: pack.into(),
                reason: "boot".into(),
                snapshot: pack.as_bytes().to_vec(),
            };
            s.put_epoch("w", &epoch).unwrap();
        }
        // An epoch's start tick is the state it resumes; its pack runs the ticks after.
        let pack = |s: &mut SqliteStore, tick| s.pack_at("w", tick).unwrap().unwrap();
        assert_eq!(pack(&mut s, 150), "a");
        assert_eq!(pack(&mut s, 151), "b");
        assert_eq!(pack(&mut s, 200), "b");
        let began =
            |s: &mut SqliteStore, from, to| s.epochs_beginning_in("w", from, to).unwrap().len();
        assert_eq!(
            began(&mut s, 1, 150),
            1,
            "the epoch from tick 0 begins at tick 1"
        );
        assert_eq!(began(&mut s, 2, 150), 0);
        assert_eq!(began(&mut s, 151, 200), 1);
    }

    /// A write lock held longer than a few seconds (a commit stalled on a busy disk) is waited out.
    #[test]
    fn take_upgrade_waits_out_a_lock_held_for_six_seconds() {
        let dir =
            std::env::temp_dir().join(format!("kit-sim-store-long-lock-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&path);
        let mut s = SqliteStore::open(&path).unwrap();
        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(6));
            other.execute_batch("COMMIT").unwrap();
        });
        assert_eq!(s.take_upgrade("vanilla", 5).unwrap(), None);
        writer.join().unwrap();
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// Another connection on the same file (the server's account connection) holds the write
    /// lock while the tick thread takes upgrades. The take must wait out the lock via
    /// `busy_timeout`; a deferred read-then-write transaction gets SQLITE_BUSY at once instead.
    #[test]
    fn take_upgrade_waits_for_another_connections_write() {
        let dir = std::env::temp_dir().join(format!("kit-sim-store-lock-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&path);
        let mut s = SqliteStore::open(&path).unwrap();
        s.queue_upgrade("vanilla", "pack-b", "ops").unwrap();

        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        other
            .execute(
                "INSERT INTO player_states (account_name, state_json, updated_at) VALUES ('bob', '{}', 'now')",
                [],
            )
            .unwrap();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            other.execute_batch("COMMIT").unwrap();
        });

        assert_eq!(
            s.take_upgrade("vanilla", 5).unwrap(),
            Some(("pack-b".into(), Some("ops".into())))
        );
        writer.join().unwrap();
        assert_eq!(s.take_upgrade("vanilla", 6).unwrap(), None);
    }

    /// The same in WAL mode, which the server's account connection switches the file to
    /// (`kit-server/src/auth.rs`): a deferred read-then-write whose snapshot is overtaken by
    /// another connection's commit fails with SQLITE_BUSY_SNAPSHOT instead of waiting.
    #[test]
    fn take_upgrade_waits_for_another_connections_write_in_wal() {
        let dir = std::env::temp_dir().join(format!("kit-sim-store-wal-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("game.sqlite");
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(dir.join(format!("game.sqlite{ext}")));
        }
        let mut s = SqliteStore::open(&path).unwrap();
        s.queue_upgrade("vanilla", "pack-b", "ops").unwrap();

        let other = Connection::open(&path).unwrap();
        other
            .query_row("PRAGMA journal_mode = WAL", [], |r| r.get::<_, String>(0))
            .unwrap();
        other.execute_batch("BEGIN IMMEDIATE").unwrap();
        other
            .execute(
                "INSERT INTO player_states (account_name, state_json, updated_at) VALUES ('bob', '{}', 'now')",
                [],
            )
            .unwrap();
        let writer = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            other.execute_batch("COMMIT").unwrap();
        });

        assert_eq!(
            s.take_upgrade("vanilla", 5).unwrap(),
            Some(("pack-b".into(), Some("ops".into())))
        );
        writer.join().unwrap();
        assert_eq!(s.take_upgrade("vanilla", 6).unwrap(), None);
    }

    #[test]
    fn sqlite_store_round_trips() {
        let dir = std::env::temp_dir().join(format!("kit-sim-store-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&path);
        let mut s = SqliteStore::open(&path).unwrap();
        let state = WorldState {
            world: "vanilla".into(),
            tick: 0,
            genesis_ms: 1_700_000_000_000,
            tick_ms: 600,
            secret: [7; 32],
        };
        s.put_world_state(&state).unwrap();
        let entry = JournalEntry::new(
            "vanilla".into(),
            1,
            vec![InputRecord {
                kind: InputKind::Disconnect,
                player_id: 3,
                bytes: vec![],
            }],
        );
        s.append_journal(&entry).unwrap();
        s.save_player("alice", &serde_json::json!({"accountStage": 2}))
            .unwrap();
        assert_eq!(s.world_state("vanilla").unwrap().unwrap().tick, 1);
        assert_eq!(s.read_journal("vanilla", 0).unwrap(), vec![entry]);
        assert_eq!(s.load_player("alice").unwrap().unwrap()["accountStage"], 2);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// DET-11: the save history and checkpoint snapshots are rollback points, both bounded.
    #[test]
    fn rollback_points_are_kept_and_bounded() {
        let dir = std::env::temp_dir().join(format!("kit-sim-history-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("game.sqlite");
        let _ = std::fs::remove_file(&path);
        let mut s = SqliteStore::open(&path).unwrap();
        let root = [1; 32];
        let ticks = u64::from(SAVES_KEPT) + 10;
        for t in 1..=ticks {
            let save = serde_json::json!({ "t": t });
            let snap = [t as u8];
            let cp = (t % 10 == 0).then_some((t, &root, Some(&snap[..])));
            s.put_validated("w", t, &[("alice", &save)], cp).unwrap();
        }
        let kept: u32 = (s.conn)
            .query_row(
                "SELECT count(*) FROM save_history WHERE account = 'alice'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, SAVES_KEPT);
        assert_eq!(
            s.save_at("w", "alice", 50).unwrap(),
            Some((50, serde_json::json!({ "t": 50 })))
        );
        assert_eq!(
            s.save_at("w", "alice", 5).unwrap(),
            None,
            "older than the history"
        );
        let snaps: Vec<u64> = (s.snapshots_until("w", ticks).unwrap().into_iter())
            .map(|(t, _)| t)
            .collect();
        assert_eq!(snaps, vec![40, 50, 60, 70]);
        assert_eq!(
            s.checkpoints("w").unwrap().len(),
            7,
            "every checkpoint keeps its root"
        );
        s.drop_checkpoints_after("w", 60).unwrap();
        assert_eq!(s.save_at("w", "alice", ticks).unwrap().unwrap().0, 60);
        std::fs::remove_dir_all(&dir).unwrap();
    }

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
    fn reads_journal_table() {
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE journal (world_id TEXT, tick INTEGER, inputs_root BLOB, payload BLOB)",
        )
        .unwrap();
        for (world, tick) in [
            ("vanilla", 2),
            ("vanilla", 0),
            ("leagues", 0),
            ("vanilla", 1),
        ] {
            let entry = sample(tick);
            conn.execute(
                "INSERT INTO journal VALUES (?1, ?2, ?3, ?4)",
                (
                    world,
                    tick,
                    entry.inputs_root.to_vec(),
                    encode_records(&entry.records),
                ),
            )
            .unwrap();
        }
        assert_eq!(
            read_journal(&conn, "vanilla", 1).unwrap(),
            vec![sample(1), sample(2)]
        );
        conn.execute(
            "UPDATE journal SET inputs_root = zeroblob(32) WHERE tick = 2",
            (),
        )
        .unwrap();
        assert!(
            read_journal(&conn, "vanilla", 1).is_err(),
            "a stored root that does not hash the payload is rejected"
        );
    }
}
