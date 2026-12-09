# Inventory and ground transfers

`groundItems.drop(player, expectedSlot, origin, options)` moves the entire selected
inventory slot to the player's current tile in one synchronous native call.
`expectedSlot` includes its slot, item, quantity and optional instance metadata;
`origin` includes x, y, level and worldViewId. The call refuses changed contents,
changed position/scope, invalid options, unknown items or a rejected pile merge
without debiting inventory. Privacy and lifetime are optional nonnegative tick
counts; zero lifetime uses the ground service's existing indefinite semantics.
The native service supplies the owner from the player/account and never accepts
caller-supplied ownership or a different destination.

Validation and pile admission precede publication. Once admission succeeds, slot
clearing and dirty/snapshot notifications have no content callbacks or fallible
operations between them. Ground privacy, expiry, capacity/eviction and stack merge
semantics remain owned by the ground service. Metadata remains on one physical
item. Inventory-origin piles suppress fresh-reward collection logging. Private
ownership binds to the stable account, survives checkpoint restoration and
reconnect, and never transfers to another account reusing a connection ID.

An undefined result means no transfer. A lost response must not cause a local
refund, an independent spawn or a blind retry: a committed transfer has already
cleared the selected slot. Network envelope sequencing rejects replayed inputs;
the slot snapshot rejects an ordinary stale retry while the slot is empty. This
is not a durable operation receipt that distinguishes a later, identical item
placed into the same slot. Scripted flows requiring durable delivery identities
should use the existing reward stream contracts instead.

`groundItems.collect` is the opposite atomic boundary: queried pile contents and
requested quantity commit with capacity-checked inventory delivery. Its caller
owns reach/eligibility; the native service checks visibility, expiry and scene.
Ordinary fallback walking pickup also applies the content-declared
[ground pickup limit](GROUND-PICKUP-POLICY.md) before native collection.

## Default inventory actions

`<item id={ANY_ITEM_ID} ops={{drop: handler}} />` now supplies an inventory action
fallback. Concrete item+option bindings win first, followed by concrete item
catchalls, wildcard item+option bindings and wildcard catchalls. A concrete
refusal never automatically runs the fallback; content may delegate explicitly.
Unregistering a concrete binding restores the default. The native registry and
test registry share this lookup order. The engine still resolves the actual
cache inventory option before looking up a handler; an unbound Destroy option
cannot become Drop just because it occupies the same op index.

Vanilla mounts its Drop policy through that declaration. Selected singleton and
whole-stack drops call the atomic boundary. Normal tradeable piles use 100
private ticks and 300 total ticks; untradeables remain private for their lifetime.
PvP non-supplies are public immediately. Supported food/potions and the authored
raw cooking inputs use 25 private/total ticks in PvP areas. Coins explicitly
follow economy tradeability despite the cache flag. The policy follows the
[OSRS item reference](https://oldschool.runescape.wiki/w/Items) and
[Wilderness differences](https://oldschool.runescape.wiki/w/Wilderness);
all identifiers, supply classification and durations remain vanilla content.
Tutorial drops use 50 private/total ticks (30 seconds); player-dropped,
non-noted clue scrolls in all six tiers use 6,000 total ticks (one hour).
Clue scrolls remain private as untradeable items. Tutorial timing takes
precedence, and scroll boxes and similarly named items retain ordinary timing.
These declarations now live in the active Drop handler; the formerly unwired
`getItemDropDurationTicks` OSRS kit hook is removed. The rules follow
[Tutorial Island](https://oldschool.runescape.wiki/w/Tutorial_Island) and the
6 March 2024 change recorded in
[Treasure Trails](https://oldschool.runescape.wiki/w/Treasure_Trails).
PAR-65 in [BACKLOG.md](BACKLOG.md) owns the remaining policy audit.

## Acceptance

The native kit tests exercise exact selected-stack transfer and pickup, metadata,
malformed requests, changed slot/position/plane/scene, unknown items, merge
overflow, private owner rebinding after checkpoint and reused player ID, and
exact privacy/expiry tick boundaries. Registry and Runic tests cover precedence,
refusal and unmount restoration with original item identities. The 25 vanilla
unit cases cover supplies/raw food, tradeability, coin cache flags, PvP timing,
invalid selections, retained metadata/scope and refusal/lost-response handling.

The cache-backed `inventory_drop_native_route_preserves_items_and_ownership`
acceptance uses actual slot op 5 for a lantern frame, coins and spade, repeats stale
clicks, picks up the frame/coins with actual ground ops and reconnects before
pickup. It checks privacy durations, account ownership and prepared scene/plane
placement. A Seal of Passage's Destroy option cannot fall through, and a pet
kitten's concrete Drop summons a follower instead of placing an item pile.
`lunar_investigation_native_dialogue_commits_supplies_and_progress` now drops its
frame through the actual input and receives the replacement through conversation.

```sh
node tools/test-suite.mjs --files packages/runic/test/runic-core.test.tsx
corepack yarn typecheck
corepack yarn workspace @runic/kit check
corepack yarn workspace @runic/kit build-pack
cargo test \
  -p kit-content --lib inventory_options
```

The native acceptance tests named here live in the OSRS game's own suite, which is not part of this repository.

On 2026-10-27, all 81 content unit-test files, all 28 Runic unit-test files,
workspace typechecks, kit runtime checks and a fresh vanilla pack build passed.
The full 244-case kit simulation run passed; the subsequently added exact
expiry-boundary case passed separately (245 distinct cases). The registry
precedence test and both targeted cache-backed native acceptance tests passed.
These checks establish the transfer boundary and exercised default policy;
they do not establish complete OSRS drop/release/destroy policy coverage.

Special item behavior can consume an input through the generic
[inventory policy boundary](INVENTORY-INPUTS.md) before this transfer runs.
Vanilla dream-log disposal uses that boundary; its failed transaction refuses the
original Drop instead of handing it to the ordinary fallback. The engine keeps
selected snapshots for queued input and revalidates policy at delivery/arrival.

The tutorial/clue lifetime acceptance uses prepared tutorial state and supplied
items, then actual native inventory Drop inputs. It checks tutorial privacy and
expiry on the fiftieth simulation tick, a clue's 6,000-tick lifetime, owner-only
visibility and remaining-time preservation through reconnect. The final clue
expiry boundary advances the ground service directly; this is not a simulated
hour of full-world play or a clue acquisition/solving journey. The expanded
45-case content suite covers all six clue tiers in ordinary/PvP areas, noted and
similarly named exclusions, scroll boxes and tutorial precedence.

On 2026-10-27 all 45 Drop-policy unit cases, both native Drop acceptance checks,
workspace typechecking and a fresh vanilla pack build passed for this change.
