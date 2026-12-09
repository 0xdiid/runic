# Named content actors and replacement lifetimes

`NpcSpawn.sourceKey` gives a scripted actor a stable content slot. The key is unique within its exact world view and optional owner; it is not its network index, position or type. Names must contain 1–256 UTF-16 units and no NUL. A duplicate live or dormant declaration refuses before allocating another actor. `npcs.findBySource(key, worldViewId, ownerPlayerId?)` resolves the slot; an omitted owner means unowned. Ambiguous restored records refuse lookup. Removing the actor releases the name.

`npc.sourceKey` and `npc.createdTick` are fresh host facts, including when a network index is reused. Creation ticks belong to actor instances, not idle actions or ordinary respawn timers. A replacement creates a new instance and clock. Initial/legacy actors without creation metadata report zero. Both fields survive world snapshots, while older snapshots deserialize without them.

`npcs.replace` now constructs and allocates the replacement before retiring the original. A full or identity-exhausted index space returns no actor and leaves the original intact. Invalid prototype IDs also refuse before retirement. A successful replacement keeps current pose, facing direction, named slot, scene, owner, original home, roaming radius, transient/respawn policy, and instance/companion membership. The new prototype supplies its own size/health/defaults; combat attributes reset. An explicit lifetime applies to the new actor; omission retains the existing API convention of no expiry.

The existing `NpcSpawn.spawnOrigin` is now honored by both native recovery and spawn metadata. It separates the actor's initial pose from its recovery/respawn home. Omitting it continues to use the initial pose as home. This also fixes game content which already sent the field: OSRS sheep shearing and regrowth were unintentionally adopting the sheep's current position as a new home on every change of form.

These are generic identity/lifecycle rules. They contain no species, encounter, population weights or game timing policy. Named actors and creation clocks provide a way for game-owned population controllers to recover their existing actors after content replacement instead of blindly spawning duplicates. They do not themselves schedule population phases or grant capture rewards.

Verification: eight cache-free native slot/lifecycle tests, including allocation exhaustion, scope isolation, dormant reservations, current pose versus home, prototype defaults, snapshot compatibility and companion/instance membership; three SDK wire/fresh-fact tests; 25 related SDK tests; and 29 existing native NPC regressions. The vanilla shearing journey additionally prepares a sheep away from home, uses actual shears to earn wool, and verifies that both shorn and regrown forms retain the original home and roaming radius.

## Adoption and actor movement policies

`npcs.claimSource(npc, key)` names an existing actor without resetting its creation clock. Claiming the same name is idempotent; renaming an already named actor or colliding with another actor in the exact scene/owner slot refuses. `npcs.setRoaming(npc, radius)` updates both the runtime actor and its saved spawn radius. Changed radii clear the queued path; unchanged radii leave it alone.

`NpcSpawn.movementPolicy` and `npcs.setMovementPolicy` select ignored collision flags and optional inclusive axis bounds. The full current footprint and home must fit the bounds. Invalid policies refuse before mutation. `npc.movement.policy` and `npc.spawn.wanderRadius` are fresh reads. Replacement and world snapshots retain the policy. The engine interprets collision bits and bounds, with game-specific masks, geography and movement schedules supplied by content.

Both step checks and optimized path searches apply filtering after overlays. Missing squares, absent instance tiles and unsupported entity deck tiles remain blocked even when every collision flag is ignored. An additional regression verifies that overlay removals cannot erase an unknown-tile sentinel before filtering. Scope restoration keeps one actor's policy from affecting another reader. Four dedicated collision tests and the existing NPC scope/relative-plane tests cover these boundaries; native slot tests cover adoption and replacement policy retention.


`npcs.replace(npc, typeId, lifetimeTicks?, companionItemId?)` can atomically
replace an existing companion's carried-item identity with its prototype.
The optional identity must be a positive 32-bit integer; a non-companion
refuses it before allocation. Owner and companion linkage remain unchanged.
`production` exposes this through
`retireNpc: {target, replaceType, companionItemId}` for player-owned companions,
after reversible inventory/state/XP intentions commit. It cannot combine with
an anchored world-controller retirement or respawn scheduling. A refused
replacement compensates those participants; readback of the retired old life
and the exact owned replacement settles a lost native response.
