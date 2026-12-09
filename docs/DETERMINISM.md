# Determinism contract

Status: implemented by the Rust engine: `kit-core` (journal, seed, RNG, canonical time), `kit-sim` (the tick and the state root), `kit-content` (the QuickJS sandbox) and `kit-server` (the gateway, the tick thread and the validator). The TypeScript server that first implemented it is deleted; the RNG and the record encoding stay bit-for-bit with it (the differential fixtures replay its converted journals, section 2). Where this file and the code disagree, the code is a bug.

A world tick is a function of the world state before the tick, the tick's journaled inputs and the tick's seed. Nothing else may steer it: no wall clock, no OS randomness, no socket state, no storage I/O outcome.

## 1. World tick and canonical time

- Each world has a row in `world_state` (SQLite, kit-server's `SqliteStore`): `world_id TEXT PRIMARY KEY, tick INTEGER, genesis_ms INTEGER, secret BLOB(32), tick_ms INTEGER DEFAULT 600`.
- The world id is the gamemode id (one world per gamemode database).
- The row is created once: `tick = 0`, `genesis_ms` = the wall clock in milliseconds, `secret` = 32 bytes from the OS CSPRNG, `tick_ms` from the pack's `rules.tickMs` (600 when absent). The clock and the CSPRNG are the only wall-clock read and the only OS randomness in the world's lifetime. None of the four is ever changed: a world keeps the cadence it was born with even if the pack later declares another.
- `tick` is the last journaled tick. After a restart the next tick is `tick + 1`. Downtime does not advance ticks.
- Canonical time: `T(t) = genesis_ms + tick_ms * t`. Vanilla is `tick_ms = 600` (`kit_core::DEFAULT_TICK_MS`); replay fixtures carry it as `tickMs` (600 when absent). kit-server paces wall-clock ticks at the same `tick_ms` and sends it to clients in the `welcome` frame, which drives their interpolation.
- `tick_ms` enters the state root only when it is not 600, so vanilla roots are unchanged.
- Steps per tick are rules too (`rules.movement`, walk 1 and run 2 in vanilla). A frame of more than two steps is sent in player and NPC sync as a teleport, since the 4-bit run code carries only two-tile deltas.
- Inside tick `t`, `TickContext.time` is `T(t)` for the whole tick; in the sandbox `Date.now()` and `new Date()` read it (`kit-content/src/prelude.js`).
- The tick thread (`Engine::run`, `kit-server/src/tick.rs`) never skips a tick. Each tick is due `tick_ms` after the last one was due; when behind schedule the next one runs at once, so a late tick runs late. The gateway's socket tasks only queue into the gate; the tick takes the queue once, at its start (`Gate::drain`).
- A tick error (`World::tick` returns `Err`, a journal or state root write fails) stops the tick thread and the world halts; it never skips the tick and goes on.

## 2. Inputs, inputsRoot and seed

The inputs of tick `t` are the operator requests queued for it (`operator_requests`), a disconnect for each session a resumed world holds no socket for (first tick only), and every record the gate (`kit-server/src/gate.rs`) has due when tick `t` starts, as one ordered list of records.

### Record encoding

Each record is

```
u8 kind ‖ u32be playerId ‖ u32be length ‖ bytes[length]
```

and the tick's payload is the concatenation of its records in drain order (an empty tick has an empty payload).

| kind | name | playerId | bytes |
|---|---|---|---|
| 0 | client envelope | the connection's player id, or 0 if it has none yet | the raw WebSocket message as received: a protocol v2 `Upstream::Envelope` (`engine/kit-protocol/src/wire.rs`) |
| 1 | world entry | 0 | `u8 n ‖ name[n] ‖ frame`: the authenticated display name (UTF-8, at most 255 bytes) and the raw `Upstream::Handshake` message |
| 2 | disconnect | the connection's player id | empty |
| 3 | operator | 0 | an off-world operator record (`kit-server operator`): JSON `{ operator, rank, action, save? }`; `action` is a `kit_protocol::wire::OperatorAction` (mute, unmute, kick, ban, teleport-to, `restore_item`, `rollback`); a rollback carries the save it writes, which the console read from the latest snapshot at or before its tick |

A frame record with player id 0 belongs to the closest preceding world entry in the same payload (envelopes that arrived behind a queued handshake).

The record encoding is unchanged from protocol v1; only the frame bytes changed (v1 frames were custom-dialect or OSRS client packets). Journals written by a v1 server do not replay on a v2 engine; the differential tests convert their v1 fixture journals to envelopes and keep each tick's journaled inputs root, so seeds are unchanged.

An envelope drains in the first tick at or after its `targetTick` (the gateway holds earlier arrivals; one held envelope holds back the connection's later ones, FIFO). Inside the tick the engine runs an envelope only if its `seq` is above the last seq the session ran, and answers every envelope with a receipt (accepted, or rejected with a reason) in the player's frame.

### Order

1. Operator records first, then the resumed world's disconnects, then the gate's: connections with no player (id 0, world entries) first, in arrival order of their first queued input, then connections by player id ascending.
2. Within a connection, records are FIFO in arrival order, and an envelope held for a later tick holds back the ones behind it. A disconnect is always the connection's last record, and a closed connection drains everything it has queued.

Arrival order across different connections is not deterministic, which is why it is captured in the journal rather than recomputed.

### Root and seed

`payload(t)` is the tick's payload as stored, with personal records sealed (section 8). Before sealing every stored payload was plain, so the same formula covers old and new journals.

```
inputsRoot(t) = SHA-256(payload(t))
seed(t)       = u32be(SHA-256(secret ‖ u64be(t) ‖ inputsRoot(t))[0..4])
```

### Tick runtime

Tick `t` runs with `TickContext::timed(genesis_ms, tick_ms, t, secret, inputsRoot(t))` (`kit-core/src/tick.rs`), passed explicitly with no globals: Mulberry32 seeded with `seed(t)` (`kit_core::Mulberry32`) is the only random source, and `T(t)` is the only clock. In the sandbox `Math.random` draws from the same stream and `Date` reads `T(t)`. Mulberry32, bit-for-bit with the deleted TypeScript server's `createReplayRuntime`:

```
state = (state + 0x6d2b79f5) >>> 0
v = imul(state ^ (state >>> 15), state | 1)
v ^= v + imul(v ^ (v >>> 7), v | 61)
return ((v ^ (v >>> 14)) >>> 0) / 2^32
```

`Mulberry32::int(n)` draws a `u32` and rejects values at or above `floor(2^32 / n) * n` before taking `value % n`; `random()` is `u32 / 2^32`.

### Outside a tick

Pack registration and a content epoch's reattach run outside any journaled tick, with the context of the boot (or snapshot) tick over no inputs: `TickContext::timed(genesis_ms, tick_ms, tick, secret, inputsRoot([]))` (`kit-server/src/boot.rs`). So they draw from a fixed stream and read a fixed time, and every runner that loads the same pack at the same tick does the same. Outside the simulation, `Shared::now` is the canonical time of the most recently started tick. The sandbox has no other clock or random source: the prelude replaces `Math.random` and `Date`, timers fire only when the host drains them inside the same call, and pending promise jobs run to completion before a call returns.

## 3. Inputs are the only way into the world

- A socket message only enqueues (`kit-server/src/net.rs` into the gate). Before a connection has a player, only `login` and `handshake` frames are accepted; other frames are ignored.
- `login` is authentication, not world state: it runs on arrival, outside the tick (`kit-server/src/auth.rs`), and only writes the login reservation (wall clock, `gate::RESERVATION`).
- `handshake` on arrival checks the reservation (wall clock) and, if valid, enqueues a world entry carrying the authenticated name, rank and account id (`Gate::handshake`); the reservation is then held until the player leaves the world. Without a valid reservation the socket is closed and nothing reaches the world.
- The world entry runs in the drain: player creation or orphan reconnect, loading the save, appearance, interfaces, `player:login`.
- A socket close for a connection with a player enqueues a disconnect record (`Gate::close`). Interface cleanup, trade cancellation, orphaning, the save and removal all run when the tick executes it. A connection without a player is dropped on close, together with any queued world entry; one whose entry is already running gets its disconnect queued when the entry binds.
- The `appearance` intent is accepted only while the player is on the character design screen (`accountStage === 0`).
- The cap is 30 envelope records queued per connection (`gate::MAX_FRAMES_PER_TICK`); an envelope targeting more than 50 ticks ahead (`MAX_TARGET_AHEAD`) is dropped the same way. Further frames are dropped before they are journaled and counted (`Gate::dropped_frames`). World entries and disconnects are never dropped.
- Session boundary: once an input in this tick ends the session (an accepted logout, a kick or ban, its disconnect), the player's remaining frame records in this tick are skipped (they stay in the journal; `client_input` in `kit-sim/src/phases.rs`). Its disconnect record still runs. Socket state is never consulted: an accepted logout closes the socket after the tick's frame, and that close queues the disconnect for a later tick.

## 4. No mid-tick yields

A tick runs synchronously from drain to broadcast: `World::tick` (`kit-sim/src/phases.rs`) is plain Rust with no async, I/O or locks, and every content call into the sandbox returns only after its promise jobs and timers have run (`kit-content`), so nothing a tick starts finishes in a later tick or outside one.

## 5. Iteration order

Every tick phase that walks players to mutate state walks them by ascending player id (`World.players` is a `BTreeMap`), or by PID where the phase is defined by PID (the PID shuffle draws from the tick's stream). World state maps are `BTreeMap`s, which the state root's `Debug` dumps rely on too; the per-recipient sync sessions, outside the root (section 9), are the exception and only shape outbound bytes. Content registers in the pack's load order, which build-pack fixes in the bundle.

## 6. Journal

`journal (world_id, tick, inputs_root, payload, state_root)`, primary key `(world_id, tick)`, append-only; `payload` is the stored (possibly sealed, section 8) payload; `state_root` is written after the tick runs (and rewritten when a later epoch reruns the tick, section 9). Before executing tick `t` the tick thread writes the row for `t` (payload = exactly the bytes hashed for `inputsRoot`) and sets `world_state.tick = t`, in one transaction (`SqliteStore::append_sealed`). A tick is journaled before it runs; a crash inside tick `t` reruns it from the latest snapshot at boot (section 9). If the journal write fails the tick does not run and the world halts.

## 7. Persistence inside the tick

Durable writes are side outputs. The tick writes only to its runner's in-memory store (`MemStore`, which cannot fail); the validator persists what it confirmed. A storage failure never changes the tick's control flow:

- Player saves (logout, orphan expiry, disconnect): the tick writes them to the runner's in-memory store and never reads the outcome, so an accepted logout closes its socket whatever the save did. The validator persists them to SQLite after it confirms the tick; a failed write stops the validator, which halts the world.
- Actor combat-reset and teleport invalidation generations survive account saves as `lifeGeneration` and `teleportGeneration`. This keeps saved effects bound to the same revision across hydration, while later combat resets/travel still invalidate them. Completed respawn advances the public combat-reset generation once and clears the content target, matching the native fighter reset. Zero generations are omitted for legacy save compatibility; missing, negative, nonintegral or unsafe incoming counters normalize to zero. Session identities and action ownership remain world-scoped.
- Native health-recovery deadlines and reset identities participate in the world root and checkpoints. Game policies can anchor resets to the original membership-change tick rather than the later observation tick. Status change/activation history is world-scoped; account saves omit it. The SDK can observe the last activation after removal without treating unrelated statuses as changes.
- Trade escrow is world state (`World.trades`, in the root and the snapshot), not a table: a cancel or logout returns the items in the tick, and a save made mid-trade holds the escrowed items as a cancel would return them.
- Friends chat and social lists are world state too; they reach SQLite inside the saves the validator persists. A social action naming an offline account reads that account's save from the same in-memory store.
- A failed validator write (`put_validated`) stops the validator, and the tick thread halts the world on its next verdict wait.

## 8. Sealed records (erasure)

Client envelopes and world entries are personal (chat, names, everything a player did), so the journal stores them sealed with a key per account. Erasing the account destroys the key; the stored bytes and every root stay as they were.

- A sealed record is `u8 (kind | 0x80) ‖ u32be playerId ‖ u32be length ‖ u32be keyId ‖ ciphertext`. The engine seals kind 0 and kind 1 records it can attribute to an account: the player's account, the closest preceding world entry's for a player id 0 envelope, the entry's own name for a world entry. Disconnects and operator records stay plain.
- Keys: `journal_keys(id INTEGER PRIMARY KEY AUTOINCREMENT, account TEXT UNIQUE, key BLOB(32), last_tick INTEGER)`, one random key per account (`account_key(name)`, later the stable account id), made the first time the account seals a record, outside the simulation (OS randomness, like the world secret). `last_tick` is the last tick it sealed.
- Cipher: ChaCha20-Poly1305 (RustCrypto). The record key is HKDF-SHA256(salt = world id, ikm = account key, info = `kit-journal record key v1`). The nonce is `u64be tick ‖ u32be record index`, unique per key since a tick journals once. The associated data is world id ‖ tick ‖ index ‖ kind byte ‖ player id ‖ key id, so a record moved, renumbered or rekeyed fails to open. Sealing is deterministic: the same records and keys give the same bytes.
- `inputsRoot` hashes the stored (sealed) payload, so the seed depends on the ciphertext, which nobody without the key can predict either. The validator replays the plaintext the live world journaled; a rebuild or restart reads the journal and opens each sealed record with its key.
- Decoding is backward compatible: an old payload has no kind byte with the high bit set, so it decodes as plain records with the same root as before.
- Erasure (`kit-server operator erase <account>`) deletes the key row. It is refused while the key sealed a record after the latest snapshot: every rebuild and restart replays from the latest snapshot (section 9), so none of them ever needs an erased key. An audit that replays older epochs stops at the first erased record (`JournalError::Erased`). Erasure covers the journal only; saves and snapshots carry the account's game state, not its chat.

## 9. Snapshots and content epochs

The content sandbox (QuickJS closures, generators, Runic trees) cannot be serialized, so a mid-run start is a new content epoch: a world snapshot plus a freshly loaded sandbox.

- Snapshot (`World::snapshot`, kit-sim `snapshot.rs`): everything a tick reads that the pack and the cache do not fix (players, NPCs, combat, ground, collision overlays, deaths, trades, friends chat, the whole `ContentState`), the store's saves as of that tick, and the sandbox's handle counters, as zlib-compressed JSON. It restores onto a freshly built world, which keeps rules, static collision and item definitions. Restoring is exact: every state root area but the sandbox matches.
- Epoch start (`Genesis::resume`): load the pack into a fresh sandbox on a fresh world (load is deterministic, so every handle the load made means the same as before), restore the snapshot, drop subscriptions and walk-to callbacks on handles the old sandbox made after its load, continue the old sandbox's handle counters (a stale handle names nothing rather than a new function, binding or script), emit `world:reattach` once after restoration (even for an empty world) so shared declarations can reclaim saved ownership, then reattach every player in the world: their scheduled tasks and queue end, their interfaces close silently, and content sees `player:reattach` (never a second `player:login`, so login side effects such as welcome messages and counters do not repeat). Runic remounts player trees on it (an `<npc>` rune adopts the NPC of its type the snapshot kept for that player at its spawn tile instead of spawning another; `<loc>` swaps are keyed by tile, so a remount rewrites the same one), and content that keeps sandbox-local tracking (known players, timers) rebuilds it there. Everything is a function of the snapshot and the pack, so the live world, the validator and any replayer start an epoch identically.
- Checkpoints: the validator writes a checkpoint row every 100 ticks with its world's snapshot (`checkpoints.snapshot`); the newest four keep their snapshots (`SNAPSHOTS_KEPT`), older rows keep only their root. Each snapshot carries every save, so the bound keeps the database small.
- Save history: every save the validator persists is also appended to `save_history(world_id, account, tick, state_json)`, the newest 64 per account (`SAVES_KEPT`). An operator rollback (`kit-server operator rollback <account> <tick>`) takes the account's latest save at or before the tick from it, else from the latest kept snapshot. A new epoch drops checkpoints and save history after its start, since it rewrites those ticks.
- Epochs (`epochs(id, world_id, start_tick, pack, reason, snapshot)`): epoch `e` runs ticks `start_e + 1 ..= start_{e+1}` from its snapshot with its pack. `reason` is `boot`, `rebuild` or `upgrade`. A later epoch may start before an earlier one's last journaled tick; it replaces those ticks from its start on (their state roots are rewritten).
- Packs (`packs(id, bundle, manifest, data)`): every pack a world ran, by `<contentHash>:<dataHash>`, with its content data (zlib JSON). A replay loads each epoch's pack (`kit_server::audit::verify`), so a pack upgrade is a new epoch.
- Authored NPC spawns: snapshots retain the authored spawn baseline separately from live NPC state. Restore compares that baseline with the new pack: unchanged spawns retain their live state (including death/respawn state); added, changed and removed spawns are reconciled. A newly authored ID that already belongs to a runtime NPC fails restore. Older snapshots lack the baseline: only matching authored IDs without content NPC metadata can be adopted, while unclassified old IDs remain untouched. Keep authored instance IDs stable across edits; changing their ordering is a content migration, not a harmless serialization change.
- Boot: the world resumes from its latest snapshot as a `boot` epoch, then reruns the journal after it (ticks a crash left unvalidated) before taking input. A world without a snapshot (new, or journaled before snapshots) starts fresh from its saves at its last tick. The first tick journals a disconnect for every player the resumed world holds a session for, since no socket holds it any more.
- Upgrade: `kit-server operator upgrade <pack.js>` stores the pack and queues it; at its next tick boundary the running world waits for the validator to catch up, then resumes its own snapshot on the new pack as an `upgrade` epoch (the validator does the same and writes a checkpoint there, so later rebuilds start on the new pack). Players stay connected and get their login snapshots again. A pack that fails to load leaves the world on its old one. The server prints a JSON line on stdout either way (`{"event":"upgraded","pack":...,"tick":...}` or `{"event":"upgrade_refused","pack":...,"error":...}`), which tools wait for.
- Rebuild: on a validator mismatch at tick `m`, both the live world and the validator resume from the latest snapshot before `m` as a `rebuild` epoch and rerun the journal after it. The cost is one pack load, one restore and at most the checkpoint cadence plus the validator's lag in traced ticks, whatever the uptime. A second mismatch at the same tick from the same snapshot halts the world: the engine is not deterministic. Each connected client then gets its login snapshots (skills, inventory, animations) whole, and keeps its player and NPC sync sessions (below).
- Sync sessions: each player's player and NPC sync sessions (`PlayerSyncSession`, `NpcSyncSession`) are outside the root and the snapshot, by decision. They never steer a tick: they hold what that recipient's client was sent, so they only shape outbound bytes, and the validator's copies (which send nothing) may differ from the live world's. A rebuild moves the live sessions onto the rebuilt world's players, since the client still holds what the diverged world sent it; a boot epoch starts them empty, since its first tick disconnects every resumed session; a world entry resets them (`resetClientBaseline`).
- Module state: JS module and closure state is outside the root and does not survive an epoch. Content keeps game state in host state: `player.state` (saved; session keys from the OSRS game's `kit/src/sessionState.ts` are cleared at logout), `world.state` (world key/value state in the snapshot, never saved), props, timers and the host stores. build-pack fails (`packages/kit/scripts/module-state.ts`) on module-scope `let`/`var`, on module-scope containers a function mutates (in its module or through an import), on factory closure state (a function returning a closure or object whose locals a retained nested function mutates), on Runic component state a handler writes (`ref.current = x`, a mutator on a ref'd or `useState` container, a state setter call; render-time writes are scratch), and on class fields written after construction. A binding (or a whole class) may stay with a reason: `module-state: load (...)` for tables written only while the pack loads (registries, caches of pack data), `module-state: sandbox (...)` for sandbox-only values (callbacks, script tasks, entity views, same-tick dedupes) whose host counterpart the epoch ends anyway, `module-state: derived (...)` for values a fresh sandbox recomputes from host state. Runic keeps component state in host state with `useWorldState`/`useWorldRef` (`world.state`) and `usePlayerState`/`usePlayerRef` (`player.state`, usually a session key); `world.state` hooks re-read every tick, since the pack mounts its world trees before the snapshot is restored. Shop stock is world state (`shop.<id>`), shop and reclaim sessions are player session state. Reattach closes dialogs and screens silently, so their continuations (a dialogue follow-up, a bank PIN screen) end with the old sandbox; the conversation guard does not block the next Talk-to.

## Known limits

- The saves read in a tick (at world entry) are world state: the runner's in-memory store, which every snapshot carries (section 9), so replays never read SQLite in a tick.
- One world-wide stream per tick, by decision: an extra draw anywhere shifts only the later draws in the same tick, and the stream restarts from `seed(t+1)` on the next tick.
- Timestamp columns written for operators (`updated_at`, `created_at`) use the wall clock and are never read by the simulation.
