//! The validator: a second runner on its own thread, resumed from the same epoch snapshot, that
//! replays the journal tick by tick a few ticks behind the live world and compares area roots
//! phase by phase. It is also the only writer of saves: after each tick it confirms, it
//! persists the saves its own (journal-derived) world wrote that tick, and every `every` ticks
//! a checkpoint row (tick, root, snapshot) with them. Rebuilds start from those snapshots.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::store::SqliteStore;
use kit_core::JournalEntry;
use kit_sim::root::{Trace, combine, divergence};

use crate::boot::{Genesis, Runner};

pub enum ToValidator {
    /// A journaled tick and the live world's trace of it. `epoch` counts rebuilds, so ticks
    /// the live world sent before one are dropped.
    Tick {
        epoch: u64,
        entry: JournalEntry,
        live: Trace,
    },
    /// A rebuild: a new content epoch from this checkpoint snapshot, whose state root the
    /// live world's resume had. The rebuilt ticks follow as `Tick`s.
    Rebase {
        epoch: u64,
        snapshot: Vec<u8>,
        root: [u8; 32],
    },
    /// A pack upgrade: the next content epoch runs `genesis`'s pack from this snapshot of the
    /// settled world, whose resumed root the live world had.
    Upgrade {
        epoch: u64,
        genesis: Arc<Genesis>,
        snapshot: Vec<u8>,
        root: [u8; 32],
    },
    /// Save everyone, write the last checkpoint and stop.
    Shutdown,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mismatch {
    pub tick: u64,
    /// The first phase whose roots differ (`"start"`: the live state changed between ticks).
    pub phase: &'static str,
    pub areas: Vec<&'static str>,
}

#[derive(Debug)]
pub enum Verdict {
    /// Built and checked against the live boot; verdicts on ticks follow.
    Ready,
    Valid(u64),
    Mismatch(Mismatch),
    /// The validator stopped: an error, or done after `Shutdown`.
    Stopped(Result<(), String>),
}

pub struct Validator {
    pub tx: Sender<ToValidator>,
    pub rx: Receiver<Verdict>,
    pub thread: JoinHandle<()>,
}

/// What validating costs, for the operator log.
#[derive(Default)]
struct Cost {
    ticks: u64,
    total: Duration,
    max: Duration,
}

impl Validator {
    /// Starts the validator from `snapshot` (the epoch the live world resumed); it persists
    /// through its own connection to `db` and checks its boot root against `live_boot`.
    pub fn spawn(
        genesis: Arc<Genesis>,
        db: PathBuf,
        every: u64,
        snapshot: Vec<u8>,
        live_boot: [u8; 32],
    ) -> Self {
        let (tx, inbox) = channel();
        let (outbox, rx) = channel();
        let thread = std::thread::Builder::new()
            .name("validator".into())
            .spawn(move || {
                let result = run(genesis, &db, every, &snapshot, live_boot, &inbox, &outbox);
                let _ = outbox.send(Verdict::Stopped(result));
            })
            .expect("spawn validator thread");
        Self { tx, rx, thread }
    }
}

/// Writes the saves the validator's world made since the last call, and the checkpoint row
/// with a snapshot of the world.
fn persist(
    run: &mut Runner,
    store: &mut SqliteStore,
    world: &str,
    checkpoint: Option<(u64, &[u8; 32])>,
    accounts: &crate::auth::Accounts,
) -> Result<(), String> {
    let snapshot = checkpoint.map(|_| run.snapshot());
    let checkpoint = checkpoint.map(|(t, r)| (t, r, snapshot.as_deref()));
    if run.saves.written.is_empty() && checkpoint.is_none() {
        return Ok(());
    }
    let tick = run.world.tick;
    let written = std::mem::take(&mut run.saves.written);
    let saves: Vec<(&str, &serde_json::Value)> = written
        .iter()
        .filter_map(|a| Some((a.as_str(), run.saves.players.get(a)?)))
        .collect();
    store
        .put_validated(world, tick, &saves, checkpoint)
        .map_err(|e| format!("persist: {e}"))?;
    accounts
        .sync_names(&saves)
        .map_err(|e| format!("persist names: {e}"))
}

fn run(
    mut genesis: Arc<Genesis>,
    db: &std::path::Path,
    every: u64,
    snapshot: &[u8],
    live_boot: [u8; 32],
    inbox: &Receiver<ToValidator>,
    outbox: &Sender<Verdict>,
) -> Result<(), String> {
    let mut run = genesis.resume(snapshot)?;
    // The live world dropped these on the same boot snapshot.
    run.clear_operator_locs();
    let mut store = SqliteStore::open(db).map_err(|e| e.to_string())?;
    let accounts = crate::auth::Accounts::open(db).map_err(|e| format!("{}: {e}", db.display()))?;
    let accounts = &accounts;
    let world = genesis.state.world.clone();
    let boot = combine(&run.roots());
    if boot != live_boot {
        return Err("validator: the boot state differs from the live world's".into());
    }
    let mut last = (run.world.tick, boot);
    persist(
        &mut run,
        &mut store,
        &world,
        Some((last.0, &boot)),
        accounts,
    )?;
    let _ = outbox.send(Verdict::Ready);
    let (mut epoch, mut cost) = (0, Cost::default());
    for msg in inbox {
        let (tick, live, mine) = match msg {
            ToValidator::Shutdown => break,
            // The live world upgrades only once settled, so it is one epoch ahead.
            ToValidator::Upgrade {
                epoch: e,
                genesis: g,
                snapshot,
                root,
            } if e == epoch + 1 => {
                (epoch, genesis) = (e, g);
                run = genesis.resume(&snapshot)?;
                last = (run.world.tick, combine(&run.roots()));
                if last.1 != root {
                    return Err(format!(
                        "validator: the upgrade at tick {} resumed to another state: the engine is not deterministic",
                        last.0
                    ));
                }
                // Rebuilds after the upgrade start here, on the new pack.
                persist(
                    &mut run,
                    &mut store,
                    &world,
                    Some((last.0, &last.1)),
                    accounts,
                )?;
                continue;
            }
            ToValidator::Upgrade { .. } => continue,
            ToValidator::Tick { epoch: e, .. } | ToValidator::Rebase { epoch: e, .. }
                if e != epoch =>
            {
                continue;
            }
            ToValidator::Rebase { snapshot, root, .. } => {
                run = genesis.resume(&snapshot)?;
                last = (run.world.tick, combine(&run.roots()));
                if last.1 != root {
                    return Err(format!(
                        "validator: the rebuild from tick {} resumed to another state: the engine is not deterministic",
                        last.0
                    ));
                }
                continue;
            }
            ToValidator::Tick { entry, live, .. } => {
                let started = Instant::now();
                let (_, mine) = run.step(&entry, true)?;
                run.world.content.logs.clear();
                let took = started.elapsed();
                cost.ticks += 1;
                cost.total += took;
                cost.max = cost.max.max(took);
                if cost.ticks % 1000 == 0 {
                    eprintln!(
                        "kit-server: validator {} ticks, {:?} mean, {:?} max per tick",
                        cost.ticks,
                        cost.total / cost.ticks as u32,
                        cost.max
                    );
                }
                (entry.tick, live, mine)
            }
        };
        if let Some((phase, areas)) = divergence(&live, &mine) {
            epoch += 1;
            let m = Mismatch { tick, phase, areas };
            if outbox.send(Verdict::Mismatch(m)).is_err() {
                return Ok(());
            }
            continue;
        }
        let root = combine(&mine.last().expect("traced").1);
        last = (tick, root);
        let row = (tick % every == 0).then_some((tick, &root));
        persist(&mut run, &mut store, &world, row, accounts)?;
        if outbox.send(Verdict::Valid(tick)).is_err() {
            return Ok(());
        }
    }
    // Everyone still in the world is saved from the validated state.
    let failed = run.world.save_all(&mut run.saves);
    if failed > 0 {
        eprintln!("kit-server: {failed} player saves failed at shutdown");
    }
    persist(
        &mut run,
        &mut store,
        &world,
        Some((last.0, &last.1)),
        accounts,
    )
}
