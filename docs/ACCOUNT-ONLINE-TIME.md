# Persisted connected playtime

`player.account.onlineTimeMs()` exposes accumulated connected simulation time in milliseconds. The native engine accrues one configured `world.tick_ms` interval for each player connected at the start of a tick, before processing joins and disconnects. The login tick contributes zero; the disconnect tick accounts for the preceding connected interval. Combat-retained disconnected actors do not accrue time until they reconnect. Idle connected players do accrue time, regardless of whether content queries the clock.

The engine owns `onlineTimeMs` in account saves and `online_time_ms` in world snapshots. It participates in deterministic state roots. Accumulation saturates at `u64::MAX`; the JavaScript millisecond result is capped at `Number.MAX_SAFE_INTEGER`. No wall-clock timestamp or world tick origin is used, so offline time and moving to another world do not advance the clock. This measures simulated connected time, not time spent during a stalled server or downtime.

Legacy saves and snapshots without the field start at zero. Negative, fractional or non-numeric account-save values also start at zero. The old content `account.createdTick` property cannot establish historical connected duration and is ignored. Existing history cannot be recovered from that property without inventing playtime.

The OSRS account-summary widget converts `onlineTimeMs()` to minutes itself. This API contains no reward restrictions or game-specific timing conversion; beginner casket eligibility is implemented in game content.

Native acceptance tests in the OSRS game's own suite, which is not part of this repository, exercise query-independent accrual, non-default cadence, minute conversion, state-root changes, snapshot restoration, logout saves, offline intervals, a new world's tick origin and cadence, combat-retained disconnect/reconnect, and invalid legacy data.

Validation: SDK and OSRS TypeScript checks and code-pack generation pass. Both dedicated clock acceptance tests pass. The broad simulator run found stale fixture constructors missing `bank_state_stackable` and a login expectation missing the already-required minimap reset; these test fixtures are updated. All 316 other pack integration tests passed, and the corrected login test passed separately.

At the connected-playtime checkpoint, four historical TypeScript differential cases (`walk`, `combat`, `drop`, `npc_death`) failed on NPC-info packet comparisons. Running those cases with the committed engine sources reproduced all four failures with identical mismatch payloads. They were independent of the connected-time change and were left as an unresolved parity/testing gap; the simulator suite was not green at that checkpoint.

Across those simulator runs, 655 tests passed (unit, combat, four unaffected differential cases, drag, pack integration, NPC slots, PvP, sessions, spells, trade and triggers). The four baseline differential failures above were the known exclusions. The host-method dispatch checklist is regenerated from the current SDK, including the new clock method and previously implemented methods missing from the checked-in checklist.

Follow-up: the four historical differential failures were isolated to the earlier large-actor entering-perimeter correction. All eight original comparisons pass when only that validator is restored to its pre-correction version. The [replay checkpoint](SIM-PERIMETER-REPLAY.md) retains corrected movement and adds explicit native regression expectations while preserving and hashing the original recordings. Those eight comparisons now run without exclusions against the documented mixed legacy/perimeter profile.

The follow-up's full simulator/world run passes 704 tests without exclusions, including all replay and integrity checks. The detailed provenance remains in the replay checkpoint linked above.
