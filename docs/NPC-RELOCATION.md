# NPC relocation

`npcs.relocate(npc, {x, y, level?})` moves a live NPC and its recovery/respawn
anchor in one synchronous native command. Omitted level uses the current plane.
Actor position, the simulation's anchor and the exposed `npc.spawn` metadata
change together. Existing scene, owner, identity, wander radius and respawn
policy are preserved. The actor's queued path and old return route are cleared;
interaction generation advances so an old interaction cannot deliver to the
moved actor. Checkpoints retain the new position and anchor.

`npcs.teleport` and `npc.movement.teleport` retain their established behavior:
they move the actor while keeping its existing home. Idle recovery or a later
respawn can return it there. Relocation is the explicit choice when a scripted
NPC has a new home. Both commands reuse the same native teleport/region-index
machinery; relocation also uses the existing mobile-NPC reanchor primitive.
There is no quest, NPC type, item or OSRS rule in this command.

Coordinates and an explicit plane must be integers in the signed 32-bit domain.
Malformed coordinates, inactive actors and exhausted safe interaction generations
refuse before mutation. The caller selects an appropriate map position; this
command does not provide pathfinding, collision admission or a gameplay cost
transaction. Callers composing it with other writes remain responsible for their
transaction/recovery contract. It does not convert transient actors into
respawning actors or resurrect an inactive NPC.

## Lunar adapter and acceptance

The Ethereal Mimic used to teleport and immediately advance its requested pose.
On later simulation ticks, a zero-wander NPC recovered to its original anchor.
The next conversation then failed because the quest expected it at the new
pose's location. The connected native dream journey reproduced this after the
first accepted emote: the player reached the old location while the quest's
scratch field already selected a different one.

The content handler now relocates the Mimic, including its compensating move
when a movement write fails. Pose selection, emote identity, progress and report
rules remain in vanilla content. The connected trial acceptance
uses actual emote-tab inputs and follows the same NPC between five demonstrations.

The original-game native regression distinguishes ordinary teleport/recovery
from relocation. It checks actor and anchor metadata after simulation ticks,
checkpoint restoration and configured respawn; inactive movement and malformed
requests must leave position/generation intact. Owner and scene remain unchanged,
and exhausted generations refuse. The test does not assert a general durable
receipt for arbitrary script side effects; KIT-31 tracks the wider actor lifecycle
and cleanup audit in [BACKLOG.md](BACKLOG.md).

```sh
corepack yarn workspace @runic/kit host-methods
corepack yarn typecheck
corepack yarn workspace @runic/kit check
corepack yarn workspace @runic/kit build-pack
```

The native acceptance tests named here live in the OSRS game's own suite, which is not part of this repository.

On 2026-10-27 all 257 native kit simulation tests passed, followed by the
expanded targeted relocation/respawn check. The connected ritual, numbers,
chance and imitation journey passed against the current pack and all 2,869
cached collision map squares. All 89 content unit-test files, workspace
typechecking, kit runtime checks, a fresh vanilla pack build, Rust formatting
and compilation without default features also passed. Complete Lunar acceptance
and the broader actor lifecycle audit remain open.
