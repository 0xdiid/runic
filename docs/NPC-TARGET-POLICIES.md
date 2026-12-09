# Native NPC targeting policies

A game can supply the optional read-only gamemode hook:

```ts
canNpcTargetPlayer(npc, player, reason) {
    // Inspect game-owned state, native identity/position and approved equipment/body facts.
    return player.state.get("combat.protected") ? false : undefined;
}
```

`reason` is `aggression`, `retaliation` or `attack`. Missing hooks retain the native rules. The SDK validates callback results before
serialization: undefined becomes an explicit allowance; true also allows.
False, invalid values, exceptions, asynchronous results or attempted effects
refuse. Permission supplements existing scene visibility, private ownership,
combat level, tolerance, single/multi combat, geometry and life-cycle rules.
It does not authorize otherwise invalid combat.

## Timing and authority

Aggression checks evaluate nearby same-plane/scope candidates when the native
search timer is due. A refused candidate is excluded from that NPC's scan,
without hiding allowed peers or reordering the remaining scan. Policy calls do
not draw randomness; the ordinary selection draw occurs only when an eligible
target is found. Native search/tolerance and respawn cadence remain in force.

An existing NPC/player target is checked with `attack` before NPC movement.
Refusal clears its pursuit, interaction target and combat route. The same reason
is checked again after attack-attempt listeners and before a new native launch,
so a listener changing eligibility cannot race the earlier movement check. This
clear applies only to the same living participant lifetimes and original target;
it does not remove a replacement actor or overwrite an independently retargeted
NPC. Scripted assignments are rechecked by the movement/launch boundary.

Retaliation checks run before an idle NPC adopts the attacking player. The live
combat world is lent to the policy, allowing current NPC hitpoints/target facts
to be read rather than stale spawn values. The policy cannot consume RNG.
Committed delayed hits retain their launch authority; a later targeting refusal
does not provide retroactive immunity. A link-dead combatant retained in the
world remains a valid target under ordinary rules; only new aggression scans
keep their existing connected-player filter.

[Player attack eligibility](PLAYER-NPC-ATTACK-POLICIES.md), NPC-vs-NPC targeting, damage policy and authored
out-of-band damage are separate contracts. This hook does not implement those
through a visual model or an equipment ID.

## Read-only evaluation

The existing protected policy runner refuses gameplay/state writes, scheduling,
registrations and random draws, even if a callback catches the rejected call.
Queued promise jobs are drained under the restriction; pending/async results do
not authorize combat. Only true or an absent SDK answer can retain permission. Null, non-finite
numbers and other invalid returns cannot collapse into a wire allowance.

Approved reads now include NPC type, owner, size, generation, current/spawn
position, hitpoints and combat-state getters, plus a player's NPC-body selection,
`equipment.hasEquipped`, `equipment.getItemState` and the world flag getter.
The existing player-state, quest-variable, projected-skill and position reads
remain available. Setters are separate host methods and remain blocked. NPC
metadata lookup now uses a detached default instead of inserting a persistent
row merely to read an untouched cache actor; tests check metadata and RNG remain
unchanged during evaluation.

## OSRS use and acceptance

Vanilla's existing Tai Bwo Wannai Trio monkey non-retaliation predicate is now
registered on this working hook. Its old `canNpcRetaliate` object member was not
a native gamemode hook and was never invoked. The identifiers, quest interval
and surface geography remain in OSRS content. Native
`native_vanilla_monkey_retaliation_uses_target_policy` passes against the rebuilt game pack: the real
cache root at (2755,3170) refuses retaliation in the authored active quest
interval and permits it before/after, while aggression/attack retain their own
rules and RNG is unchanged. This selector test does not prove the entire quest
or the separate monkey melee-evasion/drop behavior.

Seven focused simulator tests cover protected-candidate/peer selection, pursuit
retirement and restoration across a checkpoint, changes during attempt
listeners, independent retargeting, live-HP retaliation, invalid/failed/effectful
policies, untouched metadata/RNG, retained link-dead combatants and committed
hits. The 129-case simulator combat suite and 389 related OSRS cases pass,
as do 36 SDK checks and kit/game TypeScript and packing. Broader validation
also passes 54 simulator unit cases, 413 other simulator integration cases,
the kit-combat/kit-content suites, a simulator build without combat, and
documentation checks. The differential limitation is recorded below.

The OSRS classic monkey-form adapter
now uses this boundary with matching worn equipment and rendered body. Exact
area/teleport fidelity and later quest chapters remain under PAR-60.

## Existing differential failures

The broader simulator command encounters four frozen TypeScript differential
failures: `walk_matches_typescript_server` differs in Carol's NPC packet at tick
25; `combat_matches_typescript_server`, `npc_death_matches_typescript_server`
and `drop_matches_typescript_server` differ at tick 42. An isolated source
archive of pushed baseline `98d0b50b5` reproduces all four with identical actual
and expected byte arrays. The other four differential cases pass. This change
does not replace the captures or claim that the full differential suite passes.
Review and repair of these baseline discrepancies is tracked in TST-28.
