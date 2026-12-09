# Runic Next: the tick, the journal and the engine

Status: accepted 2026-10-21 (revision 3); phases 0 to 4 implemented 2026-10-22 on branch `claude/runic-engine`. Built from six surveys of this repo (wire, tick and determinism, state and persistence, client, interfaces) and one external research pass. File references are to this branch.

Revision 2 changes the frame: this is a design for a **normal backend that works**, with a Rust engine and a declarative RPG kit. A blockchain is a later drop-in replacement behind a few ports, not something this version is shaped around.

## 1. The thesis

The goal: an infinitely extensible pattern for point-and-click RPGs. The OSRS clone is one game on it; any other, down to a point-and-click Minecraft with its own renderer and assets, should fit without forking the engine (BACKLOG CLI-19, ENG-72 to ENG-76).

The world is a function.

```
step(state(t), inputs(t), seed(t)) -> state(t+1), outputs(t)
```

- **The tick stays.** It is the unit of everything: input, simulation, persistence, replay, validation. Tick `t` has a canonical time `genesis + t * 600 ms`; the wall clock only decides *when* to run the next tick, never *what* happens in it.
- **The engine is Rust.** One deterministic crate set runs the world. The same code runs in the server, in a validator process, in tests, and (compiled to WASM) in the browser.
- **Content is data.** Runic stays the authoring layer: content is written as TypeScript/JSX components and compiled to a declarative **content pack** the engine loads. The OSRS rebuild becomes one content pack; a new game with its own IP is another. That is the RPG kit.
- **Authority comes from the journal.** The server keeps an ordered journal of every tick's inputs and seed. Any process holding the journal and the engine version can recompute every state. The live server is the first runner of `step`, not the source of truth.
- **Validation is accountable and binding.** Accountable: every tick has a state root, and a validator that recomputes a different root names the exact tick and phase. Binding: when the validator and the live server disagree, the journal-derived state wins and the live state is corrected. In this version both happen inside our own infrastructure; nothing about them needs a chain.
- **The chain is a later adapter.** Storage, identity and item ownership sit behind ports. Today they are a database, sessions and rows. Later they can be contracts, wallets, ERC-6551 token-bound accounts for characters and NFTs for items, which gives trustless exits because players own the accounts. Choices made now (integer math, deterministic `step`, bounded per-tick work, a Rust engine) keep the option of running or proving the simulation on an EVM chain open, without designing for it.

## 2. Where we stand

Phases 0 to 4 of the design below are implemented. The TypeScript server the original findings surveyed is deleted, and the Rust engine in `engine/` runs the world: [engine/README.md](../engine/README.md) lists the crates and what each owns, and [BACKLOG.md](BACKLOG.md) tracks what is left.

## 3. The target architecture

```mermaid
flowchart LR
  subgraph Authoring["Authoring (TypeScript)"]
    RC["Runic components<br/>quests, skills, NPCs, UI"]
    CC["Content compiler"]
  end
  PK[("Content pack<br/>versioned, hashed")]
  subgraph Server["World server (Rust)"]
    GW["Gateway<br/>sessions, intents"]
    SQ["Sequencer<br/>orders inputs per tick"]
    EN["engine::step"]
    FR["Frame builder<br/>one frame per player per tick"]
  end
  J[("Journal<br/>inputs + seeds")]
  VA["Validator<br/>same engine, same journal"]
  subgraph Ports["Ports (swappable)"]
    ST["Store<br/>Postgres or SQLite"]
    ID["Identity<br/>accounts, sessions"]
    AS["Assets<br/>item ownership"]
  end
  CL["Client (TypeScript)<br/>renderer, CS2, React UI,<br/>engine.wasm for prediction"]

  RC --> CC --> PK --> EN
  CL -- "intents" --> GW --> SQ --> J --> EN
  EN --> FR -- "frames" --> CL
  J --> VA
  VA -- "root mismatch: correct" --> EN
  EN <--> ST
  GW <--> ID
  EN <--> AS
```

### 3.1 The engine (Rust)

A workspace of crates with no I/O in the simulation path:

| Crate | Owns |
|---|---|
| `kit-core` | world state, the tick pipeline, the scheduler, the per-tick seeded RNG, canonical serialization and state roots |
| `kit-world` | maps, collision, pathfinding, movement, zones, instances |
| `kit-combat` | the combat rules, driven by content data (formulas, styles, special attacks as content) |
| `kit-items` | inventories, banks, equipment, item instance state |
| `kit-content` | the content pack loader and the interpreter for its declarative IR (section 3.2) |
| `kit-protocol` | the wire schema and codecs, generated for Rust and TypeScript (section 3.4) |
| `kit-cache` | the cache format adapter and its dat2 reader; a new IP ships its own dat2 cache (CACHE-AUTHORING.md) |
| `kit-server` | gateway, sequencer, journal, frame builder, ports; the only crate that does I/O |

Rules for the simulation crates:

- **Deterministic by construction.** Integer math by default. Plain IEEE-754 `f64` arithmetic (add, subtract, multiply, divide, floor) is allowed where the rules need it, because it is bit-identical in V8 and Rust; transcendental functions (`sin`, `cos`, `atan2`, `hypot`, `pow`) are banned and replaced by fixed-point tables, `BTreeMap` or sorted iteration wherever order matters, no wall clock, no OS randomness, no threads inside `step`.
- **Content-agnostic.** The engine does not know what Mining or a rune scimitar is. Skills, items, NPCs, XP tables, combat formulas and interfaces are content. Today 49 engine files name OSRS skill ids directly; that knowledge moves into the OSRS content pack.
- **Bounded work per tick.** Fixed caps on inputs per connection (30), pathfinding steps, players (2047) and live NPCs (65534, the client's NPC index space); NPCs take turns only near a player, ground stacks are capped per chunk, and every content call runs on a fuel budget, so the cost of one tick has a known ceiling. This keeps the engine predictable today and leaves the door open to running it somewhere metered later.
- **`no_std`-friendly core.** The simulation crates compile to `wasm32` for the browser and validators without the server's I/O stack.

### 3.2 Content: Runic compiles to a content pack

Runic stays TypeScript, so content authors keep JSX, hooks and the primitives built on this branch. What changes is where it runs: instead of mounting React inside the server process, a **content compiler** renders every component tree once and emits a declarative pack:

| Runic today | In the pack |
|---|---|
| `<loc>`, `<npc>`, `<item>`, `<obj>` bindings with ops | binding tables keyed by entity and op |
| `<Dialogue>`, `<Say>`, `<Options>`, `<Stage>` | dialogue graphs with stage guards |
| `check` / `enforce` requirements | requirement expressions |
| `defineTimedEffect` | effect definitions (duration, varbit, pulse, end rules) |
| `usePeriodicEffect` | repeating simulation clocks, eligibility and pulse policies |
| `<GatheringLoop>`, `useDepletion` | gathering node definitions |
| `production`, `makeX` | recipes and Make-X menus |
| `useQuestStage`, `<QuestNpc>`, `<Area>` | quest stage machines, scoped spawns, zones |
| `<interface>`, `<component>` | interface trees with declared inputs |

Content keeps running as written. The content pack is an esbuild bundle of the gamemode code, Runic and React, plus a manifest (content hash, engine API version) and the data files. The Rust engine runs the bundle inside an embedded QuickJS sandbox (`rquickjs`):

- **Host API only.** Content imports nothing from the engine's internals; it imports `@runic/kit`, a typed host API covering what content uses today (about 213 player members and 175 service methods, measured). The TypeScript engine implements it first, the Rust engine later, so the same pack runs on both.
- **Deterministic shims.** No `Date`, no `Math.random` (both route to the tick runtime), `setTimeout` queues callbacks that the host drains inside the same flush (React's scheduler needs it), no microtask or timer runs outside the tick.
- **Fuel and memory limits.** An interrupt handler counts work and aborts a script that runs past its budget; the runtime has a memory cap. A script has no I/O and no access outside its arguments and the host API.
- **Spike result:** React and `react-reconciler` load and render inside QuickJS from Rust with these shims; load plus a full render of a 500 KB bundle took 12 ms.

As content moves onto the primitives it becomes declarative data the engine can read without running scripts; scripts remain the escape hatch, counted and shrinking.

### 3.3 Migration: cut over, then catch up on parity

The TypeScript engine is removed, not kept running. The order is architecture first, parity second:

1. Build the Rust server end to end (gateway, sessions, journal, store, tick, content sandbox) so the existing TypeScript client connects to it.
2. Convert content to the `@runic/kit` API and run it as a pack in the Rust sandbox. Content typechecks against the kit, not against the old engine.
3. Delete the TypeScript engine (`apps/server/src` and its tests). Git history keeps it. Done: `apps/server` is gone; content lives in `content/` (gamemodes, extrascripts, data), the cache in `caches/`, and the tables the TypeScript server derived are frozen in the OSRS game's `data/engine`.
4. Catch up on parity afterwards, feature by feature, with Rust tests and end-to-end scenarios through the Rust server. The differential fixtures already recorded from the TypeScript server stay as regression tests for the subsystems they cover.

### 3.4 The wire

One schema in `kit-protocol`, generated codecs for both ends, replacing today's three-way split between packet ids, hand-written codecs and TypeScript unions (and the drift that comes with it).

**Client to server: tick-targeted intents.**

```ts
type Envelope = {
  targetTick: number;      // earliest tick this may apply to
  seq: number;             // per session, gapless
  intents: Intent[];
};
type Intent =
  | { kind: "move"; to: Tile; run?: boolean }
  | { kind: "op"; target: EntityRef; op: 1 | 2 | 3 | 4 | 5 }   // op number; the label comes from content data
  | { kind: "use"; slot: number; item: number; on: EntityRef | SlotRef }
  | { kind: "ui"; widget: number; op: number; slot?: number }     // checked against the open interface tree
  | { kind: "resume"; prompt: PromptId; value: number | string }  // tied to the prompt that was shown
  | { kind: "pref"; key: PreferenceKey; value: number }           // replaces VARP_TRANSMIT with an enumerated domain
  | { kind: "chat"; channel: Channel; text: string }
  | { kind: "logout" };
```

The session is authenticated once at connect; envelopes ride that session. Signing individual envelopes is a later concern for the identity port, not part of this protocol.

**Server to client: one atomic frame per tick.**

```ts
type Frame = {
  tick: number;
  actors: Uint8Array;        // player and NPC info bitstreams: keep, they are compact
  vars: VarDelta[];
  inventories: SlotDelta[];  // slot deltas, not 28-slot snapshots
  ui: InterfaceDiff[];       // from the declarative interface tree
  world: WorldDelta[];       // locs, ground items, projectiles, sounds
  chat: ChatLine[];
  receipts: IntentReceipt[]; // accepted or rejected, with a reason, per envelope seq
};
```

Fixed on the way: 64-bit time fields (today `TICK.time` is truncated to 32 bits and read back signed, which silently stops clock sync for half of every 49.7-day cycle); `SPELL_RESULT` no longer goes to every player; `LOC_CHANGE` is scoped by distance; prayers stop travelling as comma-joined names; `GAMEMODE_DATA` JSON becomes the content pack.

Status (protocol v2): implemented. The schema is `engine/kit-protocol/src/wire.rs` (Rust types with their serde shape); its `build.rs` generates the Rust `Wire` codecs and `packages/protocol/wire.ts` (types, encoders and decoders that produce the serde JSON shape) over `packages/protocol/wireRuntime.ts`. Every WebSocket message is one `Upstream` (hello, login, handshake, envelope) or `Downstream` (welcome, login response, frame) value. Frames carry `vars`, `ui`, `world`, `chat` and `events` as lists of `ServerMessage`, `inventories` as `SlotDelta` (the gateway narrows each container to the slots its socket has not seen) and `receipts` per envelope. `pref` sets only the pack's declared preferences (`preferences.json`: a varp and the bits the client owns). A prompt a script opens is announced with its id (`prompt`), and the client's `resume` names it, so a reply to a replaced prompt is refused; 0 answers a client-side dialog. Loc changes are zone state: a player whose view takes in an 8x8 zone they have not seen at its current revision (login, walking, teleport, a level or world view change) gets `zone_reset` and the zone's current locs (`engine/kit-sim/src/zones.rs`).

### 3.5 Sequencer, journal and validator

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant G as Gateway
  participant S as Sequencer
  participant E as engine::step
  participant J as Journal
  participant V as Validator
  C->>G: Envelope{targetTick t, seq, intents}
  Note over G: session check, seq check, rate cap
  G->>S: intents for tick t
  Note over S: order by player id, then seq
  S->>J: inputs(t), seed(t)
  S->>E: step(state, inputs, seed)
  E-->>C: Frame{tick t, receipts, deltas}
  E->>J: stateRoot(t)
  J->>V: inputs(t), seed(t), stateRoot(t)
  V->>V: step again, compare roots
  alt roots differ
    V-->>S: halt at t, rebuild from journal
  end
```

- **Ordering rule:** intents for tick `t` are ordered by player id, then `seq`. That is what `ClientInputService.drain` does today, written down as part of the engine version.
- **Seed:** `seed(t) = H(worldSecret, t, inputsRoot(t))`, kept server-side and journaled; the tick's single RNG stream restarts from it every tick, so an extra roll can only shift later rolls within the same tick (today one stream runs for the life of the process). Players cannot predict rolls because `worldSecret` never leaves the server; a public randomness beacon can replace it later without changing the engine. The exact encoding is in `docs/DETERMINISM.md`.
- **Accountable:** the validator recomputes each tick from the journal and compares state roots. A mismatch names the tick; bisection over phases names the subsystem.
- **Binding:** on a mismatch the world halts at that tick and rebuilds from the journal. The journal plus the engine version is the truth; the live process is disposable. Persistence writes only checkpoints the validator has confirmed.
- **Operator actions** (bans, mutes, rollbacks, item restores) are journal inputs with an operator identity, so they are recorded and replayable rather than direct database edits.

### 3.6 Interfaces on both sides of the wire

The interface layer is the last imperative surface, and it is where the client/server split shows.

- **Server-side (engine):** which interfaces are mounted per slot (modal, chatbox, side modal, overlay, top level), every game value shown, the **inputs each interface accepts**, and their handlers. One tree per player replaces the four trackers and the per-feature session maps found today.
- **Input contracts:** every `ui` and `resume` intent is checked against the mounted tree's declared inputs before any handler runs. A prompt has an id, and its reply goes to that prompt only. This closes the trust gaps the TypeScript server had (client-chosen interfaces, options and prompt replies) as a side effect of being declarative.
- **The diff:** each player's interface tree diffs against the last frame's: mount becomes `open_sub` with inline vars and ordered pre/post scripts; a changed component prop becomes only that `set_*`; unmount becomes `close_sub`. One ordered stream; reconnect replays the snapshot, not the history.
- **Client-side:** cache groups keep their CS2. A small adapter per group turns props into the script calls and orderings hand-written on the server today. Custom groups use a typed widget schema from `kit-protocol`, and non-canvas panels render in React from frame data. The GL widget layer, the world menu, CS2 and the React shell share one typed `uiBridge` (`apps/client/ui/UiBridge.ts`); the old `canvas.__ui` bag is gone.
- **First slice: `<MakeX>`,** one component with a declared resume input, replacing three implementations (the dialog handler's `openSkillMulti`, the production primitive's `makeX`, and the bolt-enchant clone).

### 3.7 State and the ports

| Class | Examples | Lives in |
|---|---|---|
| Durable, owned | characters, inventory, equipment, bank, item charges, XP, quest completion, collection log | engine state, persisted at validated checkpoints through the **Store** and **Assets** ports |
| Durable, settings | appearance, settings varps, bank layout, friends lists | Store port |
| Simulation | position, HP, energy, NPCs, ground items, shops, locs, timers | engine state only; rebuilt by replay |

The ports, with today's implementation and the later drop-in:

| Port | Now | Later (optional) |
|---|---|---|
| Store | one SQLite database for all worlds; checkpoint plus journal tail | contract storage or a rollup's state |
| Identity | account id plus display name, password or OAuth, session tokens | wallet signatures; characters as ERC-6551 token-bound accounts |
| Assets | item rows owned by a character | NFTs held by the character's token-bound account |
| Journal | append-only file or table | data availability layer |
| Seed | server secret | public beacon or VRF |

Things to fix now because every later step depends on them:

- **A single write path.** About 1,000 sites mutate state directly today. In the Rust engine every mutation goes through the state crates, so the per-tick diff falls out of the design. In the TypeScript server, journal at the few choke points (inventory slots, bank, XP, varps, equipment).
- **Persistence after the tick.** `step` emits diffs; storage commits validated checkpoints between ticks. This also fixes a real duplication window: single-player saves between autosaves can persist one side of an item transfer and not the other.
- **Stable account ids.** Every account has a stable `accounts.id`; saves are keyed `#<id>` and the world entry record carries the id, so the display name is a field. Friends and ignore lists, channel owners, scene owners and group members hold the key and follow a rename (`kit-server operator rename <account> <name>`).

### 3.8 The client

The TypeScript client stays: renderer, CS2, widgets, and React for custom UI. It changes in three ways:

- It speaks the new protocol: intents out, one frame per tick in.
- It can load `engine.wasm` and run `step` for the local player as prediction (for example walking), reconciling against each frame. This is optional and cosmetic; the server never accepts results from a client.
- It loads assets through the cache adapter, so a new game ships its own assets instead of the OSRS cache.

The god object (`OsrsClient`, 7,677 lines) and the static `ClientState` globals split into domain controllers fed by frames as this happens.

## 4. Roadmap

| Phase | Goal | Work | Exit criterion |
|---|---|---|---|
| **0. Deterministic, journaled tick** (TypeScript) | The current server becomes a replayable reference | Seeded runtime per tick; canonical tick time; remove `setTimeout`/`setImmediate` from game logic; disconnect and world entry as drained inputs; remove mid-tick yields; never skip ticks; players by id; Fisher-Yates; persistence after the tick; a headless server that runs the real orchestrator; an input journal | A week of production journals replays bit-exact |
| **0.5 Close the trust gaps** | The server checks every input | Gate `DEBUG`, `TELEPORT`, `PATHFIND`; interface input contracts and prompt ids; op numbers instead of strings; appearance only on the design screen; remove default admins; session tokens instead of stored passwords; stable account ids | No client message can change state it does not own |
| **1. Content packs** | Content is data | Runic content compiler; pack format and loader; skills, items and XP tables defined by content; deterministic script sandbox for residual handlers; port more content onto the primitives | The OSRS pack loads into the TypeScript server and replays bit-exact |
| **2. Rust engine** | One deterministic engine | `kit-*` crates and the `kit-server` binary; content packs run in the sandbox; the TypeScript engine is deleted | The client plays on the Rust server; parity is caught up afterwards |
| **3. Protocol v2 and cutover** | One protocol, one engine | `kit-protocol` codecs; intents and one frame per tick; declarative interfaces starting with `<MakeX>`; typed custom widgets; client on the new protocol; retire the TypeScript engine | Live on the Rust server |
| **4. Accountable and binding** | The journal is the truth | State roots per tick; a validator process on the same journal; halt-and-rebuild on mismatch; persistence only of validated checkpoints | A deliberately corrupted live state is detected and corrected automatically |
| **5. Later: chain adapters** | Ownership on chain | Identity port to wallets and ERC-6551 character accounts; Assets port to NFTs; Store and Journal ports to contracts and a data layer; optionally the engine on a WASM-capable EVM chain | Out of scope for this version |

Phases 0 and 0.5 pay off immediately on the current server and are prerequisites for everything after them.

**Phase 4 status (2026-10-22): implemented in kit-server, exit criterion met by the OSRS game's engine tests (`validator.rs`).** Every tick journals its state root (`journal.state_root`), made of ten area roots (world, players, npcs, combat, ground, collision overlays, deaths, content players, content state, sandbox) recorded at the start of the tick and after each phase. A validator thread runs its own world and content pack from the same epoch snapshot, a few ticks behind, and compares the traces phase by phase. A mismatch names the tick, the first diverged phase (`start` means the state changed between ticks) and the areas; the tick loop halts, the live world and the validator both resume from the latest validated snapshot before that tick as a new content epoch, the live world reruns the journal after it, and the loop resumes. Only the validator writes saves: the ones its own world wrote, after each tick it confirms, with a `checkpoints` row (tick, root, world snapshot) every 100 ticks. A restart resumes from the latest snapshot plus the journal tail; the journal records which pack ran each epoch, seals personal records per account and journals operator rollbacks and item restores (DETERMINISM.md sections 8 and 9). Gaps are in BACKLOG.md (DET).

## 5. Decisions made

- Keep the 600 ms tick and make it canonical; the wall clock never enters `step`.
- The engine is Rust; the client and content authoring stay TypeScript.
- Content is a compiled, versioned pack; the engine is content-agnostic, so the kit can run new IP.
- Clients send intents, never results.
- Validation is accountable (per-tick roots, a validator process) and binding (the journal wins; halt and rebuild on mismatch).
- Storage, identity, assets, journal and seed are ports. The chain is a later adapter for those ports, and this version is not shaped around it.
- Architecture before parity: the TypeScript engine is removed once the Rust server runs; parity with it is caught up afterwards.
- Interfaces become declarative with input contracts; cache groups keep CS2, custom UI moves to typed schemas and React.

## 6. Decisions on the open questions (revision 3)

1. **Scripts are allowed.** Content logic the primitives do not cover runs as sandboxed scripts: no I/O, no wall clock, no OS randomness, fuel-metered, with access only to the engine's host API.
2. **Assets are deferred.** The engine reads assets through the `kit-cache` adapter; the OSRS dat2 format is the only implementation until new IP needs its own.
3. **One SQLite database for all worlds.** It is already in use and needs no server; every table carries a world id. Postgres stays an option behind the Store port.
4. **No production, no dual paths, architecture before parity.** The TypeScript engine is deleted once the Rust server runs; parity with it is caught up afterwards. Git history keeps it.

## 7. Immediate, low-risk work

These are bugs or hygiene today, and prerequisites for every phase:

1. Gate `DEBUG set_var` and the other debug and admin messages by permission; remove the `lol,bot` default admins.
2. Check button and resume handlers against the open interface; tie count and name replies to their prompt.
3. Replace the two chest `setTimeout` reverts and the dialogue `setImmediate` restart with tick-scheduled tasks.
4. Seed a production runtime per tick and make `now()` return the tick time.
5. Fix the 32-bit truncated `TICK.time`.
6. Run the real `TickPhaseOrchestrator` headlessly in the replay harness.
