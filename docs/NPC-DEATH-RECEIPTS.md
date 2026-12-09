# Durable NPC death receipts

An earned Mimic victory previously depended on a component-local retry map. If
its state write was rejected and content restarted after the NPC disappeared,
there was no authoritative evidence left to distinguish a win from a failed
attempt. New Mimic runs now subscribe to native death evidence before becoming
active and acknowledge that evidence with the winning state change.

## Generic API

`npcs.watchDeath(player, npc, stream)` registers one account-bound watch for the
current actor life. Repeating that subscription returns the same opaque token.
A stream with unacknowledged evidence refuses replacement. Removing an unkilled
actor cancels its watch. The stream is a content-authored name of 1–256 UTF-16
units with no null character; content should use bounded names per workflow.

Watches now bind to the existing persisted NPC combat lifetime, rather than the
interaction generation that changes on a live teleport. Teleporting and restoring
a checkpoint keep the watch and token. Removal, respawn and companion scene-scope
changes retire that lifetime. `npcGeneration` in the receipt retains the
interaction generation captured at subscription, so content can compare its
original admission record after movement resets.

Older saved watches have no lifetime field and retain the previous strict
interaction-identity check. Repeating a still-matching subscription upgrades it
without changing its token. A legacy watch already interrupted before that
upgrade cannot safely recover its missing identity proof.

Before death callbacks clear the damage ledger, the engine captures subscribed
evidence: token, processed tick, NPC identity/type/creation/subscribed interaction generation,
scene, source key, ownership, subscribing player's combat generation, applied
account damage and whether that account was the primary contributor. Numeric-only
legacy damage cannot authenticate an account. The highest-damage unknown winner
is never replaced by a known runner-up.

`npcs.deathReceipt(player, stream)` reads the immutable account-scoped evidence.
It survives actor/scene removal, offline ownership, snapshots and fresh content
runtimes. A reused connection index cannot access another account's receipt or
inherit its ownership. Ownership is conservative if the old owner index now
belongs to another account. Internal account names are not exposed in the public
death event or receipt.

`npcs.commitDeathReceipt(player, stream, token, stateEdits)` acknowledges the
exact token and conditionally edits that player's state in one native commit.
Missing/stale tokens or stale state conditions return false without mutation.
Duplicate/malformed state edits throw before any write. Missing `next` is a
read-only condition, `kind:missing` deletes, and a stored JSON null remains
present. State readback resolves a lost response; acknowledging the same token
again cannot repeat a transition.

The ledger retains one pending receipt per subscribed account/stream and a
monotonic opaque-token counter. Old snapshots default to an empty ledger. Packs
that never subscribe retain the previous snapshot/debug-root encoding. Once
used, the ledger and counter enter existing NPC death persistence and state roots.

This API retains evidence, not reward policy. Content determines eligibility and
what state transition or follow-up delivery that evidence authorizes. No OSRS
NPC, item, encounter, attempt count or victory rule is added to Runic.

## Mimic integration

Admission records the native watch token in its active run. Settlement matches
that token, exact owned Mimic life/scene/source, primary account damage and the
original player combat generation. It acknowledges the receipt and writes the
winning phase before scene-loss recovery or connection rebinding. New wins also
commit their NPC kill credit in that same acknowledgement.
Current player
HP, session and combat generation need not remain unchanged after an earned win.
A refused acknowledgement retains the evidence and prevents failed-attempt
cleanup; Exit can still retire the scene safely. Ineligible/stale evidence is
acknowledged under a read-only state condition without creating a win.

Live pre-watch active records acquire a watch without spending another attempt.
Deaths already emitted before any watch existed cannot be reconstructed. The
legacy local retry path remains for those old records during their current
content lifetime; durable recovery applies to watched runs.

## Verification

The movement-lifetime follow-up adds native teleport/checkpoint coverage both
with and without resubscription, legacy upgrade/refusal, and pending evidence
across a real NPC respawn. All 316 native framework tests pass in 117.85 seconds,
as do 88 focused Mimic arena/stomp/receipt/wave cases, game TypeScript and the
engine boundary guard. A subsequent [lifetime-token update](NPC-LIFETIME-TOKENS.md)
also moves the Mimic active-scene guard to the same underlying actor lifetime.

Fifteen focused game cases, plus the existing sixty arena/stomp cases, pass.
They cover content remount with a removed scene, changed player life/connection,
refused/lost acknowledgement, stale actor/scene/source/account facts, idempotent
admission and migration. All 585 discovered unit files pass, including the
regenerated host-method contract. Game/client TypeScript, runtime validation,
packing, dispatch coverage and the engine boundary guard pass.

The native framework suite passes all 310 tests in 130.18 seconds. Focused receipt
coverage includes snapshot persistence, atomic conditional acknowledgement,
explicit null, replay refusal, offline attribution, connection-ID reuse, unknown
primary contributors, invalid batches and cancellation on removal. An additional
legacy snapshot/root encoding assertion covers the empty-ledger compatibility.

Actual-cache acceptance passes in 97.15 seconds with explicit execution markers.
A real lethal Mimic hit earns evidence while acknowledgement is forced to refuse.
Real keyhole Exit removes the NPC and scene; the evidence survives a checkpoint
and a freshly loaded content runtime. After refusal is lifted, one native commit
records the original winning attempt and consumes the receipt. Cold reconnect
preserves the win, and token replay refuses. Challenge state/items and final NPC
HP are prepared; the final combat hit, account attribution, Exit, checkpoint and
acknowledgement are native.

Code pack: `8b175e263fd3172a084436e25af23ccefcb3243e02877ddb1a1487d6404b5da3`.
Data pack: `f136804375aafbc748a601fb520e525dcb701c93aa136b1381edf50e4be44601`.

Natural Mimic conversion, candy/minion phases, deliberate step timing, retrieval
and rewards remain unfinished. This closes watched victory recovery; it does not
establish complete Mimic or OSRS parity.
