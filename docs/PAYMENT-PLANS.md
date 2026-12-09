# Declared native payments

ENG-90 is in progress. Engine provider contract version 4 retains `runes.planPayment(snapshot, request)` and `runes.planPoweredPayment(snapshot, {weaponId})`. The legacy `pay`, `spendCharge` and `spendPoweredCharge` engine callbacks are retired. A registered rune provider without the regular payment planner refuses regular casts; a missing powered planner refuses built-in weapon attacks. Packs without a rune provider retain native inventory-only rune payment. Deploy matching SDK, engine and migrated packs; old custom payment callbacks are no longer a payment contract. Version 4 also changes curse-strength providers to detached launch facts through a read-only boundary; see [delayed-effect facts](COMBAT-POLICIES.md#launch-facts-for-delayed-effects).

The planner receives detached inventory/equipment slots, charge balances and player JSON state, plus the spell ID, PvP flag and the resolved rune bill. It returns `false` or a `PaymentPlan`. It receives no live Player handle. Host calls are rejected during planning, and even a caught host-call refusal invalidates the result. A thrown callback, script return or malformed declaration also refuses the cast.

A plan declares exact preconditions and next values for inventory slots, equipment slots, equipment charge balances and individual player-state keys. State conditions may be read-only; `{kind:"missing"}` distinguishes absence/deletion from `{kind:"value",value:null}`. Duplicate slot, charge or state-key declarations reject instead of depending on write order. Slots and metadata must satisfy native item bounds and single-instance rules.

The engine checks the captured cast origin/target again after planning, then verifies every payment precondition before any publication. Publication contains no content calls and no fallible host writes. Consequently an invalid later field cannot leave an earlier debit behind. Only declared fields change; the engine does not roll back an unrelated player/world snapshot. Native tick checkpoints cannot split this synchronous commit. Retrying a saved declaration with old preconditions refuses after its debit; a new cast may deliberately produce a new plan.

`PaymentSnapshot`, `PaymentItem`, `PaymentValue` and `PaymentPlan` are exported from `@runic/kit`. Inventory and equipment arrays are indexed by slot. Empty slots use item ID -1, quantity 0 and null state. Metadata uses `charges` and `compostType`. Equipment charge balances remain a separate declared field because the existing equipment store represents them separately from instance metadata.

The native spell fixture uses the contract for loose runes, pouch state and charged equipment. Its tests cover successful casts, late invalid fields, duplicate/out-of-range slots, stale state/equipment, invalid metadata/charges, caught host writes, planner exceptions, checkpoint retries, and preservation of unrelated state. The location commit API now shares the same missing/value state-condition encoding.

Vanilla's prepaid powered-weapon policy now exposes detached `prepaidPoweredCharges` and `planPrepaidPoweredCharge` functions. The existing content adapter uses the same transition: full tridents become partially charged, depleted weapons become their empty form, and revenant weapons retain activation while usable ether reaches zero. Tests cover every supported form, capacity bounds, malformed/versioned balances, and the content adapter's equipped-weapon guard. Native powered attacks now use this pure transition through `planPoweredPayment`, binding the requested weapon to its equipped slot. Equipment-form publication also refreshes the cached weapon identity. Direct content calls to the old adapter still publish through legacy host writes and are not yet atomic.

Vanilla rune-pouch payment now shares a detached loose-first calculation between the production adapter and `planCarriedRunePayment`. The declaration includes inventory preconditions for pouch ownership and ordering, distinguishes missing/null storage, and preserves inaccessible fourth-slot contents in an ordinary pouch. Bills accept item substitutes such as orbs as well as runes; malformed, overflowing or short bills refuse before changes. Vanilla now registers this declaration through the native provider, composed with tome charges and offensive-book-spell ether costs. Rune-saving effects still pay equipment costs. Tome applicability and weapon transitions remain content rules shared with the legacy adapters.

`PaymentPlan.varbits` contains derived presentation writes `{id,value}`. IDs are unsigned 32-bit integers and values are nonnegative signed-32-bit integers. Native publication stages the writes with the current varbit definitions and refuses duplicate IDs, values that would truncate, and conflicting aliases before any debit. It then publishes server vars and outgoing varbit messages with the declared costs, without a post-payment content callback. These are projections of declared payment state, not independently read resource balances. Vanilla uses the same pouch projection for native casts and existing content UI synchronization.

## Remaining ENG-90 work

- The unsafe `packages/kit/src/runtime.ts` direct-cast boundary is retired; finish retiring the native combat-provider callback fallbacks. Telegrab payment and durable-flight recovery are migrated below. The three item-spell transformations are migrated below; retain production adapter coverage in `skills/production/boltEnchant.ts`. Remaining routes must commit or recover their effects with payment, not merely replace the debit callback.
- Verify scene/target invalidation, all affected cast routes, fresh-runtime recovery and no duplicate charge/effect with the migrated adapters. Remove or explicitly retire unsafe legacy payment entry points before closing ENG-90.

The optional new provider is an implementation step, not evidence that existing callback-driven payments are transactional. See [BACKLOG.md](BACKLOG.md) for priority and status.

Validation for the initial native path: 472 native/protocol tests, three server hello/epoch tests, all 25 Runic files, all 63 content files and the no-combat build pass. Native fixtures were regenerated for provider contract version 2. Kit typechecking reports only the two existing protocol encoding-global errors (TST-26); formatting and whitespace checks pass.

Powered-weapon policy extraction: all 64 content test files pass, including the new 14-case charge transition suite.

Rune-pouch extraction: all 65 content test files pass, including declaration preconditions, capacity limits, invalid bills, no input mutation and production item-substitute coverage.

Vanilla native adoption adds actual content-planner integration coverage: pouch payment, final tome-charge depletion, rejected presentation with no debit, checkpoint recovery and successful retry. Content tests cover fire/water/earth PvP policies, zero and final charges, waived rune bills, usable ether and all four pouch UI slots.

Vanilla native adoption validation: 474 native/protocol tests, 66 content files, 25 Runic files, three server hello/epoch tests, the added actual-vanilla checkpoint retry test and the no-combat build pass. Content typechecking reports only the existing TextEncoder/TextDecoder declarations tracked by TST-26.

Powered native adoption uses the same restricted planner runner and atomic commit as rune casts, with target/scene validation before publication. A registered planner's refusal cannot fall back to the legacy debit callback. Native regressions exercise caught host-write attempts, late invalid fields, unchanged balances/geometry, checkpoint retries, PvP permission checks, first-charge and final-charge weapon transitions. The legacy target-mutation test explicitly disables the new planner to retain coverage of the compatibility route until its retirement.

The final-charge native regression exposed live-equipment lookups in attack visuals: after payment emptied a staff, its last projectile disappeared. Launch visuals now use the attack weapon, and landed hits carry that captured weapon through the hit queue for impact/splash selection. Weapon swaps or depletion no longer choose another weapon's visual policy for an already launched hit.

Powered adoption validation: 475 native/protocol tests, all 66 content files, all 25 Runic files, three server hello/epoch tests and the no-combat build pass. Content typechecking still reports only the two encoding-global errors tracked by TST-26. All native fixture bundles/manifests were regenerated for the new optional provider.

Charge now uses shared production with declared timers, the pouch-aware payment plan and recoverable XP. `Unit.timers` composes the existing verified timer participant, supports a target player per timer, preserves absent versus zero timers and compensates attempted writes when a later participant fails. Failure tests cover silent refusal, a lost response after the cooldown write, inventory/pouch restoration and retry. Vanilla now publishes its rune provider as `host.content.spellRunes`; previously the widget service lookup was never wired.

Charge/timer validation: 475 native/protocol tests, all 26 Runic files, all 67 content files and three server hello/epoch tests pass. Additional timer rollback-failure and Charge current-tick tests pass. Content typechecking reports only the two existing encoding-global errors (TST-26); affected native fixtures were regenerated.

Vengeance and Vengeance Other now use the same declared timer/payment transaction as Charge, including recipient-owned rebound timers, caster cooldown, pouch or sack costs and recoverable XP. Targeted casts revalidate captured actor identity, teleport generation, tiles, scope, aid eligibility, health, range and projectile reach at the commit boundary. Failed writes or target changes compensate only declared payment/timer fields; presentation failures after success do not report a refunded cast. Preview performs no writes. All 68 content test files pass; the final focused suite covers 13 Vengeance cases, including target invalidation during commit and successful retry. Content typechecking reports only the existing two encoding-global errors. Native fixture regeneration produces no changes for this content-only migration.

## Atomic teleport scheduling primitive

`TeleportRequest.payment` optionally carries the same native `PaymentPlan`. The native host stages only the requesting player's scheduler state and lock, verifies scheduling, applies the payment, then publishes the staged queue and action ID without callbacks. Refusal preserves previous queued actions, cooldown reservations, the lock and resources, including when replacement was requested. The arrival payload omits the payment plan so restored queued movement cannot pay again. Paid requests reject malformed destinations and negative, noninteger or oversized timing fields. The payment primitive now also builds without combat.

Teleport widgets now use this native primitive with the declared rune/pouch payment and recoverable XP intent. Whole-inventory compensation and the second legacy debit are removed. A missing declaration adapter refuses the cast. Presentation runs after native acceptance, and a lost response does not refund a queued teleport.

Native tests cover accepted payment plus checkpoint arrival, stale-plan retry, scheduling refusal, invalid destination/timing, preservation of replaced actions/locks, and isolation from another player's queue and action-ID allocation.

Teleport primitive validation: 478 native/protocol tests, all five scheduler tests, three server hello/epoch tests and the no-combat build pass. Kit typechecking reports only the two existing encoding-global errors tracked by TST-26. The scheduler suite also passes without its optional serde feature.

Teleport widgets capture source tile, plane, world view and teleport generation; native requests reject a mismatch before payment or queue changes. The origin and payment declaration are omitted from the saved arrival payload. `planXpIncrements` reuses the existing cumulative XP journal by running its transition against a detached state draft, retaining exact preconditions and unrelated pending grants. Native publication therefore commits XP intent with resources and scheduling; ordinary delivery or login/tick recovery can finish it without duplicate XP.

Widget tests cover refusal, acceptance, a response lost after publication, no local debit during planning, pouch UI projection and recoverable XP delivery. Framework tests cover detached XP planning and existing grant/total preservation; native tests cover stale source tile, plane, view and teleport generation.

Teleport widget adoption validation: 479 native/protocol tests, all 27 Runic files, all 69 content files, three server hello/epoch tests and the no-combat build pass. Content typechecking reports only the two existing encoding-global errors (TST-26). Native fixtures were regenerated.

## Direct-spell audit and ground transfer

The audit originally found alchemy, jewellery enchantment and superheat in `widgets/itemSpells.ts`, and Telekinetic Grab in `widgets/telekineticGrab.ts`. All three item-spell routes have since moved to shared production (below); Telegrab has also moved to paid named scheduling (below). The old runtime override called `pay` before native execution and `spendCharge` afterward; it is now removed along with native direct execution. Replacing that callback alone does not make these routes transactional:

- Alchemy reserves its target with a live inventory write, probes output capacity by adding/restoring inventory, then pays before adding coins. Its protected-item policy, target reservation, output, cooldown and XP must become one declared outcome; retain the rule that an alchemised rune cannot fund its own cast.
- Enchantment pays before replacing the selected jewellery. Output insertion and resource payment can choose the same freed slot, so their slot transitions must be planned together. Unique-output ownership and unlock checks must remain valid at commit.
- Superheat removes selected ore and other inputs before payment, then adds the bar and separately consumes coal-bag state. Plan inputs, catalyst, bag coal, output, cooldown and both XP grants together; preserve selected-slot consumption and equipment-dependent XP.
- Telegrab pays and grants XP before scheduling a closure for arrival. Payment, cooldown, recoverable XP and a durable pending-flight identity must commit together. Arrival must revalidate the original pile, player scope and pickup policy; changed or missing piles may legitimately fizzle after a paid cast. A content epoch must not silently discard an accepted flight. Retire the closure-only arrival when adopting that contract.

`groundItems.collect(player, expectedStack, quantity)` now handles the arrival transfer atomically. It compares the queried stack snapshot, checks scene/plane and exact quantity, stages inventory insertion, and removes the visible, unexpired pile before publishing inventory without callbacks. Capacity, stale snapshot, metadata or visibility refusal changes neither inventory nor ground. The API leaves reach and game-specific pickup limits to its caller. It is a conditional transfer, not a durable operation receipt: callers must not blindly retry an unknown response or compensate it with inventory writes.

Telegrab now uses this operation instead of separate inventory-add/ground-remove calls and whole-inventory restoration. Native tests cover successful partial and complete transfer, stale-snapshot refusal before and after checkpoint restore, full inventory, private/expired piles, other worlds/planes, invalid quantities and metadata preservation. At this stage the native spell fixture still used a simplified Telegrab hook; it did not yet exercise the game handler. Spell payment and durable flight scheduling remain open.

Ground-transfer validation: 482 native/protocol tests, all 27 Runic files, all 69 content files, three server boot/epoch tests and the no-combat build pass. Native fixtures were regenerated. Content typechecking reports only the existing two encoding-global errors (TST-26).

The direct-route audit subsequently replaced that simplified hook with the actual `tryCastTelekineticGrab` implementation. The fixture now exercises its two-tick flight, normal and pouch rune payment, native atomic collection and arrival revalidation. A five-case regression covers replacement by a new pile of the same item, inventory filling after launch, world/plane changes and death; each preserves the pile and delivers no item, while retaining the accepted cast's cost and 43 Magic XP. All 27 native spell tests pass against the rebuilt fixture. This supplies real handler integration evidence; it does not close the pending-flight epoch recovery or payment transaction work above.

## Alchemy production adoption

Low and high alchemy now use the shared production transaction. The target is reserved only in a detached inventory, then the rune-storage adapter plans against that reservation. Its resulting slot edits compose with the target removal before coin insertion. An alchemised rune cannot fund its own cast; remaining units can. Capacity is calculated on the final paid inventory, so slots freed by the costs may hold the output. No live add/restore probe or legacy `magic.executeCast` payment remains in alchemy.

The same unit commits pouch state, declared coal/gem-bag cleanup, the next cast tick and recoverable Magic XP. `ItemSpellOptions.alchemyState` replaces the post-payment `onAlchemised` mutation callback. Source tile/plane/world, combat and teleport generations, equipped items/charges, spellbook, Magic state and hitpoints are rechecked at commit; invalidation compensates declared costs/effects while preserving unrelated movement. Animations and pouch synchronization run after commit; presentation or XP-delivery failure cannot refund coins or report a failed cast after publication.

Content regressions inject silent and post-write inventory/cooldown failures, bag-write failure and source movement, then verify full compensation and successful retry. They also cover reserved runes, capacity refusal with no live writes, low-alchemy yield/timing, presentation failure and a lost XP acknowledgement. Native integration exercises loose and pouch payments, queued cooldowns, actual XP receipt delivery and checkpoint restoration without duplicate rewards. Jewellery enchantment, superheat, Telegrab payment/durable flight recovery and retirement of legacy callbacks remain ENG-90 work.

The native spell fixture now binds the same OSRS kit extensions as the game, so the final spellbook guard is exercised rather than mocked. Item-spell clicks queued behind cooldown still use the existing local scheduler callback; no payment occurs until dispatch, but preserving those queued clicks through a content epoch remains part of the direct-route recovery audit.

Alchemy adoption validation: 484 native/protocol tests (including all 28 spell tests), all 70 content files, all 27 Runic files and three server boot/epoch tests pass. The final focused alchemy suite passes 11 cases, including lost XP acknowledgement. Content typechecking reports only the two existing encoding-global errors tracked by TST-26. Native fixtures were rebuilt.

## Jewellery enchantment adoption

Enchantment now shares alchemy's detached target reservation and rune-payment planner, and uses production for the transformed item, pouch state, cooldown and recoverable XP. A single target stays in its selected slot even when rune payment frees an earlier slot; a stacked target retains its remainder and inserts one output through the ordinary capacity policy. Unlocks, source identity/state and unique-output ownership are rechecked at commit. A newly banked unique output refuses the transaction without removing that independently acquired item.

`Unit.afterExchange` declares fixed-slot outputs after exchange planning. Destinations must be empty and unique, with valid bounded IDs/quantities; multi-item outputs require a stackable item without instance metadata. The outputs cannot pay the same unit's costs or overwrite exchange rewards. All slot changes remain part of the same verified commit and compensation. This is a framework capability; spell identifiers, rune storage and item rules remain in content.

Content regressions cover silent/lost replacement writes, cooldown failure, source movement, changed unlocks, newly owned unique outputs, stacked targets and capacity refusal without live probes. Framework regressions cover cost ordering, output collisions and compensation. Native integration covers both selector/level spells, banked unique-output refusal, pouch payment, exact selected-slot placement and checkpoint restoration without duplicate item or XP delivery. Superheat, Telegrab payment/durable flight recovery, queued item-click recovery and legacy callback retirement remain open.

Enchantment adoption validation: 485 native/protocol tests (including all 29 spell tests), all 71 content files, all 27 Runic files and three server boot/epoch tests pass. Content typechecking reports only the two existing encoding-global errors (TST-26). All affected native fixtures were rebuilt.

## Superheat production adoption

Superheat now plans selected-ore consumption, remaining materials, catalysts, rune/pouch costs and output insertion in a private inventory draft. The selected ore is consumed before other copies. Shared production commits those changes with the cooldown, recoverable Magic XP and recipe-skill XP. Catalyst, level/boost, unlock and equipment-dependent XP policies remain in the game definitions. Source and recipe-skill state are rechecked at commit.

`ItemSpellOptions.coalStorage` now returns a read-only `prepare(quantity)` transaction instead of an irreversible `consume` callback. Vanilla uses the existing verified state participant with the captured coal balance as an explicit precondition. A stale balance refuses without overwriting a newer value; partial or lost writes compensate the attempted debit. All three item spells now share detached rune planning, and `itemSpells.ts` no longer calls `magic.executeCast`, probes capacity through live add/restore operations or performs whole-inventory restoration.

The superheat failure suite covers silent/lost slot and coal writes, cooldown failure, movement, changed skill/unlock eligibility, stale coal state, capacity refusal, presentation failure, selected-slot priority, catalyst replacement and equipment XP. Native integration covers iron/steel selection, loose/bag coal, both XP awards and checkpoint restoration without duplicate rewards. Telegrab is now the sole vanilla caller of the runtime direct-cast execution path; its payment and durable flight, queued item-click recovery and legacy callback retirement remain open.

Superheat adoption validation: 485 native/protocol tests (including all 29 spell tests), all 72 content files, all 27 Runic files and three server boot/epoch tests pass. The focused superheat suite covers 13 cases. Content typechecking reports only the two existing encoding-global errors (TST-26). Affected native fixtures were rebuilt.

## Atomic named-action scheduling

`ActionRequest.payment` now uses the same native payment declaration as paid teleports. Both `actions.request` and `actions.schedule` stage the requesting player's queue and lock, verify scheduling, then publish payment and scheduling without content callbacks between them. Refusal preserves existing work, group reservations, action IDs, locks and resources even when replacement was requested. The queued payload contains only `data`; payment and origin are not replayed at execution.

Paid requests require the authoritative current tick, integer nonnegative bounded delay/cooldown values, a named kind and valid groups/flags. Optional `origin` checks tile, plane, world view and teleport generation. Paid payloads reject nested `$fn` handles: callers must register a named action with serializable data, not queue a local closure. Named-handler changes across pack revisions remain KIT-30 policy; queue acceptance alone does not prove a particular content effect is recoverable. Callers must not refund or blindly retry a lost response.

Native acceptance commits one debit and a named flight, checkpoints, loads a fresh content runtime, and verifies one arrival without another debit. It also covers stale payment retries, replacement refusal preserving a queued teleport/lock, pending-group and full-queue refusal, malformed requests, stale origins and callback payloads. A fractional-timing regression exposed truncation in the shared numeric reader: paid action and teleport timing now use strict integer parsing, as do paid teleport destinations. Fractional timestamps, delays, cooldowns and teleport coordinates reject before mutation.

### Telegrab adoption

The actual Telegrab adapter now submits one paid named action containing the original pile identity, scene and player session. Rune/pouch payment, cooldown, cumulative XP intent and the two-tick flight commit together. It rechecks source eligibility after planning, and native origin/precondition checks reject stale requests. Refused scheduling leaves costs, cooldown and XP untouched. A lost acceptance response is never locally refunded or blindly retried; presentation failures cannot undo the accepted flight.

Each fresh content runtime registers the arrival handler by name. Arrival rechecks session, scene, health, original pile, current pickup policy and inventory capacity before atomic ground collection. Missing or invalidated targets legitimately fizzle after payment. Native integration checkpoints an accepted real cast, reloads the content runtime, and verifies one collection and one XP award. Queue saturation preserves all queued actions and resources; only the normal incoming-cast interruption epoch advances. Focused content tests cover refusal, acceptance, lost responses, presentation failure and changed equipment during planning.

This removes the last vanilla caller of the runtime direct-cast route. Legacy callback retirement and the final route/recovery audit remain ENG-90 work.

Paid-action validation: 489 native/protocol tests (including all 33 spell tests), all 72 content files, all 27 Runic files, three server boot/epoch tests and the no-combat build pass. Content typechecking reports only the two existing encoding-global errors (TST-26). The named-action fixture was rebuilt.

### Queued item-click recovery

`createItemSpells.isReady` previously persisted `itemSpells.queued` but dispatched it through a local `host.scheduler.at` closure. The saved click outlived its executor when the content runtime reloaded. No payment occurred until the callback cast, so this lost an accepted click rather than a debit.

Item spells now register `spell.item.pending` on each runtime. The paid-action boundary atomically publishes a versioned, session-bound click marker and its named continuation, with a shared replacement group enforcing last-click-wins. Scheduling verifies the captured cooldown and previous marker; refusal preserves the previous click and resources. A lost scheduling response is not refunded or retried. No rune or target is consumed while waiting.

Execution verifies the session, marker and selected item, then invokes current spell validation and the existing production transaction. It consumes the marker before casting so duplicate delivery cannot repeat the reward. A changed cooldown may queue the click again; changed requirements or targets refuse without payment. Old session work cannot cast for a replacement session. Content revision migration remains KIT-30 work; legacy markers without named actions require reselection.

Native tests checkpoint and reload the real runtime before a queued alchemy cast, replace an alchemy click with enchantment, reject a changed slot, and exercise full-queue refusal. They assert costs, items, XP and no duplicate delivery. Content tests cover lost acceptance responses, new sessions, superseded markers and duplicate execution. All 37 native spell tests pass. The remaining ENG-90 work is legacy callback retirement and final route/recovery acceptance.

### Direct execution API retirement

`MagicCore.executeCast`, its runtime override, and native `magic.executeCast` dispatch are removed. No gameplay caller remained after the item-spell and Telegrab migrations. The native route accepted a caller-supplied `paid: true` flag and could publish charges/effects independently of declared payment. Raw calls now return an unsupported-method error, including attempts with a fabricated successful validation or prepaid flag. A native regression verifies unchanged inventory and XP for both flag values. `validateCast` remains a read-only eligibility/cost query; gameplay effects use shared production, paid named actions or the authoritative combat path.

This is a breaking SDK/host change: deploy matching builds and migrate custom direct callers to those transaction contracts. All native fixture packs are rebuilt. At that checkpoint, the remaining legacy surface was `RuneProvider.pay`, `spendCharge` and `spendPoweredCharge`, their vanilla/fixture registrations, native `KitContent.pay_runes` fallback and powered-combat fallback. Retire these together with explicit refusal for missing required payment planners; absence of a callback must never imply a free powered attack. Preserve the native inventory-only payment path where it is the declared/default cost model, and retain source/target invalidation regression coverage when migrating the old callback fixtures.

### Powered callback retirement

Powered combat now requires `planPoweredPayment` to return an accepted declaration. A missing planner or refused plan rejects the attack before hit publication. `RuneProvider.spendPoweredCharge`, the native provider key/fallback and vanilla/fixture registrations are removed; pack-owned custom storage must declare its cost through the planner. Intentionally cost-free powered actions still need an explicit successful plan. The lower-level prepaid-charge helper remains used by the regular spell equipment callback until that separate route is retired.

The powered refusal matrix now covers missing planners alongside impure planning and invalid late writes. It checks each tick for queued attacks, preserves charges, target health and caster XP, repeats after checkpoint restoration, then reloads a fresh content runtime and verifies exactly one successful debit. The old powered mutation callback test is superseded by this matrix because that callback can no longer execute. That checkpoint left the regular spell callbacks and the final acceptance audit open; the regular callback retirement below supersedes that state.

### Planner capability and failed-job isolation

Snapshot-only planners now reject sandbox-owned registry, random/time and timer
operations through `Host.authorize`, alongside ordinary host calls. Previously,
registering a handler inside a planner bypassed its call-only guard and the
otherwise valid plan still debited runes. The native refusal matrix reproduced
that debit before the fix; registration, random and timer attempts now refuse
even when caught.

Failed planning also drains pending Promise jobs while the restricted planning
host remains active. A job queued before a thrown error cannot write a location
on a later unrestricted entry. The matrix preserves rune inventory, pouch and
unrelated state across repeated refusals/checkpoint restoration, then verifies
one valid payment after removing the bad planner mode. All 38 native spell tests
passed on 2026-10-27 in 15.12 seconds. The shared policy boundary and exception/
fuel-exhaustion checks are documented in [COMBAT-POLICIES.md](COMBAT-POLICIES.md).
ENG-90 remains open for legacy callback retirement and the complete route audit.


## Regular spell callback retirement

Provider contract version 3 removes `RuneProvider.pay` and `spendCharge`, their
engine member constants and the native callback fallback. Vanilla no longer
registers them. A present rune provider owns its external supplies and equipment
costs: omitting its planner refuses without falling back to loose inventory
payment. With no rune provider, the existing native inventory cost model remains
available. Empty bills still pass through a registered planner so saved runes do
not bypass equipment costs.

Combat, location and PvP fixtures now declare inventory transitions instead of
mutating inventory from callbacks. Combat and location source/target mutation
checks remain at the read-provider boundaries; their former post-debit mutation
stages now attempt forbidden reads/writes from planners and prove refusal before
any cost, effect or XP. The existing declared-plan matrix retains partial/stale
cost, equipment, pouch, state, projection and asynchronous-job refusal coverage.
New native acceptance removes the regular planner, retries across checkpoint
restoration without resources, target HP or XP changing, reloads a fresh content
runtime and earns one paid cast. A separate check proves the no-provider native
inventory path. SDK validation rejects the retired member names.

This retires opaque regular payment callbacks; it does not establish complete
OSRS resource policy or close the route/recovery acceptance audit in ENG-90.

Validation on 2026-10-28: all 501 `kit-sim` tests pass; the final 46-spell rerun
also covers both absent and explicitly cleared provider sections. All 274
JavaScript test files pass (Vite's localhost-serving check required loopback
access), along with SDK runtime checks, workspace typechecks, the no-combat
build, formatting and whitespace checks. The rebuilt vanilla pack passes native
Count Draynor ranged/magic damage-XP acceptance in 61.11 seconds against all
2,869 collision maps. All native fixture bundles were regenerated.
