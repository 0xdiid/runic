# NPC attack alternatives

An NPC type may author `combat.attackChoices` as a list of weighted attack
profiles, each with `attackType` (`melee`, `magic`, `ranged`), positive integer
`attackRange`, optional positive integer `attackSpeed`, and optional positive
integer `weight`, optional signed 32-bit `priority` (default zero), optional boolean
`avoidProtected` (default false), and optional nonnegative 32-bit `maxHit`. Speed inherits the type's top-level cadence; weight defaults
to one. For example:

```json
{"attackChoices":[
  {"attackType":"melee","attackRange":2,"weight":1},
  {"attackType":"magic","attackRange":10,"weight":3}
]}
```

The simulator resolves these into neutral `AttackChoice` traits on the NPC
fighter. The combat kernel filters alternatives using its existing footprint,
plane, overlap, walk-clear melee and projectile-LOS checks. Interaction readiness
can inspect eligible choices without a random draw. With none eligible, pursuit
uses the valid alternative with greatest reach; it does not fall back to an
otherwise forbidden legacy attack. Existing stun/freeze/retreat rules remain.

A due preparation keeps only the greatest priority among eligible alternatives,
then selects using the seeded unbiased integer RNG. An `avoidProtected` choice
is ineligible while the target protects against that choice’s damage category;
this applies to readiness/pursuit as well as selection. Protection does not
remove ordinary choices unless the author opts in. One eligible choice uses no selection RNG. Waiting, unreachable and
unavailable ticks make no selection draw. Permission rejection leaves the
cooldown unchanged; a rejected preparation may already have drawn a choice.
Preparation callbacks cannot move the target out of the chosen reach and still
launch. The selected kind/range/speed and optional maximum flow through preparation, normal NPC roll
stats, protection, travel delay and queued damage. Existing attack hooks see the
selected profile at preparation/launch; an interaction-attempt notification can
precede the random choice and is not proof of a paid launch.

Weights are positive 32-bit integers with a combined total at most 2^32. Unknown
types and malformed entries are ignored. An empty/unusable declaration or an
overlarge total preserves legacy single-profile behavior. The kernel also rejects
an invalid aggregate if supplied directly. These are authored alternatives, not a
spell sequencing, animation or projectile declaration. A type's normal-roll
policy otherwise remains shared by its alternatives. `maxHit` overrides only the
NPC formula maximum for the selected alternative, before the existing roll,
protection and damage hooks; player formulas ignore it. The captured maximum
survives queued hits and checkpoints.

Fighter checkpoints serialize choices. Old checkpoints without choices default to an empty list. Old choices default
to priority zero, no protection filter and no per-choice maximum, retaining
legacy weighted behavior. Packs without alternatives take the
existing path and spend no additional selection RNG. Game IDs, probabilities, spell sequences and encounter policy remain outside
the framework. The clue wizard profiles exercise
priority/protection fallback and separate melee/magic maxima.

The combat tests cover mixed categories, weighted seeded draws, cooldowns,
no-selection RNG on waits, single-choice equivalence, reach/LOS filtering,
callback changes and old/new checkpoint schemas. Simulator tests cover declaration
parsing, inheritance and invalid entries. OSRS exercises the contract with the
Jungle Demon; its initial close-range weighting remains a documented fidelity
audit rather than a framework rule.

Validation: 53 combat tests, 57 simulator library tests, the simulator no-combat
build, 751 related OSRS cases and the data pack rebuild pass. The native mixed
Jungle Demon/protection/range/pending-hit checkpoint probe passes in 87.07s.
