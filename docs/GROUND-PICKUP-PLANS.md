# Atomic ground pickup plans

`GamemodeHooks.getGroundItemPickupPlan(player, stack)` supplies an optional plan containing `limit`, `discardExcess` and `discardMessage` for the exact selected pile. The limit is a nonnegative signed-32-bit quantity. Legacy pickup limits still apply. The new callback is read only: native Take rejects errors, invalid plans, RNG or attempted writes, then revalidates the pile, actor, scene and teleport generation. A discard message is permitted only with explicit discard, must be nonempty, contains no NUL and fits 1000 UTF-16 units.

The SDK's `planGroundPickup` evaluates the same policy through the host's read-only boundary for scripted collectors. It copies the source snapshot and normalizes validated plan fields into a plain object before marshalling, so accessors cannot change the accepted values during serialization. A missing policy retains ordinary collection behavior. Leagues V explicitly keeps its existing acquisition rules.

`GroundItems.collect(player, expected, quantity, {discard})` stages inventory insertion and removes `quantity + discard` from the exact, visible, unexpired snapshot in one native commit. Rejected capacity, stale snapshots and scene/plane mismatches do not discard anything. A zero collection quantity requires positive discard and needs no inventory slot. Explicit-discard receipts include `collected` and `discarded`; `removed` is their total, with any `remaining` pile quantity. The original three-argument call retains its response shape and behavior. Never compensate or blindly retry a lost response.

Native Take uses this atomic operation for planned transfers. Only policy excess is discarded. Eligible quantity left behind because inventory fills remains on the ground; if nothing eligible fits, the entire action refuses. Discard-only actions send feedback without item credit or pickup animation. Successful collection retains ordinary pickup presentation.

## Account attribution

`GroundItems.isOwnedBy(player, expected)` is a read-only fact about an exact snapshot's captured stable account, independent of its public/private connection owner. It returns false for stale, expired or unattributed piles. A matching raw connection ID does not establish account ownership. This lets game limits exclude the selected pile from account-wide ground totals without excluding other owned piles or confusing reused IDs.

## OSRS scroll boxes

The official [stackable-clue update](https://secure.runescape.com/m=news/stackable-clues-are-here?oldschool=1) establishes excess-box destruction and ground-box participation in the cap. The [Scroll box reference](https://oldschool.runescape.wiki/w/Scroll_box) also describes Telegrab overflow and singular/plural feedback. Vanilla applies the rule to all six cached box types. It combines [owned and pending quantities](ITEM-OWNERSHIP-COUNTS.md), bank/recovery active clues and consumed capacity upgrades, subtracting only the selected account-owned pile before calculating the retained amount. Ground active clues remain jugglable.

Telegrab evaluates the rule before payment and again at its durable flight's arrival. Allowed quantities and policy excess commit together. A discard-only spell retains its payment/XP and earns no item collection credit. A changed capacity in flight changes the final retained quantity. Spell timing, full-inventory edge behavior and exact retail presentation still need capture comparison; this checkpoint verifies the stated native behavior rather than claiming that calibration complete.

## Verification and remaining work

SDK tests cover schema bounds, registration/transport behavior, source copying, accessor normalization and player references. Native tests cover atomic mixed collection/discard, discard-only operation, rejected capacity, stale snapshots, raw versus stable ownership and effectful plans. Game tests cover all six tiers, other ground/pending reservations, recovery, upgrades and feedback quantities. The native game journey uses actual Take, Drop, Telegrab and reconnect inputs against prepared piles, covering overflow, safe re-pickup of already-owned boxes, a full inventory, partial and zero collection, in-flight capacity changes, rune/XP payment and no item credit for discard-only spells. NPC drop rates are not modified by this checkpoint.

Other acquisition tiers and containers, tier opening/solving coverage, reward casket loot, completion counters, earned case awards and statistics-board display remain open. The indexed Wiki also reports a distinct single-box refusal at the cap, while the official update describes destruction at the cap. This implementation follows the official destruction rule; the single-box boundary needs pinned-revision capture. Warning-toggle drop retention now works for medium NPC acquisition, with independent settings saved for all six tiers; other acquisition adapters remain open. This checkpoint adds six-tier excess pickup behavior without completing Treasure Trails or the broader OSRS parity effort.

This checkpoint passes all 315 native host tests, all 65 simulator library tests, 94 SDK tests and 258 related game tests. The final native journey, including dropping a pile before reconnect and safely re-picking it afterward, passes in 35.34 seconds. SDK/game TypeScript and the content pack build pass.

The subsequent medium casket lifecycle now implements medium loot, opening counts, collection credit and earned medium cases. Equivalent coverage for other tiers and the documented retail calibration/migration gaps remain open.
