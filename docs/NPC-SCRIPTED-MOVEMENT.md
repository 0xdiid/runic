# Scripted NPC steps

`npc.movement.scriptedStep(x, y)` queues one authored walk step for the next
native NPC movement frame. Unlike `forceStep`, it ignores clipping and movement
holds, allowing a content-controlled actor to cross an obstacle. It still
requires loaded scene geometry for the actor's complete source and destination
footprints, both when accepted and when delivered.

Coordinates must be integer i32 values exactly one tile away (cardinal or
diagonal). Malformed coordinates throw; a nonadjacent destination, inactive NPC
or unavailable geometry refuses. The command returns whether it queued a step,
not whether that future frame has already moved. A later teleport or relocation
cancels the pending scripted step. Execution replaces the ordinary path and
emits a normal walk direction facing the direction of travel, rather than a
teleport update.

The command preserves NPC identity, ownership, scene and recovery/respawn
anchor. Content that establishes a new permanent position uses
[`npcs.relocate`](NPC-RELOCATION.md). Native checkpoints retain an accepted step;
old checkpoints default to ordinary movement. The default field is omitted from
serialization to preserve ordinary actor snapshot shapes.

`scripted_npc_steps_cross_clipping_with_walk_sync_and_revalidate_scene` verifies
collision refusal from ordinary `forceStep`, scripted crossing, native walk
orientation, unchanged anchors, malformed/nonadjacent coordinates, dead actors,
pending-step checkpoint restore, lost collision geometry and relocation
cancellation. Existing movement and NPC tests continue to cover the ordinary
collision-checked path.

The Lunar race is an adapter: it supplies its straight route, countdown, hurdle
policy and finish conditions. Its Expert crosses floor-blocked tiles through
this command, then uses relocation to remain at the finish after a loss.
No quest identifiers or race rules are part of the shared mechanism. See the open PAR-60/PAR-64/KIT-31
items in [BACKLOG.md](BACKLOG.md) for the broader fidelity and lifecycle scope.
