# NPC attack evasion

`GamemodeHooks.shouldNpcEvadeAttack(player, npc, attackType, distance, weaponId)` is a neutral read-only policy for ordinary player-to-NPC attacks. Its former OSRS-only declaration is removed. The game owns eligibility, NPC types, geography, quest variables and weapon lists.

Native combat invokes it once per rolled opponent, after hit adjustments and before enqueueing the projectile/impact. The native attack has already paid its normal costs. True turns every hitsplat into a miss and clears damage, pre-protection damage, maximum, successful rolls, hit chance and burn. This runs after other content adjustments, so an earlier positive adjustment cannot revive an evaded hit. Existing pending-hit storage freezes the decision through flight and checkpoints. Source attack type, edge distance and weapon belong to launch, including an explicit -1 for unarmed; the callback does not reread later equipment.

The SDK normalizes undefined to false and rejects every non-boolean result before JSON serialization. Native code accepts only a boolean from an installed callback. Missing hooks preserve ordinary combat. Invalid results, RNG, writes, registration, asynchronous jobs and errors evade the affected attack through the existing read-only policy boundary. The callback itself consumes no RNG; normal accuracy/damage draws still occur before this final decision. Reflected/status/follow-up damage has its own native path and is not newly subjected to this launch policy.

## OSRS rules

The existing `isQuestMonkey` rule already describes surface Karamja at Tai Bwo Wannai Trio stages three through five. Its previously unconnected evasion adapter now reaches native combat. Adjacent melee cannot damage these common monkeys; ranged, magic and a halberd launched from two tiles away remain eligible. Before starting and after completing the quest, ordinary melee remains eligible. The game-defined region excludes Ardougne Zoo, Mos Le'Harmless and other planes. The [quest reference](https://oldschool.runescape.wiki/w/Tai_Bwo_Wannai_Trio) describes the ranged/magic/halberd route. Precise boundary/luring behavior, taunt text and retail phase timing still need calibration.

The Shaikahan rule also reaches native combat: only melee attacks launched with a weapon in the game's karambwan-poisoned families can hit it. The [Shaikahan bones reference](https://oldschool.runescape.wiki/w/Shaikahan_bones) describes the required poisoned spear/hasta. Weapon definitions and poisoning remain OSRS data/content, without NPC or weapon IDs in the framework adapter.

## Acceptance

The native combat-adapter test supplies a multi-hit attack with positive damage, successful rolls and burn, and an earlier positive content adjustment. It verifies that evasion overrides the adjustment for all hits, uses the captured source type/distance/unarmed weapon once per opponent, and serializes a frozen miss in the native hit queue. The native host test covers readable facts, booleans/defaults, invalid and asynchronous values, denied writes/RNG and queued work after an error. Focused game tests cover quest stages, range, geography, planes and every declared karambwan weapon family.

The real-cache prepared-account journey checks ordinary NPC Attack inputs, several paid attack cycles, unchanged NPC health and damage XP for evaded attacks, and actual damage for allowed controls. Equipment, skills, travel and quest stages are prepared. This is combat-policy acceptance, not a complete earned quest, every special/multi-target profile or full weapon/poison/loot acceptance. The ranged remains journey from the [drop policy checkpoint](NPC-DROP-ITEM-POLICY.md) continues to cover earning and picking up quest remains.

The checkpoint passes 61 native engine unit cases, 308 host cases, 48 SDK policy cases, 671 related game cases, SDK/game TypeScript checks and the pack build. The ten-scenario prepared native combat journey passes in 54.51 seconds, including repeated evaded bow launches that spend arrows without damage XP. The ranged quest-remains/pickup/reconnect regression also passes in 31.17 seconds.
