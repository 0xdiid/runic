# Historical simulator replay after the perimeter correction

The four differential failures reported during the account-clock checkpoint come from the large-actor movement correction in `6843fdd34ae89cc1d0d0e0c765874647da965b54`. They do not indicate NPC packet corruption or a new clock/casket regression.

The old movement validator applied single-tile diagonal checks to every body cell. The corrected validator checks the entering footprint perimeter. [The original movement investigation](LARGE-ACTOR-MOVEMENT.md) and the independent geometry tests in `engine/kit-world/tests/large_actor_movement.rs` establish the intended wall and footprint behavior. The older TypeScript simulator recordings include the former behavior.

To isolate causality, the eight original replay tests were run with only `engine/kit-world/src/path.rs` temporarily restored to the parent of that correction. All eight passed, with their original messages and final state, in 2.33 seconds. The current validator was restored immediately afterward. No production movement or combat behavior is changed by this checkpoint.

The client NPC decoder identifies the first visible differences:

- `walk`, tick 25, Carol: size-two NPC 13413 takes northeast (direction 7) instead of north (direction 6).
- `combat`, tick 42, Carol: NPC 13414 receives one damage with a scaled health bar of 18, instead of a zero-damage block with a bar of 24.
- `npc_death` and `drop` share the same first combat mismatch. Later differences include player synchronization, ground-item timing and final player health.

Roaming, combat and drops use the tick's shared RNG stream. Movement and subsequent roam-target selection affect later draws, so a movement correction can change later combat outcomes without changing damage policy. Reverting only the movement validator makes every historical replay match again; the corrective action is to retain the intended movement behavior and version its regression expectations.

The `sim-perimeter.json` fixture in the OSRS game's engine tests preserves explicit native expectations alongside the old value for every changed comparison. Each scenario also pins the SHA-256 of its original TypeScript recording. The original eight `sim-*.json` recordings remain untouched.

| Scenario | Changed comparisons | Scope |
| --- | ---: | --- |
| walk | 4 | NPC-info bytes |
| combat | 4 | NPC-info bytes |
| npc_death | 238 | 187 NPC packets, 48 player packets, 2 engine message lists, final Carol HP |
| drop | 534 | 499 NPC packets, 24 player packets, 10 engine message lists, final Carol HP |
| aggro, player_death, orphan, ranged | 0 | Original TypeScript expectations throughout |

These are 780 changed comparisons, not 780 independent retail observations. The corrected values were captured from the native engine at `59679d0c11ef0d358eeb38bb6695b282b04b17bd`; the independent geometry tests justify the movement correction, while the new profile freezes its downstream behavior. The profile does not prove retail RNG order or complete combat parity.

Comparisons remain exact. Unlisted values must match the original recording; listed values must match the frozen perimeter result and the original legacy value. The test rejects modified original recordings, redundant corrections, repeated corrections and corrections that are no longer exercised. It compares complete ordered engine-message lists, including packet bytes. No skip, blanket acceptance or fixture-recording mode is committed.

All eight replay scenarios and eight integrity tests pass. The integrity cases check the legacy anchor, corrected value, unchanged comparisons, reversion to the old result, unexpected differences, unused/repeated/redundant entries, and modified original recordings.

Final validation: `cargo test --no-fail-fast -p kit-sim -p kit-world` passes all 704 tests across the simulator and world packages, with zero failures, ignored tests or exclusions. This includes the original eight replay scenarios under the documented profiles, eight correction-integrity cases, 317 pack integration tests, and the independent large-actor geometry tests. Formatting and diff whitespace checks pass.
