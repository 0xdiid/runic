# Native NPC death events

The kit now emits its declared `npc:death` event when native death processing
marks an actor dead, before corpse despawn. The existing native scheduling and
duplicate-death guards own this boundary. Previously `KitContent` inherited the
empty `Content.on_npc_death` callback, so content listeners never received actual
combat deaths.

The payload contains the NPC reference, type, combat level, actual tile,
legacy numeric damage attribution, bound contribution facts and native scheduled
final-hit attribution. Optional
`finalHitAttackType` captures `melee`, `ranged` or `magic` from the applied fatal
hit. It does not inspect the killer's current equipment. Scheduling preserves
the first fatal hit's facts; duplicate requests cannot change its player/type.
Checkpoint restoration preserves pending types, and old saves without them
remain readable. Status deaths and other untyped effect/legacy schedules omit the
field rather than inventing a melee hit. Credit facts are captured before clearing the damage ledger and before invoking content;
callbacks cannot alter those facts by replacing the corpse. The NPC is still
addressable with zero HP during dispatch. Consumers that remove it should use
the captured type/tile facts for subsequent work.

The framework emits facts; game listeners decide quest progress, kill counters,
Slayer shares and item rewards. No game identifiers or reward rules are part of
this bridge. Attribution follows the existing native combat ledger; the broader
comparison and lifecycle scope remains in PAR-62 and TST-27 in
[BACKLOG.md](BACKLOG.md).

`npc_death_event_emits_once_with_corpse_primary_and_final_hit_facts` checks
separate primary/final IDs, zero-HP corpse access, actual tile, duplicate
scheduling and checkpoint restoration after dispatch. The frozen NPC-death
differential fixture still passes. Native Lunar acceptance kills both full-health
Me appearances through real combat and observes milestone 180 plus the authored
return to the centre.

The fresh-account tutorial journey exposed an unused `onNpcCombatDefeat` hook:
normal rat kills never advanced its melee lesson. That hook is retired. The OSRS
adapter now consumes account-bound final-hit references and contribution facts
rather than resolving a raw numeric connection ID. The complete connected
new-character tutorial earns both combat lessons and reaches Lumbridge; this
still does not establish exact revision-specific dialogue/UI/encounter fidelity.

`npc_death_attack_type_comes_from_the_applied_delayed_hit` delivers prepared
melee, ranged and magic hits through native combat after checkpoint restoration,
then verifies the emitted corpse facts. The death-event matrix separately
checks all three types, legacy saves with no type field, differing primary/final
players, duplicate scheduling and restoration before and after dispatch.

On 2026-10-27 all 266 native kit simulation tests passed in 111.91 seconds,
including the delayed-hit and scheduled-death matrices. All eight frozen
differential scenarios passed in 3.42 seconds, compilation without default
features passed, and all 89 content test files, workspace typechecking and
Rust formatting/diff checks passed. The connected new-character tutorial
through mining, smithing, both combat kills and the combat exit to the bank
passed in 68.00 seconds against all 2,869 collision map squares.

## Bound contribution facts

`npc:death.contributions` now contains positive applied damage, including the
separate melee/ranged/magic totals for each stable account. Known accounts retain
first-contribution order. Internal records capture the source connection and its
combat lifetime at the applied-hit boundary, before later callbacks can retire
actors. Different sessions for the same account merge in the public facts. The
payload contains an optional current `player` reference, never an account key.
Reconnect can bind that reference to the same account's new connection; reusing
the old numeric ID for another account cannot inherit it.

`finalHitPlayer` is a similarly bound live reference to recorded fatal damage's
account. The legacy `finalHitPlayerId`, `killerPlayerId` and optional fatal type
remain compatible numeric/source facts; they do not authenticate a current
player. Progression code must use the bound facts. Known contribution and fatal
styles come from the captured attack traits, even when an effect uses a different
damage classification. A prepared ranged attack with magic-class damage verifies
that its contribution and fatal style remain ranged. Old checkpoints without the
new provenance maps remain readable. Their unattributed damage is represented
by entries with no player and zero typed totals, before the known entries. No
current equipment, replacement connection or guessed default supplies a style.

Death processing snapshots the facts before clearing credit and before content
runs. Ordinary death/removal retires the provenance. The scripted-respawn audit
also exposed retained damage from an NPC's previous life. A failing native
regression reproduced two contributors on the next life's kill. Scripted
despawn and respawn now retire the previous credit/death state, including old
checkpoints already waiting to respawn. The respawn regression uses an explicitly
respawnable actor; its fresh kill contains only the new life's contributor.

## Shared tutorial acceptance

The [Tutorial Island reference](https://oldschool.runescape.wiki/w/Tutorial_Island)
records credit for an earlier two-damage dealer when another player finishes the
rat. The lesson listener preserves actual final-hit credit and also considers
the highest damage account's own captured style totals. Rat identity, pen bounds,
learner stage and eligible style remain OSRS content. A final hitter's ranged
attack cannot supply an earlier melee learner's attack facts.

`tutorial_native_shared_rat_kill_credits_the_earlier_melee_damage_dealer` prepares
two lessons and starting equipment, then uses ordinary equip/auto-retaliation
widgets and Attack inputs. The first level-one player deals two actual melee
damage to a full-health placed rat and stops by walking. The other player shoots
the final point through ranged combat. Both lessons advance; reconnect retains
the earlier learner's completion. The fixture supplies no hitpoints, damage,
kill credit, combat XP or random outcomes.

The independent native provenance matrix applies prepared delayed hits through
combat, checkpoints before and after the fatal hit, and reloads a fresh runtime
between contributions. It checks opposite primary/final styles, offline and
reconnected contributors, a replacement account using the final source's ID,
legacy missing provenance and once-only dispatch/cleanup. These are prepared
engine boundaries, separate from the real Attack-input rat acceptance. Adapter
unit checks reject wrong styles, live/wrong NPCs and raw-ID-only legacy claims.

This migrates tutorial progression; the loot/Slayer checkpoint below extends
the same boundary. Broader attribution and encounter comparison remains PAR-62/TST-27 in
[BACKLOG.md](BACKLOG.md).

## Primary recipient binding

`primaryDamagePlayer` is the in-world player reference for the account with
the most recorded damage, retaining first-contribution order on equal totals.
Damage across reconnects combines for the same account; different accounts
using the same connection ID remain separate. A removed or unknown winner
leaves the reference absent. A lower-ranked connected player does not inherit it.
Legacy numeric attribution fields remain source facts for compatibility.

Native loot now uses this bound recipient for both its player-specific drop
conditions and its ownership. The delayed corpse-to-ground delivery retains its
existing stable-account binding. A disconnected player retained in combat remains a valid bound recipient;
its account and drop conditions survive until actual world removal. Fully removed
or unknown recipients use the existing
no-recipient roll: ordinary unowned drops without player-specific conditions.
This describes the runtime fallback, not established OSRS logout semantics;
the exact offline policy is tracked in PAR-62. The [drop reference](https://oldschool.runescape.wiki/w/Drops)
supports most-damage priority but does not establish that offline policy.

Slayer consumes the bound primary and final-hit references. Its existing two
half-shares combine by bound player ID before awarding XP, consuming a task kill
or rolling a bracelet. A missing final reference never supplies an extra share
to the primary, and raw numeric IDs never authenticate a recipient. The
[Slayer reference](https://oldschool.runescape.wiki/w/Slayer)
documents split experience; encounter-specific eligibility remains in content.

Immediate untyped engine effects can call `World::record_npc_damage` after
applying damage. It captures the current account and combat lifetime without
inventing an attack style. Retribution's NPC damage uses this boundary.
Delayed combat continues to validate its originally captured source lifetime.
Legacy raw damage has no recoverable account identity and stays unbound.

`native_loot_uses_account_damage_and_recipient_facts_before_death` first failed
because the reconnected contributor's loot belonged to the replacement account.
Its prepared native-hit matrix covers reconnect totals, separate accounts sharing
an ID, first-contributor ties, retained disconnected players, removed/unknown winners
and pending-death recovery.
A conditional coin reward checks the selected account's quest-point facts as
well as the resulting ground owner/account. The untyped-damage matrix separately
checks bound primary/final references through logout, replacement, reconnect and
checkpoint restoration, with zero typed totals and no invented fatal style.
`slayer-bound-credit.test.tsx` checks split and combined shares, absent references,
raw-ID-only events and duplicate dispatch against the real Slayer listener.

## Scoped audiences and quest consumers

Native death events always include `players`: distinct, bound in-world
contributors, plus any bound final hitter. An empty array stays explicit when
all damage is unknown or its accounts have left the world. It does not fall
back to a legacy numeric killer ID. This is an event audience, not permission
to grant a reward to every contributor.

Runic's shared `GameEventAudience` accepts a `players` array on any event.
Player-scoped `useEvent` delivery prefers that array, deduplicates players and
captures session identities before calling handlers. Replacing another session
during delivery cannot redirect its remaining event to the replacement. An
empty array reaches no player scope; world listeners still observe it once.
Events without an explicit audience retain the existing singular-subject routing.
The framework does not inspect combat styles, quest stages or game identifiers.

The routing regression first delivered a shared event only to the replacement
connection. The generic matrix now checks both actual recipients, duplicate
views, explicit empty audiences, world observation and replacement during an
ordinary item event. Native contribution/recovery assertions verify the emitted
audience independently of the routing unit checks.

All current vanilla death consumers now use bound references: Vorkath counters,
Witch's Potion tails, Desert Treasure-series/static quest progression, Troll
Stronghold, Count Draynor cleanup and the Lunar final fight. Pre-death Count and
Elemental Workshop hooks use the supplied immediate killer view and do not
resolve a raw numeric fallback. Their eligibility and reward rules stay in
content. Unit checks distinguish a reconnected recipient from a replacement
holding its old ID, and reject raw-ID-only progression.

Summoned Desert Treasure-series boss records also capture the owner session,
NPC generation/type and world view. Rewards require those facts to match the
current death and its bound recipient. Logout cleanup checks actor identity
before removing it. A replaced NPC sharing the saved ID survives cleanup.
Legacy records without these facts cannot authenticate an actor or recipient;
their migration/retirement acceptance remains KIT-30/KIT-31 in the backlog.

## Contribution validation — 2026-10-27

The full `kit-sim --tests` run passed all 485 tests, including 278 kit integration tests,
39 spell tests and eight frozen differential scenarios. The kit suite finished
in 113.28 seconds. All five focused death-event tests passed, including the
six-case account/connection lifecycle matrix, current/legacy scripted-respawn
recovery and the attack-style/damage-classification distinction.

All 266 JavaScript test files passed; the final adapter matrix additionally
checks same-player primary/final handling. Workspace typechecking, compilation
without default features and formatting/diff checks passed. The complete five
native tutorial checks passed together in 136.13 seconds; the independent real
shared-rat journey also passed alone in 34.64 seconds. Both use actual placed
rats and native inputs. The pack hash is
`a4c6eea5e414ffd050fa226ddae09a15b53f96425c3e09feb0a4f36ef6229fd6`.

## Loot and Slayer validation — 2026-10-27

The final full `kit-sim --tests` run passed all 487 tests, including 280 kit
integration tests in 138.67 seconds and all eight frozen differential scenarios.
The differential orphan scenario caught an initial loss of private loot for a
disconnected player retained in combat; the final implementation preserves that
player's account-bound reference and drop facts until actual world removal.

All 267 discovered JavaScript test files passed across the full run and the
isolated Vite serving rerun. The full run's only failure was the sandbox refusing
its localhost listener; the same test passed with loopback access. The final
Slayer matrix also checks separate view objects for the same bound player.
Workspace typechecking, final strict content-fixture typechecking, compilation
without default features, formatting and diff checks passed. The fresh vanilla
pack hash is `9f1b50f707953e8b14563277306b98e632bf2f9d3d156b8bf6e35f38dbfe40dd`.
All five native tutorial checks passed against the final runtime and fresh pack
in 116.57 seconds, including the connected new-character journey and actual
two-player shared-rat kill.

## Audience and consumer validation — 2026-10-27

All 268 JavaScript test files passed, including the generic audience/session
routing checks and the new quest/counter matrix. That matrix covers Vorkath
deduplication, rat-tail ownership, static quest and scoped Troll progression,
replaced player sessions/NPC generations, legacy boss records and logout cleanup.
The Count Draynor transaction regression also passed with an explicit bound
recipient. Workspace typechecking, compilation without default features,
formatting and diff checks passed. All native fixture bundles were rebuilt.

The full `kit-sim --tests` run passed all 487 tests, with 280 kit integration
tests in 150.01 seconds and all eight frozen differential scenarios. The native
contribution matrix checks the emitted audience across ordinary, offline,
reconnected, replaced-final and legacy-source recovery boundaries.

All five native tutorial checks passed in 149.28 seconds. The prepared native
Lunar re-entry, actual final fight, exit and once-only reward journey passed in
122.76 seconds. These checks use the fresh pack
`c437933a8a57f2ee1544b775eeee4e40fc72dac75585bc20f032c1e927ba4bbd`.
They establish the exercised input/event routes, not complete encounter fidelity
or fresh-account Lunar prerequisites.

## Owned groups with durable victory evidence

The OSRS kit's `ownedNpcGroup` module composes named, player-owned actors and separate native
death watches through a `ProductionTransaction`. `prepareOwnedNpcGroup` publishes
an entire roster, records each life, and engages the actors. Source validation,
eligibility and a caller-owned revision remain game policy. Failed setup removes
only captured lives; world-persisted disposal receipts retain cleanup authority
when a removal fails, even if the player record was never published.

`settleOwnedNpcGroup` acknowledges each exact watch with conditional state edits.
Every member needs matching owned, primary-damage death evidence; actor removal
or a bare death notification cannot award a victory. The final acknowledgement
records a victory for the current revision. `recoverOwnedNpcGroup` settles
processed receipts before retiring interrupted attempts. Partial attempts reset
on session/life/revision changes or failed eligibility; completed victories
remain available until the caller advances its revision. Call recovery from
player lifecycle work, retire at disconnect/unmount, and flush
`flushOwnedNpcGroupDisposals` from a world worker so cleanup outlives a player.
The helper supports up to 32 distinct named members. Game content owns progress,
rewards, spawn positions, area boundaries and any timeout policy.

Owned-group cleanup opts into `npcDisposalQueue.flush({preserveDeaths:true})`.
This retires disposal requests for actors already dying or at zero HP, allowing
the engine to finish death animation, delayed loot and despawn. Unrelated disposal
callers keep their existing explicit-removal behavior. Group cancellation resets
partial victory evidence while preserving drops already earned from killed peers.
