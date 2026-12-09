# Authored NPC attack range

An NPC type may set `combat.attackRange` to a positive 32-bit integer. The
simulator uses that reach when resolving the type's native combat traits.
For example, a content declaration can use `{"attackType":"melee","attackRange":2}`
for a multi-tile melee attack. Identifiers and game-specific eligibility remain
in the game's data.

Absent or invalid values preserve the existing per-kind defaults: melee one,
Magic ten and Ranged seven. Zero, negative, fractional, string and out-of-range
values do not become unbounded reach. Existing type declarations are unaffected.
This changes neither attack speed nor the attack/defence/damage roll category.

The shared combat validator still measures distance between actor footprints,
rejects overlap and different planes, checks a walk-clear path for multi-tile
melee, and checks projectile LOS for Magic/Ranged. A longer declaration grants
no wall bypass. Pursuit and cooldowns retain their existing contracts. This is
one attack profile's reach; conditional choice between multiple profiles now has a separate
[attack-choice contract](NPC-ATTACK-CHOICES.md).

The simulator rules test covers overrides and legacy fallback for all kinds.
The combat acceptance checks footprint edges, diagonals, overlap, planes, walls
and LOS. An OSRS native probe uses the declaration for the Jungle Demon's
sourced two-tile melee, retaining actual damage/protection and six-tick cadence
without stepping into adjacent reach. The generic implementation contains no
OSRS IDs or encounter rules.

Validation: 43 combat tests, 56 simulator library tests and the simulator
no-combat build pass. The data pack rebuild succeeds, and the native two-tile
Jungle Demon probe passes in 57.80 seconds. This does not establish mixed-style
selection, arena admission or a completed quest encounter.
