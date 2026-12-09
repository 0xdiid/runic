# Native selection from game-owned NPC reward plans

`GamemodeHooks.planNpcDrops(npcTypeId, drops, player)` runs once for the complete rolled batch, after `transformDropItemId` and before pending death persistence. Input stacks contain mapped item IDs and native quantities. The player is bound to the primary-damage account; missing attribution remains undefined.

An undefined answer preserves all mapped rewards and draws no additional RNG. An explicit plan contains ascending, unique source indices, positive quantities no greater than the source quantity, and pools of 1–4096 positive signed-32-bit item IDs. Omitted sources are suppressed. Native code validates the entire plan before selecting uniformly from each pool. Singleton pools consume no selection RNG. Each output retains its source beneficiary. Native pending deaths persist the selected IDs and quantities, so changes to the planner, player state or a checkpoint restore do not reroll them.

The SDK validates before JSON marshalling, including NaN, sparse pools, unknown fields, invalid source order, duplicate sources, asynchronous answers and attempts to increase quantities by mutating the input. Native code independently checks the wire schema and plan bounds. Invalid or effectful plans refuse the entire batch. This differs from the older per-item mapping callback, whose refusal affects one stack.

The callback runs under the existing read-only policy boundary. RNG, state writes and deferred writes remain prohibited. General item-definition and held-loss reads are now allowed alongside ownership and receipt reads. Previously queued NPC rewards are visible in ownership counts; the game reserves accepted candidates from the current batch locally while building its plan. Scheduled deaths are processed in order, so the next death sees the prior persisted selection.

## Vanilla medium clues

Vanilla now applies this contract to rolled medium clue rewards. Before X Marks the Spot, native selection draws a singleton from the current medium assignment pool, excluding the retained removed map and the two existing Ironman exclusions. With the medium warning enabled, a held/recovery/pending active item blocks another assignment, while ground active clues remain jugglable. After completion, the game supplies a medium scroll box and clamps quantity to remaining shared capacity when that warning is enabled. Disabling the cached warning preference retains rolled quantities above capacity; pickup still enforces its own limit. Consumed minor/major/Mimic upgrades, native and script pending rewards, held/recovery active clues, and account-owned ground boxes all participate. Other rolled loot is retained.

The quest switch and shared limit follow the official [2 July 2025 stackable clue update](https://secure.runescape.com/m=news/stackable-clues-are-here?oldschool=1). Quest stage 8063/complete 8 is shared with the existing revision-237 quest implementation. Item IDs, the catalog and all tier/capacity decisions remain in the OSRS game; Runic only validates and samples generic reward plans.

## Remaining parity work

The adapter currently covers medium NPC rewards. Other tiers, skilling clue containers and impling rewards still need equivalent acquisition routes. Exact retail assignment weights and the full progression/reset behavior across repeated pre-quest acquisitions need comparison. [Medium NPC cap warnings](NPC-DROP-FEEDBACK.md) are now connected through read-only native feedback. [Excess-box pickup handling](GROUND-PICKUP-PLANS.md) now covers Take and Telegrab across six tiers. Completion counters, casket loot, case awards, retroactive credit and statistics-board display remain open. Leagues V explicitly retains its existing relic-specific acquisition path rather than inheriting vanilla’s new planner. This checkpoint does not establish full Treasure Trails parity.


## Verification

The checkpoint passes 57 SDK batch/mapping/ownership tests, 193 related game tests, all 64 simulator library tests and all 312 native host tests. SDK/game TypeScript and the content pack build pass. Native batch coverage checks refusal of malformed/effectful/async plans, unchanged planning RNG, quantity and beneficiary preservation, cross-death pending reservations, selection persistence and later planner changes. The game-native policy check passes in 24.01 seconds and exercises the real read boundary, the 166-item normal pool, shared held capacity, consumed upgrades and ground-box reservation.

The earned journey uses public Wilderness bandits and prepared whip/imbued-ring equipment with the imported drop tables. Stats, healing, travel, a scroll case and quest completion are prepared. NPC health and drop rolls remain native. It must earn a pre-quest clue through actual combat, pick it up, earn a box after quest completion, consume the prepared upgrade, earn another box, juggle the active clue, open an earned box and reconnect with its new trail and remaining box. This proves that route through the framework; it does not prove earning the quest or scroll case itself, retail pool weighting, or the remaining reward lifecycle.

The earned Wilderness journey passes after 116 actual kills in 335.71 seconds. The native Take input uses the item ID and tile; internal pile IDs are not inventory/ground type targets.

The subsequent [feedback contract](NPC-DROP-FEEDBACK.md) adds native once-per-death messages without permitting writes or RNG inside either callback.

The subsequent medium casket lifecycle now implements medium loot, opening counts, collection credit and earned medium cases. Equivalent coverage for other tiers and the documented retail calibration/migration gaps remain open.

The later medium impling jar checkpoint adds Earth, Essence and Eclectic Loot routes with separate ordinary loot and cap confirmation. Other impling tiers and skilling sources remain open.
