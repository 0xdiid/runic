# Resource-node declarations

Mount `ResourceNode` in the world tree to bind a native location resource. The declaration owns its action, first swing, repeat timing, live gates, reward transaction, depletion timer and visual restoration:

```tsx
<ResourceNode ops={["gather"]} definition={{
  kind: "village.reeds",
  locIds: [objects.reeds],
  skill: skills.foraging,
  interval: 3,
  requires: ({ player }) => canGatherReeds(player),
  reward: {
    exchange: { give: [{ item: items.reed, quantity: 1 }] },
    xp: 4,
    message: "You gather a reed.",
  },
  respawnTicks: { min: 8, max: 12 },
  depletedLocId: objects.cutReeds,
}} />
```

Identifiers and access policies belong to the game. `roll` optionally supplies its success formula; it runs only after checking the current world, plane, adjacency, depletion and requirements. A failed roll schedules another attempt. The first execution presents the swing without rolling, then waits `interval` ticks. Successful depletion ends the loop. Omitting `respawnTicks` creates an inexhaustible resource that repeats until a gate or reward transaction fails. Cancellation remains owned by the native action scheduler.

Use `mode: "single"` for an immediate pick that never schedules another attempt. Its `interval` reserves the request and result cooldown. Wheat, onions and flax use this mode. `hideWhenDepleted: true` removes the live loc temporarily; respawn and unmount clear that removal in the original world. It is mutually exclusive with `depletedLocId`. Use the reward's `animation` for success-only animation; the declaration's `animation` runs on swings/attempts. `faceTarget`, `successSound`, `inventoryFullMessage` and `busyMessage` declare optional feedback.

Concrete hydrated location bindings let separate declarations use the same verb. `kind` must be unique among mounted resources and actions. The component belongs in a world scope: its tracker is shared by players, while node identity includes world instance, plane and tile. Alternate live location IDs can share one declaration and respawn to the ID that was harvested.

## Transaction boundary

Receipted item/ground rewards may set `creditOnPickup: false` when the game has
already committed acquisition credit with the originating action. The optional
policy is validated and saved with reward intent and the native delivery receipt,
and a suppressed ground stack exposes `creditOnPickup: false` in host queries.
Omitted/true retains ordinary pickup credit. Content decides what acquisition
means for its game; the framework forwards the policy without selecting rewards
or maintaining a game-specific collection. OSRS telegrab honors this flag (and its
legacy suppression hint), so recovering a previously credited reward to the ground
does not count it again when collected.

`resourceNode` in the kit composes the shared gathering loop and production executor. Rewards use the native slot inventory adapter and production's item, auxiliary player-state, native-var and pending-XP transaction. A prepared depletion participant writes and verifies the timer in that same synchronous transaction. Rejected or partially applied timer writes restore the reward and pending XP, and remove the attempted timer. Inventory capacity rejection occurs before timer writes or randomized duration draws.

`createDepletion().prepare()` freezes the request and exposes `commit`, `rollback` and `afterCommit` for framework composition. Commit rejects stale node occupancy or a replaced mount owner. Rollback never removes a timer belonging to a different plan. Native tracker wrapper identity is not stable, so mount ownership is tracked separately. Visual changes happen only after commit; failures are logged without making a committed reward retryable.

Respawn restores the original location in its original world. Unmount unregisters the tracker and restores outstanding depleted visuals without running game respawn callbacks. Timers are scoped to the content mount; they are not persisted through server restarts. The lower-level gathering and depletion APIs remain available for resource policies such as multi-yield nodes, forestry lifetimes, banking perks and charged tools.

## Acceptance evidence and remaining integration

`packages/runic/test/gathering.test.tsx` exercises actual JSX bindings and action execution: first swings, live requirements, failed rolls, repeat timing, two resources sharing a verb, full inventory, instance-scoped depletion, respawn, unmount, stale plans, recreated native-style tracker wrappers, silent/partial/incorrect timer writes and failed presentation. Existing shared production tests cover inventory/state/var rollback and durable XP recovery.

The OSRS game's tests (`resource-nodes.test.tsx`) verifies the migrated wheat, onion and flax bindings: original cooldowns and respawn durations, success animation/sound, no picking XP, full-inventory feedback, shared-node competition, instance isolation, malformed requests, rejected inventory/timer writes and respawn/unmount restoration.

This declaration currently uses native slot inventory. Wheat, onions and flax are integrated; [JSON recipe production](JSON-PRODUCTION.md) runs over the shared exchange contract. The custom resource/recipe audit remains KIT-26 work. Complex OSRS resources must retain their formulas and special policies when migrated; the declaration does not make those policies implicit. The authoritative remaining scope is in [BACKLOG.md](BACKLOG.md).

## Custom recipe audit (in progress)

This is an implementation inventory for KIT-26, not a claim that all custom recipes have been reviewed. Preserve game-specific slot selection, pacing and outcome rules while moving verification, compensation and reward delivery into shared production.

| Adapter | Finding and disposition |
| --- | --- |
| `skills/production/moonKey.tsx` | Migrated: exact tooth/loop slots declare one immediate production unit. Shared execution verifies both writes, restores partial failures and emits success only after commit. No XP is granted. |
| `skills/production/hotWater.tsx` | Migrated: Make-X selects an immediate batch; all selected pairs commit or compensate together. Selected bowl/cup slots take precedence, stale selections reject, returned bowls remain in their original slots, and menu callbacks remain one-use. |
| `skills/production/cakePreparation.tsx` | Migrated: cake and chocolate-cake handlers use shared production, retaining level gates, exact selected ingredient slots, returned containers and two-tick actions. Chocolate-cake XP uses the durable production journal and recovers lost acknowledgements without another cake or duplicate XP. |
| `skills/production/dough.tsx` | Migrated: selected flour and water slots, both returned containers and the first free output slot commit through shared production. This fixes valid native writes being rejected by comparing a slot-bearing snapshot with slot-less expected contents. All four doughs and three water vessels retain their level gates, one-tick action, capacity policy, zero preparation XP and tutorial delegation. Tests cover all outputs/vessels, silent and lost-response failures at each write, malformed/stale selections, full inventory and boosted levels. |
| `skills/production/pineapple.tsx`, `stewPreparation.tsx`, `piePreparation.tsx` | Migrated pineapple cutting, all eight stew/curry preparations and burnt pie/stew/curry emptying to shared verified production. Selected ingredients, both pineapple/knife variants, three-leaf selection priority, output capacity, returned containers, level gates, two-tick preparation and zero XP remain content policy. See transaction acceptance. |
| `quests/definitions/lunarDiplomacy/{helm,staff,potion,kindling,seal,babaYaga,investigation,oneiromancer,clothing,rimae,reclaim,meteora,selene,pauline,dreamTravel,dreamTrees}.tsx` | Migrated selected ritual crafting, seal/vial/investigation handouts, potion/staff offerings, clothing storage, ritual item returns/replacements, quoted suqah tanning, paid equipment reclamation, selected tiara exchange, ring digging, receipted cape delivery and selected dream-entry kindling consumption and tree trial start/log/deposit transactions. Dream trees now declare one-log private depletion, forty-tick respawn, tool animation and activity/session continuation keys through the shared resource node; competition progression and timing remain content policy. Dream entry composes the [shared world participants](WORLD-TRANSACTIONS.md) for relocation and owned actor placement with its milestone. Shared production owns compensation and recoverable XP; content declares recipe IDs, altar order, live prerequisites, stage transitions and duplicate ownership policy. Read-only guards validate before and after auxiliary state commits. Native staged acceptance exercises actual inputs; it does not establish full quest completion. Remaining adapters are tracked by PAR-64. |
| `skills/production/bananaRum.tsx` | Migrated: banana slicing and all rum variants declare shared production writes, retaining the selected knife and its metadata for slicing, consuming each variant's reagent, and emitting the original message after commit. |
| `skills/production/hammer.tsx` | Migrated: hand-variant swapping uses verified shared production and preserves the hammer's instance state on success and rollback. Carried/equipped hammer eligibility remains game-owned. |
| `skills/production/karambwanVessel.tsx` | Migrated: shared production commits one selected bait and the vessel replacement together. Vessel and remaining bait-stack state are preserved; consuming the last bait empties its slot. Feedback follows commit. |
| `skills/production/fractionationStill.tsx` | Migrated transactions: loading tar, redeeming a completed barrel, coal consumption, valve changes and timer steps use shared production with verified progress/settings writes. Redemption resets eligibility with its reward; private model drafts publish only after commit. Missing barrels and rejected writes preserve pending rewards. The OSRS distillation model and its epoch-scoped interface/timer lifecycle remain custom adapters. |
| `skills/production/sulphur.tsx` | Migrated: gathering and grinding use shared verified production transactions. Grinding retains first-matching-input and first-free-output slot policies, selected-input/tool validation, tool state and success-only animation/sound/message. All three formations retain full-inventory feedback and grant no XP. |
| `skills/production/quicklime.tsx` | Migrated: shared production commits the first lime and optional pot with first-free-output placement and tool retention. The no-pot branch applies its nonlethal burn only after commit, before sound delivery. Tests cover output in either consumed slot or a separate free slot, rejected writes, metadata restoration and damage at 1/3/10 HP. |
| `skills/production/limestone.tsx` | Migrated: the three-tick script retains live location/selected-input checks, then executes shared production with first-match/output placement. Rejected writes restore metadata and never burn the player. The OSRS protective-glove policy remains in content, and the unprotected burn follows commit before completion sound/message. |
| `skills/production/milling.tsx` | Migrated: filling, operating, collecting and pot emptying use shared production. Grain/hopper state and flour counts/display vars/collected pots commit and compensate together. The 30-flour capacity, selected containers, empty/full feedback and persisted hopper state remain game-owned. Tests cover silent/partial inventory/state/var failures, retries, duplicate requests, capacity and independent player counts. |
| `skills/production/milking.tsx` | Migrated: delayed milking and bucket emptying use shared verified production with the three-tick action, selected bucket and full-inventory replacement preserved. Requests capture world identity and reject changed coordinates/plane/world, changed buckets and malformed or legacy unscoped payloads. Silent/partial writes restore bucket metadata and suppress success feedback. |
| `skills/production/jogreBones.tsx` | Migrated: delayed furnace conversion uses shared production with durable cumulative Cooking XP. The request captures world identity and retains the three-tick delay and live furnace/adjacency/selected-bone checks. Tests cover silent/partial inventory writes, XP failures before and after delivery, retries and stale/unscoped payloads. |
| `skills/herblore/index.tsx` | Migrated unit commits: manual and scheduled herb cleaning use shared production with durable cumulative XP. Selected-herb validation, training/level gates and the shared ten-click per-tick limit remain in the game adapter. The two-tick continuation now uses one shared stationary loop across herb types, retaining its two-tick cooldown and per-herb XP namespace. Tests cover failed writes, lost XP acknowledgements, gates, cross-herb click limits, replacement across herb types, duplicate delivery, displacement and unmount. |
| `skills/herblore/coconutMilk.tsx` | Migrated: coconut opening and milk transfer use shared production with exact selected slots, hammer retention, shell/vial outputs and instance-state rejection. Both recipes compensate silent/partial writes and grant no XP. |
| `skills/production/crystalDust.tsx` | Migrated: quantity-prompt grinding delegates batch writes to shared production, retaining prompt-time shard/tool/quest validation, ten-dust-per-shard conversion, input-slot reuse, existing-stack merges and stack-capacity rules. Tests cover silent/partial writes in all three placement cases, invalid quantities, exact maximum stack size, full inventory and repeated prompt completion. |
| `skills/production/cleaningCloth.tsx` | Migrated: selected-stack removal is planned privately, shared slot-inventory insertion owns clean-stack merges/singleton placement and capacity, and shared production verifies/compensates writes. Whole-stack quantity, tool retention and unrelated metadata are preserved. Tests cover partial/silent failure after earlier writes, overflow, full inventory and stateful-item rejection. |
| `skills/production/tanning.tsx` | Migrated: shared production verifies whole-batch coin payment and hide conversion. Split coin stacks, NPC-specific prices, affordability, source/session checks and quantity limits remain game-owned. Only individual hides are converted; malformed multi-quantity hide entries are left untouched. Tests cover rejected coin/output writes, metadata restoration, price differences and changed/closed/hidden tanner sessions. |
| `skills/runecrafting/index.tsx` | Migrated: rune batches declare essence exchanges and XP through shared production; tiara binding uses verified selected-slot writes and durable XP. Altar quest/level gates, multiple-rune formulas, daeyalt weighting and stack limits remain game-owned. Daeyalt now forms its own first action even when pure essence was selected; a subsequent altar click recalculates the ordinary batch. Content acceptance covers all 13 registered altars and existing rollback/XP recovery; native Air/Fire/Nature input, reconnect between phases and an earned level-up verify distinct payment/yield/XP phases. Standard altars and sunfire now share the content-owned `skills/runecrafting/yield.ts` calculation: matching extract types add 250 or 60 runes per consumed extract, clipped once per essence at ordinary altars or once per base rune for sunfire. Raiments add only to base output and never change ingredient costs or XP. All 13 standard altars have content acceptance; native Air/Cosmic/Nature/Wrath checks verify all four cache extract identities, real altar clicks, clipped/excess/incompatible resources, worn outfit yield, daeyalt and XP through reconnect. Quarter-XP award rounding still needs revision-specific evidence. Tests cover silent/partial writes, XP recovery, full inventories, exact selected slots, overflow and metadata preservation; malformed or stateful essence is rejected. |
| `skills/fishing/gutting.tsx` | Inventory and XP migrated to shared production: selected fish, optional offcut placement, full-stack/metadata protection, rollback and durable XP. Failed cuts consume the fish without XP. OSRS success/offcut rolls remain in the adapter. Continuation migrated to `stationaryActionLoop`: content declares the three-tick delay, next cut and remaining-material predicate. The framework owns replacement, position/world checks, due ticks, single-use delivery, rescheduling and disposal. Native scheduler cancellation and epoch teardown still apply; this loop is not persisted. |

| `skills/crafting/lightOrbs.tsx`, `skills/crafting/lanternAssembly.tsx` | Migrated: shared production owns selected-slot writes, compensated inventory and durable Crafting XP; craft events follow commit. Light-orb and oil-lantern XP and zero-XP bullseye assembly are preserved. Level gates and output IDs remain game-owned. Tests cover full inventories, selected duplicate inputs, metadata restoration, silent/partial second-write failures, retry, reversed item use and XP recovery. |
| `skills/crafting/softClay.tsx` | Migrated: shared production owns selected clay/water writes and rollback. All four container returns, immediate queued execution, two-tick cooldown, no XP and full-inventory replacement are preserved. Malformed queued payloads reject without throwing; changed selected materials reject before writes. Tests cover silent/partial second-write failures, metadata restoration and retry. |
| `skills/crafting/limestone.tsx` | Migrated: shared production verifies the selected stone conversion and journals success/failure XP. Silent host rejection no longer awards XP without an output; rollback restores input metadata. Selected chisel, level gates, guaranteed success at effective level 40, provisional lower-level formula, craft events and failure feedback remain game-owned. Tests cover both outcomes, rejected writes, XP recovery and pre-roll gates. |
| `skills/crafting/lampOil.tsx` | Migrated: shared production commits selected tar/empty-lamp writes and the persisted oil reservoir bit together. Still IDs, adjacency/plane checks, repellent and reservoir gates, five lamp types, selected input and no XP remain game-owned. Source metadata and malformed tar quantities reject. Tests cover all container types, silent/partial inventory and reservoir failures, final-tar removal, retries and eligibility gates. Native varbit feedback now uses shared production's queued delivery. |
| `skills/crafting/lanternLenses.tsx` | Migrated: shared production owns selected lantern/lens writes, rollback and postcommit craft events. All recipe outputs, returned lenses, immediate/delayed fitting, frame-versus-replacement level/boost rules and zero XP remain game-owned. Malformed queued selections reject safely; current inventory metadata and selected inputs are rechecked at execution. Tests cover every recipe with silent/partial second-write failures in full inventories, level policies and stale/malformed requests. |
| `skills/crafting/crystalSinging.tsx` | Migrated: entire batches declare shared exchanges, including extra dragon tools and charged outputs. Production journals Crafting and Smithing awards together with inventory; each skill recovers independently after delivery failure. NPC assistance retains its 50% shard surcharge, quest requirement, no skill requirement and zero XP. Bowl/menu timing and live quest/level/world checks remain game-owned; malformed queued payloads and bowl coordinates reject safely. Tests cover all six recipes, including Faerdhinen with 10,000 charges, full inventories, metadata restoration, silent/partial second-output failures, dual-skill XP recovery, batch bounds and assisted prices. Native Faerdhinen bowl/singer acceptance covers boostable 82 requirements, late quest/level/reach changes, exact costs/XP and reconnect/Wield; see [combat lifecycle evidence](COMBAT-POLICIES.md#faerdhinen-crystal-singing). |
| `skills/crafting/furnaceJewellery.tsx` | Execution migrated: shared production owns initial requests, three-tick repeats, bounded counts, verified writes and durable XP for every gold/silver recipe. Single bars/gems, retained moulds, output quantities and furnace/level gates remain game-owned. Silver bolts skip stateful output stacks and check overflow. Tests exercise every recipe, partial/silent gem removal, XP recovery, loss of reach/world/plane/level/mould, stack metadata and one-use menu submission. Selection lifecycle now uses shared production-menu offers with stable output IDs, frozen offered quantities, live material bounds and one-use selection. Explicit native close callbacks invalidate the matching offer/source only; replacement and unmount invalidate pending quantity prompts. Tests cover all-mode and custom quantities, invalid prompts, frozen/live availability, close/replacement/unmount and late close callbacks. OSRS widget layout, persisted quantity-mode preferences and the native count-prompt presentation remain adapter code; broader prompt-lifecycle extraction is not established by this migration. |
| `skills/crafting/sandpits.tsx` | Migrated: shared production verifies bucket replacement, restores metadata on rejected writes, gates animation on commit and owns two-tick repeats until empty buckets run out. First use retains the exact selected bucket; later units select the first available bucket. World/plane/adjacency and selected-input checks run live; malformed/unscoped payloads reject. Tests cover every registered sandpit, full inventories, silent/partial writes, bucket ordering, exhaustion and interruption. No XP is granted. The existing two-tick cadence remains provisional pending live capture. |
| `skills/crafting/spinning.tsx` | Execution migrated: shared production owns verified writes, durable XP and bounded repeats. The game planner accepts alternative singleton materials and multiple inputs, replacing the first consumed slot and clearing the rest; malformed stacks remain untouched and do not inflate menu batches. Explicit world-scoped wheel references and live wheel/reach/level gates are required. A shared post-repeat presentation callback preserves wheel visuals and busy feedback without coupling presentation failure to the committed unit. Tests cover all authored recipes/input alternatives, multi-input planning, metadata rollback, XP recovery, malformed stacks/requests and rejected scheduling. Menu audit complete: wheel selection already uses shared Make-X, which owns quantity validation, one-use selection and close/unmount invalidation. Integration tests now verify filtered recipe identity, live batch limits, eligibility/material changes and menu replacement. Recipe choices, live wheel checks and the initial action payload remain game-owned adapter policy. The audit exposed and fixed shared Make-X replacement: superseded callbacks are now invalidated per host/player, including reentrant close callbacks. |
| `skills/crafting/spinning.tsx` — sinew action | Migrated: shared production owns selected meat replacement, verified rollback, Cooking XP and postcommit animation/craft effects. Both supported meat types retain their three-tick request/cooldown and full-inventory slot reuse. The queued action now requires an explicit world-scoped range reference and live reach; malformed/unscoped requests reject. Selected meat must be a singleton, preventing malformed stacks from being overwritten. Tests cover both meat types, silent/partial writes, metadata restoration, XP recovery and world/plane/reach changes. The cooking dialog still owns the initial choice and request. |
| Other crafting scan candidates | `lightOrbs` and `lanternAssembly` are migrated above. The initial crafting scan is now represented by the specific rows above. Spinning is covered above; the noted custom menu/source lifecycles remain open; further skill and quest scans are still required. Review complete handlers and native tests before migrating; a textual match is not proof that the whole handler is custom or that its policy belongs in the framework. |

| `skills/farming/compostPotion.tsx` | Migrated: shared production verifies the exact selected potion/bucket writes and compensates failed conversions. All four dose transitions, final vial return, metadata rejection and zero XP are preserved. Tests cover silent/partial second-write failures, full inventories, retry and selected duplicate buckets. |
| `skills/farming/ultracompost.tsx` | Migrated: shared production owns verified split-ash consumption, selected-first bucket conversion and two-tick repeats. Two plain ash units per bucket, no XP, one-use shared Make-X and first-selection validation remain intact. Queued actions now include world identity as well as position/plane; unscoped requests reject. Invalid ash quantities are excluded from planning and menu availability. Tests cover partial/silent output failures after ash writes, ordering, repeat exhaustion, metadata, stale menus and world/position/plane changes. |

| `skills/farming/bountyAmulet.tsx` — break action | Migrated: selected amulet removal and reset of player-owned charges commit through shared production. Silent/partial inventory or state failures restore the selected item's metadata and the old charges, with success feedback only after commit. Tests also retain another carried amulet and reject stale repeat clicks; no XP is granted. This does not change player-owned charge semantics or the separate worn-charge path. |
| `skills/farming/allotments.tsx` and worn bounty charges | Planting migrated: seed consumption, patch state, growth-clock initialization/update, player-owned bounty charges and pending Farming XP commit through shared production. Final-charge amulet removal participates through shared verified equipment removal; rollback preserves quantity and instance metadata. No separate post-plant charge-consumption helper remains. Plant requests now include world identity and reject malformed/unscoped or displaced requests. Tests inject silent/partial failures in inventory, patch, clock, charges, equipment and XP journal, including first-clock creation; XP delivery recovers without replaying planting. Patch display and messages follow commit. Watering is migrated as described below. Growth advancement is covered below. Restore/serialization is covered below; reusable growth-policy declarations are described below. |

| `skills/farming/allotments.tsx` — watering | Migrated: selected can depletion and watered patch state commit through shared production; failed state writes restore can metadata. Crop stage, all eight can-dose transitions, one-tick timing, selected slots and zero XP are preserved. Patch display follows commit. Requests now carry explicit world identity and reject malformed/unscoped, displaced and ineligible actions. Tests cover every crop/dose, silent/partial inventory and patch failures, invalid patch states and the actual item-on-patch request binding. Pre-action growth advancement now uses the shared state transaction described below. |
| `skills/farming/allotments.tsx` — crop treatment | Migrated: cure consumption/vial return or smashing, cured growth stage, treatment timestamp and dead-patch clearing/compost removal commit through shared production. Spades and unrelated patch compost remain intact. Failed writes compensate inventory metadata and all transition state, including absent-clock restoration for clearing. Requests carry explicit world identity. Tests cover every diseased stage, silent/partial inventory and state failures, selected-slot binding and malformed/displaced requests. Growth advancement is covered below; this is synchronous compensation, not crash-atomic storage across host calls. |
| `skills/farming/allotments.tsx` — compost application | Migrated: ordinary bucket returns and bottomless charge depletion/final empty-bucket conversion commit with patch compost lives and pending Farming XP through shared production. Explicit world scope and captured bottomless type/charge counts reject stale requests. Failure tests cover inventory metadata, absent compost state and the XP journal; delivery retries do not spend another dose. Every compost tier, last/nonfinal charge, growing/empty patch eligibility and actual item binding are covered. The separate charge-consumption helper is removed. Bottomless filling/emptying is covered below; pre-action growth advancement is covered below. |
| `skills/farming/bottomlessBucket.tsx` | Filling and confirmed emptying migrated to shared production with the direct-player inventory facade and immediate resync. Game-owned planning preserves two charges per compost, odd remaining capacity, noted/unnoted bucket returns, first matching return stack, overflow/space gates and selected instance metadata on rollback. Invalid noted quantities reject before writes. Tests inject silent/partial writes at every changed fill slot and during emptying, cover all compost variants, capacity/space/overflow, and exercise actual dialogue callbacks for replacement, cancellation, closure and duplicate selection. Existing hot-inventory identity checks and dialogue lifecycle remain in the adapter; no native item-generation guarantee is claimed. |
| `skills/farming/allotments.tsx` — harvesting | Migrated: crop output, remaining compost lives, patch depletion and pending Farming XP commit through shared production; three-tick repeats use its guarded scheduling. Requests carry explicit world identity and a decreasing count, retaining selected-spade and inventory-space checks. OSRS yield/save formulas, secateur eligibility and compost lives remain game-owned. Tests cover every crop, save/failed-save rolls, compost-life use, final depletion, inventory/state/journal compensation, XP recovery, actual spade binding and scheduler failure after commit. Growth advancement is covered below; raking is covered below. |
| `skills/farming/allotments.tsx` — raking | Migrated: declared weed output, patch progress and pending Farming XP commit through shared production; repeats are bounded to three units and stop at the weed-free state. Requests carry explicit world identity and validate their payload. Rake/space messages and three-tick pacing remain in the adapter. Tests cover silent/partial inventory, patch and XP-journal failures; every starting weed stage; world/plane/range guards; XP delivery recovery; actual loc binding and postcommit scheduling failure. Growth advancement is covered below. |
| `skills/farming/allotments.tsx` — growth advancement | Migrated to shared `prepareState`/`commitStates`: a private draft advances all eligible patches and timing cursors together, with readback verification, stale-snapshot checks and compensation. Failed transitions surface to abort dependent callers instead of using stale crop state. Legacy clock creation does not infer crop age; inactive saves remain untouched. Tests cover silent/partial writes, retry without duplicate growth, absent-clock restoration, every crop, offset boundaries, catch-up ripening, disease death, inactive patches and invalid/backwards time. Ten-minute boundaries, watering reset and disease policy remain OSRS-owned. Restore/serialization is covered below; the reusable progression declaration is described below; synchronous compensation does not imply crash-atomic storage. |
| `skills/farming/allotments.tsx` — persistence | Restore now validates a private save draft, then commits patches, compost and clock replacement/deletion through shared state transactions. `prepareState` accepts explicit undefined writes as verified deletions with compensation and stale-plan protection. Serialization still advances due growth transactionally, but no longer initializes absent patch/compost records. Tests cover silent/partial writes and deletions, legacy/timed saves, malformed data filtering, snapshot isolation, inactive saves and shared deletion rollback/staleness. This covers farming records only, not atomicity of the entire player-save loader. |
| `skills/fishing/bigNet.ts` | Catch delivery migrated: each successful ordered roll declares an item exchange and durable Fishing XP through shared production. Later failed writes compensate only that catch, preserving earlier committed catches/XP; one inventory snapshot covers the attempt. Tests cover all nine rewards, rare bass, level gates, capacity, failed rolls, inventory/journal failures and XP recovery. The caller validates spot/tool/level. Continuation now runs through shared gathering with immediate first rolls, five-tick attempts and zero scheduling cooldown. Shared gathering converts scheduler exceptions into stop feedback while retaining the committed attempt result; refused/thrown scheduling is covered. |
| `skills/fishing/index.tsx` | Inventory catches migrated: selected loose bait or loaded-vessel conversion, fish insertion, prepared crystal charges, durable Fishing/Strength/Agility XP, barbarian training varbit and tutorial shrimp progress share one production unit. Failed-roll bait consumption also uses production. Tests cover inventory/state/var/journal failures, final-bait capacity, loaded-vessel capacity, tutorial/charge composition and multi-skill XP recovery. Echo catches now use a prepared bank deposit with the same bait/charge/progression/XP transaction, including auto-cooking XP. Bank preparation preserves existing stacking/placeholder/normalization policy; shared snapshot transactions verify writes and restore native snapshots on failure. Tests cover bank failures, later charge failure, placeholders, full banks, stack overflow and stale drafts. The separate minnow-for-shark exchange is covered below. Big-net uses the shared gathering loop. |
| `skills/fishing/index.tsx` — minnow exchange | Migrated: one declared batch exchange consumes 40 minnows per singleton raw shark with verified writes, whole-batch compensation and immediate inventory resync. Existing pre-exchange free-slot caps, split-stack cost, remainder, singular/plural feedback and zero XP are preserved. Malformed/stateful inputs reject before writes. Tests use both actual Kylie NPC bindings and inject silent/partial failures at every changed slot. This replaces the former per-shark loop, so a failed batch now restores every conversion rather than retaining earlier partial conversions. |
| `skills/woodcutting/Woodcutting.tsx` | Log rewards migrated: inventory or prepared bank output, crystal charge edits/participants, tutorial progress and durable Woodcutting XP use shared production. Echo retains its no-crystal-charge and no-tutorial-credit policy. Actual mounted-action tests cover silent/partial output, charge, tutorial, XP-journal and bank writes, plus XP retry without another log/charge; failed rewards do not deplete the tree. Ordinary tree depletion now commits with rewards through shared transaction composition, including compensation for rejected or partially registered respawn timers. Forestry initial lifetime now commits with the first reward; advancement and exhaustion use shared verified resource snapshot changes. Instance identity is preserved, and failed respawn registration restores the prior lifetime. Queued woodcutting requests validate explicit world/location identity and swing counters, and bind tree/stump IDs to the current location definition. OSRS active-tick consumption and idle recovery remain adapter policies. Tests cover first-reward and exhaustion failures, scoped updates and repeated-tick guards. |
| `skills/mining/Mining.tsx` | Primary and bonus ores now use shared production for inventory/bank/coal-bag output and durable XP. Primary rewards commit crystal/celestial charges, tutorial progress, yield/glove-save changes and depletion together. Each bonus is a separate unit, retaining the base and earlier bonuses on failure; a celestial charge is spent on extraction even without room for its bonus. Pickaxes share the OSRS crystal-tool adapter. Actual action tests cover rejected/partial writes, timer rollback, preserved glove saves, full capacity, bank bonus failure and XP recovery. Minerals now declare durable inventory-or-ground intent with the primary extraction. Delivery follows bonus attempts, preserving their capacity priority. Rejected intent writes compensate the extraction; lost responses retain intent for login/tick retry without another ore, charge or mineral roll. Native receipts own atomic destination choice. Mining validates queued shape, explicit world/location identity and counters, and binds resource/depleted-location IDs to the current location definition. Remaining resource lifecycle audit stays under KIT-26. |

| `skills/fletching/feathering.tsx` | Migrated: selected bolt/tip and feather writes, output and durable Fletching XP use shared production; ten-per-use policy, output-stack/free-slot/consumed-slot preference and immediate sync remain game-owned. Metadata-bearing or malformed ammunition stacks reject. Tests inject silent/partial writes and XP-journal failures, verify full-inventory slot reuse, overflow rejection and lost-XP acknowledgement recovery. |
| `skills/fletching/ammunitionAssembly.tsx` | Migrated: shared production owns verified writes, durable XP, initial requests, bounded repeat counts and scheduling failure handling. Content retains first-matching input stacks, partial final sets, stack placement, batch sizes and first-versus-later delay policies. Requests now use `count`; legacy `sets` payloads reject. Repeats can proceed into remaining split input stacks, with each unit independently validated. Shared Make-X already owns selection lifecycle; focused ammunition menu coverage remains an audit target. |
| `skills/fletching/Fletching.tsx` | Main action/menu migrated: its only registered combine recipe, amethyst broad bolts, now declares a one-bolt/one-tip exchange with durable XP and three-tick bounded repeats. This fixes overwriting the entire remaining broad-bolt stack after consuming one bolt. Shared exchange owns output merging/capacity and compensation; malformed/stateful inputs reject. Shared Make-X replaces nested custom quantity dialogs, rechecks selected items/base level/live quantities and invalidates replacement, closed, consumed and unmounted menus. Tests cover silent/partial writes, XP journal/recovery, full capacity, exact repeated yields, malformed requests and menu lifetime. Existing log/string/crossbow family executors remain separate audit subjects; this does not claim every fletching handler has been re-audited. |
| `skills/smithing/smithing.tsx` | Execution migrated: shared production declares bar/output exchanges, durable Smithing XP and bounded repeats. All executions require a valid explicit world-scoped anvil, matching player plane/world, a Smith action and live adjacency. Ordinary and specialized first/repeat timing, hammer variants, effective levels and quest gates remain game-owned. Bars must be plain singleton entries; malformed/stateful bars reject. Tutorial dagger progression and deletion of the remembered tutorial anvil commit and compensate with output/XP; the tutorial opener now supplies world identity. Tests cover ungated recipe costs/output/XP, quest rejection, silent/partial slot and journal failures, tutorial state/deletion failures, XP recovery, source changes and scheduler exceptions. The custom smithing interface/quantity-session lifecycle remains an audit target. |
| `skills/smithing/smelting.tsx` and `smithingBonuses.ts` | Execution migrated: shared production declares ore/catalyst exchanges, output, coal-bag state, tutorial bar credit and durable Smithing XP. Failed iron rolls consume ore with no output/XP. Forging charges are prepared snapshot transactions; the final charge composes verified equipment removal, preserving ring metadata on rollback and delaying warnings until commit. The framework owns output placement/merging, complete capacity checks and bounded repeats. Ordinary ores must be plain singletons; catalysts may stack. All executions require valid world-scoped furnace identity and reach; the tutorial binding supplies that scope. Tests cover ungated recipes, catalyst coal reduction/XP, bag rollback, ring initialization/final removal, gold bonus XP recovery, quest/lovakite gates, failed rolls and actual Make-X requests. The unused legacy `SmithingUI.handleSmeltingSelection` path still emits unscoped payloads, which now reject; active furnace and tutorial bindings use scoped requests. Legacy interface cleanup remains part of the UI audit. |
| `banking/coalBag.tsx` — newly observed audit candidate | Smelting/mining use verified bag-state writes, but manual bag filling/toggling still performs separate inventory and bag-state writes. Audit and migrate these operations under KIT-26 after the production flows below, with capacity, selected-container, partial-write and metadata regressions. |
| `skills/production/cooking.tsx` | Execution migrated: shared production owns exact raw-slot replacement, multiple outputs/returned containers, verified rollback, durable XP, tutorial meal/bread credit and bounded repeats. Capacity is checked before rolling; stateful or stacked raw items reject. Game-owned burn tables, gauntlet/cape/diary bonuses, deliberate burns and tutorial outcomes remain in content. Requests require explicit world/plane/tile identity, current heat type and live reach; tracked fires must still exist. Shared `repeatCooldown` separates repeat arrival from reserved cooldown; optional scheduler refusal reasons preserve quiet level-up cancellation. Tests cover recipe outputs, burns/tin returns, multi-output capacity and rollback, XP recovery, tutorial state failures, timing and actual scoped Make-X requests. Special karambwan/meat dialogue lifecycle remains an audit target. |
| `skills/production/boltEnchant.ts` | Migrated: shared production commits ten-bolt conversion, loose/pouch rune payment and durable Magic XP with bounded first/subsequent repeats and independent cooldowns. Current recipe definitions and the native equipment-adjusted bill remain authoritative; payload XP/cost/name fields cannot override them. The rune provider now exposes pure `prepareSpellRunes` declarations; vanilla plans loose-first edits and accessible pouch-state changes, preserving inaccessible fourth-slot contents. Providers exposing only mutating payment reject in this executor. Tests cover every bolt variant, inventory/pouch/journal failure compensation, capacity, XP recovery, equipment-adjusted billing, malformed bills/requests and spellbook/level gates. Native rune-substitution algorithms are unchanged; widget selection lifecycle remains an audit target. |
| `banking/runePouch.tsx` — newly observed audit candidate | The new payment planner supports production composition; legacy ordinary-spell payment and manual pouch storage/emptying still use their existing mutation paths. Audit those callers and migrate applicable resource/item conversions without assuming bolt-enchant coverage establishes their transaction guarantees. |
| `skills/production/water.tsx` | Migrated: shared production verifies and compensates scenery filling, carried-vessel transfers and emptying. Filling captures explicit world/plane/tile scope and a bounded inventory-derived count; selected-first then first-matching-slot order, immediate first request and one-tick repeats remain intact. Different partially filled can/skin variants share their final output family. Wells accept only buckets; cup, skin and can refill policies remain game-owned. Transfers commit both selected slots together; rejected writes restore instance metadata and no path grants XP. Tests cover every scenery/refill pair, ordinary vessel pairs, skin doses, can refills, silent/partial writes, metadata rollback, bounded ordering, malformed/displaced requests and scheduling exceptions. Legacy uncounted fill requests reject. |
| `skills/thieving/marketStall.tsx` | Bakery, silk and tea stalls now declare inventory, recoverable XP, remembered-theft timers, diary vars and world-scoped depletion through shared production transactions. The native timer remaining-time read and shared timer participant restore absent, zero and existing deadlines on rollback. Tests cover silent/partial writes, same-tick multi-player theft, instance isolation, guard detection, diary compensation and XP recovery. Rocky wins now commit collection credit and captured placement intent with the theft and recover through shared companion rewards. Initial attempt scheduling remains a lifecycle audit target. |
| `skills/thieving/pickpocket.tsx` — pouch conversion migrated | Coin-pouch opening now declares the exact selected-slot deduction and currency exchange through shared production. Capacity, overflow checks and verified compensation are shared; all pouch values, per-pouch random rolls and the highest diary stack bound remain game-owned. Stateful/malformed or stale selected pouches reject. Mounted binding tests cover every pouch, both roll endpoints, one/all, full inventory, overflow, partial/silent writes and the 140-pouch boundary. |
| `skills/thieving/pickpocket.tsx` — migration status | Reward/storage execution migrated: ordered shared delivery planning allocates required inventory rewards and optional overflow; captured ground-only intents commit with inventory, prepared gem-bag state and recoverable XP. Native receipts retry delivery without reallocating capacity or rerolling. Game-owned rogue bonuses, additional loot and gem-bag priority remain in content. Tests cover every NPC definition’s ordinary reward/XP, bag capacity, partial/silent writes, intent compensation, captured origins and lost delivery/XP responses. Diary and bonus collection-log credit now commit with the same unit: a content-owned task declaration preserves native task bits, tier counts and legacy-completed-tier repair; an OSRS kit prepared record adapter commits collection counts and bounded first-unlock history through shared state transactions. Tests inject silent/partial native-var and collection-state writes and verify compensation of inventory, XP, diary and overflow intent. Rocky winning intent and recovery are now integrated as described below. Initial attempt requests carry only NPC identity and phase; execution reads current authored reward/requirement rules, ignoring injected or stale reward fields. Malformed phases, missing/invalid generation and unknown NPC definitions reject. Tests verify injected reward fields and declarations changed after enqueue. Shared moving-NPC target capture/resolution now guards initial requests, attempts and reward resolution by identity, generation, original plane/world, live visibility, death state and native reach. Movement within reach is allowed; foreign/replaced targets cannot receive stun visuals, while earned player damage still completes. Native `player.locks.acquire/owns/release` now provide world-scoped ownership tokens; legacy lock assignments invalidate ownership even when the value is unchanged. Scheduler receipts now expose exact queued identity and the actual due tick; pending/cancel operations address that one action and retain completed cooldowns. Shared `actionSequence` and Runic `useActionSequence` now own local phases, native locks/receipts, single-use dispatch and cleanup; native pipeline tests cover duplicate delivery, cancellation and replacement locks. Pickpocket now declares its attempt, resolve, visual and damage phases through this adapter; only the initial request carries target data, while continuations carry ownership/sequence tokens. Full mounted tests now execute both attempt and resolution for every reward/rollback case and verify duplicate rejection, target loss, protection precedence, equipment wear order, cancellation/unmount and death-owned locks. Level requirements are rechecked at resolution. Failed/lost scheduling after an earned failure invokes a declared terminal damage/stun fallback immediately; an orphaned queued delivery cannot repeat it. Named native ownership now lets a fresh adapter retire its orphaned checkpoint queue/lock without replaying gameplay. Recovery runs on mount, login/reattachment, ticks, stale delivery and before a new start, and preserves foreign or unnamed locks. Native tests restore into a fresh world/sandbox and retain unrelated queue entries, same-kind entries with another token and replacement owners. Glove/necklace wear now composes shared verified charge snapshots and final equipment removal in one production transaction. A rejected later necklace write restores earlier glove wear, quantities and item metadata; malformed counters and stale equipped sources reject. Game-owned 62/10-use limits, the glove warning, diary exemption, veil-before-necklace order and NPC notice remain explicit. Break/protection messages follow commit. Mounted fault tests cover silent/partial counter, slot, quantity and metadata writes, compensated retry, malformed/stale sources and duplicate resolution. The inventoried pickpocket migrations are complete; KIT-26 continues with the skill scan below. |
| `skills/thieving/rocky.ts`, `npcs/probita.tsx`, the OSRS kit follower records | Rocky winning rolls now declare collection credit and a versioned, identity-bound unique placement intent in the theft transaction. Generic `companionReward` coalesces outstanding placement, verifies existing ownership, prefers companion placement, and acknowledges intent with the follower record or inventory output. The content policy retains reclaim entitlement at full capacity and recognizes bank/inventory/companion alternate forms. Shared `usePlayerRecovery` owns login, reattach and periodic retry; recovery neither rerolls nor recounts the collection entry. Chance intentionally snapshots unboosted, capped base level and the 200m XP threshold before this reward’s XP delivery, so receipt delays cannot alter it. Tests cover real stall/pickpocket bindings, partial/silent intent/collection/ack/inventory failures, duplicate wins, bonus-plus-pet collection, saved-intent recovery, lost spawn responses, full capacity and aliases. A native fixture recovers intent and completed placement through world checkpoints without repeating inputs or duplicating the companion/item. Probita uses verified production; complete ordinary follower item conversion remains the separate lifecycle audit below. |
| `scripts/items/followers.tsx`, `followerTricks.ts` — related lifecycle audit | Summon now uses verified placement, but ordinary drop still removes the item separately, pickup inserts inventory before removing the companion, and transformations despawn before replacement. Audit the whole item/companion conversion, including silent writes, failed removal, preserved metadata and recovery after interrupted transformation; strengthening summon alone does not establish atomic conversion. |
| `banking/gemBag.tsx` — remaining audit candidate | Pickpocketing uses a prepared verified bag-state transaction. Manual fill/empty/open/close and the legacy ground-pickup storage adapter still use separate writes; audit those paths after the thieving/resource migrations, including partial inventory failures and lost bag-state responses. |
| `skills/thieving/picklock.tsx` | Unlock rewards resolve authored rules and commit the varbit with durable XP through shared production. The stationary loop now owns the one-tick first attempt, five-tick retries, private target selection, one-use delivery, replacement and disposal without locking movement. Target checks require original world/plane, unchanged player tile, current closed transform, cache placement and reach; close/climb require the open transform and compensate rejected/partial close writes before teleport. Closing cancels pending attempts, so reopening cannot revive their deliveries. Mounted tests cover replacement, movement, missing placement, level loss, duplicate/early deliveries, refused/lost scheduling, close/climb guards, write compensation and XP recovery. Cache placement is not a live scoped-location query: ENG-88 tracks dynamic replacement/removal and per-player/world identity validation before this target audit is complete. Its first native prerequisite is complete: private location overrides now retain their authored world during replay and checkpoint restoration, so they cannot leak between instances sharing coordinates. Legacy unscoped private visual entries are discarded on restore because their original world cannot be recovered. Scoped cache placement now accepts the player and resolves exact planes through native instance templates, including all rotations, rectangular anchor shifts, source-plane remapping and shared/owned scenes. Instance mappings survive checkpoints; missing legacy mappings and unknown scenes fail closed. Picklocking uses this scoped form. Picklocking now uses shared `captureLocTarget`/`resolveLocTarget` over native live placement instead of cache-only checks. Supported world/temporary/private overrides and physical mutation history are integrated; removed/restored sources reject even with identical geometry. ENG-88/CLI-35 now complete overlay parity and named/unnamed template/extra acceptance; see LOCATION-OVERLAY-AUDIT.md. |
| Remaining skill scan — next migration order | ENG-88/CLI-35 live-location acceptance is complete. Next audit `skills/crafting/sheepShearing.tsx`, hunter and firemaking resource lifecycles. These are observed scan candidates, not completed semantic audits; combat/slayer/agility XP alone does not establish a production migration requirement. |

Paths above are relative to the OSRS game's `vanilla`. The migrated pair is exercised through actual JSX item bindings in the OSRS game's tests (`preparation.test.tsx`), including silent and partial failures, retries, metadata rejection, changed selected slots and stale menu callbacks. Additional gathering and recipe adapters still require review.

### Stationary action continuations

The OSRS kit's `stationaryActionLoop` module supports an immediate manual action followed by automatic steps while materials remain. Create one helper per mounted activity, bind its `run` to the declared action kind, call `start` after a successful manual unit, and call `dispose` on unmount. Supply a positive integer `delay`, a `step` returning the action result, and a `more` predicate. Inventory/XP atomicity belongs in shared production inside the step.

The helper records the origin and each delivery's generation, sequence and due tick. Replaced, duplicate, early, unscoped or displaced deliveries cannot execute the step. An accepted delivery is consumed even when the step fails. Scheduling failures after success do not replay the committed step. Starting after a final manual unit invalidates an older continuation even when no materials remain. Player sessions are isolated. These mount-local sessions supplement native cancellation and are not resumed across epochs. A verified per-player, per-kind generation counter in `runic.stationaryActionLoop.<kind>.generation` persists so a fresh mount cannot reuse an old queued cursor. Treat that key as framework-owned; exhausted or invalid counters refuse new work.

Stationary loops activate continuations only after an accepted scheduler receipt and use its actual execution tick, including group reservation delays. Refused or lost scheduling replies leave no runnable local continuation; a completed unit remains committed. Regression tests cover both initial and repeat refusal, delayed receipts and duplicate delivery. Herb-cleaning and fish-gutting tests use scheduler receipts as well.

A stationary loop may carry a private typed selection from `start(player, services, selection, tick)` into its `step` and `more` callbacks. The selection is mount-local and is not serialized into action payloads. An explicit event tick preserves the triggering interaction clock; otherwise the current world tick is used. `cooldown` declares request/repeat cooldown independently of the delay and defaults to zero. `firstDelay` and `firstCooldown` override only the initial request, allowing a delayed first attempt followed by a different retry interval. `start` returns whether the scheduler accepted a valid receipt. `cancel(player)` invalidates the local continuation, including when called from a running step; it does not cancel unrelated native actions. Reentrant replacement cannot let the old step overwrite its new session.

### Production awards to multiple skills

A production unit's `xp` may be a number for the definition's primary skill, or an array such as `[{ skill: craftingId, amount: 500 }, { skill: smithingId, amount: 500 }]`. Skill IDs and amounts remain game-owned. All awards enter the same verified inventory/state transaction; rejected journal writes compensate the whole unit. Delivery and cumulative receipts remain independent per skill, so a successful award is not repeated when another skill's delivery is retried. Invalid skill IDs, negative/nonfinite amounts and unsafe scaled amounts reject before inventory writes. An empty array declares no XP.

Production definitions may supply `onRepeat(player, services, recipe, data, scheduled)` to return presentation effects or update visuals after the host accepts or rejects a repeat request. The callback runs after the unit commits; callback failures are logged without undoing inventory or XP. It is not a transaction participant or a place for required rewards.

Make-X replacement regression: opening a new menu closes the prior offer for the same host/player. Captured prior callbacks cannot submit work or close the newer menu. Different players remain independent. If a close callback opens another menu, that newest offer wins. This was discovered by exercising spinning through the actual menu callbacks, not by inspecting its production executor alone.

### Equipment in production transactions

`prepareEquipmentChange(player, slot, expectedItem, target)` prepares verified replacement or metadata writes, freezes the target, preserves original quantities and metadata on rollback, and rejects stale source snapshots. `prepareEquipmentRemoval(player, slot, expectedItem)` is its empty-slot specialization and snapshots an equipped slot's ID, quantity and instance metadata, rejects stale commit attempts, verifies removal, and restores that snapshot on rollback. Attach its commit/rollback to the production transaction participant; call its `afterCommit` only after success to mark equipment appearance dirty. Planting uses this for final-charge bounty destruction, alongside inventory, player state and XP. This is a synchronous compensated transaction, not a claim of native crash-atomic persistence across host calls.

### Periodic progression declarations

`periodicProgression<T>` from the OSRS kit's `periodicProgression` module advances a persisted collection on read. Supply distinct state/clock keys, a positive interval, a pure `active` predicate and a pure `advance(value, elapsedCycles)` rule. The caller supplies timestamps in the same units as the interval; those may be world ticks or elapsed milliseconds.

```ts
const chargeMachines = periodicProgression<{ energy: number; maximum: number }>({
  stateKey: "machines", clockKey: "machineClock", interval: 3,
  active: machine => machine.energy < machine.maximum,
  advance: (machine, cycles) => ({
    ...machine, energy: Math.min(machine.maximum, machine.energy + cycles * 2),
  }),
});
chargeMachines(player.state, services.world.tick());
```

Missing cursors initialize at the current timestamp without inventing prior progress. Repeated/backwards timestamps do not advance; inactive entries do not create clocks. A shared phase offset can be selected lazily with `initialOffset`. Games with existing save formats may provide a clock codec; allotments retain their minute-offset format this way. Pure transition rules own saturation, decay, disease and other game semantics. The framework owns elapsed-cycle calculation and commits the entire collection and clock through verified, compensated state writes. It throws after failed commits so dependent gameplay cannot use stale state. Callers using ticks must supply a persistent monotonic tick domain if progression should survive restarts; this helper does not invent elapsed offline time or schedule background work.

Coverage includes OSRS crop regressions and a non-OSRS machine-charge fixture, fault compensation, initialization, saturation, phase boundaries, missing per-entry cursors, invalid clocks and large safe timestamps. The machine fixture is a unit-level contract proof, not a third-game integration acceptance test.

Equipped crystal harpoons now use shared equipment changes for charge metadata and final active/inactive replacement. The OSRS adapter owns charge-saving rolls and coordinates the combat weapon ID, restoring it on rejected writes. Tests inject item, metadata and combat failures and reject stale repeated consumption. Crystal harpoons now expose `prepare()` for both carried slot writes and equipped/combat transaction participants. Legacy `consume(services)` executes that plan through shared production, replacing carried-tool manual rollback. Composed-unit tests prove a later failure restores fish output, carried/equipped charge, combat weapon ID and pending XP; selected charges reject stale reuse. Inventory catches now compose this plan with bait, output and progression. Both inventory and Echo bank catches now use the combined prepared charge plan; other crystal tool families remain open.

`prepareSnapshotChange(read, write, next, expected?)` in kit state transactions provides verified, compensated replacement for host-owned JSON snapshots. Bank reward preparation uses it through `BankingContent.prepareItemToBank`; preparation performs no writes, and callers compose commit/rollback with inventory, XP and progression. The existing bank manager remains the policy owner for notes, placeholders, fillers, tabs and stack caps. This does not migrate all interactive bank operations to shared transactions.

### Exact slots plus declared exchanges

A production unit can provide `beforeExchange` alongside `exchange`. These slot edits apply only to a private draft; the exchange then consumes/inserts against that draft, and the combined final inventory commits once with XP, state, vars and transaction participants. For example, a selected last bait can become `[-1, 0]`, a charged tool can receive its new metadata, and `exchange.give` can place the catch into the freed slot. No intermediate inventory is published.

Use `writes` for a complete custom final inventory plan, or `exchange` with optional `beforeExchange`; combining `writes` with either is invalid. Draft edits must name existing slots, have valid item/quantity pairs, and cannot repeat a slot. Capacity or exchange failures publish no edits. Callers still validate selected source item identities in `unit`; shared commit checks the full source snapshot before writing. Fishing now declares bait/charge edits plus fish outputs without its own insertion planner. Shared tests cover rollback, draft consumption, capacity and conflicting/invalid edits.

Crystal axes and harpoons now share the OSRS-owned `skills/crystalTool.ts` adapter over kit production/equipment transactions. Definitions retain their active/inactive IDs, skill and selection policies: axes may fall back from invalid equipped copies and skip invalid carried copies; harpoons retain first-selected-copy behavior. Charge-saving ring rules stay in this adapter. Mining pickaxes are not yet migrated.

## Native ground reward receipts

`host.groundItems.grant(player, grantKey, reward, sequence = 1)` atomically spawns an owned reward and stores its delivery receipt. The reward includes an item, quantity, tile and explicit `worldViewId`; optional item state and private/duration ticks are part of its identity. Retrying the latest sequence with the same request returns its receipt; changing that request throws before spawning. Rejected spawns return undefined and do not advance the sequence.

Use a stable authored stream key and contiguous sequence numbers beginning at 1 for repeating rewards. Each stream retains only its latest request/receipt; older sequences return `{ grantKey, sequence, status: "retired" }` and cannot spawn again. Their payloads are no longer compared or returned. Advancing a sequence therefore means the caller has durably recorded completion of its predecessor. Sequence gaps reject before spawning. Existing single-grant keys remain compatible as sequence 1. There are at most 1024 streams per player; new streams beyond that limit reject without evicting existing receipts. Existing streams can continue advancing. Keys must contain 1–256 UTF-16 units and no NUL; sequence numbers must be positive safe integers.

`getGrant(player, grantKey, sequence = 1)` returns a delivered or retired receipt, or undefined for an undelivered future sequence. A delivered receipt’s `stackId` identifies the original delivery, not a guarantee that the pile still exists: pickup and expiry do not reset eligibility. Both pile and receipt participate in native world snapshots; player receipts also survive save/reconnect. Private reward piles retain a stable account identity that is not exposed in client pile payloads. On logout they detach from the reusable connection ID; on login they bind to the account’s current ID. A native regression verifies visibility/pickup and grant replay across a reopened SQLite checkpoint and a fresh world/sandbox, with another account occupying the previous ID.

These native contracts and the shared declaration below close ENG-86. The broader resource audit remains tracked in [BACKLOG.md](BACKLOG.md).

### Atomic inventory-or-ground delivery

`host.rewards.grant(player, stream, { ...reward, delivery: "inventory-or-ground" }, sequence = 1)` uses native all-or-nothing inventory insertion, then an owned ground pile if the entire reward cannot fit. `delivery: "ground"` forces the ground destination. Delivery and the receipt are one synchronous native operation; no content callback runs between them. The latest delivered receipt reports `destination: "inventory"` or `destination: "ground"` (with `stackId`). Retrying never reconsiders the destination, even after spending inventory items or opening inventory space. Invalid/unknown items and rejected ground writes do not consume the sequence.

`rewards.getGrant` and numbered streams use the same bounded contract above, with a separate receipt namespace from `groundItems.grant`. World snapshots retain inventory, ground and receipts together. The originating action must still persist its delivery intent before invoking this API; a caller-generated new stream/sequence is a new reward, not a retry. Use the shared production declaration below to persist and recover that intent.

### Declaring durable item rewards

A production unit can return `rewards: [{ stream: "crafting.lanterns", reward: { delivery: "inventory-or-ground", itemId, quantity, tile, worldViewId } }]` alongside its exchange, state, vars and XP. The executor commits a frozen reward intent and its issued sequence with those changes; rejected writes compensate the originating action. It then attempts native delivery and removes the pending intent only after a matching receipt. Lost delivery or acknowledgement responses retain the same intent for retry, without rerolling or capturing the player's new position.

Runic roots retry pending items on login and every ten ticks. Plain packs can call `deliverItemRewards` at equivalent lifecycle points. Independent streams progress when another stream is blocked. `prepareItemRewards` exposes the same prepared transaction for non-production callers. The shared journal permits 128 pending intents and 1024 authored streams; exceeding either rejects preparation before inputs change. Stream names use 1–240 ASCII letters, digits or `._:/-`; native stream keys receive the reserved `runic:` prefix. Do not use those prefixed keys for direct host grants.

`deferRewardDelivery: true` commits intent but lets a larger action flush after ordered bonus attempts; login/tick recovery still works if that action is interrupted. Mining uses it so bonus ores retain inventory priority over minerals. Required eligibility and reward selection belong in the committing unit; messages and other presentation remain best-effort and are not replayed as rewards.

Tests cover silent/partially applied journal and acknowledgement writes, compensation after a later participant fails, ordered retries, independent streams and bounded queues. The native fixture executes a real production declaration, loses its delivery response, writes/reopens SQLite and restores a fresh world/sandbox before retry. Both inventory and ground destinations remain unchanged, with no repeated input consumption or duplicate reward. Separate native tests cover failure before delivery, ownership across reused connection IDs, metadata and retired-sequence replay.

### Gathering request validation

A `GatheringSkill` may declare `validateData`. The shared loop applies it before preparing an execution, before accepting an initial binding request, and before scheduling generated continuation data. A rejected continuation does not undo its already committed harvest. `isGatheringLocation` supplies the common finite-coordinate, plane and explicit world-identity checks; adapters validate their own counters and bind resource identifiers to current definitions. Mining and woodcutting use both layers. This does not add generation identity to native scenery or bind saved continuations to a content revision; KIT-30 retains the latter scope.

Native NPC identity now survives ID reuse (ENG-87): removal retains the last interaction generation in a protocol-space-bounded ledger, snapshot restore preserves it, and a reused ID advances it. Authored NPC changes during restore also advance the generation; unchanged definitions preserve it. Exhausted retired identities cannot wrap into a JavaScript-imprecise generation. Native protocol-wrap and authored-migration tests cover these guarantees. Fishing uses this identity through shared `captureGatheringNpc`, `isGatheringNpcSource` and `resolveGatheringNpc` helpers. A declaration captures ID/type/size/generation and explicit tile/plane/world; resolution requires the same live NPC, player scope, visibility and adjacency. Fishing validates initial and repeated payloads and binds spot/method IDs to the live type. Old payloads without a source stop rather than inferring identity. Mounted ordinary/big-net tests verify successful rewards and continuation capture, then reject stale identity, movement, type/size changes, scope changes, invisibility, loss of reach and malformed definitions without writes or another schedule. These helpers do not provide item/scenery generations or content-revision migration.

Production declarations may set `repeatCooldown` independently from `delay` and the result `cooldown`; its default remains the repeat delay. `onRepeat` receives the scheduler refusal reason as an optional final argument so adapters can distinguish expected cancellation from busy feedback. The shared executor validates all three tick values before committing a unit.

### Ordered inventory rewards and overflow

`planDelivery` in `@runic/kit/exchange` plans an ordered list of grants against a slot or count inventory. A required grant rejects the whole plan if it cannot fit. A grant with `overflow: true` reserves available capacity and returns the remainder separately. The source is untouched; policies must have monotonic capacity (if a quantity fits, smaller positive quantities fit). Large stacks use bounded binary search rather than one iteration per item.

For native inventories, `planInventoryRewards(player, host, items, grants, stream)` from the OSRS kit's `inventoryRewards` module returns production `writes` and durable ground-delivery `rewards`, or `undefined` on rejection. Return that plan from a production unit with its XP, vars and prepared storage transaction. Ground intents capture the current tile, plane and world; recovery preserves that destination and does not rerun inventory allocation. Metadata-bearing overflow becomes bounded singleton intents. Storage eligibility, allocation order, and which grants may overflow belong to game content. The planner does not make post-commit diary, collection-log or pet mutations durable.

The OSRS adapter `prepareCollectionRewards` (the OSRS kit's `records` module) prepares a batch of item counts and first-unlock dates for a production `transaction`. It snapshots records before planning, rejects stale/malformed/overflowing data, and restores both counts and history if the enclosing unit fails. It does not itself deliver inventory items or pets. The content `diaryTaskReward` helper declares OSRS task bits/counts as production vars and post-commit messages; no diary IDs enter generic kit.

`placeCompanion` (the OSRS kit's `companionPlacement` module) composes host companion creation with a prepared game-owned record. It never replaces an existing companion. A lost spawn response is resolved through the player's authoritative companion link and checked against type, owner and carried identity. Rejected record writes compensate both state and the newly spawned NPC; unconfirmed cleanup raises `ProductionRollbackError`, so callers must not grant a fallback item. This synchronous placement contract is not a durable summon journal: persistent outcome/retry ownership and item-to-companion conversion still require an enclosing lifecycle contract.

`companionReward` (the OSRS kit's `companionRewards` module) adds durable unique-placement intent around that placement contract. Declare the pending key, canonical item/NPC identities, ownership aliases, summon eligibility, game-owned record and full-inventory policy. Commit its `prepare(player)` transaction with the winning outcome and entitlement. Its resolver acknowledges the intent in the same transaction as the record/item, recognizes a retained live companion after failed compensation, and rejects changed pending identities rather than silently delivering a newly configured creature. A full inventory can retain intent for retry or leave only the game's reclaim entitlement. This does not migrate arbitrary edited game policies; broader continuation revision handling remains KIT-30.

Declare `usePlayerRecovery(resolver, intervalTicks)` in world scope to retry committed work on login, content reattachment and simulation ticks. The resolver must be idempotent; the hook isolates failures per player and unsubscribes with its component. Rocky uses the default ten-tick interval. Delivery messages are post-commit presentation and are not guaranteed to replay.

### Moving NPC targets

`captureNpcTarget(npc)` records identity, generation, plane and world; `resolveNpcTarget(target, player, host)` verifies the current living NPC, original scope, visibility and native reach. It permits movement within reach. Use this for moving-actor interactions such as pickpocketing; stationary gathering retains its stricter captured-tile contract. A valid target is not a continuation ownership token: callers must separately own cancellation, phase transitions and player locks.

### Owned player locks

`player.locks.acquire(state, owner?)` atomically acquires an unlocked player and returns a numeric token, or `undefined` when unavailable (`none` is not an acquisition). `owns(token)` checks current ownership; `release(token)` clears only that token's lock and returns whether it succeeded. `owned(owner)` looks up the current token for an optional stable declaration name (at most 256 characters). The name is native checkpoint state, excluded from portable account saves. Every legacy `locks.state` assignment invalidates both the token and name, even if it repeats the current value. Scheduler operations that merely return an unchanged lock preserve ownership; actual scheduler lock changes invalidate it.

Tokens are unique within a world across players and reused player indices. The native world checkpoint preserves the counter and live ownership; exhausted JavaScript-safe token space refuses acquisition instead of reusing identities. Account logout/login does not persist a live lock. This primitive does not schedule work, release abandoned locks automatically, or prove that a continuation is current. The shared continuation contract and pickpocket integration below handle cancellation, schedule refusal/throws, disposal and at-most-once phase execution.

### Scheduled action receipts

Successful `actions.request` and `actions.schedule` now return `{ ok: true, actionId, executeTick }`. The opaque string ID represents the native 64-bit identity; `executeTick` includes any group reservation that delays the request. Failure still returns `{ ok: false, reason }`. `actions.pending(player, actionId)` checks that exact queue entry; `actions.cancel(player, actionId)` removes only that queued action and reports whether it did so. Both are false after the scheduler dequeues an action for execution. A continuation must therefore also reject stale/duplicate deliveries itself; cancellation cannot retract callbacks already executing or in the matured batch.

Exact cancellation preserves newer queue entries, earned cooldowns and unrelated owned locks. Native checkpoints preserve receipts. The lifecycle adapter can use pending state for abandonment cleanup without guessing deadlines, including while modals defer execution. The shared adapter below and pickpocket’s complete attempt/resolution flow adopt this API.

### Declared action sequences

`actionSequence({ kind, lock, cooldown, steps, cleanup })` owns a mount-local sequence per player. `start(ctx, step, data)` acquires an unlocked player and runs the initial step; each declared step returns `{ result, next?: { step, delay, data } }`. The adapter snapshots private data, queues only its token and phase sequence, checks the native receipt's actual due tick, and consumes each delivery before calling game code. Failed scheduling preserves the completed step's result but closes the continuation. Reentrant, early, duplicate and stale deliveries reject without running the step.

`useActionSequence(definition)` supplies world-tick sweeps, logout forgetting and unmount disposal. Hoist or memoize the declaration: changing its identity disposes the old sequence. Tick sweeps distinguish queued work (including modal-delayed actions) from abandoned work through exact native receipts. Cancellation removes only the sequence's queued action and releases only its own lock. Cosmetic cleanup runs only after that owned release; a newer/death-owned lock is left alone. Transport failures leave cleanup inert and retryable through subsequent sweeps or repeated disposal, and are logged; they never replay a phase.

This is a local lifecycle contract, not a persisted workflow. It cannot reconstruct phase data after process restart or content reload; games needing durable delayed consequences still need an explicit persisted declaration/recovery policy (KIT-30). Callers must wire the returned `run` to the declared action kind and preserve earned gameplay outcomes in their own transactions. The adapter is validated with an original-game ritual in the native tick pipeline. Pickpocket now adopts it with complete mounted attempt/resolution, protection-precedence, failure scheduling and death-lock tests. Fresh runtimes now cancel a matching declaration’s orphan through its native owner name: `actions.cancelSequence(player, kind, token)` requires current named ownership and removes only queued entries of that kind with that token. Recovery then releases that token and runs cosmetic cleanup, without reconstructing or executing phase data. A failed cancellation leaves ownership intact for retry. Unnamed legacy locks and other declaration names are untouched. Removed/renamed declarations still require an explicit migration/retirement policy under KIT-30.

`next.onScheduleFailure` optionally names a terminal step that resolves an already-earned consequence immediately when scheduling refuses, throws, or returns an invalid receipt. The adapter keeps the original outcome and combines its effects with the fallback’s effects; it does not rerun the completed step. The fallback cannot schedule another continuation. Pickpocket declares this for damage/stun after an unprotected failure. Initial attempt scheduling has no fallback and awards nothing. Native ritual tests cover lost scheduling replies followed by an orphaned delivery; mounted pickpocket tests cover refusal/lost replies at every transition.

### Scoped cache placement (ENG-88 foundation)

`host.locs.placement(tile, level, id, player)` resolves cache-authored placement on the exact requested plane in the player's overworld or recorded instance template. It returns the root loc ID, shape and rotated orientation; transform IDs can match a multiloc root. Templates are captured for private instances, shared visitors and owned-scene visits and retained in native checkpoints. Unknown mappings, including legacy checkpoints without a template and world-entity scenes not yet supported by this lookup, return no placement. Queries do not fall back to overworld coordinates in an instance.

Omitting the player retains the older cache-only nearest-plane behavior. Neither form applies dynamic world/private loc mutations. This API provides the baseline for ENG-88's effective live lookup; it is not yet sufficient to validate removed/replaced/restored targets. Remaining work includes live overlay composition, revision identity, world-entity mappings and resource-target adoption. Native regressions cover all four rotations, both orientations of a rectangular source, anchors crossing chunk boundaries, remapped planes, shared/owned templates and restoration into the original mapping.

### Live placed-source identity (ENG-88 in progress)

Shared `locs.emitChange` writes prefer an existing authored root over a coincident replacement ID. Otherwise, chaining requires a unique current ID/tile in the selected world and plane; ambiguous writes throw before changing mutation revisions, animations or zone replay. A zero source ID explicitly spawns a separate root, even where another root was removed. Explicit shared spawns retain `newShape` through chains and checkpoints; omitted shape defaults to 10 for legacy records. Live lookup and zone replay use the retained shape. JSX world declarations forward `shape`, and removal of a moved spawn deletes its original saved root. `LocChange` now carries optional `newShape` in the generated binary codec; deploy the matching server and client together. Omitted rotation inherits the current override, including across moves and changes back to the original ID. Returning to the authored ID/tile removes the override only when orientation is also restored; an explicit orientation with an unknown baseline remains represented. Personal `sendChangeToPlayer` writes use the same authored-root precedence, zero-source spawn and atomic ambiguity-refusal rules within the owner’s world/plane scope. Native tests preserve all revisions, queued replay and animation state on refusal, including after checkpoint restoration. Live lookup composes multiple independent shared roots by removing authored sources before adding final replacements. Each visible cache placement retains its authored ID/anchor across shared replacements and moves. Queries resolve the connected move endpoints first, so a personal override at the original anchor can bring a moved root back. Personal lookup follows renderer precedence for visible added geometry, authored roots and current-ID fallbacks; cache roots remain addressable while exact overrides compose, then shape masks suppress them at their authored and final anchors. A mask at an intermediate shared destination does not hide a root brought back by a personal override. The opaque identity includes the surviving root provenance. Shared deletions retain nonvisible root tombstones for later personal restoration; tombstones never become live targets or occupy explicit spawn slots. Collision transitions likewise retain authored anchors when applying masks, preserving independent contributors at the destination. Derived collision carries a semantic version, so legacy boolean-marked checkpoints rebuild under current masking rules before movement. Personal exact and shape declarations now project composed owner collision using the same geometry reducer as live lookup. Version 2 rebuilds older checkpoints before movement, including personal-only scopes; logout retires private geometry before player-ID reuse. Unresolved private components fall back to shared geometry without suppressing independent components. The imperative door collision API is retired; version 3 clears its old checkpoint patches and geometry writes derive collision automatically. Door adapters now namespace state and preserve originating world scope across mapped reads, emitted geometry and delayed closes. Shared `draftState` now captures detached planner writes and read dependencies; door planners return these declarations without mutating saved records. State-only compatibility toggles are retired; planners never publish saved records independently of geometry. Native `locs.commitChanges` now provides conditional batch geometry/state publication, and `locationStateEdits` encodes captured read/write sets without losing explicit deletion. All production door callers now use atomic batches including partner leaves. Toll gates batch their pending-close receipt and use shared verified inventory compensation for rejected opens. Atomic commits now reject cache/transform source-alias conflicts and missing/ambiguous scoped sources before publication. Native input-to-output acceptance now covers delayed doors, paid crossings in overworld/mapped scenes, refusal compensation and fresh-runtime close recovery. Transform-aware collision and the other remaining work are recorded in the [location overlay audit](LOCATION-OVERLAY-AUDIT.md). It rejects duplicate source aliases or multiple visible matches for the requested ID; independent roots remain queryable even when another ID is ambiguous. Remaining composition work is tracked in ENG-88.

`host.locs.livePlacement(player, tile, level, id)` returns a root placement, its current `resolvedId`, world scope and an opaque `identity`. Supported native world changes, temporary replacements/removals (including shape changes) and private overrides are composed over the scoped cache baseline. Shared and owner-private mutation counters remain after reverts and survive checkpoints; saturated counters refuse reads. Moved changes invalidate both original and destination tiles. Private mutations do not invalidate another player's target.

`@runic/kit/locTarget` provides `captureLocTarget` and `resolveLocTarget`, checking original scope, identity, current placement and reach. The captured tile is copied, and only the root loc and opaque identity travel with it. These are source checks, not continuation ownership: picklocking also uses its stationary loop's one-use delivery contract. Mounted picklock tests verify that removing and restoring a source cannot revive a pending attempt.

This is not the completed scene contract. Unknown world mappings, duplicate source aliases and ambiguous visible matches return no target. World entities and gamemode-authored client placements still need integration. Temporary overlay changes now replay the canonical zone state at end of tick for affected viewers, including private clear/expiry and shared changes beneath private overlays. Same-zone writes coalesce, and removing the last overlay resets to the cache baseline without adding a synthetic original. Native tests compare live/reconnect messages and lookup results; renderer tests cover both overworld and instance state. Stationary shared changes and private changes/spawns now use this projection too; regression coverage compares live and reconnect messages, same-tick coalescing, private precedence and shared reversion. Moved shared changes now invalidate all original/current/destination endpoints and refresh connected zones together: all resets precede geometry, each shared move is sent once, and private layers follow shared geometry across zone boundaries. Client resets remove moved overrides from either endpoint and rebuild both source/destination squares. Native tests cover both movement directions, endpoint-only viewers, private changes, reconnect and reversion; renderer tests cover either-endpoint cleanup in overworld and instances. Cache-decoded moved geometry now resolves destination overrides using the same identity/shape/orientation matcher as ordinary cache objects; cache-record regressions cover removal, replacement, unrelated roots/planes/layers and restoration. Instance-template decoding now applies location overrides after chunk rotation, including removals, replacement orientation/animation, moved destination masks and destination bridge collision. Decoder regressions cover all four rotations, reset restoration, shape filtering and scene bounds. Authored spawns now inject once after archive decoding in both scene builders (previously repeated per overworld archive and omitted in instances). They share the authored-instance overlay resolver; final `LOC_ADD_CHANGE` geometry bypasses its own base-removal mask. Scene-build regressions cover absent/multiple archives, instances, layer-specific masking, moved destinations and restoration. Exact client location changes now replace only their source root and preserve independent roots/shape masks at both endpoints; renderer regressions cover replacement, removal, spawning and cross-square rebuilds. Unambiguous chained shared/private replacements now resolve back to their authored root, retain omitted orientation and moved destinations, and rebuild the original source square. Renderer-to-cache-decoder regressions cover chained replacement, movement, reversion and removal. Explicit source roots take precedence; ambiguous candidate roots are not selected by iteration order and still require a fuller source-identity contract. Client removal masks now use independent `-2-shape` root keys (`-1` remains the generic wildcard/animation key), preserved through four-part map-loader keys. The scene builder normalizes legacy typed removal wildcards and applies shape masks before exact lower-layer replacements. Renderer/decoder regressions cover two masked shapes plus an independent third shape, deletion, lower-layer replacements and reset restoration. Exact changes targeting a unique added overlay now compose into its final geometry instead of creating an unused cache override. Replacement retains omitted rotation; removal/movement preserve base masks and other shapes, and instance changes rebuild the scene. Renderer tests cover exported extra-geometry lists and reset/replay restoration. Native private-location storage now keys independent shape/exact-root messages within each player/world/plane/tile. Replay and live lookup compose those layers; scoped four-field checkpoints migrate from message identity, while older unscoped entries remain discarded. Private exact chains collapse to their original source, and replacing a private shape retires chains attached to that prior source. Native regressions cover simultaneous shapes, selective deletion, peer isolation, checkpoint replay, legacy migration and descending-ID chains. Shape-aware temporary mutations and private spawns now retire animations only on affected shapes; replacing a temporary overlay includes its prior destination shape, and clear/expiry include old/new shapes. Native regression coverage includes private/shared layer mutations, reshaping and checkpoint replay of unaffected animations. Exact changes lacking shape information still conservatively retire animations at the tile within their existing ownership rules. Shape-changing temporary replay now emits an old-shape removal before the destination add/removal, using the declared source rotation. Native private/shared replay/checkpoint and client decoder tests cover old/destination masking and restoration. Live lookup continues to reject reshapes pending complete baseline collision reconciliation. Temporary scene projection, live lookup and private-animation source selection now share the collision store’s persisted write order within each scope (shared before private). Previously key order could disagree with collision order when overlapping roots were written in descending ID order. Native regressions compare visible placement, collision flags and replay through checkpoint restoration, rewriting an older key and clearing the newest layer. Within each collision scope, rebuilding now resolves final temporary shape occupancy, removes declared source collision, then adds only surviving geometry. Hidden large replacements no longer leave movement/projectile fringes, and source removal cannot erase a surviving neighboring temporary footprint. World collision regressions cover shrinking/nonblocking replacements, restoration, reshaping and overlapping surviving anchors. Private collision now projects shared then owner temporary layers together before deriving flags, so a smaller/nonblocking private object hides the complete shared footprint. Shared updates rebuild owner projections, and clearing private state reveals the shared footprint. A checkpoint marker preserves legacy patch semantics on older saves; native tests cover whole-footprint masking, peer isolation, shared resizing, clear and snapshot/root restoration. Collision rebuilding now reads cache placements at affected anchors in overworld and mapped instances, removes full footprints for masked shapes, and restores unmasked co-anchored contributors before adding temporary survivors. Native coverage verifies wide destination masking, independent shapes, terrain-flag preservation, checkpoint restoration and clear. Baseline reconciliation now searches neighboring anchors across map squares using maximum cache/explicit-override dimensions plus wall-edge reach; instance queries enumerate the mapped plane. Surviving contributors restore only flags removed by the current overlay, avoiding collision expansion outside edited tiles. Native cross-square coverage distinguishes movement from projectile ownership and verifies no additions outside the edited footprint. Loaded overworld temporary overlays now project authored flags through cache bridge columns: floor flags remain on their plane, object flags shift down, and adjacent wall edges follow the same shared rules as cache scene construction. A world regression checks upper/lower planes, floor preservation and movement/projectile wall edges. Overworld baseline candidates now include all authored planes; removals and survivors are projected before contributor restoration, preserving overlapping ground-plane wall edges when an upper-plane copy is removed. A world regression checks both the retained ground wall and the non-resurrection of geometry underneath the bridge. Native instance collision and bridge metadata are verified by the [ENG-89 acceptance audit](INSTANCE-COLLISION-AUDIT.md). Temporary reshape lookup now follows the same ordered source/destination shape masking as replay and collision. Native tests verify shared/private composition, mapped scenes, independent shapes, checkpoints and changed identities after restoration. Transform-aware baseline collision remains tracked in ENG-88. Ambiguous roots, baseline collision composition and exact-source animation retirement and animation timeline/shape binding still need unification before broad resource adoption. Scoped animation cleanup now preserves the underlying shared layer and other players' independent private sources; shared-source changes retire private animations that depended on that source. Geometry is projected before replayed animations, and both immediate and replayed delivery suppress animations hidden by explicit location/shape/orientation overrides. Native tests exercise replace/clear/expiry, private change/spawn, shared mutations, two-player replay and checkpoint restoration. The identity tracks physical location mutations and current transform resolution, not every intermediate varp/varbit transition; define the required visibility-history policy as part of ENG-88. Tests cover scoped composition, removals/reverts, expiry, moved targets, current transform visibility, private isolation, checkpoint restoration and conservative refusal.


### Exact-root collision composition

`kit_world::LocTransition` describes one already-resolved authored root with optional `from` and `to` placements. `TemporaryLocs::rebuild_projected_transitions` applies those transitions simultaneously before shared/private temporary shape layers. It removes old footprints, derives final visible occupants, projects bridge contributions, restores independent survivors, and adds visible transition/temporary geometry. Callers supply neighboring baseline contributors and resolve ambiguous source identities before invoking it. Existing temporary-only callers use the same implementation with no transitions and retain their previous behavior.

Shared `emitChange` now invokes this compositor immediately. Exact cache roots are resolved in overworld or recorded visitor/shared/owned-scene mappings; both endpoints seed neighboring baseline lookup, and explicit spawns use their declared shape. Shared and owner projections include these transitions even without shared temporary stores. Missing or ambiguous source identities do not invent replacement geometry. Snapshot restoration retains projected collision; a persisted marker upgrades legacy shared geometry before input or NPC movement. Native regressions verify source removal, destination blocking, private hiding/peer isolation, restoration and first-tick legacy recovery. Personal exact/spawn collision, legacy door-layer ownership and the remaining scene contracts are tracked in ENG-88.

### Live resource targets

`resourceNode` captures the authoritative location identity (including a named source key when supplied). Absent sources and stale event identities cannot queue attempts. Execution rejects legacy payloads without identity, world/plane changes, and replaced or hidden targets. Requirements, animation, rolls and inventory/timer callbacks cannot bypass the guard: reward commit revalidates the source and compensates inventory, XP and depletion on failure. First-swing and repeat scheduling retain the captured identity.

`packages/runic/test/gathering.test.tsx` covers queued replacement, callback invalidation at each transaction boundary, absent sources, named inexhaustible resources, legacy payload rejection and fresh-click recovery. Existing onion/wheat/flax tests retain shared depletion and cross-world acceptance.

Remaining under ENG-88/KIT-26: depletion still uses tile/world/plane keys and unkeyed geometry edits. Independently named co-anchored resources need source-aware timer ownership, replacement/removal and restoration; preserving a target source key alone does not provide that lifecycle. Native `resource_repeats_revalidate_checkpointed_named_sources` now runs the JSX binding through real clicks, action scheduling, overlays and snapshot restoration: unchanged named sources resume, same-ID replacements and unguarded legacy payloads cancel, and fresh clicks recover. Private/mapped resources and source-owned restoration remain acceptance work.

Saved native trackers now rebind their expiry callbacks without losing nodes or deadlines; duplicate live depletion owners still reject. The native `resource_depletion_rebinds_saved_deadline_and_restoration_in_a_fresh_runtime` regression proves anonymous plant depletion, fresh-runtime reattachment, expiry restoration and a second pick without replaying the first reward.

Hidden depletion now gives the native temporary overlay the resource's remaining lifetime. Expiry survives a missing JS callback or fresh runtime; early cleanup supplies the returned ownership token and shape. An expired timer cannot clear a newer overlay occupying the same slot. The native recovery test covers normal hide/replacement restoration and superseding overlays across a fresh runtime. Unit tests cover matching and stale cleanup tokens. Replacement-style depletion now uses the same native lifetime and ownership-token cleanup via `replaceTemporary`; it no longer writes shared replacement/restoration IDs. Mining, woodcutting, stalls and flax inherit this behavior. Independent named/private source targeting remains open.

Migration: old saved depleted resources (hidden or replaced) without a native expiry or saved ownership binding are no longer cleared by an unguarded timer callback. Retire/re-author those overlays explicitly during a content upgrade (KIT-30); automatic cleanup cannot prove that the current overlay is still the resource's write.

### Scope acceptance and the remaining depletion boundary

Native `private_resource_repeats_isolate_players_and_mapped_worlds_after_recovery` gives two players independently owned, same-name private resource sources. It verifies queued repeats across a checkpoint in both the overworld and separately mapped instances: reauthoring one source cancels only its owner's repeat, the peer continues, and a fresh owner click succeeds. The instance fixture uses decoded terrain and an actual chunk template, so approach and collision resolution are exercised. These are inexhaustible nodes.

`resource_depletion_rebinds_saved_deadline_and_restoration_in_a_fresh_runtime` now runs all hide, replacement and supersession cases in mapped instances as well as the overworld. Scoped tracker keys preserve the exact deadline across a fresh runtime; native temporary expiry restores unchanged nodes and retains newer overlays.

Shared and per-player finite resource depletion are now integrated. Shared finite named nodes now use a world/plane/tile/source tuple as their timer key and `targetSourceKey` for bound hide/replacement writes. Cleanup carries the receipt's token and source key. Unnamed resources retain their legacy tile keys. JSX `ResourceNode` inherits this behavior without game-specific scheduling or overlay code.

Runic tests harvest independent named sources at one tile, retain duplicate deadlines, expire them separately and preserve newer overlays during cleanup. Native recovery acceptance covers ordinary and named hides/replacements in overworld and mapped instances, retaining co-anchored siblings and saved deadlines through a fresh content runtime. Client rendering acceptance passes through worker projection, scene building, render extraction, picking and collision. See [the implementation evidence](LOCATION-OVERLAY-AUDIT.md).

Declare `depletionScope: 'player'` for private depletion, or omit it for world-shared depletion. Per-player timers include `player.sessionIdentity`, an opaque checkpointed world-session identity that retires on full logout before the runtime ID can be reused. Checkpoint recovery, scene transfers and death do not reset this identity. Private temporary geometry follows the same logout lifetime. Old timers may remain until their deadline, but cannot block or clear a later occupant's resource. Prepared transactions and cleanup revalidate their captured owner.

A source name denotes a logical resource within its world/plane/tile. Reauthoring the same name retains its cooldown until expiry; use a new name to declare a distinct resource. Native overlays remain bound to the authored base lifetime, so reauthoring may restore visible geometry while the resource's earned cooldown still prevents another reward. Native acceptance verifies this policy after fresh-runtime recovery, for shared/private named bases and overworld/mapped scenes.

These contracts complete finite named/private depletion adoption, including named entity extras. `declarative_entity_resources_deplete_and_recover_in_a_fresh_runtime` exercises shared/private hide and replacement on entity resources, one reward, independent siblings and fresh-runtime restoration without game-specific overlay code. ENG-88/CLI-35 now cover unnamed additions, legacy zone declarations and unnamed/template scene edits as well; their acceptance is complete and the KIT-26 adapter audit can resume.


Named temporary entity extras can also be resource bases. The fresh-runtime entity resource regression now authors a shared temporary base and exercises private replacement depletion on it; its sibling and peers remain independent. Temporary extra lifetime belongs to the entity generation, so a whole-entity replacement/removal retires the addition and its bound overlays. Old cleanup receipts cannot affect a new declaration in a reused view.

## Activity-bound resource work

`ResourceNodeDefinition.continuationKey(player, host)` captures a game-owned
activity/session generation in each accepted request. Missing, empty or oversized
keys refuse acceptance. The key follows named repeats; a changed key refuses
queued work before rolling and during the reward/depletion commit. Resource
identity, scene and private source checks remain independent of that key.

`requires` checks preconditions at execution/planning. A one-use resource may
consume such a condition through its own reward. `commitRequires` is the separate
read-only gate for conditions that must remain true after inventory/state and
depletion writes; it can guard tools, levels and an activity phase without
rejecting a deliberately consumed permission. `animation` accepts a number or
a read-only tool selector. Both capabilities are game-independent; the Lunar
adapter supplies its tool list, phase key and requirements.

The activity key deliberately changes on a restart while remaining stable across
ordinary deposits and content reattachment. Native acceptance of the
tree trial checks private source restoration
and earned outputs; broader quest/model fidelity remains tracked in the backlog.


## Native Farming journey and next crop requirements

`allotment_native_plant_growth_harvest_and_checkpoint` now exercises the real
Ardougne cache patch through ordinary native location/item-use packets. A
prepared player earns three weeds by raking, spends three potato seeds while
keeping the fourth, and receives the declared 8 planting XP. A peer at the same
location retains an independent unworked patch. The growing patch and its
existing time cursor survive a world snapshot; logout/load away from the farm
then preserves them through forty minutes of prepared authoritative elapsed
time. Returning to the farm runs ordinary read-driven growth and produces the
ripe patch. Harvested potatoes earn 9 XP apiece and survive another checkpoint.
The test advances the world's time origin, rather than mutating crop states,
forcing yield RNG or waiting forty real minutes.

This establishes a native path for the existing declared healthy-potato model.
It does not establish live-server disease probabilities, farmer protection,
other crops/patches, full seed acquisition or every Farming timing detail.
Disease, protection and Kronos are still explicitly absent from the allotment
model, as recorded in PAR-61. No disease rates were inferred from herb or tree
rates when investigating belladonna.

Belladonna remains a missing method. The
[dedicated crop reference](https://oldschool.runescape.wiki/w/Belladonna)
requires level 63, one seed, 91 planting XP, four 80-minute growth windows,
stackable nightshade output, 512 harvesting XP, variable yield of at least six,
protective handwear, a two-damage bare-hand refusal, disease/cure/death states,
and private Draynor/Auburnvale patch transforms. The
[disease reference](https://oldschool.runescape.wiki/w/Disease_%28Farming%29)
states that disease probabilities can vary by crop, patch and growth state;
its published examples do not provide a reliable belladonna rate. The crop's
exact yield distribution and complete handwear eligibility also need pinned
source/recording evidence. Adding an always-healthy belladonna approximation
would not satisfy this method's parity requirement. Reuse the shared progression,
state transaction and production contracts when its content policy is authored.

## Native Runecraft yield acceptance

Runecraft yield references inspected 2026-10-29: [Runecraft](https://oldschool.runescape.wiki/w/Runecraft),
[mangled extract](https://oldschool.runescape.wiki/w/Mangled_extract),
[scarred extract](https://oldschool.runescape.wiki/w/Scarred_extract),
[sunfire rune](https://oldschool.runescape.wiki/w/Sunfire_rune) and
[Raiments of the Eye](https://oldschool.runescape.wiki/w/Raiments_of_the_Eye).
The shared content calculation retains the declared stochastic rounding for
fractional outfit output; exact draw ordering and rare mixed-resource boundaries
remain revision-trace requirements in PAR-61. The lantern's outside-GOTR effects
were added on [19 August 2026](https://oldschool.runescape.wiki/w/Update:Summer_Sweep_Up_-_Hunter_%26_Skilling),
after the pinned revision-237 cache, and are not applied at these altars. This does
not implement extract acquisition, combination/fragment altars, pets or essence
pouches, nor prove complete Runecraft method coverage.

## Runecrafting cores

Mind core 25696, Body core 25698 and Chaos core 25700 now bind at their
corresponding existing altar handlers. Their required levels and multiple-rune
thresholds remain the altar's normal ones; each stateless singleton core produces
eleven times the ordinary rune output and ten times the essence XP. The batch's
pre-award level fixes its output even if the XP raises a level. Item-use
registration accepts only the matching core type and revalidates the selected
slot before production. Ordinary essence remains intact during this core batch.

Core output uses the content-owned outfit calculation with an extract limit of
zero; unrelated catalyst stacks are never debited. Shared
production owns exchange validation, failed-write compensation and recoverable
XP. Content acceptance covers all three core recipes, minimum/boosted levels,
multiple thresholds, wrong altar/stale input refusal, invalid state/quantity,
capacity overflow, outfit arithmetic, silent/partial removal failures and XP
recovery before/after acknowledgement loss. Native cache-backed Mind/Body/Chaos
item-use and altar-click acceptance verifies physical item identities, exact
bills and base XP, pre-award levels, output/cost persistence through reconnect,
no automatic ordinary-essence phase, and atomic output-overflow refusal.

Recipe evidence inspected 2026-10-29:
[Runecrafting cores](https://oldschool.runescape.wiki/w/Runecrafting_cores),
[Body core](https://oldschool.runescape.wiki/w/Body_core) and
[Chaos core](https://oldschool.runescape.wiki/w/Chaos_core).
The implementation currently selects matching cores before other essence;
complete mixed core/daeyalt/ordinary priority, core-specific outfit/extract
eligibility, exact presentation/cadence and earned Camdozaal acquisition still
need revision-specific traces under PAR-61. Prepared materials in acceptance do
not prove the golem encounter, drop weighting or full Runecraft progression.

## Active golem combat and earned core acceptance

The active Camdozaal forms now declare their 40/60/94 HP and two-tile footprints
rather than inheriting generic spawn defaults. Referenced maximums, melee styles,
five-tick cadence, defence columns and the verified Mind/Body offensive values
are corrected in OSRS data.
Native acceptance observes actual attacks from prepared active actors, then starts
from prepared rubble and uses its real cache Awaken option, ordinary player melee,
unmodified drop rolls and real ground pickup to earn a Mind core. Real item-on-altar input converts that earned core into 88 runes and
55 Runecraft XP, and reconnect preserves the result without duplicate output.

`camdozaalGolems.tsx` now registers Awaken for rubble types 10694/10692/10690.
A saved world-state encounter records the awakener, active actor incarnation and
original rubble home. Each player may awaken one golem at a time. Awakening
engages the NPC without setting the player's Attack target. Living encounters
reset without loot on logout, owner death, scene/plane departure or leaving the
framework's retreat interaction range; inactivity alone does not reset a
safespotted golem. The active actor is transient: native death delivers its
ordinary rewards and retires the corpse before content restores the rubble.
Failed restoration allocation retains the saved home for retry.

Content tests cover all forms, independent players, stale actors/account IDs,
remount, safespot inactivity, failed spawn/removal compensation and restoration
retry. Native acceptance covers actual Awaken/refusal inputs for all three forms,
retreat/logout without loot, saved encounter recovery and the earned Mind-core
journey through automatic rubble restoration. These fixtures prepare the rubble
and player location; they do not establish earned Camdozaal access/progression.

The [Body Golem reference](https://oldschool.runescape.wiki/w/Body_Golem)
supports the one-active restriction, awakening overhead text, safespotting and
lootless disintegration on retreat. Exact wake/disintegration/rubble-restoration
cadence, animation IDs, golem-specific retreat distance, peer visibility and
attack ownership still require revision-237 traces under PAR-62. Current shared
rubble retains its existing visibility; no unverified private overlay or attack
restriction is imposed. Reset currently restores rubble immediately after the
controller observes abandonment or completed native corpse retirement.

Flawed Golems now join the same controller: the eight existing rubble actors
10696 awaken active type 10695, with 25 HP and a two-tile footprint instead of
active fallback defaults. Their five-tick stab profile is Attack 7/Strength 12/
Defence 6, max hit 3, strength bonus 15 and the shared Camdozaal defence bonuses,
matching the [Wiki calculator dataset](https://github.com/weirdgloop/osrs-dps-calc/blob/main/cdn/json/monsters.json).
Both permanent Defence and Luck now cover this form. The retained primary loot
ratios form a 52-slot pool, with shards and guard independently rolled; the
importer preserves both Flawed active/rubble tables. See the OSRS game's
data tool notes for source provenance and
the missing beginner-clue rate, rather than treating reconstructed loot or
placeholder combat animations as complete probability/presentation parity.
Native acceptance also awakens an actual placed Flawed rubble actor, kills it
with unmodified combat/loot RNG, restores during death, verifies the rubble home
and collects the earned drop through real ground inputs and reconnect. Arrival
and weapon are prepared. All four forms now run through the combat-profile,
awakening/reset and paid Defence-charm regressions; 46 focused content tests,
the importer preservation check and six native drop tests also pass.

The golem loot tables now use separate primary and independent tertiary pools,
with listed gems restored as explicit primary rewards. Seeded native samples
verify primary certainty, core/shard co-occurrence and declared rate/quantity
ranges. The OSRS game's curated import contract
prevents future generic imports from flattening or renormalizing these tables.
Permanent Luck now adjusts core/guard/clue probabilities through content-owned
varbit alternatives as described below. Published estimated rates and clue
conversion still require revision-specific evidence under DAT-10; the earned-material journey does not
prove exact live-game probabilities.


## Ramarno item services

Ramarno now assembles a barronite mace from one head (25635), handle (25637),
guard (25639) and 1,500 carried shards (25676), or repairs a broken Imcando
hammer (25633) with 1,250 carried shards into the usable hammer (25644).
Neither service requires a skill level or awards XP. Spare heads/handles/guards
exchange individually for 100 shards, a normal mace or repaired main-hand hammer
for 500, and a broken hammer for 350. The off-hand hammer is not exchangeable.

Talk-to offers assembly and repair; using a supported item on him offers the
applicable service and spare-item exchange, with an explicit choice before any
payment. Costs use the current inventory only; banked and forge-stored shards
are not funds for these services. Each menu accepts one confirmation. Item-use
consumes the selected physical item, and commit checks the original living NPC
incarnation, visibility, reach, plane/world and working introduction state.
The existing atomic production contract validates writes and compensates failed
inventory or NPC-eligibility commits. Consumed items free capacity for rewards.
Assembly and repair now compose the shared verified state participant with the
inventory exchange: mace 25641 and repaired hammer 25644 gain collection credit
and a first-unlock history row only on a successful paid conversion. Ramarno's
source guard runs after collection writes as well as before commit; failure
compensates both records and the inventory bill. Spare-item exchange preserves
previous credit and does not log currency or supplied component parts.
The canonical reward IDs match cache Camdozaal enum 3740/struct 2885 and the
[collection-log list](https://oldschool.runescape.wiki/w/Collection_log#Camdozaal).
This adapter credits the repaired tool; exact pre-repair reporting and collection
notification behavior still require live-game traces under PAR-61/DAT-10.

The revision-237 cache places actor 10703, which transforms through varbit 12068
to working Ramarno 10684 at state 2. Both direct and placed forms bind the services;
entrance/introductory forms remain excluded. Content does not grant or advance
the introduction state. Reference costs and exclusions were checked against
[Ramarno](https://oldschool.runescape.wiki/w/Ramarno),
[Barronite mace](https://oldschool.runescape.wiki/w/Barronite_mace) and
[Imcando hammer](https://oldschool.runescape.wiki/w/Imcando_hammer) on 2026-10-29.

Fifty-five content tests cover all eight recipes, selected-item and normal payment,
full inventories, malformed/stateful inputs, capacity overflow, stale NPCs and
confirmations, cancellation/duplicate callbacks and partial-write compensation.
Collection checks cover repeat paid conversions, first-unlock history,
spare-item preservation and silent/lost-acknowledgement/source-change failures
during either collection-state write.
`ramarno_native_item_services_pay_carried_shards_and_survive_reconnect` uses the
real transformed forge placement, cache item identities, Talk-to and item-use
inputs with dialogue resumes. It checks exact bills/results, no XP, low-level
assembly, full inventories, unchanged banked shards on a short carried balance,
introduction changes, reconnect and wielding the repaired hammer. Successful
assembly/repair also verifies collection counts and history across a world
checkpoint followed by reconnect; opening or refusing a service never logs a reward.
The final focused suite passes 149 content tests (Ramarno, crusher and charm
purchases), plus the native Ramarno, crusher recovery/repair and unmodified-RNG
fishing-to-mace journeys. The latter retains earned handle credit and records
mace assembly through the final reconnect. Content typecheck, pack build and
Rust formatting also pass.

These item-service fixtures prepare access and raw materials. Below Ice Mountain,
the initial Ramarno encounter and the complete earned-materials journey remain
missing. Sacred Forge storage, handle fishing and three skilling charms are now
implemented with the limits described below. Exact dialogue wording/layout and
service cadence remain unaudited; these documented conversions do not establish
complete Ramarno or Camdozaal parity. PAR-61/PAR-62 remain open.


## Barronite mining

Barronite mining now binds both live cache variants 41547/41548. Their depleted
forms are 41549/41550; the names were checked in the pinned cache and against
RuneLite's generated [Camdozaal rock identifiers](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/ObjectID1.java).
The [mining plugin](https://github.com/runelite/runelite/blob/master/runelite-client/src/main/java/net/runelite/client/plugins/mining/MiningPlugin.java)
recognizes both empty forms for respawn overlays. This confirms the identities,
not the original server's depletion timing.

The method requires an effective Mining level of 14, a usable pickaxe and
inventory space. It uses the existing pickaxe attempt intervals, including
charged-crystal selection/fallback and transactional crystal charges. Successful
resource extraction chooses one deposit (25684, 24%, 32 XP) or four to six shards
(25676, 76%, 16 XP for the entire extraction). Prospector boosts the extraction
XP; Varrock armour, Mining capes/gloves and celestial charges do not create extra
resources. Celestial jewellery retains its passive +4 Mining boost. The gem
pre-roll replaces the ore attempt, including its nothing outcome, and awards no
Mining XP; charged normal/trimmed/eternal glories use the published improved rate
without losing teleport charges.

Two generic persistent depletion trackers own the lifecycle. The first accepted
swing starts one shared 34-tick active window (20 seconds rounded up to whole
ticks). Additional miners keep that deadline, and cancellation does not postpone
it. Expiry installs the matching empty form for 100 ticks. A late expiry callback
retains the original respawn deadline instead of starting a fresh cooldown.
Both phases are scoped by world/plane/tile/named source. Queued extraction checks
the active deadline itself because native action processing precedes tracker
expiry callbacks. Location identity/reach and effective level/tool eligibility
are rechecked before each attempt. Inventory, XP receipts and crystal-tool costs
use ordinary atomic production; the method adds no framework-specific game IDs.

Reference policy: [Barronite rocks](https://oldschool.runescape.wiki/w/Rocks_%28Barronite%29),
checked 2026-10-29. The published success endpoints are rounded 31% at level 1
and 39% at level 99. Content currently interpolates those percentages; exact
integer thresholds and RNG quantization are unverified. The 34-tick initial
window, exact start/depletion/respawn boundaries, full-inventory edge cases,
crystal/gem charge ordering and depletion sound still need revision-specific
traces. The permanent Mining charm is now connected as described below;
Luck/timed Boost, clue geodes, their quest conversion and the rock-golem pet
remain incomplete. These remain PAR-61/PAR-62/DAT-10 work, not completed
parity. Below Ice Mountain and earned access remain absent. The crusher now
processes these deposits as described below; complete rare-reward rate validation
and exact handle-fishing probabilities remain open.

Thirty-two content tests cover primary/gem branches and RNG draw ordering,
level/boost/tool/capacity/source gates, both live/depleted pairs, competitors,
world isolation, delayed expiry, deadline-before-callback rejection, equipment
policy, last-crystal-charge/fallback and reward rollback, and gem XP exclusion. The existing 28 mining transaction
tests also pass. `barronite_mining_native_earns_deposits_and_preserves_shared_lifecycle`
starts with prepared access and a pickaxe at actual placed rocks. Natural rolls
must earn both resource types. It checks per-tick quantities and XP, Prospector,
no bonus resources from other worn perks, unchanged celestial charges, shared
competition, matching empty forms, active/cooldown snapshots, reconnect and
restoration at the declared deadline. The earned deposits/shards survive reconnect.
The same native journey now carries earned deposits through normal crusher rolls,
checks 30 Smithing XP per deposit and reconnects without repeat output. It does
not prove natural acquisition of every rare reward or the complete mace journey.


## Barronite deposit crushing

The concrete Smith option and deposit-on-loc binding for crusher 41551 now
process physical deposits through queued production. Effective level 14 Smithing
and a carried hammer or supported carried/worn Imcando hammer are rechecked for
each deposit, along with the original location identity, scene, plane and reach.
The selected deposit is consumed first for item-use; later phases use the remaining
physical singleton deposits. Malformed/stateful deposits are refused. Each
completed unit consumes one deposit, earns 30 Smithing XP and records one reward.
The current repeat interval is three ticks; exact cadence remains unverified.
Normal/worn-Imcando Smithing animation IDs are 898/8911, with crusher-specific
animation and sound traces still open.

Reward intent, XP, the consumed deposit and head/relic collection counts commit
through existing shared production/state contracts. Delivery uses a native receipt
with inventory-or-ground destination. Overflow cannot refund a deposit and offer
free new rolls. A lost acknowledgement retries the same saved reward; another
unit waits while that stream is pending. Collection counts for the head and five
relics commit once, including across delivery retries, and compensate if any state
write fails. These credited uniques set `creditOnPickup: false` on their saved
reward, preventing another collection increment if recovery delivers to the
ground and the player later telegrabs it. Hammer collection mapping/credit timing
and Ramarno mace collection credit remain open rather than guessed.

### Provisional loot policy

The [deposit reference](https://oldschool.runescape.wiki/w/Barronite_deposit)
(checked 2026-10-29) supplies estimated marginal rates and an explicit developer
statement that the hammer check is one in fifteen when not receiving shards.
Those estimates do not define one internally consistent exclusive table. The
current content policy preserves that conditional check and the estimated
head/relic marginals. It derives non-shard mass as `(1/200 + 5/350) * 15/14`, keeps
the large shard branch at 1/20, and gives the common shard branch the remainder.
The non-hammer unique choice uses head:relic weights 7:4 for each of five relics.
This is a working approximation, not verified revision-237 drop weighting:

| Reward | Current declared marginal | Quantity |
| --- | --- | --- |
| Common shards | 3643/3920 (about 92.93%) | 6–8 |
| Larger shard reward | 1/20 | 15–35 |
| Barronite head | 1/200 | 1 |
| Each ancient relic | 1/350 | 1 |
| Broken Imcando hammer | 27/19600 (about 1/726), conditional 1/15 | 1 |

In particular, the derived hammer marginal conflicts with the separate developer
estimate of about 1/300, and common shards differ from the page's approximate
12/13. DAT-10 must resolve this with authoritative branch/rate traces; tests pin
the conditional structure and declared behavior, not exact live-game probabilities.
No independent tertiary normalization is applied. Current vanilla worlds expose
members content, so live crushing permits the member hammer; world membership
selection remains absent. The pure selector covers nonmember exclusion at opening,
not a claim of native free-to-play-world acceptance. Permanent Luck now modifies
the non-shard branch as described below; timed Boost remains under PAR-61.

Forty-four content tests cover every reward branch, conditional/execution-time
rolls, source/tool/effective-level gates, selected-first batches, full capacity,
compensation, receipt/XP recovery, collection counts and saturated-stack overflow.
The 31 barronite-mining, 41 Ramarno and 11 shared reward-intent tests also pass.
Native shared-reward checks validate policy defaults, strict booleans, retry
conflicts and persistence. Ground/drop/collection regression checks cover the
new suppression field on queried stacks.
`barronite_mining_native_earns_deposits_and_preserves_shared_lifecycle` earns real
deposits and crushes them with unmodified rolls, checking exact costs/XP and
reconnect. `barronite_crusher_native_branches_batch_checkpoint_and_reward_recovery`
uses explicitly prepared draws only inside the crusher action to cover all eight
item types, both shard ranges, saved automatic batches, receipt loss across a
checkpoint, unique collection counts and ground overflow. A pending head is
recovered to the ground after filling inventory, then collected through a real
paid Telekinetic Grab without duplicate collection credit. Its prepared broken
hammer is repaired through the real placed Ramarno and then wielded to crush
remaining deposits without a standard hammer. These are distinct evidence paths;
the prepared-branch journey does not establish natural rare-drop frequencies.


## Camdozaal fish preparation and offerings

Preparation Table 41545 (`Prepare-fish`) and altar 41546 (`Offer-fish`) now use
contextual Make-X menus and queued production for all four cache-backed fish
families. Item-use narrows the choice and processes the selected physical slot
first; later units consume remaining fish of that same species. Preparation
requires a carried knife (946), the effective Cooking level and the original
live source. The knife is retained and rechecked for every unit. Offerings require
prepared fish and the original altar, with no Cooking or extra Prayer gate.
Raw/ruined fish are excluded from offerings. These recipes are not added to the
ordinary cooking/food tables: prepared fish are inedible and cannot be made on a
fire or range.

| Fish | Raw / prepared / ruined IDs | Cooking level / success XP | No-ruin level | Prayer XP |
| --- | --- | --- | --- | --- |
| Guppy | 25652 / 25654 / 25656 | 7 / 12 | 42 | 4 |
| Cavefish | 25658 / 25660 / 25662 | 20 / 23 | 53 | 7 |
| Tetra | 25664 / 25666 / 25668 | 33 / 31 | 61 | 10 |
| Catfish | 25670 / 25672 / 25674 | 46 / 43 | 78 | 16 |

The pinned cache confirms these physical item identities, placeholder exclusion,
location actions and the four Zealot pieces. Published skill rules and timings
come from the [guppy](https://oldschool.runescape.wiki/w/Guppy),
[cavefish](https://oldschool.runescape.wiki/w/Cavefish),
[tetra](https://oldschool.runescape.wiki/w/Tetra) and
[catfish](https://oldschool.runescape.wiki/w/Catfish) references (checked 2026-10-29).
A selection queues the first unit two ticks later. Subsequent preparation takes
four ticks per fish; subsequent offerings take three. Preparation now queues a
separate one-tick menu-opening action through the shared action scheduler, then
opens Make-X after rechecking source identity, scene/plane, reach, knife and the
physical selected fish. Menu-phase data is serializable and the group replaces
an older pending preparation phase. The first preparation remains two ticks
after selection, matching the [catfish timing note](https://oldschool.runescape.wiki/w/Catfish).
Offering keeps its existing immediate menu path; that source establishes its
first/repeat offering times but does not establish a menu-opening delay.
Exact animation, fish overhead effects and sound traces remain under PAR-61. Native
input acceptance now observes the real table/item-use callback and the menu
phase for all four species: no menu at interaction, menu opens exactly one tick
later, and first preparation lands exactly two ticks after selection. The same
journey retains four-/three-tick repeats, queued-production checkpoint recovery,
travel to the altar and exact XP/reconnect checks. Sixty-nine preparation/offering
content tests cover the delayed menu's serialized source/selection and reject
changed geometry, scene/plane, reach, knife or selected physical fish before any
menu, RNG, XP or inventory mutation. Content typecheck and the pack build pass.

Preparation replaces the raw fish in the same slot, including with a full
inventory. Failure produces the matching ruined fish and zero Cooking XP.
**The below-threshold failure curve is provisional:** the existing content cooking
fallback gives 55% success at the required level, rising linearly to certainty at
the published no-ruin level. This is not evidence of OSRS probabilities. It is
isolated from ordinary heat-source, gauntlet and cape modifiers. Replace it under
DAT-10 with authoritative level thresholds/RNG order. The Preparation charm now
selects the buffed no-ruin levels and the explicitly provisional curve described
below. Other Camdozaal buffs remain incomplete. Catfish is currently accessible
with the rest of vanilla members content; membership-world selection is still absent.

[Zealot's robes](https://oldschool.runescape.wiki/w/Zealot%27s_robes) save an
offering at 1.25% per correctly worn piece, up to 5%; carried pieces do not count.
A saved offering still earns the full Prayer XP and verifies the held fish in the
atomic write set. Explicit batch quantities currently count offering attempts,
so a saved fish can remain after the requested attempts. Whether automatic
all-fish selection must extend through every saved offering needs revision-specific
input/continuation traces; this checkpoint does not claim that edge is exact.

Inventory writes, source/tool/level revalidation and receipted XP use existing
framework production contracts. No OSRS rules or IDs were added to Runic.
Source identity, scene, plane and reach are checked before planning and again
inside the transaction. A changed source or failed write restores the input;
a lost XP acknowledgement recovers the committed award without another fish.
The 57 content tests cover all species, contextual one-shot menus, quantities,
selected-first serialized continuations, full inventory, failure/no-ruin behavior,
boost expiry, knife loss, stale/malformed inputs, compensation, XP recovery and
robe boundaries. The existing cooking transaction regressions also pass.

`camdozaal_fish_native_preparation_offering_and_checkpoint` starts with prepared
raw catches and a knife at level 99, without forced RNG. It uses actual placed
cache locs, real table click/item-use and Make-X inputs, saves after the first
prepared fish, finishes queued work at four-tick intervals, walks to the altar,
offers the earned prepared fish at three-tick intervals and reconnects with exact
Cooking/Prayer XP and no duplicated resources. All four species are covered.
This proves processing of supplied catches, not earned fishing, handle acquisition,
Below Ice Mountain access, the lower-level failure curve or a complete mace loop.


## Camdozaal net fishing

The specialized NPC type 10686 now has independent Small Net and Big Net
bindings. The pinned cache confirms option positions 1/3, a one-tile stationary
spot, no transforms and handle item 25637. Three placements exist in the imported
spawn data; the [spot reference](https://oldschool.runescape.wiki/w/Fishing_spot_%28Camdozaal%29)
lists seven, so four placements remain missing rather than assigned guessed
coordinates. Frog-spawn/eel spots retain their ordinary fishing rules and cannot
yield barronite handles. Camdozaal big-net attempts do not use the sea big-net
multi-catch/junk table.

Small nets (303) require effective Fishing 7 and expose guppy/cavefish/tetra at
7/20/33. Big nets (305) require 33 and expose tetra/catfish at 33/46; catfish is a
members fish. Fish XP is 8/16/24/33. Each shard catch gives exactly three shards
and 8 XP; each handle gives 33 XP. These XP rules are recorded in the
[Fishing experience table](https://oldschool.runescape.wiki/w/Fishing/Experience_table).
The [handle reference](https://oldschool.runescape.wiki/w/Barronite_handle) gives
its acquisition message and Ramarno use. References checked 2026-10-29.

The current success curve is **provisional**, increasing linearly from 30% at
the selected method's minimum level to 85% at visible level 99 (capped there).
After success, the implementation interprets the documented 1/512 base handle
chance as an exclusive replacement check. If it misses, each eligible fish
species and the three-shard outcome currently have equal weight. The references
do not establish these success endpoints, common weights or handle roll position;
these choices are isolated in the content selector and must be replaced with
authoritative revision-specific rules under DAT-10. Acceptance proves the declared
working behavior, not the live game's probability distribution. No ordinary
fishing accuracy fallback is silently reused.

The first cast animates without reward, then attempts repeat using provisional
ordinary-net intervals of four ticks (small) or five (big), animation 621. Exact
Camdozaal initial/repeat timing and animation traces remain open. Each phase
requires the original live NPC identity, generation, type, size, position, scene,
plane, visibility and reach; a moved/reused source cannot resume old work.
Carried physical nets, effective level and a free inventory slot are rechecked
before rolling. Full inventories stop even if another shard catch could stack;
verify that boundary against OSRS. Nets are not consumed. XP and handle collection
credit commit with the catch, compensate on failure and recover lost XP
acknowledgements without awarding another catch. Fishing rewards use inventory
exchange; they do not create ground overflow or need pickup-credit suppression.

Runic's `GatheringLoop` now accepts optional `npcIds`, symmetric with `locIds`.
Omission retains wildcard behavior; scoped declarations hydrate only their named
types, preserve unrelated bindings and unregister with their mounted component.
The game-owned fishing production adapter accepts an additional generic transaction
participant, composing source guards and collection writes with existing bank and
charge participants. No OSRS IDs, equipment checks or probability policy entered
the framework. All eleven SDK fixtures were rebuilt after the shared change.

Thirty-three content tests cover both methods, species unlocks, handle threshold,
nonmember selector exclusion, first cast/repeats, ordinary-spot coexistence,
serialized identity, effective gates, full capacity, source replacement, failed
writes/collection and lost XP acknowledgement. Existing fishing continuation,
catch-transaction and shared gathering regressions also pass. Vanilla still
exposes members content; this is not free-to-play-world acceptance. Charm of
Fishing now affects the provisional success curve as described below.
Permanent Luck now modifies the handle check as described below. Timed Boost,
fishing outfit/pet/perk policies, clue bottles, all seven
placements and earned quest/tool access remain open.


`camdozaal_fishing_native_earned_offerings_handle_and_mace` runs the real pack
with unmodified RNG. Both cache NPC net options earn all eligible fish species;
actual loc interactions choose reachable table/altar faces and the earned raw
catches become prepared fish and Prayer offerings with exact per-item XP.
Reconnection retains inventory and all three skill awards. A separate account
with explicitly supplied head, guard, shards and tools fishes until earning a
handle, dropping unwanted fish through real inventory inputs and recasting when
full. Its handle, collection count and XP survive save/restore/reconnect; actual
Ramarno item-use and confirmation then consume that earned handle plus the other
parts and 1,500 shards to make a mace. The final reconnect now verifies both the
handle and mace collection counts. The original full-ambient-world run took 512.65 seconds. This is not an
all-materials-earned mace or quest-access proof.
The general native named-resource checkpoint regression also passes with the
rebuilt fixture. The complete focused run passes 178 content/framework tests,
including the 53 preparation/offering checks.


## Sacred Forge shard storage

The [Sacred Forge reference](https://oldschool.runescape.wiki/w/Sacred_Forge)
establishes storing shards through Fuel or item-use, checking the stored balance,
Empty withdrawal, and the introduction gate. The
[Ramarno reference](https://oldschool.runescape.wiki/w/Ramarno) also supports
shard use on Ramarno for storage. Both were checked 2026-10-29. The pinned cache
confirms placed base 41411 transforms with varbit 12068: states 0/1 select the
inactive 41481; state 2 selects 41412 with Fuel/Check/Empty at options 1/2/3.
The working forge is 4×3. Source capture uses the placed base and validates its
resolved active form, original geometry identity, plane, scene and current reach.
The inactive scenery is not a valid source. Ramarno uses the same introduction,
live actor generation, visibility and reach checks as his existing item services.

Storage uses native per-player varp 2953, named `CAMDOZAAL_STORED_BARRONITE` in
RuneLite's generated [VarPlayerID](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/VarPlayerID.java).
Each deposit removes carried barronite shards and increments that balance in one
production transaction. Empty decrements it to zero and inserts those shards in
the same transaction. Check reports only stored shards, not the inventory or bank.
Item-use validates the selected carried shard slot before moving the carried
currency. Repeated Empty cannot award it twice. Neither direction awards XP,
collection credit or an item-reward receipt; delivery is an immediate local
inventory/var exchange with compensation. Normal player vars provide account
persistence and isolation without a second custom balance.

The shared production guard verifies both the original balance before auxiliary
writes and the expected new balance after them. A lost inventory/var write
acknowledgement restores both sides. Losing the source cancels the transaction;
a separate balance change during inventory writes is retained while that
transfer's inventory is restored. Banked shards never fund a deposit. Forge-stored
shards remain excluded from Ramarno's mace/hammer/spare-item recipes, whose existing
contract consumes carried payment; the shard exchange will need its own combined
carried/stored payment policy.

The current content moves all carried shards on Fuel/item-use and all stored
shards on Empty. It accepts only ordinary positive integer shard stacks and a
nonnegative signed-32-bit stored balance. It refuses the whole operation on
capacity/overflow rather than discarding currency or guessing a partial transfer.
Exact quantity prompts, live-game storage limits, mixed-stack priority, partial
withdrawal/capacity behavior, messages and timing still need revision-specific
traces. The storage path is separate from the exchange and supported charms described below.
Below Ice Mountain, Ramarno's initial introduction and Defender of Varrock's
imbued-forge portal remain separate incomplete quest paths.

Thirty-five content tests cover Fuel/item-use, Check/Empty, both working Ramarno
identities, selected slots, source/introduction gates, invalid/stateful currency,
full capacity, overflow, native-var rollback, changed-balance guards, no XP,
private balances and bank exclusion. The 41 existing Ramarno item-service tests
also pass. Native acceptance exercises the real transformed placement and actor,
full-inventory deposits, Check/Empty, shard-on-forge/Ramarno input, inactive access,
private player balances, refused full-inventory withdrawal and world snapshot/
restore/reconnect. The natural barronite mining/crushing journey also stores and
retrieves its earned shards through actual forge interactions; it still starts
with prepared access/tools and does not establish earned quest access.


## Shard exchange and permanent skilling charms

Ramarno's real cache Exchange option (3) opens interface 685. Cache on-load/var
script 4107 maps Fishing/Preparation/Defence/Mining/Luck/Boost to buttons
3/4/6/8/10/12, native unlocks 12099/12100/12101/12102/12103/12104 and structs
2879–2884. Frame scripts 227/228 create the close action at background component 1,
dynamic child 11. The UI uses that existing cache layout and scripts, not a custom
shop recreation. Script 4110 checks carried inventory shards plus native stored
varp 2953 (saturating its affordability total at the signed integer limit), while
script 4107's visible total reports only varp 2953. RuneLite's generated
[interface IDs](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/InterfaceID.java)
and [varbit IDs](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/VarbitID.java)
agree with the pinned cache; the actual cache scripts/structs were inspected.

Fishing, Preparation and Mining each cost 2,500 shards, as confirmed by those
structs and [Ramarno's Shard Exchange](https://oldschool.runescape.wiki/w/Ramarno%27s_Shard_Exchange).
These three buttons now purchase permanent native unlocks. Payment currently takes
carried shards first, then the stored remainder, through one shared production
inventory/var transaction. The combined affordability rule is cache-backed; its
exact source priority, confirmation dialogue and cadence still need server traces.
The bank is excluded. No reward slot or XP is needed. Duplicate ownership, changed
NPC incarnation/visibility/reach/scope/introduction, invalid currency and failed
inventory/balance/unlock writes cannot charge for an uncommitted unlock. Replacing,
closing or unmounting the player interface invalidates its older callbacks.

The same varbits light the placed wall charms automatically: bases
41392/41393/41395 transform to 41571/41572/41574 when their corresponding unlock
is 1. Skill attempts re-read native ownership; existing queued work does not
capture an obsolete bonus. The effects are confined to the specialized barronite
and Camdozaal fishing/preparation methods. They do not raise visible skill levels,
XP per resource, gem pre-roll frequency or deposit/rare/common relative weights.

**Probability fidelity remains incomplete.** The current mining and fishing
policies interpret the permanent 10% modifier as ten percentage points added to
their already provisional success curves, capped at certainty. This is not proof
of additive rather than multiplicative OSRS arithmetic. Preparation uses the
existing provisional fallback with 65% success at its required level (55% without
the charm), increasing linearly to its buffed no-ruin level. The
[guppy](https://oldschool.runescape.wiki/w/Guppy),
[cavefish](https://oldschool.runescape.wiki/w/Cavefish),
[tetra](https://oldschool.runescape.wiki/w/Raw_tetra) and
[catfish](https://oldschool.runescape.wiki/w/Catfish) references give buffed stops
of 36/45/about 54/70 respectively, versus 42/53/61/78 without. Tetra's 54 and all
below-threshold interpolation/quantization remain provisional. Other cooking
heat sources, ordinary fishing and ordinary mining do not use these charm paths.
References checked 2026-10-29.

Defence and permanent Luck are now supported as described below. Timed Boost
still refuses purchases without changing currency or flags. Its button stays
visible in the cache UI; real-time expiry/stacking/messages remain under PAR-61. This is a partial
shard exchange, not complete Camdozaal buff parity. No OSRS logic was
added to the framework; source scopes, interface lifetime and inventory/var
compensation reuse existing Runic contracts.

The initial skilling checkpoint passed 227 content tests, including 29 purchase/
interface checks and live skill-effect regressions. The native
`camdozaal_charms_native_purchase_persistence_and_skill_effects` opens the actual
placed Ramarno Exchange, clicks each of the three skilling buttons with prepared
carried/stored/mixed funds, verifies payment, repeat refusal, packed introduction
preservation, active wall scenery and world snapshot/restore/reconnect. Scoped
comparison draws run only inside the three relevant skill actions: the same draw
fails an unbuffed Fishing/Mining attempt and succeeds after purchase; level-36
raw guppy ruins before purchase and prepares afterward without a ruin roll. Costs,
quantities and XP stay exact for these declared paths. The prepared draws verify
consumer wiring and declared behavior, not natural OSRS success distributions or
earned 2,500-shard/quest/tool prerequisites. Native server input acceptance was
checked; client rendering was not visually inspected.


### Defence charm

The permanent Defence charm now purchases through the same atomic carried/stored
payment path: cache button 6, struct 2881, 2,500 shards and native unlock varbit
12101. The wall base 41394 transforms to 41573 for its owner. Supported permanent
charm purchases retain duplicate/source/currency checks and rollback. Luck is
now supported below; timed Boost is the remaining noncharging unsupported button.

The game-owned rule adds five current defensive levels only for player defenders
facing active Mind/Body/Chaos golems in the canonical ruins. It uses the optional
framework [defensive level contract](COMBAT-POLICIES.md#defensive-level-policy),
which feeds a copied level into the native formula before prayer/stance stages.
Neither visible Defence nor its XP/equipment gates change. Native magic/ranged
handling remains in the formula rather than being approximated by a final damage
reduction or by changing the attacker's accuracy. Rubble/lookalikes, unrelated
NPCs, PvP, NPC defenders and out-of-scope coordinates/planes receive no bonus.
Exact OSRS prayer/other-invisible-bonus ordering and mapped-scene coverage remain
open; the five-level benefit is established by the
[reference](https://oldschool.runescape.wiki/w/Charm_of_Defence), not its precise
formula insertion order.

The focused content run now passes 258 tests, including 28 Defence-policy checks
and three additional payment-source cases for the new purchase. The full-pack
`camdozaal_defence_charm_native_purchase_and_incoming_golem_rolls` awakens real
rubble and observes actual incoming Mind-golem rolls at the unbuffed level. It
then buys the charm through real Ramarno Exchange/interface inputs, checks its
scenery and save/restore/reconnect, and awakens all three kinds. Each uses level
104 in the policy from a visible level of 99, while the actual fighter's visible
Defence remains 99 and Defence XP stays unchanged. Observation preserves native
RNG and the returned production result. Access, currency and tank hitpoints are
explicitly prepared; this is not an earned-access/currency or complete combat
progression proof. Generic native checks separately verify policy purity and
pending-projectile recovery.


## Permanent Luck charm

Luck now purchases from Ramarno's real Exchange interface through button 10 for
3,000 carried/stored shards, atomically setting varbit 12103. The wall charm
transforms from base 41397 to 41576 for its owner. Duplicate, stale-source and
failed-write protections reuse the existing shared production transaction.
[The Luck reference](https://oldschool.runescape.wiki/w/Charm_of_Luck) confirms
mace parts, cores, deposit rewards and beginner clues, with the Mind guard example
1/500 becoming 1/475. References checked 2026-10-29.

Golem core/guard/beginner-clue entries use the existing general conditional drop
schema to select `base probability / 0.95` when the recipient owns the charm.
Fishing rechecks ownership at each handle attempt and scales its denominator
from 512 to 486.4, without increasing ordinary catch success or XP. The crusher
rechecks ownership when each deposit opens, increasing its non-shard branch by
`1 / 0.95` while preserving the members-only conditional 1/15 hammer check and
the relative head/relic weights. No OSRS rule was added to Runic.

These modifiers compose with the explicitly provisional base fishing/crusher
models above. Exact OSRS integer rounding, handle-check placement, crusher base
rates and timed Boost stacking are still tracked in PAR-61/DAT-10. This checkpoint
does not establish exact probability parity or earned quest/shard/tool access.

Validation: 216 focused content tests pass across charm purchases, both fishing
methods, fish preparation/offerings, crusher transactions and Defence. Luck
coverage includes all three currency sources, the distinct 3,000-shard price,
repeat refusal, lost/silent currency/unlock writes, execution-time ownership,
strict thresholds, every non-shard reward and the retained hammer conditional.
The expanded native charm journey passes with actual interface 685 inputs,
wall transforms and snapshot/reconnect. For Luck, draw 0.002 yields a guppy
before purchase and a handle afterward; crusher draw 0.979 yields 33 shards
before purchase and a head afterward, with exact XP and collection credit.
Its RNG override is scoped only to the named skill actions. It verifies declared
wiring and recovery, not naturally sampled OSRS probabilities. The existing
skilling-charms comparisons remain part of the same native test.
