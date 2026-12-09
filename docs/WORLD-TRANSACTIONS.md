# Synchronous world transactions

`@runic/kit/worldTransactions` provides prepared participants for production
transactions that also move a player or place a stationary owned NPC. Game
adapters supply coordinates, actor types, costs, progression and eligibility.
These helpers contain no quest, skill, equipment or encounter rules.

```ts
transaction: composeProductionTransactions(
  preparePlayerRelocation(player, host, arrival),
  prepareOwnedNpcPlacement(player, host, {
    id: guideType, ...guideTile, worldViewId: player.position.worldViewId,
    ownerPlayerId: player.id, wanderRadius: 0,
  }),
  productionGuard(sourceStillValid, arrivalStillValid),
)
```

Production validates every participant before auxiliary state/vars/XP commit,
then commits participants in order. In this example, the first guard predicate
checks the source state before movement; the final predicate checks arrival
and the unit's proposed progression after movement and placement. A failed
participant compensates attempted participants in reverse order, then restores
the unit's other writes. An unconfirmed compensation raises
`ProductionRollbackError`; callers must not treat it as a clean refusal or
issue a fallback reward.

The protocol itself is `@runic/kit/transaction`: the `ProductionTransaction`
participant shape, `composeProductionTransactions`, `undoAll` (run every
compensation step, collect what threw, so the caller throws once), `jsonCopy`
(a detached JSON copy that must equal its source) and `lostReply`. A host call
may throw after it has applied, so a participant never trusts the call: it wraps
it in `lostReply` and reads the outcome back.

`preparePlayerRelocation` captures tile, plane, world view and teleport
generation. It refuses a changed origin before moving and requires one new
generation plus the declared arrival in the same world view. A thrown teleport
response can still succeed if those authoritative reads confirm application.
Rollback verifies its own arrival and generation before returning to the source;
it preserves an independent walk, teleport or scene change. Both direct native
teleport routes now use the same generation-advancing helper as scheduled
teleports. Even a teleport to the same tile invalidates an older origin.

`prepareOwnedNpcPlacement` requires explicit owner and world view, zero wander
radius, no follower link and no respawn. It reuses a living exact match by owner,
type, tile, plane and world; multiple matches refuse. Otherwise it confirms the
spawn through authoritative queries and interaction generation. A lost response
can be resolved without spawning twice. A failed confirmation retries its read
during compensation. Only an identified new actor belongs to rollback; an
adopted actor, another owner's actor or a replacement generation is preserved.
It never deletes an existing NPC to make room for a new one.

These are synchronous participants, not durable queued commands. Their scope
is a production execution; save/revision migration and durable disposal remain
owned lifecycle work tracked by [KIT-30 and KIT-31](BACKLOG.md). World queries
are filtered by explicit ownership/scope inside the placement participant.

The original-game unit fixture uses arbitrary actor IDs and coordinates. It
covers confirmed/lost movement and spawn responses, silent refusal, stale
origins, generation exhaustion, adopted actors, ambiguous matches, failed reads,
removal acknowledgement and replacement IDs. The native direct-teleport test
pins both API routes; the paid-teleport source test proves that a real same-tile
teleport rejects an old payment origin without spending or scheduling.

Lunar ritual acceptance exercises production
with selected inventory, quest progression, relocation and owned actor placement
through actual game inputs. Its OSRS policy stays in the Lunar content adapter.

## Fresh owned NPCs

`prepareOwnedNpcSpawn(player, host, declaration)` creates a fresh actor without
adopting a matching older NPC. It requires an explicit owner, world view,
nonnegative wander radius and, when supplied, a positive lifetime. It refuses followers and
respawning actors. This differs from idempotent stationary placement: releasing
a second inventory object must not reuse the first object's live actor.

Before the synchronous spawn it captures the identities already at the source
tile. It resolves a lost/empty response through the unique newly observed owned
actor and exposes `current()` for subsequent transaction participants. Ordinary
wandering preserves that live identity within the original plane/scene. Rollback
removes only this actor at its original tile and generation, verifies removal
(including a lost reply), and preserves independent movement, scene changes and
replacement identities. An ambiguous unacknowledged spawn refuses unsafe cleanup
with an error; it is not treated as successful compensation.

The host's existing `lifetimeTicks` implements expiry independently of player
presence. The helper does not decide acquisition, pickup, visibility, rewards,
account migration or durable cleanup policy. A game can commit its own receipt
with inventory changes and use the fresh actor's captured target for recovery.
Existing `prepareOwnedNpcPlacement` retains its stationary/adoption semantics.
Eighteen focused fresh-spawn cases and all 67 related world-transaction cases
pass. No game-specific actor IDs or policy are present in this helper.

A host lifetime is optional: a caller can instead retire its actor through its
own interaction/lifecycle policy and exact-identity disposal. Omitted lifetime
does not change freshness, compensation or owner/scene requirements. A focused
untimed-actor case now joins the eighteen timed/identity cases; the combined
fresh-spawn and world-transaction run passes 53 cases.


## Conditional actor resources

`player.combat.planResources({hitpoints?, runEnergyUnits?, resourcePercent?, skillLevels?})`
captures an opaque native plan without mutation. Health stays positive and
within its current native maximum; energy fields use the existing host units
and percent bounds. An empty/no-change edit still produces a validation plan
for a living, unqueued actor. An unavailable/dead actor produces no plan;
malformed or out-of-bounds edits throw before mutation.

`player.runEnergy.units` reads the current native energy balance in hundredths
of a percent without mutation. Use it to calculate an absolute capped resource
edit; do not decode opaque plan snapshots to obtain balances.

`skillLevels` contains `{skill, currentLevel}` absolute edits. Each selected
skill's XP, base, virtual level and boost join the conditional snapshot. Commit
changes only boosts and queues skill synchronization; unrelated skills are
neither guarded nor overwritten. Duplicate skills, unknown skills and levels
outside the game's configured bounds are rejected. The configured health-capacity
skill is also rejected: changing it requires an explicit health policy rather
than an implicit HP clamp. No game-specific skill IDs or potion formulas belong
to this mechanism. Older resource snapshots without selected skills remain valid.

The OSRS kit's `skillTransactions` module exports `prepareSkillChanges`, grouping
`{player, skill, currentLevel}` declarations into one native resource plan per
actor. Each actor's edits commit atomically; a later actor's refusal compensates
earlier actors in reverse order. Compensation requires the exact selected
post-change skill state as well as the ordinary resource and actor-scope guards.

`commitResources(plan, rollback?)` checks world/genesis identity, session,
combat/teleport generations, scene, position and tick, plus all three resource
balances and the native health maximum. A changed-balance plan refuses a
repeated commit. No-op plans remain conditional validation checks. Compensation
requires the exact post-change balances and never replaces independent newer
edits. Native-width identity/tick values and balance snapshots cross JavaScript
as opaque strings. Treat plans as synchronous transaction participants, not
saved effects or payment receipts.

The OSRS kit's `actorResourceTransactions` module exports `prepareResourceChanges`, which
captures one plan per distinct actor and composes their commit/compensation.
Use it with production payment, eligibility guards and game-authored absolute
balances. A later actor refusal compensates earlier resource changes in reverse
order, then production compensates its other participants. An unsuccessful
compensation is surfaced as an error. The helper's attempted/applied flags live
only for this synchronous transaction.

Resource edits synchronize native HP/run-energy state without applying damage,
queuing hitsplats, changing recharge clocks or causing death. Content supplies
prices, transfers, eligibility, combat-state publication and postcommit
presentation. Planning is permitted inside a read-only policy; commit is not.
The implementation also compiles without the combat feature.

`animation.playerHitsplat(player, damage, style?)` queues presentation only. It
never writes HP, changes combat attribution/timers, or schedules death. Amounts
must be integers in 0..32767; optional type IDs must be integers in 0..32765 (the
two upper protocol values are sentinels). Without a type ID, the game's damage
hitsplat role is used, including normal observer-specific resolution during sync.
The live player must exist. Call it after a successful resource/payment commit;
preview, refused and compensated transactions must not publish cost effects.
This API is available without the optional combat engine.


## Conditional periodic status effects

`player.combat.planPeriodicEffects` accepts existing clear/conversion edits,
optional `protection: {poisonTicks?, venomTicks?}` and `allowNoop`. Durations
must be positive integers no greater than the native unsigned 32-bit maximum.
Protection extends existing deadlines without cure or revocation; content
declares clears separately. A no-op normally produces no plan; `allowNoop`
requests an exact conditional validation plan for an available living actor.
Planning is pure and permitted in read-only policies. Combat-less builds report
the actor unavailable to this API.

Version-two opaque plans bind world/epoch, session/life/travel, position, scene
and tick. Dead/queued-death actors refuse. Commit compares complete native
status snapshots, and compensation requires the exact post-change state. No-op
commits may repeat while their prerequisites hold; changed plans refuse repeats.
Plans are synchronous transaction participants, not durable effects or receipts.

`preparePeriodicChanges` (the OSRS kit's `actorResourceTransactions` module, beside `prepareResourceChanges`) composes unique actor changes, refusing
unavailable plans and compensating earlier commits in reverse order on a later
refusal. Content supplies effect meaning, durations, eligibility, payment and
postcommit presentation; there are no potion IDs or game timing formulas here.

## Movement energy policy

`getPlayerMovementEnergyDelta(player, facts)` optionally supplies one energy
change after an ordinary movement frame. Facts contain actual `runningSteps`,
`weightGrams`, `energyUnits`, `drainEnabled` and the current tick. The hook runs
under the read-only policy boundary, including asynchronous job draining.
An absent/undefined hook or invalid/effectful result retains the native ruleset.
Valid results are integers in -10000..10000; the engine clamps the resulting
balance to native energy bounds, synchronizes changes and disables running on
exhaustion. The hook does not alter completed movement or the frame's steps.

The policy may read actor state, selected skills/equipment, energy units and
timer presence/remaining duration. It cannot set timers/state, consume RNG or
apply effects. Games own formulas, timed modifiers and activity restrictions.
The mechanism works without the optional combat engine. Generic tests verify
two-step running versus idle facts, positive/negative clamps, exhaustion,
native fallback, read-only timers and invalid/effectful policy refusal.

## Deferred relocation observations

The native host publishes `player:relocated` after applying a content relocation.
Its `from` and `to` tiles include the world view, and `generation` is the exact
decimal teleport-generation identity after the move. `tick` identifies the
application tick. The callback is deferred through the normal ordered event bus.
Use its captured endpoints when observing a route: the actor may already be at a
later destination when the callback runs. Two relocations in one content callback
produce two ordered observations with distinct endpoints and generations.

Instance entry/exit and world-entity boarding capture their origin before the
composite operation changes the scene. Tile-only host teleports use the current
scene. Pure world-view assignments remain scene changes without a host teleport.
This event adds no area rules, residence timers, costs or interruption behavior.
A fixture verifies consecutive moves at native-width generation values and
instance enter/exit scene endpoints. Existing movement-zone traversal events
continue to report intermediate walk/run tiles.

## Direct status damage and actor life identity

`combat.applyPlayerHitsplat` accepts optional conditional stored-state edits.
It validates the complete edit batch before changing state, HP, hitsplats or
death effects. Disease uses the pulse cursor as the precondition so retrying a
committed pulse cannot apply damage twice. Existing NPC damage state edits retain
their source attribution semantics.

`player.combat.lifeIdentity` is an exact decimal string backed by a durable
respawn-only counter. It stays stable across target cancellation and account
saves; legacy saves default to zero. Persistent effects should use this identity
when target/callback cancellation must not imply a new life. Existing combat
generation semantics remain unchanged.

## Applied combat hit notifications

`combat:hit` reports ordinary native combat hits after HP, death scheduling and
hitsplat output commit. It includes misses/zero damage, actual applied damage,
remaining HP, launch/impact ticks and a detached impact equipment snapshot.
Direct scripted and periodic status damage do not emit this event. Neither
listener exceptions nor reconnect replay committed damage. Participant lifetime
checks suppress delivery when earlier listeners have removed/replaced an actor.
Listeners cannot use a bare numeric ID to attribute a retired actor to a new one.

OSRS uses this neutral notification for Fever spider disease. The source ID,
Slayer gloves, disease severity and equipment penalty live in OSRS content.
