# NPC type spawn defaults

A game's existing `engine.npcSpawnTypes` table now serves both map placements
and `npcs.spawn`. Pack building retains it as `npcSpawnTypes` in pack-data;
native loading parses the records into the world's type defaults. Previously
only map placements received these records. A scripted spawn fell back to
`npcTypes.combat.hitpoints` or ten HP even when the game supplied different
health in its spawn table.

Scripted spawns inherit authored current/max health, footprint, turn speed,
rotation, health-bar metadata, aggression metadata and respawn delay. Explicit
`size`, `direction` and `healthBarDefId` request fields override those defaults.
The request still controls position, scene, owner, wander radius and transient
versus respawning lifetime. The native maximum-footprint bound expands for the
actual spawn. Packs without this table or a matching row keep the legacy
fallback; no game identifiers or health values are selected by the framework.

The loader rejects malformed table keys/records, nonpositive size or health,
current health greater than maximum, and maximum health beyond the native fighter range. Saved live actors retain their
already-instantiated metadata; this change does not refill or rewrite actors
from an older checkpoint.

`scripted_npc_spawns_inherit_declared_type_defaults_and_keep_overrides` checks
loaded type defaults, native fighter health, actor size, owner, explicit
presentation/size overrides, checkpoint retention, legacy fallback and invalid
records. The independent hello-game build test checks that its complete
spawn-default table survives packing.

Lunar Diplomacy exposed the defect: a scripted Me had ten HP while the authored
map-spawn table specifies 45. Vanilla also lacked a spawn-default row for the
female Me type; its matching row is now authored in content. The native final
handoff checks both appearances against their full 45 HP. This supplies health
and metadata evidence, not complete encounter parity; broader combat and quest
coverage remain in PAR-60/PAR-62/PAR-64 in [BACKLOG.md](BACKLOG.md).

## Passive recovery

The `engine.npcTypes` records may declare `hitpointRegenTicks` and
`statRestoreTicks`. At each positive interval on the persisted world clock,
living fighters regain one health point or one level in each drained combat
stat, up to their respective bases. Health recovery is disabled when omitted;
stat recovery inherits `timers.npcStatRestore`. Explicit nonpositive intervals
disable the corresponding recovery. Dead and zero-health actors cannot revive
through this path. Recovery does not depend on connected-player proximity.

Vanilla Count Draynor declares both intervals as five ticks and a spawn-default
record with 35 HP (the missing record previously fell back to ten), following the
[Count reference and its cited Mod Ash explanation](https://oldschool.runescape.wiki/w/Count_Draynor).
The framework contains no encounter identifiers or garlic policy. The world-clock
phase is the existing stat-recovery convention; exact OSRS spawn-relative phase
and ordinary NPC health-recovery coverage still need comparison under PAR-62.

`npc_recovery_intervals_are_per_type_and_checkpoint_stable` covers independent
type intervals, inherited defaults, disabled recovery, base caps and checkpoint
continuity. `passive_npc_recovery_cannot_revive_a_lethal_or_dead_actor` covers
both zero-health and marked-dead actors. The native Count recovery test loads
the current vanilla pack, spawns the actual type without combat/garlic, drains
health and all five stats, and verifies the five-tick boundary across a snapshot.
The existing coffin encounter remains a separate combat/reward regression.

On 2026-10-27 both native Count checks passed against the rebuilt vanilla pack
in 60.89 seconds, loading all 2,869 collision map squares. All 65 combat
regressions passed, as did the no-default-feature compile check. The data pack
hash was `0b13d4a5c0ad942f67344a87024b2a97ca5552c0d086a00ec035ac6ff66b8d19`.

The later [named actor/lifecycle checkpoint](NPC-CONTENT-SLOTS.md) honors explicit spawn homes and preserves roaming policy across allocation-safe replacements.
