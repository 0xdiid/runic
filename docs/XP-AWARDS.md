# Policy-adjusted XP awards

`getSkillXpAward` now governs native combat, native location-spell XP,
immediate `kit.host.skills.addXp` awards and the shared recoverable XP journals.
Game rules remain content callbacks; the engine has no tutorial, skill-cap,
activity or league identifiers. Missing policies retain the original award.
Invalid, throwing, asynchronous or effectful policies grant zero XP.

## Decide when earned

`prepareXpGrants` freezes each bounded reward's adjustment before its eligibility
transaction commits. An existing pending key reuses the frozen decision and
rejects a different original request. Duplicate identical inputs freeze once.
`prepareXpIncrements` adjusts each increment before adding it to a cumulative
stream; it never applies a multiplier or cap to the entire historical total.
Multiple awards in one transaction include earlier planned awards in later
skill reads, so a cap can keep the whole threshold-crossing award and suppress
the next one.

The original `runic.xpIssued:<namespace>` counter remains in tenths. A stream
whose adjusted totals differ also retains `runic.xpAdjustedIssued:<namespace>`.
The pending grant's `amount` is the adjusted total; optional `baseAmount` retains
the original total when different. Identity policies preserve the previous save
and transaction shape. Legacy counters and pending grants without adjustment
metadata are already-earned identity decisions and are not recalculated.

Commit/rollback these counters and the pending journal with production outputs,
quest eligibility or other earning state. Rollback attempts every restoration,
even if restoring one key fails. `planXpIncrements` computes the same transition
in a detached state draft and returns preconditioned native payment edits; it
reads policy facts from the real player and never writes live planning state.

`deliverXpGrants` sends the frozen amount through the existing native receipts.
It does not call the policy. A changed lesson, multiplier, activity or world
therefore cannot change a committed reward during delivery or recovery. Adjusted
receipts bind both original and effective XP: a once-only key cannot be reused
with a different original award that happens to have the same adjusted amount.
Cumulative receipts retain both totals and reject one advancing while the other
moves backwards. Older totals remain no-ops. Unadjusted receipts retain their
three-element representation; adjusted streams add original tenths as a fourth
element. Existing saves require no rewrite.

Immediate, unreceipted kit awards evaluate once before native commit. Receipted
calls are delivery primitives for already-frozen intents, not another adjustment
boundary. Internal native host dispatch applies the amount supplied; engine-owned
award producers must explicitly consult the policy. The native location-spell
producer now does so, alongside combat. This avoids synchronous script re-entry
from a borrowed `WorldHost`.

## Native combat earning context

Native combat passes `context.combat` to `getSkillXpAward` with `phase` (`cast`
or `damage`), captured target kind/ID/type, source attack type, optional spell ID,
launch tick and earning tick. Target IDs are facts, not live handles; an NPC type
can be null when unavailable. No policy should infer these facts from a player's
later target or equipment. Spell base XP is a cast award after payment; damage
XP uses actual applied damage. Target metadata is captured before post-hit
effects can remove or replace the target. The native policy still runs once
immediately before each skill-record update, with the existing tenths truncation.

Pending hits already retain their attack origin and lifetimes, so restored
flights produce the same earning facts without another cast award. The source
lifetime is bound to its account before the combat phase; a later callback cannot
transfer an earned award to another account occupying that numeric player slot.
A same-account lifetime change retains the earned award. This does not introduce
a durable offline reward queue or establish every cross-session reward policy.

The core regression distinguishes cast/damage ticks and preserves target type
when an effect removes the actor before award generation. Native spell acceptance
clears targeting, restores a pending hit and verifies reduced damage XP alongside
full cast XP. A lethal-callback fixture advances the source lifetime: retaining
the account keeps exact XP, while substituting another account grants none.

Vanilla uses these facts for Count Draynor's damage-XP reduction: one fortieth
of normal damage XP, while ordinary spell base XP and quest rewards remain
separate. The indexed [Wiki mirror's infobox](https://danielpgleason.com/osrs/reference/count-draynor-a52da93b/)
reports -97.5%; the primary [Slayer experience table](https://oldschool.runescape.wiki/w/Slayer/Experience_table)
reports 0.8 for his 35 HP, consistent with that factor and tenths truncation.
This is sourced configuration with native acceptance, not a revision-specific
recording. Other NPC modifiers, Slayer reward routing and exact revision-specific
quantization remain part of PAR-62 in [BACKLOG.md](BACKLOG.md).

## Project committed pending XP

`skills.projected` reads actual skill XP plus committed pending adjusted awards,
subtracting the native receipts already delivered under each key. A lost journal
acknowledgement therefore does not count the same XP again. It validates journal
and receipt identity, uses the declared level curve and XP cap, and never changes
the player. An optional additional amount supports planning sibling awards.

Skill reads inside award policies use that projection, including native combat
policies. Ordinary skill reads retain actual delivered XP. Pending grants across
different production/reward namespaces participate in the same skill projection.
A new production action cannot pass a cap merely because earlier earned XP is
still awaiting delivery.

## Read-only callbacks inside an entry

`Kit.readPolicy` evaluates a synchronous JSON callback under the native fact-read
capability without re-entering `Sandbox` or holding a mutable host borrow across
the callback. Native and nested policies share the same allowlist: saved player
state, variables, skills, position and canonical tick/time. Effects, deterministic
random draws, registrations, scheduling and nested policy evaluation refuse.
Catching a denied operation does not turn the result into a valid decision.

The transport preflights authorization before allocating callback handles or
using SDK shared-read caches. A denied registration cannot mutate the function
handle table before native dispatch rejects it. Policy boundaries clear shared
reads and advance the host stamp.

Already queued Promise jobs finish before policy evaluation under their original
host. Jobs queued by the policy drain before the capability is restored, including
when it throws or exhausts fuel. They cannot publish a write during a later
unrestricted entry. Asynchronous return values are rejected. This isolates host
effects, not arbitrary mutations of module-local JavaScript objects; policies
must still be authored as pure calculations over facts.

## Acceptance

Native regressions cover per-increment cap crossing, immediate awards, native
location spells, changing multipliers before delivery, original/effective receipt
bindings, acknowledged and unacknowledged cumulative totals, a fresh runtime after
checkpoint, once-only pending retries and refusal/recovery after effectful or
invalid policies. Sandbox tests additionally check unchanged RNG/registration,
pre-existing Promise work, caught denials, queued writes before exceptions/fuel
exhaustion, and subsequent normal calls. Unit fault matrices restore both counters
and the journal after failures before and after each write.

A prepared Tutorial Island Woodcutting lesson supplies only its starting axe and
location. Actual placed-tree operations earn all XP: seven ordinary logs reach
175 XP/base level three, and a subsequent earned log adds no XP. Reconnect retains
the earned level and logs. The separate connected fresh-character tutorial still
proves its complete authored route through departure. These do not establish exact
revision-specific tutorial presentation or complete skill-method coverage; those
remain TST-27/PAR-61 in BACKLOG.md.

## Validation — 2026-10-27

All 275 native kit tests passed in 142.37 seconds, all 39 spell tests passed in
9.56 seconds and all eight frozen simulation differential scenarios passed in
3.74 seconds. The focused XP/receipt matrix passed all 13 tests, including
native location conversion and original/effective receipt refusal. The refreshed
combat, drag, PvP and trigger fixture suites passed 63, 3, 19 and 8 tests
respectively. All 14 sandbox tests and four React bridge tests passed.

All 265 JavaScript test files and workspace typechecking passed. The host-method
manifest was regenerated (521 methods, 36 hot), all eleven native fixture bundles
were rebuilt, the no-default-features build passed, and formatting/diff checks
passed. The first broad JavaScript run exposed a stale host-method manifest;
regeneration and the full final run resolved it.

All four native tutorial checks passed together in 131.45 seconds against the
fresh vanilla bundle
`be3189547f0ac7386f44f762ca4857b2d662d3fd733ea7bae4be12c305bc5dfb`,
each loading all 2,869 collision squares. They cover the connected fresh account
through departure, prepared departure refusal/recovery, actual-rat protection
and earned Woodcutting through the level-three cap. The Woodcutting fixture
supplies its axe/lesson/location; it supplies no levels, XP, logs or random
outcomes. The full connected account supplies no progression state after creation.

## Combat-context validation — 2026-10-28

All 509 shared combat/simulation checks passed, including 44 spell tests, 66
native combat tests and the frozen combat/simulation recordings. Core coverage
keeps cast/damage phases and target type after post-hit removal. Native coverage
verifies cleared targeting plus checkpoint recovery and models a lethal callback
changing the source account/lifetime before commit. All 273 JavaScript test files,
workspace typechecking, SDK runtime validation and the no-default-feature compile
check passed.

The prepared Count XP journey passed in 64.04 seconds with all 2,869 collision
maps, earning exact ranged, magic-damage and Hitpoints deltas, full Wind Strike
base XP and checkpoint retention. The four existing Count recovery, garlic,
coffin reward and disposal checks passed on the same production code. The new
journey initially used the compact spell fixture's button identifier; the vanilla
journey now sends its canonical Wind Strike ID, as the tutorial acceptance does.
Fresh vanilla bundle: `0c73ebf045fd2da2150d6ed5b1fbea25895b41b33c179edba2f408d5c4887ec7`.
