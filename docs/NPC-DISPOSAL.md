# NPC disposal

`npcDisposalQueue(host, name)` from `@runic/kit/npcDisposal` records pending
releases in native world state. A caller selects actors it owns, calls
`enqueue(actors)` before teardown, and calls `flush()` to attempt removal. A
world-level lifecycle worker must keep flushing after the player disconnects.
Constructing a new queue with the same name reads the persisted receipts, so
retry authority survives a fresh content runtime and world checkpoint.

Each receipt binds NPC ID, interaction generation, type, owner and world.
`flush()` reads that identity before removal and verifies it afterward, including
when the removal response is lost. A missing or changed identity retires the
receipt without deleting a replacement. One failed release does not block other
receipts. An adopting controller may call `cancel(npc)` and confirm cancellation
before reusing the same unchanged actor. Receipts published or cancelled during
a removal are respected when the current flush commits its remainder.

Registration and cancellation verify world-state writes by reading them back.
If registration cannot be confirmed, removal is refused and the caller remains
responsible for the actor. The queue does not discover resources, acquire their
ownership or infer lifetime boundaries. The name is a
shared world namespace and must be stable for its lifecycle worker.

`enqueue(actors)` requires player-owned actors. `enqueueShared(actors)` explicitly
accepts shared actors that the calling controller created and still owns. Shared
visibility is not proof of controller ownership: callers must first validate
their saved creation record and current actor identity. Shared receipts persist
`owner: null`; a later player owner, type, world or interaction generation change
retires the receipt without deleting that actor. Ordinary `enqueue` still rejects
shared actors, and `enqueueShared` rejects player-owned actors. `cancel(npc)` also
supports explicit adoption of a shared identity. Positive-owner receipts remain
readable without migration.

Native `npcs.nearbyAt(tile, world, radius)` now filters the explicit world and
plane. `nearby(player, radius)` and `findNearby` use the player's current world,
plane and private-owner visibility, matching actor presentation. Explicit
world queries retain all owners so authoritative callers can apply their own
ownership predicate.

Evidence: the SDK fault/supersession tests cover independent refusals, lost
responses, identity changes, registration refusal, adoption and reentrant
publication. A native test checks explicit and player-relative queries plus a
refused release restored into a fresh runtime, preserving another world's
actor. Lunar content chooses its actor types and dream bounds, captures one
retirement batch per visit, and uses a world worker for retries; the framework
contains no quest identifiers.

## Shared quest controllers

Desert Treasure-series content selects its summoned bosses through captured NPC
generation/type/world facts and validates that they are still shared. It registers
disposal receipts before retiring those controller records, verifies retirement
writes and flushes releases independently. Failed lookup leaves that actor's
record intact while other actors proceed. Failed registration leaves the source
records responsible for retry; lost registration/retirement replies are read back.
Re-reading controller state after registration preserves encounters published by
another controller during handoff.

A world worker reconstructs the same queue after a content epoch. It also
retires records whose owner session has left the world or been replaced, covering
logout interrupted before receipt registration. A disconnected player retained
in the world remains a valid owner. Actor identity changes retire obsolete
tracking without removing a replacement. Game actor IDs, encounter kinds and
logout policy stay in content.

The controller regression first left a refused actor alive permanently after
logout/root replacement. The fault matrix now covers refused/lost registration
and retirement writes, independent lookups/removals, lost removal responses,
replacement during removal, publication during handoff and missed logout with
connection-ID reuse. These are adapter failure boundaries, not complete boss
mechanics or prerequisite acceptance.

The broader resource-lifecycle contract remains tracked by KIT-31/KIT-30 in
[BACKLOG.md](BACKLOG.md).

## Session-bound shared controllers

`sharedNpcController(host, stateKey, disposalName)` from
the OSRS kit's `sharedNpcController` module stores shared actors by NPC ID. `register`
captures their generation, type and world plus the parent player's ID and opaque
session identity. Caller metadata, such as an encounter kind, stays alongside
those facts. Registration verifies its write, including lost replies. Record
reads are detached snapshots. Actor selection remains the caller's responsibility;
registration does not spawn an actor or recover an unacknowledged spawn.

`find` and `owns` require the captured session and actor identity. Unknown legacy
provenance never inherits the facts of a current occupant. `forget` retires a
matching record after normal death/removal, independent of who finished it.
`retire` registers disposal authority before dropping selected controller records;
`recover` selects absent/replaced parents and missing/changed actors. Lookup
failure retains the affected record while peers proceed. A world worker must
call recovery and `flush`, even after its player scope disappears. A disconnected
parent retained in the world still matches its session.

Desert Treasure's existing record format and queue namespace now use this shared
implementation. Count Draynor uses it for coffin duplicate prevention, reward
eligibility and logout/world recovery. Its old scalar `vampyreSlayer.count.<id>`
values are retired as metadata; they cannot authorize actor removal or quest
completion. The new actor map is `vampyreSlayer.counts`. Failed Count registration
attempts compensate their acknowledged spawn through identity-bound disposal.
Legacy actor migration and atomic/unacknowledged shared-spawn recovery remain
part of KIT-30/KIT-31 rather than guessed ownership.

## Shared-controller validation — 2026-10-27

All 16 SDK disposal tests and all 15 death-consumer/cleanup tests passed. The
shared SDK matrix checks explicit capture, null-owner persistence, generation/
owner/world/type changes, adoption and publication during a lost removal reply.
The controller matrix includes handoff/storage failures and a fresh root with
no original player. All 268 JavaScript test files, workspace typechecks,
compilation without default features, formatting and diff checks passed.

The full `kit-sim --tests` run passed all 488 tests, including 281 kit integration
tests in 119.37 seconds and eight frozen differential scenarios. A new native
shared-receipt test refuses removal, restores into a fresh runtime and verifies
successful retry plus survival of same-type peers in both worlds. Its separate
prepared allocator-wrap boundary reuses the removed actor's numeric ID through
native spawn and proves the old receipt cannot delete its new generation.

`desert_treasure_native_gate_and_shared_boss_logout_recovery` passed in 49.91
seconds against all 2,869 cached collision map squares. It prepares quest stage
11 and a warm key, then sends actual item-on-gate input to cache placement 6452.
The real adapter consumes the key and registers Fareed. After fixture travel
away and ordinary combat-timer expiry, a real disconnect hands off its shared
actor. A test-only SDK removal-refusal shim keeps it pending across a checkpoint
and a fresh native content runtime; clearing the refusal completes removal while
same-type main-world and other-world peers survive. No encounter record or
disposal receipt is inserted by that fixture. This proves the exercised gate/
logout/recovery route, not earned prerequisites or complete Fareed mechanics.

The native Lunar re-entry, final-fight, exit and once-only reward journey passed
in 91.74 seconds, preserving the existing player-owned disposal path. Native
checks use vanilla pack `866f849f89a5e2012fd4b56ff9827d1b0cf8f5babcb0e3390b58c51911d68e94`;
the Fareed check appends its explicit removal-refusal instrumentation to that
bundle before computing its test manifest. All native fixture bundles were rebuilt.

## Controller extraction and Count validation — 2026-10-27

All 270 JavaScript test files and workspace typechecks passed. Dedicated checks
cover detached controller reads, parent-session replacement, refusal to register
another controller's actor, lost/refused registration writes and stale end-of-life
references. All seven Count lifecycle cases pass, including raw legacy IDs,
changed generation/type/world/session, refused disposal across root replacement,
and cleanup after another player finishes. The existing fifteen shared-boss fault
cases and the Count stake/reward compensation regression still pass.

All 489 `kit-sim --tests` checks passed, including 282 kit integration tests in
125.01 seconds and eight frozen differential scenarios. A new native controller
check captures an actor, disconnects its parent under prepared combat grace,
restores a fresh runtime and proves the in-world orphan retains its actor.
After the configured orphan timeout and real connection-ID reuse, recovery
retires the old session's actor instead of adopting it for the replacement.

The prepared Count journey passed in 53.34 seconds:
actual coffin input and ranged combat earn the authored quest reward, reconnect
preserves it, and a second account's refused logout disposal recovers through a
checkpoint and new content runtime. The native Fareed gate/recovery regression
passed again in 68.88 seconds after adopting the extracted controller. Both
load all 2,869 cached collision map squares and append only their documented SDK
removal-refusal shim. The base vanilla pack is
`a86cde0c4990ea33bc08fc379da73441a8c9d0da1b5138ce669fdfac8ce6cc27`.
Fixture rebuilding, compilation without default features and formatting/diff
checks passed. These checks establish lifecycle and exercised authored rewards;
they do not establish complete quest prerequisites or encounter fidelity.
