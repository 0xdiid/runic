# @runic/kit

The only API content may use (ARCHITECTURE.md 3.2). Gamemodes (each game's, under `games/<game>/`) and Runic import `@runic/kit` and nothing from an engine; the Rust engine implements it through `kit-content`'s single `host.call(method, ...jsonArgs)` dispatch.

`@runic/kit` is the generic host surface. OSRS-only vocabulary lives in the OSRS game's own kit package (the OSRS kit), which is not part of this repository: `GameframeTab`, `BaseComponentUids`, `DisplayMode`, `SpellbookType`, the OSRS `Timer` names, `<MakeX>`, `SkillId`, the varps and varbits, fonts and interface ids, the gamemode hooks vanilla and leagues-v share, the OSRS cache and client vocabulary (`WorldEntityTypes`, `scriptVarType`, `ObjStackability`, `widgetUid`, `customItems`), the helpers only OSRS uses (`slidingPuzzle`, `paymentTransactions`, `skillTransactions`, `decision`, `npcPatrol`, `periodicProgression`, `ownedNpcGroup`), and the OSRS player groups and services the engine still serves (`player.collectionLog`, `.diary`, `.followers`, `.grave`, `equipment.blowpipe`, `host.collectionLog`, `host.followers`, `host.sailing`). The OSRS kit adds those to `Player` and `Host` by module augmentation and binds them with `createOsrsKit(transport)`, which is `createKit(transport, [OsrsExtension])`.

Both packages export their modules as subpaths (the OSRS kit's `vars` module, `@runic/kit/CollisionFlag`) so the client can import the vocabulary without the runtime; `@runic/kit` lists its subpaths in `package.json` `exports`. `@runic/kit/testing` is test support (an in-memory host and fixtures) for tests of anything built on the kit. The client depends on the kit packages, never the other way round.

## Shape

| Module | What |
|---|---|
| `wire.ts` | `Json`, the `HostTransport` an engine provides, the `SandboxEntry` it calls back (`invoke`, `resume`, `callback`, `poll`), handle shapes |
| `player.ts`, `npc.ts` | `Player` and `Npc` views: thin objects over an id, grouped (`player.position`, `.vars`, `.inventory`, `.bank`, `.equipment`, `.skills`, `.combat`, `.queue`, `.locks`, `.widgets`, ...) |
| `host.ts` | `Host` services (was `ScriptServices`): `world`, `messages`, `vars`, `dialog`, `interfaces`, `inventory`, `locs`, `npcs`, `groundItems`, `animation`, `sound`, `combat`, `magic`, `data`, `scheduler`, `scripts`, ... |
| `registry.ts` | `Registry`: the `IScriptRegistry` surface, same names and argument order |
| `events.ts` | handler events with views, `event.services`, `event.next`; the bus event map |
| `script.ts` | scripts as data: `wait(n)`, `until(fn)`, `prompt(kind)`, `askCount()`, `ScriptTask` |
| `content.ts` | `ContentServices` (module-to-module services, augmented by content) and `Hooks` (engine providers, content providers, the gamemode hooks the engine calls) |
| `engineProviders.ts` | `EngineProviders`: the engine's content contract (sections, members, `hot`, version), `ENGINE_PROVIDERS` and the build check |
| `intents.ts`, `messages.ts` | custom intents (client to server) and custom messages (server to client): `defineIntent`, `defineMessage`, the schema checks build-pack runs, `customMessage` for snapshot encoders |
| `gamemodes.ts` | `registerGamemode`: stacks the layers game.json lists for the world's gamemode |
| `constants.ts`, `types.ts`, `data.ts` | ids, enums, plain data shapes, cache definition lookups |
| `runtime.ts` | `createKit(transport, extensions?)`: handle tables, marshalling, view binding (core shapes plus each `KitExtension`); `random`, `randomInt`, `now`, `tick`, `logger` |
| `chatbox.ts` | `wrapLines`: the chatbox's word wrap (48 characters), which dialogue and the content simulator share |
| `transaction.ts` | The commit protocol kit helpers share: `ProductionTransaction`, `composeProductionTransactions`, `undoAll`, `jsonCopy` and `lostReply` for host calls that may throw after applying ([WORLD-TRANSACTIONS.md](../../docs/WORLD-TRANSACTIONS.md)) |
| `weighted.ts` | `weightedChoice(rows, weight, draw?)`: validates nonnegative integer weights before RNG, selects one row in one draw; total in 1..2^32; zero-weight rows excluded |

Every view and service namespace has a `*Shape` const (`satisfies Shape<T>`, so it cannot drift from the interface) that the runtime binds and that lists the host methods. `host-methods.json` (`hostContract()`) is the engine's contract with the kit: the host methods (521, 40 hot), the calls the sandbox serves itself, the registry kinds, the `GamemodeHooks` names, the `player.state` keys the engine reads and `HOST_API_VERSION`. kit-content, kit-sim and the OSRS engine tests check the engine against it in both directions; a game kit writes the methods its extension adds to its own `host-methods.json` (`extensionHostMethods`). OSRS rules (doors, the scroll menu and PIN keypad, follower tricks, the collection log, the autocast chooser, music) are content, built on generic methods such as `locs.livePlacement` and `locs.emitChange` (geometry changes derive collision automatically).

The engine reads content data through `EngineProviders` only: `kit.hooks.setEngineProviders({ spells, projectiles, runes, weapons, ammo, prayers, specials, combat })`, every section optional, each required member a function. `engine-providers.json` is the same table for the engine's test (regenerate with `node --import tsx packages/kit/scripts/engine-providers.ts`; `check` fails when it is stale). `Hooks.providers` is the pack's own registry under any name.

## Rules on the wire

- Host calls take and return Json. `Player`/`Npc` arguments cross as `{ $player }`/`{ $npc }` and come back as views; functions cross as `{ $fn }` and are called back through `entry.callback`; generators cross as `{ $script }` and are driven through `entry.resume`.
- `Map` and `Set` never cross: results that were sets are arrays, maps are records. Entries (`inventory.entries()`, `bank.entries()`) are snapshots; write back with `setSlot`/`setEntry`.
- Members marked `hot` (shapes: `"hot"`, `"hot-get"`, `"hot-set"`) run per tick per player in today's content: positions, var reads, inventory reads, skill levels, lock state, `world.tick`, `messages.game`, `data.obj`. Serve them without allocation.

## Time

A pack has one clock: the tick. `now()` (and `Date.now()`, `new Date()` in the sandbox) is the canonical time of the current tick, `genesis + tickMs * tick` (docs/DETERMINISM.md section 1): the same for the whole tick, one `tickMs` later each tick, and still while the server is down. There is no wall-clock host call, by design: a tick must be a function of the world state and its journaled inputs, so the validator and a replay compute the same result, and a wall-clock read would differ between them. So "a day later" is a day of game time (`now()` or `world.tick()` deltas), which does not count downtime; and the time a host call takes cannot be measured from inside a pack (every read in one tick gives the same value), so measure it from the server's logs or the validator's per tick figures instead.

## Commands

```sh
yarn workspace @runic/kit build-pack [--game <dir>] [--out <dir>] [--no-data]  # typecheck + bundle the game's entry, then pack-data.json
yarn workspace @runic/kit host-methods # regenerate host-methods.json
yarn workspace @runic/kit check        # runtime self-check against a fake transport
yarn workspace @runic/kit typecheck
```

A pack's entry is a `PackEntry`: it exports `createKit` and `register(kit)`, and optionally `customItems`, `customWidgets`, `customIntents`, `customMessages`, `clientData`, `clientLayout` and `preferences`; build-pack writes each to the pack data (an absent one as empty). `host.client.send(player, message, fields)` sends a declared message, typed by its schema.

`build-pack` is the gate. It reads `game.json` in the game directory (`--game`, else `RUNIC_GAME` relative to the repository; the root `corepack yarn build-pack` builds the game `tools/dev.mjs` picks, `RUNIC_GAME` or `games/hello`): `entry`, `tsconfig`, `roots` (source roots besides the game directory and the framework packages `kit`, `runic` and `protocol`), `out` (default `dist`), `data` (data root), `engine` (the world tables: `rules`, `npcSpawns`, `npcSpawnTypes`, `npcTypes`, `items`, `dropTables`, `dropRules`, each optional), `files` (the `data.packFile` files by name; `{ from, compact }` re-serializes JSON), `ruleset`, `signIn` (the sign-in methods, docs/SIGN-IN.md), `cache`, `defaultGamemode`, `gamemodes` (id to layers), `engineProviders` (sections the pack must register) and `client`. The entry's closure must typecheck against the kit and the bundle may read nothing outside its roots or from Node; `apps/client` is never a root. The bundle loads through the sandbox prelude (`engine/kit-content/src/prelude.js`) and registers against an empty host, and must pass the engine provider check. Output goes to the game's `out`: `pack.js`, `pack-data.json` and `pack.manifest.json` (`contentHash`, `dataHash`, `hostApi`, `game`, `ruleset`, `signIn`, `gamemodes`, `engineProviders`); the engine refuses a pack whose `hostApi` or `engineProviders` version differs from its own. A spawn whose type has no spawn-type entry fails the build. `games/hello` is a minimal second game.

## Not plain data today

Content still has to change in these places before it runs in a sandbox; the kit has the replacement for each.

- Queued generators and `until(() => ...)` closures: scripts and predicates stay in the sandbox behind handles; the engine stores the suspend condition and polls `until` handles once per tick.
- `task.requestReturnValue` after `waitReturnValue`: the prompt reply is the value of `yield prompt()` (and `task.promptValue`).
- `player.gamemodeState` holding Maps and class instances: `player.state` holds Json only.
- In-place mutation of returned bank and inventory entries (BankingManager, bankWidgets): write back explicitly.
- `services.banking = {...}` and other writes onto `ScriptServices`: `kit.provide("banking", ...)` / `kit.use("banking")`, typed by augmenting `ContentServices`.
- Providers called mid-combat: `hooks.setEngineProviders({...})`, called back synchronously through handles.
- Content constructing engine objects (`new ResourceNodeTracker()`, `new ScriptRegistry()`, `SpellCaster`, `RuneValidator`) or holding a WebSocket (`startPlayerSupport`): host-owned trackers, `registry`, `host.magic`, `player.interaction`.
- `fs`/`path` reads, `node:crypto` PIN hashing, `isDeepStrictEqual`, binary message encoding: `data.packFile`, `host.secrets`, `deepEqual`, Json server messages.
- `customItemDefinitions` (the OSRS kit's `customItems/CustomItemRegistry` module) filled at module load: build-pack emits its registrations as `custom-items.json`.

## Shared gameplay policies

`@runic/kit/conditions` evaluates nested conditions against a `ConditionFacts`
storage adapter. The adapter resolves a game's skill/item/quest/variable identities;
the evaluator owns comparison semantics. Inventory and worn counts are separate,
quantities must be positive integers, and missing quests or unknown named stages
fail closed. JSON world-authoring conditions and vanilla's code-authored requirements
both use this evaluator. Message wording remains game content.

`@runic/kit/progression` evaluates an explicit XP threshold table with independent
level and XP caps. Threshold zero is level 1; subsequent thresholds must strictly
increase. Nonfinite or negative XP reads as zero. The OSRS helpers and games with their own
growth curves use this policy; the table and display labels remain game data.
These are pure modules usable by offline tools without constructing a kit or host.

KIT-25 in the [backlog](../../docs/BACKLOG.md) tracks the remaining shared
transaction, hand-in, reward and equipment-storage work.

`@runic/kit/exchange` plans item exchanges and once-only quest rewards against an
explicit inventory policy. Built-in policies cover count bags and fixed slots with
stack limits and item-instance metadata. Planning never mutates the source; all
requirements are removed before rewards are placed, and any failure discards the
draft. `planQuestCompletion` also validates quest points and XP reward amounts and
refuses an already completed quest. JSON story transactions and native quest
completion both use it. Grants may include `metadata`; slot policies keep them as
singletons and accept a copy function for mutable instance objects. Count bags
reject metadata-bearing grants because they cannot preserve instance identity.
Native quest item rewards declare `state` (for example, `{ version: 1, charges: 120 }`)
to initialize each granted item inside the transaction. State is copied per item,
verified by host readback, and restored on rejection. Native omitted charges default
to zero; unsupported state fields fail readback rather than being silently lost.

The OSRS kit's `inventoryTransactions` module adapts native inventory snapshots to that policy.
It rejects stale plans, verifies host writes, restores attempted slots on rejection,
and syncs once after success. An optional state-commit callback must compensate its
own writes on refusal; it must not deliver external effects. Native quest completion
uses this for quest stage and points. Pass hand-in requirements to `completeQuest`
in the same call; taking them first creates a separate transaction. XP delivery remains post-commit, but native quest completion now commits a pending
XP journal with inventory, stage, and points. Presentation failures are isolated
from committed rewards.


Native `skills.addXp(player, skill, amount, { source, grantKey })` supports a
persistent once-only grant key (1–256 UTF-8 bytes) per player. The engine saves the
receipt with XP; a matching retry does not emit XP/level events again. Reusing a
key with a different skill, amount rounded to tenth-XP precision, or source fails.
A grant at the XP cap still consumes its key. Calls without a key keep their
existing behavior. Use stable keys for bounded rewards, such as a quest and reward
index, because receipts persist for the life of the save.

`@runic/kit/xpGrants` supplies a pending-grant journal. Prepare immutable reward
payloads with `prepareXpGrants`, call its `commit` inside the surrounding state
transaction, and call `rollback` if another write rejects. `deliverXpGrants` sends
only explicitly queued rewards and removes each after acknowledgement. Host or
acknowledgement failures retain retryable grants; native receipts prevent duplicate
XP after an uncertain response. Grant amounts must fit safe tenth-XP precision.

Native quest completion uses this journal and drains it after the completion
scroll. The Runic root retries on login and every ten ticks. Pending amounts stay
fixed across content changes; historical completed quests without a journal receive
no additional XP. Admin quest resets explicitly advance a reward epoch so their
new completions use distinct identities. Generic Runic dispatch uses the same recovery path. Its `skill/addXp` actions
commit issued counters and pending totals with the batch, so `ok: true` means the
state transaction committed even if `pendingRewards: true` reports delayed XP.
Do not repeat a committed batch to retry rewards. Presentation failures are logged
and do not turn successful writes into apparent rollbacks.


Repeated actions use `prepareXpIncrements(player, namespace, increments)` and
native `skills.grantXpTotal` instead of allocating a permanent grant key per action.
The helper rounds each increment to native tenth-XP precision and coalesces pending
amounts into a cumulative total per source/skill. The host applies only the increase
over its saved total; equal or older totals are no-ops. Each key remains bound to
one skill/source, and receipts occupy bounded space per stream. Issued counters,
pending totals, and host receipts must retain their identities across upgrades.
The same commit/rollback rules as `prepareXpGrants` apply.

### Conditional direct NPC hits

`combat.applyNpcDamageToPlayer(npc, player, style, damage, tick, stateEdits)` can
commit conditional target-player state edits with the direct hit. The optional
sixth argument uses `StoredStateEdit[]`; `encodeStateEdits` converts a draft's
explicit expected/written values to that representation. The host validates the
complete batch before state, HP, hitsplat and death changes. Duplicate keys,
stale conditions or malformed edits throw without applying a partial batch.
A missing `next` is read-only; `kind:missing` deletes, while `kind:value` can
store JSON null. Existing calls without edits are unchanged. Content can declare
a receipt and read it back after a lost response, avoiding a repeated hit.

### Durable death evidence

`npc.lifetimeToken` is an opaque world-local identity for the actor's current
life/scope. It stays stable across live teleports, movement holds and checkpoints;
respawn, removal/reuse and companion scene-scope changes retire it. Read it
freshly when checking a retained reference. `interactionGeneration` instead
detects interaction interruption and can change while the actor remains alive.
Tokens reuse the engine's existing persisted lifecycle counters; they are not
global identities across independently created worlds.

`npcs.watchDeath(player, npc, stream)` returns an idempotent token for an
account/stream's current actor watch. `npcs.deathReceipt(player, stream)` reads
processed death evidence after the actor is gone, including account-bound damage
and primary-contributor/ownership facts. Pending evidence survives snapshots and
content reload and blocks replacement of that stream's watch.
`npcs.commitDeathReceipt(player, stream, token, stateEdits)` atomically consumes
it with conditional player-state writes. Stale tokens/conditions return false;
malformed batches throw. Unkilled actor removal cancels its watch. Eligibility
and reward delivery stay in content; see [the receipt contract](../../docs/NPC-DEATH-RECEIPTS.md).

### Dynamic instance actors

`instances.spawnNpc(player, config, stateEdits?)` creates an ordinary actor in the
player's current instance, with implicit scene/owner and native disposal
membership. Coordinates and declared home must be inside that build area and
its four template planes; content supplies physical placement policy. Companion
configuration and caller-supplied owner/view are refused. Conditional player-state
edits commit with allocation and membership, using `StoredStateEdit` and
`encodeStateEdits`. Allocation refusal writes no receipt, and stale/malformed
batches cannot partially create actors or state. Membership survives checkpoints
and is honoured by replacement and disposal. Content can use a unique source key
and declared receipt to read back a lost response without repeating creation.
