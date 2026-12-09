# Read-only NPC reward feedback

`GamemodeHooks.getNpcDropFeedback(npcTypeId, drops, selected, player)` receives the mapped source batch and native selected output. It runs after selection, before the current batch joins pending deaths. Ownership reads include earlier queued deaths; the callback must include `selected` when assessing the projected holdings of this batch. The recipient remains bound to the primary-damage account. Unattributed rewards cannot send a message to a raw killer ID.

A valid nonempty string is queued as one native game message after the pending death is saved. Undefined means no feedback. Text is limited to 1000 UTF-16 units and cannot contain NUL. The SDK validates before JSON marshalling, including rejecting asynchronous answers, and native code independently validates the result. Feedback failure suppresses the message and preserves the selected loot. The existing read-only boundary denies RNG, state writes and deferred effects. Changing the callback or restoring a pending corpse cannot repeat the message when its drops materialize.

This is a generic feedback seam alongside [batch reward planning](NPC-DROP-BATCH-PLANS.md). Native code owns delivery and persistence order; the game owns the condition and text. No OSRS clue constants or warning text were added to Runic.

## Vanilla medium cap warning

The official [stackable clue update](https://secure.runescape.com/m=news/stackable-clues-are-here?oldschool=1) specifies a warning when a clue roll cannot award a box because the shared tier cap is reached. With the medium clue warning enabled, vanilla supplies that warning when a post-X Marks the Spot medium roll is wholly or partially declined and existing ownership plus selected rewards reaches the consumed-case capacity. Before quest completion, the enabled warning uses the classic medium clue text and singleton limit. A death without a rolled medium reward does not warn. Fully awarded, warnings-disabled, free-world and unattributed rewards do not warn. Cached warning preferences control both suppression and feedback. Leagues V explicitly retains its separate acquisition behavior.

The rule reuses [account-attributed counts](ITEM-OWNERSHIP-COUNTS.md), game recovery containers and scroll-case capacity. Ground boxes participate while ground active clues remain jugglable. The warning is evaluated at native selection and queued with the pending death; exact retail message-phase timing still needs comparison.

## Verification and remaining work

SDK tests cover text/type validation, UTF-16 limits, bound and absent recipients, and registration refusal. Game tests cover full and partial refusal, projected selected quantities, fully awarded batches, unrelated loot and invalid upgrade state. Native integration exercises valid feedback, ownership reads, malformed/async answers, exceptions, caught writes, RNG attempts and deferred writes. All cases preserve selected loot and planning RNG; checkpoint restore and later corpse despawn do not repeat the message. A second death sees the first death's pending rewards. The game-native policy check verifies the warning through the real read boundary and consumed capacity upgrades, and verifies silence when all candidates fit.

The subsequent [ground pickup plan](GROUND-PICKUP-PLANS.md) implements excess-box handling for Take and Telegrab across all six tiers. Other acquisition tiers/containers, casket loot, completion counters, case awards and statistics-board display remain open. This checkpoint adds medium NPC cap feedback; it does not complete Treasure Trails or the broader OSRS parity effort.

This checkpoint passes all 313 native host tests, all 64 simulator library tests, 74 SDK tests and 197 related game tests. The focused native feedback journey passes in 5.65 seconds and the game-native policy check in 23.36 seconds. SDK/game TypeScript and the content pack build pass.

The subsequent medium casket lifecycle now implements medium loot, opening counts, collection credit and earned medium cases. Equivalent coverage for other tiers and the documented retail calibration/migration gaps remain open.
