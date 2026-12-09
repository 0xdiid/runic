# Ground pickup policy

`GamemodeHooks.getGroundItemPickupLimit(player, itemId)` now applies to the
native fallback Take/Pick-up route. This was previously declared only in
the OSRS kit and read by Telekinetic Grab content; ordinary walking pickup ignored
it. The hook is now a generic kit contract. The framework supplies no item IDs,
unique-item categories, combat timers or game-specific rules.

A missing hook, or a normal undefined result, preserves the default quantity.
A nonnegative safe integer caps the amount removed from the pile and delivered
to inventory. Zero refuses with the existing already-owned response. Negative,
fractional, nonnumeric and unsafe values refuse; exceptions and returned scripts
also refuse. Undefined crosses the callback boundary as JSON null. Large valid
limits are clamped to the native stack bound. Stateful physical items still
transfer one at a time, and normal inventory capacity remains authoritative.

The hook runs on arrival immediately before native fallback collection. After
it returns, the engine checks the player lifetime, exact origin, scene, plane,
teleport generation and exact selected pile contents. Changed state refuses
instead of collecting a stale pile. Ordinary reach, visibility and expiry
checks still run in the native transfer. A policy callback owns any side effects
it performs; refusal does not compensate arbitrary callback writes. Policies
should read eligibility without mutating the selected pile or moving the player.

Concrete ground-item handlers keep precedence and own their eligibility and
transfer contracts. Scripted `groundItems.collect` callers also own eligibility;
this hook is not a global gate over every possible item grant. Container routing
such as open gem/looting bags remains separate from a quantity cap. The remaining
adapter and storage audit is KIT-26 in [BACKLOG.md](BACKLOG.md).

## OSRS adapter

Vanilla retains its existing one-owned-looting-bag rule in content. Both closed
11941 and open 22586 forms count when carried or banked; zero-quantity placeholders
do not count. One successful pickup from a multi-item pile leaves the remainder
on the ground. A later pickup refuses without changing either inventory or pile.
The rule follows the [looting bag reference](https://oldschool.runescape.wiki/w/Looting_bag).
The misleading local `COAL_SACKS` name is corrected to `LOOTING_BAGS`.

Native acceptance supplies bags on the ground and prepares bank contents; it is
not an earned drop or complete looting-bag journey. Actual Take inputs exercise
first pickup, duplicate refusal, open/closed equivalence, banked ownership,
placeholders and reconnect. An ordinary coin stack still transfers in full.
The original-game fixture separately tests positive/zero/default caps,
exceptions, invalid results, changed scenes, same-tile teleport and pile merging
during the policy callback.

```sh
corepack yarn typecheck
corepack yarn workspace @runic/kit check
corepack yarn workspace @runic/kit build-pack
cargo check -p kit-sim --no-default-features
```

The native acceptance tests named here live in the OSRS game's own suite, which is not part of this repository.

On 2026-10-27 all 253 native simulation tests and the native looting-bag
acceptance passed. Workspace typechecking, the kit runtime check, a fresh
vanilla pack build and compilation without default features also passed.
These checks do not establish complete ground-item, bag-storage or Wilderness
combat policy parity.

## Eligibility and recent PvP combat

`getGroundItemPickupFailure(player, stack)` is a second generic hook for the
native fallback. It receives the detached selected `GroundItem`. Undefined
continues; a string refuses with that game message. Exceptions, scripts and
other results refuse. Native code revalidates the original player scope,
position, teleport generation and pile after both eligibility and quantity
callbacks. A concrete ground handler still owns its own policy. Scripted
collectors explicitly consult eligibility; Telegrab now does so before payment,
after payment planning and again at flight arrival. An arrival refusal does not
refund an already committed cast.

Vanilla implements the fifteen-tick foreign-supply restriction in single-way
PvP level areas. Supported cooked food, raw cooking inputs and nonempty potion
doses share the Drop supply classification. Multi-combat and ordinary non-PvP
areas are unaffected. The rule reads the authoritative last player-versus-player
attack clock, now exposed by the existing `LAST_PVP_COMBAT_CLOCK` attribute;
ordinary NPC combat does not start this timer. No fifteen-tick rule, item list,
message or OSRS area definition is part of the native implementation.

The March 2026 own-drop/earned-food exception uses the pile's beneficiary.
Privacy and beneficiary are independent: public piles with an account-backed
beneficiary keep that identity, and different stable beneficiaries do not merge.
Owned scripted spawns and recovered ammunition bind to the live account. NPC
loot captures the beneficiary account when drops are rolled, before the delayed
despawn; checkpointed pending loot cannot be reassigned to a reused connection.
Login/logout rebinds account-backed piles. Raw account identifiers are not sent
to content or the client. Legacy pending drops without a recorded account retain
their previous behavior and need the broader identity audit.

The refusal message is content-authored; exact revision-237 wording still needs
a native recording.

Sources: the 1 October 2025
[Interface Uplift update](https://oldschool.runescape.wiki/w/Update:Interface_Uplift_Round_2)
introduces the restriction and multi-combat exception. The pinned cache date's
[Easter 2026 and PvP update](https://oldschool.runescape.wiki/w/Update:Easter_2026_%26_PvP_QoL_Improvements)
adds own-drop/monster-food collection during PvP. The
[free-to-play PvP reference](https://oldschool.runescape.wiki/w/Free-to-play_PvP)
describes the owned-supply exemption. Complete supply classification and concrete
overrides remain in PAR-65; this timed gate does not establish all Wilderness pickup parity.

The native content check uses actual player attacks and inventory Drop/ground
Take inputs with supplied food/potions. It verifies the real PvP clock, foreign
pile preservation during the window, own food/potion collection and successful
foreign collection after the window. Unit cases check ages 0, 1, 14, 15 and
later, raw/cooked/potion identities, noted/burnt/container exclusions, own and
unattributed piles, multi-combat and ordinary areas. Telegrab cases cover refusal
before payment, invalidation during planning and refusal at arrival. Native kit
cases reject bad/mutating eligibility callbacks and exercise a prepared delayed
loot receipt through checkpoint and connection replacement. The latter is a
lifecycle fixture, not proof of a complete earned NPC-loot journey.

The eligibility checkpoint on 2026-10-27 passed all 88 content unit-test files,
the actual-PvP supply check and looting-bag native regression. The ground,
simulation, combat, differential, PvP and spell suites passed 387 checks
(4/255/63/8/19/38 respectively). Workspace and strict content-fixture
typechecking, kit runtime checks, a fresh pack build, Rust formatting and
compilation without default features also passed.

## Foreign-food Telegrab

The permanent March 2026 rule is now separate from the timed supply gate.
Telegrab's vanilla handler checks supported cooked/raw food, beneficiary,
single-way combat and the content-defined `wilderness` area flag. It applies
without a recent PvP clock. Own food and multi-way areas remain eligible;
potions do not inherit this permanent food-only rule, and the timed supply gate
still applies independently. Both payment planning and flight arrival recheck
current eligibility. The refusal never consumes a foreign pile; pre-payment
refusal spends no runes or XP.

The new generic `world.hasAreaFlag(flag, tile, worldViewId?)` reads authoritative
pack area rules and existing scene semantics. Its default scene is -1. Unknown
flags return false. Vanilla adds the arbitrary `wilderness` flag to its existing
Wilderness zone; no native code recognizes that name or the Telegrab rule.
A PvP world outside that zone has a PvP level but does not inherit this ban.

The handler uses the caster's current area, consistent with the existing timed
gate. Exact casts across single/multi or Wilderness boundaries and exact refusal
wording still require revision-237 recordings under PAR-65. Native acceptance
uses supplied runes and public piles with prepared travel; it verifies actual
spell inputs, zero payment/XP for refused foreign food, owned food after
reconnect, foreign potion collection, the multi-way exception and PvP-world
collection outside the Wilderness. This does not prove a complete earned-food
or NPC-loot journey. Unit cases also change area eligibility during planning
and during flight to verify that stale permission cannot collect the pile.

This checkpoint on 2026-10-27 passed all 88 content unit-test files (including
40 pickup-policy and 10 Telegrab transaction cases), all 38 native spell tests,
the original-game area-flag regression and both new cache-backed native
Telegrab checks. Workspace typechecking, kit runtime checks, a fresh vanilla
pack build, Rust formatting and compilation without default features passed.
