//! The tick thread: owns the live runner and the journal. Every 600 ms it drains the gateway,
//! journals the tick, runs it, records its state root, hands it to the validator, binds new
//! world entries and sends each player exactly one frame. A validator mismatch halts the loop and
//! rebuilds the live world from the latest validated snapshot and the journal after it, as a new
//! content epoch (ARCHITECTURE.md 3.5, DETERMINISM.md section 9). A queued pack upgrade is a new
//! epoch too, at a tick boundary, without a restart.

use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use kit_core::{InputKind, InputRecord, JournalEntry};
use kit_protocol::codec::encode;
use kit_protocol::wire::{
    self, Downstream, Frame, HandshakeAppearance, ServerMessage, SlotDelta, SlotItem,
};
use kit_sim::root::combine;
use kit_sim::{Outbox, Store, World};

use crate::alert::{Episode, Strikes};
use crate::boot::{Genesis, Runner};
use crate::gate::{Gate, Out, Shared};
use crate::store::{Epoch, SqliteStore, StoredPack};
use crate::validate::{Mismatch, ToValidator, Validator, Verdict};

/// A queued pack upgrade the world did not take; it stays on its old pack.
fn refused(pack: &str, by: Option<&str>, error: &str) {
    crate::event(
        "upgrade_refused",
        serde_json::json!({ "pack": pack, "by": by, "error": error }),
    );
}

/// Reruns the journal after `start` on `run` in content epoch `epoch`: records each tick's state
/// root and hands the tick to the validator. Returns how many ticks it ran.
fn replay_tail(
    run: &mut Runner,
    store: &mut SqliteStore,
    validator: &Validator,
    epoch: u64,
    start: u64,
) -> Result<usize, String> {
    let world = run.world.id.clone();
    let err = |e: kit_sim::StoreError| e.to_string();
    let entries = store.read_journal(&world, start + 1).map_err(err)?;
    for e in &entries {
        let (_, trace, root) = run.step_root(e)?;
        run.world.content.logs.clear();
        store.put_state_root(&world, e.tick, &root).map_err(err)?;
        let _ = validator.tx.send(ToValidator::Tick {
            epoch,
            entry: e.clone(),
            live: trace,
        });
    }
    Ok(entries.len())
}

/// Ticks between rewrites of `status.json`.
const STATUS_EVERY: u64 = 5;
/// Told to everyone in the world as a shutdown begins.
const SHUTDOWN_NOTICE: &str =
    "The world is restarting now. You will be brought back when it is up.";
const DAY_MS: u64 = 24 * 60 * 60 * 1000;
/// How long a booted validator may take over the next verdict before it counts as stuck.
const VERDICT_TIMEOUT: Duration = Duration::from_secs(60);

pub struct Engine {
    pub genesis: Arc<Genesis>,
    pub live: Runner,
    /// The journal; saves are written only by the validator.
    pub store: SqliteStore,
    pub shared: Arc<Shared>,
    pub validator: Validator,
    /// Rebuilds so far; the validator drops ticks sent before the latest one.
    epoch: u64,
    /// The last tick the validator confirmed.
    pub validated: u64,
    /// The validator finished its own boot, which builds a whole runner and can take a while.
    ready: bool,
    /// Every divergence the validator reported, oldest first.
    pub mismatches: Vec<Mismatch>,
    /// The pack's custom items and widgets, sent to each player on entry.
    pack_sends: Vec<ServerMessage>,
    /// Players the resumed world holds a session for that no socket has: the first tick
    /// journals their disconnects.
    stale: Vec<u32>,
    /// The (start, diverged) ticks of the last rebuild.
    last_rebuild: Option<(u64, u64)>,
    /// `status.json` beside the database: who is online, for the studio's admin dashboard.
    status: std::path::PathBuf,
    /// When this process booted, so the studio can tell one boot's cache from the next.
    boot_ms: u64,
    /// The pack's ledger entries, appended to files in `ledger/` beside the database (and to the
    /// database's `ledger` table, which the backup carries).
    ledger: crate::ledger::Ledger,
    /// A ledger entry failed to reach the database and that was reported; the next success clears it.
    ledger_unsaved: bool,
    /// The tick loop more than two ticks behind schedule.
    late: Episode,
    /// Chat lines that hit the word filter, per speaker.
    words: Strikes,
    /// Today's digest so far: the UTC day, accounts seen online, the most online at once.
    // ponytail: counts since this boot only; a restart mid-day undercounts the digest.
    today: (u64, std::collections::HashSet<String>, usize),
}

impl Engine {
    /// Resumes the world from its latest snapshot as a new content epoch (a fresh world when it
    /// has none), replays the journal after the snapshot, and starts the validator on the same
    /// snapshot. `every` is the checkpoint cadence.
    pub fn new(
        genesis: Arc<Genesis>,
        mut store: SqliteStore,
        db: std::path::PathBuf,
        shared: Arc<Shared>,
        every: u64,
    ) -> Result<Self, String> {
        shared.adopt(&genesis);
        let world = genesis.state.world.clone();
        let err = |e: kit_sim::StoreError| e.to_string();
        let (start, snapshot) = match store.snapshot_at(&world, genesis.state.tick).map_err(err)? {
            Some(s) => s,
            None => (genesis.state.tick, genesis.build()?.snapshot()),
        };
        let mut live = genesis.resume(&snapshot)?;
        let dropped = live.clear_operator_locs();
        if dropped > 0 {
            eprintln!(
                "kit-server: dropped {dropped} operator loc edits; the cache carries them now"
            );
        }
        let boot = combine(&live.roots());
        store.drop_checkpoints_after(&world, start).map_err(err)?;
        let epoch = Epoch {
            start,
            pack: genesis.pack_id(),
            reason: "boot".into(),
            snapshot: snapshot.clone(),
        };
        store.put_epoch(&world, &epoch).map_err(err)?;
        let status = db.with_file_name("status.json");
        let validator = Validator::spawn(genesis.clone(), db, every, snapshot, boot);
        // The journal after the snapshot: ticks a crash left unvalidated, rerun in this epoch.
        let tail = replay_tail(&mut live, &mut store, &validator, 0, start)?;
        if tail > 0 {
            eprintln!(
                "kit-server: resumed from the snapshot at tick {start} and {tail} journaled ticks"
            );
        }
        let pack_sends = genesis.client_sends()?;
        // status.json is removed by a clean shutdown.
        let unclean = if status.exists() {
            " The last run did not shut down cleanly (crash or kill)."
        } else {
            ""
        };
        crate::alert::post(
            "server",
            10,
            &format!(
                "World {world} is up: resumed after tick {start}, pack {}.{unclean}",
                &epoch.pack[..epoch.pack.len().min(12)]
            ),
        );
        let s = Duration::from_secs;
        Ok(Self {
            late: Episode::new(s(30), s(60)),
            words: Strikes::new(5, s(600)),
            today: (crate::auth::now_ms() as u64 / DAY_MS, Default::default(), 0),
            pack_sends,
            validated: start,
            ready: false,
            stale: live.world.connected_players(),
            genesis,
            live,
            store,
            shared,
            validator,
            epoch: 0,
            mismatches: Vec::new(),
            last_rebuild: None,
            ledger: crate::ledger::Ledger::new(status.with_file_name("ledger")),
            ledger_unsaved: false,
            status,
            boot_ms: crate::auth::now_ms() as u64,
        })
    }

    /// Ticks until shutdown. A late tick runs late, never skipped. On shutdown every socket
    /// is closed, one last tick runs their disconnects, and the validator saves everyone.
    pub fn run(mut self) -> Result<(), String> {
        let tick = Duration::from_millis(self.shared.tick_ms);
        let mut due = Instant::now() + tick;
        loop {
            let now = Instant::now();
            if now < due {
                std::thread::sleep(due - now);
            }
            match self.late.update(now > due + 2 * tick, now) {
                Some(true) => self.alert("tick", &format!("World {} is running late: over two ticks behind for 30 s (tick budget {} ms).", self.live.world.id, self.shared.tick_ms)),
                Some(false) => self.alert("tick", &format!("World {} is back on time.", self.live.world.id)),
                None => {}
            }
            due += tick;
            let last = self.shared.shutting_down();
            if last {
                // One more tick carries the warning to everyone before their sockets close.
                if !self.live.world.connected_players().is_empty() {
                    let notice = kit_protocol::wire::OperatorAction::Announce {
                        text: SHUTDOWN_NOTICE.into(),
                    };
                    let record =
                        kit_sim::console_record("shutdown", kit_sim::Rank::Admin, &notice, None);
                    match self.store.queue_operator(&self.live.world.id, &record) {
                        Ok(()) => self.step()?,
                        Err(e) => eprintln!("kit-server: shutdown notice: {e}"),
                    }
                }
                let mut gate = self.shared.lock();
                let ids: Vec<u64> = gate.conns.keys().copied().collect();
                for id in ids {
                    if let Some(c) = gate.conns.get(&id) {
                        let _ =
                            c.tx.send(Out::Close(1001, kit_protocol::wire::CLOSE_SHUTDOWN));
                    }
                    gate.close(id);
                }
            }
            self.step()?;
            if last {
                let _ = std::fs::remove_file(&self.status);
                let (world, tick) = (self.live.world.id.clone(), self.live.world.tick);
                self.shutdown()?;
                // Waited on: the process exits next, and systemd ends what it leaves running.
                let posted = crate::alert::post(
                    "server",
                    10,
                    &format!("World {world} stopped cleanly after tick {tick}; everyone is saved."),
                );
                if let Some(posted) = posted {
                    let _ = posted.join();
                }
                return Ok(());
            }
            if self.live.world.tick.is_multiple_of(STATUS_EVERY) {
                self.write_status();
                self.tally();
            }
        }
    }

    fn alert(&self, kind: &'static str, line: &str) {
        crate::alert::post(kind, 4, line);
    }

    /// Counts who was online for the daily digest, and posts it when the UTC day turns.
    fn tally(&mut self) {
        let world = &self.live.world;
        let online = world.connected_players();
        let (day, seen, peak) = &mut self.today;
        *peak = (*peak).max(online.len());
        seen.extend(online.iter().map(|id| world.players[id].account.clone()));
        let now = crate::auth::now_ms() as u64 / DAY_MS;
        if now != *day {
            let bought = self.shared.bought.swap(0, Ordering::Relaxed);
            crate::alert::post(
                "digest",
                2,
                &format!(
                    "World {} yesterday (UTC): {} players, at most {peak} online at once, {bought} characters bought.",
                    world.id,
                    seen.len()
                ),
            );
            self.today = (now, Default::default(), 0);
        }
    }

    /// Online players with their live sanctions, written whole (temp file, then rename) so a
    /// reader never sees half of it. Best effort: the world never waits on it.
    fn write_status(&self) {
        let world = &self.live.world;
        let prop = |id: u32, key: &str| {
            (world.content.players.get(&id))
                .and_then(|c| c.props.get(key))
                .cloned()
                .unwrap_or(serde_json::Value::Null)
        };
        let online: Vec<_> = (world.connected_players().into_iter())
            .map(|id| {
                let p = &world.players[&id];
                serde_json::json!({
                    "key": p.account,
                    "name": p.name,
                    "rank": p.rank.as_str(),
                    "x": p.actor.tile_x,
                    "y": p.actor.tile_y,
                    "level": p.actor.level,
                    "mutedUntil": prop(p.id, kit_sim::MUTED_UNTIL),
                    "bannedUntil": prop(p.id, kit_sim::BANNED_UNTIL),
                })
            })
            .collect();
        let status = serde_json::json!({
            "updatedMs": crate::auth::now_ms(),
            // Three missed rewrites: older than this, the server is down.
            "staleMs": 3 * STATUS_EVERY * self.shared.tick_ms,
            "bootMs": self.boot_ms,
            "tick": world.tick,
            "tickMs": self.shared.tick_ms,
            "online": online,
        });
        let tmp = self.status.with_extension("json.tmp");
        if std::fs::write(&tmp, status.to_string()).is_ok() {
            let _ = std::fs::rename(&tmp, &self.status);
        }
    }

    /// Waits for the validator to confirm every tick run so far, rebuilding on a mismatch.
    /// Its boot is not timed: a failed or panicked boot still reports or hangs up.
    pub fn settle(&mut self) -> Result<(), String> {
        while self.validated < self.live.world.tick {
            let rx = &self.validator.rx;
            let v = if self.ready {
                rx.recv_timeout(VERDICT_TIMEOUT)
                    .map_err(|e| format!("validator: {e}"))?
            } else {
                rx.recv().map_err(|e| format!("validator: {e}"))?
            };
            self.verdict(v)?;
        }
        Ok(())
    }

    /// Settles, then the validator saves every player and writes the last checkpoint.
    pub fn shutdown(mut self) -> Result<(), String> {
        self.settle()?;
        let _ = self.validator.tx.send(ToValidator::Shutdown);
        loop {
            match self.validator.rx.recv() {
                Ok(Verdict::Stopped(r)) => {
                    let _ = self.validator.thread.join();
                    return r;
                }
                Ok(_) => {}
                Err(_) => return Err("validator thread exited".into()),
            }
        }
    }

    fn verdict(&mut self, v: Verdict) -> Result<(), String> {
        match v {
            Verdict::Ready => self.ready = true,
            Verdict::Valid(t) => self.validated = t,
            Verdict::Mismatch(m) => self.rebuild(m)?,
            Verdict::Stopped(r) => {
                r?;
                return Err("validator stopped".into());
            }
        }
        Ok(())
    }

    /// Halt and rebuild: a new content epoch from the latest validated snapshot before the
    /// diverged tick replays the journal after it, re-records those roots and resends those
    /// ticks to the validator, which rebases on the same snapshot. Bounded by the checkpoint
    /// cadence, not the uptime.
    fn rebuild(&mut self, m: Mismatch) -> Result<(), String> {
        eprintln!(
            "kit-server: validator: tick {} diverged in phase {:?} (areas {:?}); halting to rebuild",
            m.tick, m.phase, m.areas
        );
        let started = Instant::now();
        let world = self.genesis.state.world.clone();
        let err = |e: kit_sim::StoreError| e.to_string();
        let (start, snapshot) = (self.store.snapshot_at(&world, m.tick - 1).map_err(err)?)
            .ok_or_else(|| format!("no snapshot before tick {}", m.tick))?;
        if self.last_rebuild == Some((start, m.tick)) {
            return Err(format!(
                "tick {} diverged again after a rebuild from tick {start}: the engine is not deterministic",
                m.tick
            ));
        }
        self.last_rebuild = Some((start, m.tick));
        let mut fresh = self.genesis.resume(&snapshot)?;
        let root = combine(&fresh.roots());
        self.store
            .drop_checkpoints_after(&world, start)
            .map_err(err)?;
        let epoch = Epoch {
            start,
            pack: self.genesis.pack_id(),
            reason: "rebuild".into(),
            snapshot: snapshot.clone(),
        };
        self.store.put_epoch(&world, &epoch).map_err(err)?;
        self.epoch += 1;
        let _ = self.validator.tx.send(ToValidator::Rebase {
            epoch: self.epoch,
            snapshot,
            root,
        });
        let replayed = replay_tail(
            &mut fresh,
            &mut self.store,
            &self.validator,
            self.epoch,
            start,
        )?;
        carry_sync(&mut self.live.world, &mut fresh.world);
        self.live = fresh;
        self.validated = start;
        eprintln!(
            "kit-server: rebuilt from tick {start} ({replayed} ticks) in {:?}; resuming at tick {}",
            started.elapsed(),
            self.live.world.tick + 1
        );
        // Clients saw the diverged state.
        self.resync();
        self.mismatches.push(m);
        Ok(())
    }

    /// A live pack upgrade: once the validator has caught up, the settled world's snapshot
    /// starts a new content epoch on `stored`'s pack, journaled like a boot. A pack that does
    /// not load leaves the world on its old one. `by` is the operator who queued it.
    pub fn upgrade(&mut self, stored: &StoredPack, by: Option<&str>) -> Result<(), String> {
        self.settle()?;
        let started = Instant::now();
        let loaded = (self.genesis.with_pack(Some(stored)))
            .and_then(|g| Ok((g.client_sends()?, Arc::new(g))));
        let (pack_sends, genesis) = match loaded {
            Ok(loaded) => loaded,
            Err(e) => {
                refused(&stored.id, by, &e);
                return Ok(());
            }
        };
        let snapshot = self.live.snapshot();
        let start = self.live.world.tick;
        let mut fresh = match genesis.resume(&snapshot) {
            Ok(r) => r,
            Err(e) => {
                refused(&stored.id, by, &e);
                return Ok(());
            }
        };
        let root = combine(&fresh.roots());
        let world = genesis.state.world.clone();
        let epoch = Epoch {
            start,
            pack: genesis.pack_id(),
            reason: "upgrade".into(),
            snapshot: snapshot.clone(),
        };
        self.store
            .put_epoch(&world, &epoch)
            .map_err(|e| e.to_string())?;
        self.epoch += 1;
        let _ = self.validator.tx.send(ToValidator::Upgrade {
            epoch: self.epoch,
            genesis: genesis.clone(),
            snapshot,
            root,
        });
        fresh.world.content.logs.clear();
        self.pack_sends = pack_sends;
        self.shared.adopt(&genesis);
        carry_sync(&mut self.live.world, &mut fresh.world);
        (self.live, self.genesis) = (fresh, genesis);
        crate::event(
            "upgraded",
            serde_json::json!({ "pack": stored.id, "by": by, "tick": start, "ms": started.elapsed().as_millis() as u64 }),
        );
        self.resync();
        Ok(())
    }

    /// Clients saw state the world no longer has: the next frame repeats the login snapshots.
    fn resync(&self) {
        let mut gate = self.shared.lock();
        for c in gate
            .conns
            .values_mut()
            .filter(|c| c.player != 0 && !c.closed)
        {
            c.sent.clear();
            c.resync = true;
        }
    }

    /// One tick: verdicts, drain, journal, run, root, validator, bind, flush.
    pub fn step(&mut self) -> Result<(), String> {
        while let Ok(v) = self.validator.rx.try_recv() {
            self.verdict(v)?;
        }
        let tick = self.live.world.tick + 1;
        let world_id = self.live.world.id.clone();
        let upgrade = (self.store.take_upgrade(&world_id, tick))
            .map_err(|e| format!("pack upgrades: {e}"))?;
        if let Some((id, by)) = upgrade {
            match self.store.pack(&id).map_err(|e| e.to_string())? {
                Some(stored) => self.upgrade(&stored, by.as_deref())?,
                None => refused(&id, by.as_deref(), "not in the packs table"),
            }
        }
        // Off-world operator actions run first, journaled like any input.
        let mut records: Vec<InputRecord> = (self.store.take_operator_requests(&world_id, tick))
            .map_err(|e| format!("operator requests: {e}"))?
            .into_iter()
            .map(|bytes| InputRecord {
                kind: InputKind::Operator,
                player_id: 0,
                bytes,
            })
            .collect();
        records.extend(self.stale.drain(..).map(|player_id| InputRecord {
            kind: InputKind::Disconnect,
            player_id,
            bytes: Vec::new(),
        }));
        records.extend(self.shared.lock().drain(tick));
        // A tick is journaled before it runs; a failed write halts the world.
        let entry = self
            .journal(tick, records)
            .map_err(|e| format!("journal tick {tick}: {e}"))?;
        let (out, trace, root) = self.live.step_root(&entry)?;
        self.store
            .put_state_root(&entry.world, tick, &root)
            .map_err(|e| format!("state root {tick}: {e}"))?;
        self.shared.tick.store(tick, Ordering::SeqCst);
        let world = &mut self.live.world;
        for (level, line) in std::mem::take(&mut world.content.logs) {
            // A pack's ledger entry goes to its files, not the log (ledger.rs).
            if let Some(json) = crate::ledger::entry(&level, &line) {
                // The database first: that copy is the one the backup carries.
                match self.store.put_ledger(&world.id, tick, json) {
                    Ok(()) => self.ledger_unsaved = false,
                    Err(e) if !self.ledger_unsaved => {
                        self.ledger_unsaved = true;
                        let text = format!(
                            "The ledger could not be written to the database: {e}. Entries are missing from the backup."
                        );
                        eprintln!("kit-server: {text}");
                        crate::alert::post("ledger", 4, &text);
                    }
                    Err(_) => {}
                }
                self.ledger.write(json);
                continue;
            }
            eprintln!("kit-server: content {level}: {line}");
            if level == "notify" {
                crate::alert::post("report", 30, &line);
            }
            if level == "words" && self.words.hit(&line, Instant::now()) {
                let text = format!(
                    "{line} hit the word filter in chat 5 times in 10 minutes. A mute is in the studio's Players page."
                );
                crate::alert::post("words", 6, &text);
            }
        }
        let mut gate = self.shared.lock();
        let entered = bind_entries(&mut gate, world, &entry.records);
        flush(&mut gate, world, &out, &entered, &self.pack_sends);
        // Accepted logouts close after their frame; the close queues the disconnect.
        for c in gate
            .conns
            .values()
            .filter(|c| out.logouts.contains(&c.player))
        {
            let _ = c.tx.send(Out::Logout);
        }
        release_left(&mut gate, world);
        drop(gate);
        let _ = self.validator.tx.send(ToValidator::Tick {
            epoch: self.epoch,
            entry,
            live: trace,
        });
        Ok(())
    }
}

impl Engine {
    /// Seals each player's records with their account's journal key and appends the tick. The
    /// account is the save key (`#<id>`), so a rename keeps the key that opens older records.
    fn journal(
        &mut self,
        tick: u64,
        records: Vec<InputRecord>,
    ) -> Result<JournalEntry, kit_sim::StoreError> {
        let mut keys = Vec::with_capacity(records.len());
        let mut entering = None;
        for r in &records {
            let account = match r.kind {
                InputKind::WorldEntry => {
                    entering = match kit_sim::parse_entry(&r.bytes) {
                        Some(e) => Some(match e.account {
                            Some(id) => kit_sim::account_store_key(id),
                            // An entry without an id: the directory, else the name key.
                            None => kit_sim::Store::account_by_name(&mut self.live.saves, &e.name)?
                                .unwrap_or_else(|| kit_sim::account_key(&e.name)),
                        }),
                        None => None,
                    };
                    entering.clone()
                }
                InputKind::ClientPacket if r.player_id == 0 => entering.clone(),
                InputKind::ClientPacket => {
                    (self.live.world.players.get(&r.player_id)).map(|p| p.account.clone())
                }
                _ => None,
            };
            keys.push(match account {
                Some(a) => Some(self.store.journal_key(
                    &a,
                    tick,
                    crate::auth::random_bytes::<32>,
                )?),
                None => None,
            });
        }
        let world = &self.live.world;
        let payload = kit_core::journal::seal_records(&records, &world.id, tick, |i, _| keys[i]);
        let entry = JournalEntry::stored(world.id.clone(), tick, records, &payload);
        self.store.append_sealed(&entry, &payload)?;
        Ok(entry)
    }
}

/// Sync sessions are output, outside the root: they hold what each client was sent, so a new
/// epoch's world takes them over and its frames are deltas against what the client really has.
fn carry_sync(old: &mut World, new: &mut World) {
    for (id, p) in new.players.iter_mut() {
        if let Some(o) = old.players.get_mut(id) {
            p.player_sync = std::mem::take(&mut o.player_sync);
            p.npc_sync = std::mem::take(&mut o.npc_sync);
        }
    }
}

/// Connections whose world entry ran this tick get their player id; an entry that made no
/// player closes its socket.
fn bind_entries(gate: &mut Gate, world: &World, records: &[InputRecord]) -> Vec<u32> {
    let entries: Vec<String> = records
        .iter()
        .filter(|r| r.kind == InputKind::WorldEntry)
        .filter_map(|r| kit_sim::parse_entry(&r.bytes).map(|e| e.name))
        .collect();
    let mut entered = Vec::new();
    for name in entries {
        let conn = gate.conns.iter().find_map(|(&id, c)| {
            (c.entering && c.player == 0 && c.login.as_ref().is_some_and(|l| l.0 == name))
                .then_some(id)
        });
        let Some(conn) = conn else { continue };
        let bound: Vec<u32> = gate.conns.values().map(|c| c.player).collect();
        let key = name.trim().to_lowercase();
        let player = world
            .players
            .values()
            .find(|p| p.name.trim().to_lowercase() == key && !bound.contains(&p.id))
            .map(|p| p.id);
        match player {
            Some(id) => {
                gate.bind(conn, id);
                entered.push(id);
                eprintln!("kit-server: {name} entered the world as player {id}");
            }
            None => {
                if let Some(c) = gate.conns.get(&conn) {
                    let _ =
                        c.tx.send(Out::Close(1013, kit_protocol::wire::CLOSE_SERVER_FULL));
                }
                gate.release(conn);
                gate.conns.remove(&conn);
            }
        }
    }
    entered
}

/// What the client needs on entering (and after a rebuild): the handshake ack its loading
/// screen waits for (entry only), the animation set, inventory and skills, ahead of the tick.
pub fn login_burst(world: &World, id: u32, entry: bool, pack: &[ServerMessage], frame: &mut Frame) {
    let p = &world.players[&id];
    let a = &p.appearance;
    let mut events = Vec::new();
    if entry {
        let admin = p.rank >= kit_sim::Rank::Admin;
        events.push(ServerMessage::Handshake {
            id: i64::from(id),
            name: Some(p.name.clone()),
            appearance: Some(HandshakeAppearance {
                gender: Some(a.gender),
                colors: a.colors.clone(),
                kits: a.kits.clone(),
                equip: a.equip.clone(),
            }),
            chat_icons: admin.then(|| vec![world.rules.ids.chat.admin_icon]),
            chat_prefix: None,
            world: world.rules.world(),
        });
        events.extend(pack.iter().cloned());
    }
    let skills = &p.record.skills;
    let rules = &world.rules.items.skills;
    events.push(ServerMessage::Skills(wire::Skills::Snapshot {
        skills: skills
            .skills
            .iter()
            .enumerate()
            .map(|(i, k)| wire::Skill {
                id: i as i64,
                xp: k.xp / 10,
                base_level: k.base,
                virtual_level: k.virtual_level,
                boost: k.boost,
                current_level: skills.current_level(rules, i),
            })
            .collect(),
        total_level: skills.total_level(),
        combat_level: world.combat_level(p),
    }));
    events.push(ServerMessage::Anim(p.anim.clone()));
    frame.events.splice(0..0, events);
    let slots: Vec<SlotItem> = p
        .record
        .inventory
        .slots
        .iter()
        .enumerate()
        .map(|(i, s)| SlotItem {
            slot: i as u32,
            item_id: i64::from(s.item),
            quantity: s.qty,
            placeholder: false,
            tab: None,
        })
        .collect();
    let inventory = SlotDelta {
        container: kit_protocol::INVENTORY,
        capacity: 28.max(slots.len() as u32),
        reset: true,
        slots,
    };
    frame.inventories.insert(0, inventory);
}

/// Exactly one frame per connected player per tick, narrowed to the slots its socket has not
/// seen.
fn flush(gate: &mut Gate, world: &World, out: &Outbox, entered: &[u32], pack: &[ServerMessage]) {
    for c in gate
        .conns
        .values_mut()
        .filter(|c| c.player != 0 && !c.closed)
    {
        let mut frame = out.frame(c.player);
        let entry = entered.contains(&c.player);
        if (entry || c.resync) && world.players.contains_key(&c.player) {
            login_burst(world, c.player, entry, pack, &mut frame);
            c.resync = false;
        }
        c.sent.narrow(&mut frame.inventories);
        let _ = c.tx.send(Out::Frame(encode(&Downstream::Frame(frame))));
    }
}

/// Reservations end when the player has left the world and its connection is gone, or when a
/// login was never followed by a handshake.
fn release_left(gate: &mut Gate, world: &World) {
    let now = Instant::now();
    let conns = &gate.conns;
    gate.reserved.retain(|key, holder| {
        let in_world = world
            .players
            .values()
            .any(|p| p.name.trim().to_lowercase() == *key);
        match conns.get(holder) {
            Some(c) if c.player == 0 && !c.entering => c.login.as_ref().is_some_and(|l| l.1 > now),
            Some(_) => true,
            None => in_world,
        }
    });
}
