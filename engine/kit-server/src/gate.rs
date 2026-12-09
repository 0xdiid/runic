//! The connection table and per-connection inbound queues the gateway fills and the tick
//! drains (DETERMINISM.md section 2 and 3). Everything here is outside the simulation: wall
//! clock reservations, sockets, the envelope cap, and what each socket was last sent of its
//! item containers (frames carry changed slots only).

use std::collections::{BTreeMap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use kit_core::{InputKind, InputRecord};
use kit_protocol::wire::{SlotDelta, SlotItem};
use tokio::sync::mpsc::UnboundedSender;

/// `MAX_QUEUED_FRAMES_PER_TICK`: envelopes queued per connection.
pub const MAX_FRAMES_PER_TICK: usize = 30;
/// An envelope may target at most this many ticks ahead; further ones are dropped.
pub const MAX_TARGET_AHEAD: u64 = 50;
/// `PENDING_LOGIN_RESERVATION_MS`: a login holds its account this long for the handshake.
pub const RESERVATION: Duration = Duration::from_secs(60);

pub enum Out {
    Frame(Vec<u8>),
    Close(u16, &'static str),
    /// An accepted logout: ends the account's reconnect tokens, then closes.
    Logout,
}

pub struct Conn {
    pub tx: UnboundedSender<Out>,
    /// The world player id, 0 until the world entry has run.
    pub player: u32,
    /// The authenticated display name and when its reservation lapses.
    pub login: Option<(String, Instant)>,
    /// The authenticated account's rank, carried into the world entry.
    pub rank: kit_sim::Rank,
    /// The authenticated account is a guest, carried into the world entry.
    pub guest: bool,
    /// The authenticated account's id, carried into the world entry (0: none).
    pub account: u64,
    /// A world entry is queued or running.
    pub entering: bool,
    /// The socket closed; a bound connection waits for its disconnect record to drain.
    pub closed: bool,
    /// Incremented per login frame so a stale authentication result is dropped.
    pub attempt: u64,
    /// The item containers as this socket last saw them.
    pub sent: Sent,
    /// The next frame repeats the login snapshots (after a rebuild).
    pub resync: bool,
    /// Each record with the earliest tick it may drain in.
    queue: Vec<(u64, InputRecord)>,
    /// Arrival order of the first queued input (orders connections without a player).
    first_seq: u64,
}

#[derive(Default)]
pub struct Gate {
    next_conn: u64,
    next_seq: u64,
    pub conns: BTreeMap<u64, Conn>,
    /// Account key to the connection holding it, from login until the player leaves.
    pub reserved: HashMap<String, u64>,
    pub dropped_frames: u64,
}

pub struct Shared {
    pub gate: Mutex<Gate>,
    /// The last tick run.
    pub tick: AtomicU64,
    pub genesis_ms: u64,
    pub tick_ms: u64,
    pub shutdown: AtomicBool,
    /// Logins the gateway admits at once: the running pack's player slots (`playerSync.maxPlayers`).
    pub max_players: AtomicUsize,
    /// The running pack's word list, which new names are checked against.
    pub words: Mutex<Arc<kit_sim::words::Words>>,
    /// Characters minted since the last daily digest; the character listener counts them.
    pub bought: AtomicU64,
}

impl Shared {
    pub fn new(tick: u64, genesis_ms: u64, tick_ms: u64) -> Self {
        Self {
            gate: Mutex::new(Gate::default()),
            tick: AtomicU64::new(tick),
            genesis_ms,
            tick_ms,
            shutdown: AtomicBool::new(false),
            max_players: AtomicUsize::new(
                kit_protocol::players::SyncLimits::default().player_slots(),
            ),
            words: Mutex::default(),
            bought: AtomicU64::new(0),
        }
    }

    pub fn lock(&self) -> std::sync::MutexGuard<'_, Gate> {
        self.gate.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Canonical time of the most recently started tick (`gameNow` outside a tick).
    pub fn now(&self) -> u64 {
        self.genesis_ms + self.tick.load(Ordering::SeqCst) * self.tick_ms
    }

    /// What the gateway reads from the running pack.
    pub(crate) fn adopt(&self, genesis: &crate::boot::Genesis) {
        (self.max_players).store(genesis.player_slots(), Ordering::Relaxed);
        *self.words.lock().unwrap_or_else(|e| e.into_inner()) = genesis.rules.words.clone();
    }

    pub fn words(&self) -> Arc<kit_sim::words::Words> {
        self.words.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn shutting_down(&self) -> bool {
        self.shutdown.load(Ordering::SeqCst)
    }
}

impl Gate {
    pub fn open(&mut self, tx: UnboundedSender<Out>) -> u64 {
        self.next_conn += 1;
        self.conns.insert(
            self.next_conn,
            Conn {
                tx,
                player: 0,
                login: None,
                rank: kit_sim::Rank::Player,
                guest: false,
                account: 0,
                entering: false,
                closed: false,
                attempt: 0,
                sent: Sent::default(),
                resync: false,
                queue: Vec::new(),
                first_seq: 0,
            },
        );
        self.next_conn
    }

    fn push(&mut self, conn: u64, kind: InputKind, bytes: Vec<u8>, target: u64) {
        let seq = self.next_seq;
        self.next_seq += 1;
        let Some(c) = self.conns.get_mut(&conn) else {
            return;
        };
        if c.queue.is_empty() {
            c.first_seq = seq;
        }
        c.queue.push((
            target,
            InputRecord {
                kind,
                player_id: c.player,
                bytes,
            },
        ));
    }

    /// An envelope from a connection in the world (or entering it), within the per-tick cap,
    /// held until `target` (the tick it names); `tick` is the last tick run.
    pub fn frame(&mut self, conn: u64, bytes: Vec<u8>, target: u64, tick: u64) {
        let Some(c) = self.conns.get(&conn) else {
            return;
        };
        if c.closed || (c.player == 0 && !c.entering) {
            return;
        }
        let frames = c
            .queue
            .iter()
            .filter(|r| r.1.kind == InputKind::ClientPacket)
            .count();
        if frames >= MAX_FRAMES_PER_TICK || target > tick + MAX_TARGET_AHEAD {
            self.dropped_frames += 1;
            return;
        }
        self.push(conn, InputKind::ClientPacket, bytes, target);
    }

    /// The handshake of an authenticated connection becomes a world entry carrying its name.
    /// Returns false when there is no live reservation (the caller closes the socket).
    pub fn handshake(&mut self, conn: u64, frame: Vec<u8>) -> bool {
        let Some(c) = self.conns.get_mut(&conn) else {
            return false;
        };
        let Some((name, expires)) = c.login.clone() else {
            return false;
        };
        if c.entering || c.player != 0 {
            // A second handshake is ignored.
            return true;
        }
        if expires <= Instant::now() {
            self.release(conn);
            return false;
        }
        c.entering = true;
        let account = (c.account > 0).then_some(c.account);
        let bytes = kit_sim::entry_record(&name, c.rank, c.guest, account, &frame);
        self.push(conn, InputKind::WorldEntry, bytes, 0);
        true
    }

    /// Drop this connection's login reservation.
    pub fn release(&mut self, conn: u64) {
        if let Some(c) = self.conns.get_mut(&conn) {
            c.login = None;
        }
        self.reserved.retain(|_, holder| *holder != conn);
    }

    /// Ends a login to `account` that has not reached the world: a kick cannot find it, and its
    /// handshake would enter on a character it no longer owns.
    pub fn end_login(&mut self, account: &str) {
        let Some(&conn) = self.reserved.get(account) else {
            return;
        };
        let Some(c) = self.conns.get(&conn).filter(|c| c.player == 0) else {
            return;
        };
        let _ =
            c.tx.send(Out::Close(1008, kit_protocol::wire::CLOSE_CHARACTER_SOLD));
        self.close(conn);
    }

    /// Socket close. A bound connection queues its disconnect; an unbound one is dropped with
    /// any queued world entry, unless that entry is already running.
    pub fn close(&mut self, conn: u64) {
        let Some(c) = self.conns.get_mut(&conn) else {
            return;
        };
        if c.closed {
            return;
        }
        c.closed = true;
        let entry_queued = c.queue.iter().any(|r| r.1.kind == InputKind::WorldEntry);
        if c.player != 0 {
            self.push(conn, InputKind::Disconnect, Vec::new(), 0);
        } else if c.entering && !entry_queued {
            // The entry is running; binding it after the tick queues the disconnect.
        } else {
            self.conns.remove(&conn);
            self.reserved.retain(|_, holder| *holder != conn);
        }
    }

    /// The world entry of `conn` created `player`: later frames and the disconnect carry its id.
    pub fn bind(&mut self, conn: u64, player: u32) {
        let Some(c) = self.conns.get_mut(&conn) else {
            return;
        };
        c.player = player;
        c.entering = false;
        for r in &mut c.queue {
            r.1.player_id = player;
        }
        if c.closed {
            self.push(conn, InputKind::Disconnect, Vec::new(), 0);
        }
    }

    /// Every record due by `tick` in drain order: connections without a player first, by
    /// arrival of their first input, then by player id; FIFO within a connection, so an
    /// envelope held for a later tick holds back the ones behind it; disconnect last (a closed
    /// connection drains everything).
    pub fn drain(&mut self, tick: u64) -> Vec<InputRecord> {
        let mut order: Vec<(u32, u64, u64)> = self
            .conns
            .iter()
            .filter(|(_, c)| !c.queue.is_empty())
            .map(|(&id, c)| {
                let key = if c.player == 0 {
                    c.first_seq
                } else {
                    u64::from(c.player)
                };
                (u32::from(c.player != 0), key, id)
            })
            .collect();
        order.sort();
        let mut records = Vec::new();
        for (_, _, id) in order {
            let c = self.conns.get_mut(&id).expect("listed connection");
            let due = if c.closed {
                c.queue.len()
            } else {
                c.queue.iter().take_while(|r| r.0 <= tick).count()
            };
            records.extend(c.queue.drain(..due).map(|r| r.1));
        }
        // A bound connection whose disconnect just drained is gone from the gateway.
        self.conns.retain(|_, c| !(c.closed && c.player != 0));
        records
    }
}

/// One socket's view of its item containers, by `SlotDelta::container`.
#[derive(Default)]
pub struct Sent(BTreeMap<i64, (u32, BTreeMap<u32, SlotItem>)>);

impl Sent {
    /// Narrows each `reset` delta to the slots that changed since this socket's last frame;
    /// the first one per container (or one with a new capacity) goes out whole. Drops deltas
    /// left empty.
    pub fn narrow(&mut self, deltas: &mut Vec<SlotDelta>) {
        for d in deltas.iter_mut() {
            let next: BTreeMap<u32, SlotItem> =
                d.slots.iter().map(|s| (s.slot, s.clone())).collect();
            match self.0.get_mut(&d.container) {
                Some((cap, slots)) if !d.reset => {
                    for s in &d.slots {
                        slots.insert(s.slot, s.clone());
                    }
                    *cap = (*cap).max(d.capacity);
                }
                Some((cap, slots)) if *cap == d.capacity => {
                    let mut changed: Vec<SlotItem> = next
                        .values()
                        .filter(|s| slots.get(&s.slot) != Some(*s))
                        .cloned()
                        .collect();
                    changed.extend(slots.keys().filter(|k| !next.contains_key(k)).map(|&slot| {
                        SlotItem {
                            slot,
                            item_id: -1,
                            quantity: 0,
                            placeholder: false,
                            tab: None,
                        }
                    }));
                    changed.sort_by_key(|s| s.slot);
                    d.reset = false;
                    d.slots = changed;
                    *slots = next;
                }
                _ => {
                    self.0.insert(d.container, (d.capacity, next));
                }
            }
        }
        deltas.retain(|d| d.reset || !d.slots.is_empty());
    }

    pub fn clear(&mut self) {
        self.0.clear();
    }
}
