# Player travel history

Content can classify physical relocations as `teleport`, `transport`, `traversal`
or `scripted`. The framework records these facts; games decide what they mean
for passengers, inventory, equipment, tasks or eligibility. No game identifiers
or item/disguise rules live in the engine.

`player.movement.travelGenerations` is a detached, read-only fact view:

```ts
{ teleport: "0", transport: "0", traversal: "0", scripted: "0" }
```

Each value is an exact decimal string. Compare tokens for equality; do not
convert them to JavaScript numbers. Native counters use checked unsigned 64-bit
arithmetic, persist as decimal strings in accounts and checkpoints, and refuse
overflow instead of wrapping. Old accounts/checkpoints default to zero history.
The fact getter is available in read-only content policies.

## Authoring contract

```ts
// Direct moves default to scripted, preserving existing call sites.
player.movement.teleport(x, y, level, "traversal");
host.movement.teleport(player, x, y, level, false, "transport");
preparePlayerRelocation(player, host, destination, "traversal");

// Scheduled requests default to teleport; execution records the selected kind.
host.movement.requestTeleport(player, { x, y, level, travelKind: "teleport" });
```

A successful classified content relocation advances only its selected token,
including a same-tile relocation. Scheduling, cancelling, refusing payment or
rejecting a request does not itself advance history. Immediate paid requests
record physical movement before returning. Delayed requests record at execution;
a cancelled request leaves history unchanged. Invalid request classifications
are rejected before payment, lock changes, pending-action replacement or movement.
Direct calls reject unknown non-null classifications before moving.

The existing `teleportGeneration` still advances on physical relocation and
continues to invalidate stale interaction origins. It has a different role from
the persisted per-kind history. No action, inventory mutation or game effect is
triggered merely by changing a travel token.

History records physical travel, including the outward leg of a relocation later
compensated by an enclosing content transaction. `preparePlayerRelocation`'s
rollback is a scripted move and does not rewind history. Neither a token nor a
changed token proves that a higher-level quest/payment transaction completed.
Use transaction receipts and their postconditions for that purpose.

This is content-authored classification, not a guess from distance, plane changes,
animations or geometry. Unclassified direct legacy calls remain `scripted`;
that does not prove that they are nonmagical. Audit relevant game routes before
using the history as a complete game-rule boundary. Operator, death and other engine-internal placement paths that do not invoke
these public content movement/scene APIs retain their existing contracts and
are not newly classified by this API.

## Instance and owned-scene travel

Instance entry accepts `InstanceSpec.travelKind`; `instances.dispose` accepts an
optional third travel-kind argument, and `scenes.enter` accepts an optional
fourth argument. All default to scripted travel. A public operation records one
crossing when it changes the player's relocation generation or world view.
Internal cleanup legs are not separately classified.

A shared-instance call for a player already in the registered view is a no-op.
A retained registration with the actor outside that view reattaches using its
stored template and view, after checking the requested destination's scene base.
Reattachment consumes no additional admission, even when the group is full.
The caller still chooses whether that actual entry is teleport, transport,
traversal or scripted recovery. Owned-scene entry keeps access/geometry rules;
re-entry places the actor at the entrance and records that physical move.

Private/shared instance creation checks bounded integer coordinates and a
nonnegative integer level before retiring the old instance. Invalid entry/exit
coordinates or classifications leave the source instance, owned actors and
history intact. An invalid explicit/default exit makes public disposal refuse
before cleanup. Missing instances and metadata-only cleanup add no crossing.
An exit that changes only world view still records travel, even though the
legacy relocation generation is unchanged. Exhausted counters refuse operations
before any scene mutation.

Rune essence is the first OSRS consumer. Wizard entry and return portals are
teleports; scene restoration on login is scripted. The native journey exposed
and fixed a retained-registration bug that previously left a relogged player in
the public view. Portal return addresses are now deleted only after confirming
the expected tile, plane, world view and relocation-generation advance, including
a lost response that applied the move. Refusals retain the address for retry.

## OSRS application and acceptance

The first consumers classify Monkey Minder cage crossings, palace-guard
crossings, watchtower, temple and dungeon ladders as traversal. Kruk's escort,
Daero's hangar journeys, Waydar's flights and Lumdo's boats are transport. Their
targets, prerequisites, forms and story rules stay in the OSRS game.

The OSRS carried-monkey rule now compares an exact private teleport anchor
against this neutral history. Audit remaining direct magical travel callers,
spirit-tree/fairy-ring implementations and other travel routes. Games must not equate all legacy scripted
movement with either magical teleportation or safe transport.

Validation covers exact tokens beyond 2^53, independent kinds, overflow refusal,
SDK argument forwarding and detached views; native tests cover direct and
scheduled execution, cancellation, same-tile moves, invalid classifications
preserving pending actions/payment, immediate paid transport, checkpoint/account
round trips and old saves. The actual zoo journey verifies six traversal
crossings, zero teleport crossings and persistence through reconnects.

Checkpoint validation: 301 native kit tests, 55 simulator library tests, 65 SDK
unit tests and 990 related OSRS tests pass. SDK/game TypeScript and the simulator
build without combat pass. The native rune essence wizard/login/portal journey
passes in 24.72s. Four pre-existing differential failures still match the archived
baseline byte-for-byte; TST-28 remains open.

The OSRS call-site audit now labels all 14
scheduled travel callers and selected direct magical routes. Native mill ladders
and Home Teleport distinguish traversal from magic across logout/login. Instance
entry/exit is now classified; the remaining scene and legacy call sites
still need an OSRS policy audit. The bounded carried-monkey implementation and
native capture/reconnect/Home Teleport acceptance are documented in
the OSRS game's zoo report.
