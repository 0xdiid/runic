# Captured death recovery routing

A ruleset can now return a `DeathRecoveryPolicy` from
`WorldRules::death_recovery_policy(world, player, death)`. The engine captures
that value at the fatal hit and saves it with the pending death. It does not
query mutable game/account policy again during the animation or after restoring
a checkpoint.

The policy selects held storage versus ground loss, optional ground privacy and
lifetime, account-bound timer behavior, an optional public destination, and lost
physical sources to discard. Source exclusions also apply to the read-only
content recovery plan, so a later redirection cannot restore excluded property.
No item IDs, account types, fees or service names are interpreted by Runic.

The default delegates to the ruleset's existing `death_holds_losses` method and
retains ordinary ground behavior. Legacy pending deaths without a captured value
keep their original route. Disconnected actors still retained in the world bind
new death piles to their account's existing actor ID; this lets the ordinary
parking/removal path preserve them rather than refusing an invalid anonymous pile.

A native host test changes the rules after the fatal hit and restores a
checkpoint, then verifies the original ground destination and timing. Account
policy and a complete deathpile consumer are exercised by the
OSRS game's Ultimate death checkpoint.

## Account pile persistence

Native player saves now include `groundPiles`, using kit-ground's existing
`Persisted` record and remaining-tick model. Autosaves snapshot live piles.
Logout saves and detaches them; login restores their remaining time and binds
private visibility to the authenticated account's new actor ID. Only overworld piles explicitly marked `death_pile` opt into this lifecycle;
static spawns and other private drops keep their world timers and stable reward
receipt identities.
No account mode, item identity or game duration is interpreted by this lifecycle.

The framework regression covers autosave without removal, offline pause,
connection-ID reuse by another account, and exactly one restored private pile.

## Death-kind-aware item selection

`WorldRules::kept_items_for_death(world, player, kind)` loses nothing by default. A
game may distinguish causes using the immutable
fatal-hit classification rather than querying mutable combat state during the
animation. The selected physical items are captured in the pending death as
before. OSRS uses this to restrict cosmetic protection to non-PvP deaths.

## Beneficiary and finishing source

`WorldRules::death_beneficiary(world, player, direct_killer, tick)` defaults to the
direct finishing player's current account. A game can instead resolve historical
credit and return a stable account even when its actor has left. Presence of that
account classifies an unsafe death as PvP and captures its ground beneficiary;
safe areas retain priority. The direct finishing player remains unchanged for
other death effects. Existing pending deaths retain their already captured fields.

`CombatRules::attack_launched` and the read-only `World::combat_lifetime` getter
let games bind accepted launches to actor provenance before delayed impacts.
The framework provides no contribution formula, expiration duration or game
state key.

## Splitting one death between destinations

`DeathRecoveryPolicy.held_sources` identifies physical inventory or equipment
sources that go into personal held storage while the remaining losses use the
captured ground policy. Explicit held sources override the generic supply-pile
exception; discard, destruction and an accepted content redirection retain
priority. The default list is empty, including when deserializing older pending
deaths. The original global `hold_losses` route remains compatible.

The framework test kills with two instances of the same item in separate slots,
captures only one source for storage, changes the live policy, restores a
checkpoint, and checks metadata, exact quantities and ground deadlines. This
also exercises the explicit-source priority with a supply item. The OSRS consumer
and actual-cache reclaim journey (split PvP recovery) are documented with that game.

## Captured component outputs

`DeathRecoveryPolicy.source_routes` can replace a selected physical source with
several `DeathOutput` values, divided into personal held storage and beneficiary
ground loot. Each output carries its item, quantity and optional metadata. The
original physical item is removed once; explicit source outputs replace the
ordinary held/drop conversion and supply-pile exception. Destruction, discard
and an accepted content redirection retain priority. Routes and outputs are
trusted game-authored policy, captured with the death and restored unchanged.

The additive field defaults to an empty list for older checkpoints. A generic
regression changes live rules after capture, restores a checkpoint, and verifies
one held output with metadata, two ground components and exact deadlines. A
second source appears in both the route list and discard list; it produces no
outputs, proving discard priority and preventing a duplicate component refund.
The graceful consumer uses this for ornament kits
and physical-form normalization. No item identities or conversion formulas are
built into Runic.

## Retained outputs

`DeathSourceRoute.retained` captures outputs to return to inventory after all
losses and kept equipment settle. Each output is granted in full. If capacity
or metadata constraints prevent that grant, the whole output joins personal held
storage, preserving its identity without partially granting and then duplicating
it. The additive field defaults to empty for old captured routes. The generic
component regression exercises a retained output across checkpoint restore; a
full-inventory test verifies overflow storage, no replay and old-route decoding.
The OSRS consumer supplies broken-item transforms and
coin/kit outputs separately from the framework.

## Relocating merged held storage

`DeathRecoveryPolicy.held_location` is an optional captured destination for held
losses. When new held losses arrive, an explicit location updates both new and
existing storage before refreshing its timer; without it, an existing location
is preserved. Old snapshots default to no explicit location. The generic
regression changes live rules after capture, restores a checkpoint and verifies
relocation, merging and old metadata. The OSRS consumer
chooses its wilderness condition entirely in game code.

## Protected portions and resource normalization

`WorldRules::prepare_death` is an inert-by-default hook before unsafe-death item
selection. A game can normalize its owned resources before physical metadata is
captured. It runs once when death starts, and is skipped for safe deaths.

`DeathRecoveryPolicy.kept_source_routes` supplies complete outputs for selected
protected portions, independently of lost portions. A transformed source is
removed by portion and skips the ordinary kept-equipment return. Outputs retain
the existing retained/held/ground semantics, including whole-output overflow.
Accepted content redirection still owns lost portions; protected outputs settle
independently. Both lists are captured and restored, and older policies default
to no protected transforms. The generic regression covers partial stacks,
protected equipment, metadata, normalization, safe death, redirection and restore.
