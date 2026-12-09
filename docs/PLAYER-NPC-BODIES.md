# Player bodies from NPC templates

`player.appearance.setNpcType(id)` selects a static cached NPC body for a player;
`setNpcType(null)` restores the normal player composition. The method returns
whether the request was accepted. `appearance.npcTypeId` reads the current
selection, returning `undefined` when the player's own body is active. Repeating the
current selection succeeds without dirtying appearance again.

The host accepts integer IDs 0–65534 backed by cache definitions. Missing cache
metadata, unknown IDs, dynamic/varbit NPC templates and an appearance schema
without wire slots are refused. Zero is a valid ID. The client cannot request
this through the character-design intent; only authoritative content can set it.

This is a presentation primitive. It retains player/account identity, equipment,
inventory, stats, combat rules, movement and collision footprint. Games supply
eligibility, location restrictions, equipment changes, interaction rules and
combat tolerance. A body selection alone does not authorize any of those rules.
The OSRS greegree adapter is not enabled by introducing this API.

Use one authoritative content coordinator for an actor's body. Delayed content
must retain its usual session and mount guards. World checkpoints retain an
active body; a full logout/login reconstructs the game's normal baseline, after
which content can reapply its current policy. No NPC actor is spawned or used as
the player. Normal player body kits, equipment and animation definitions remain
available when the override is cleared.

## Replication and rendering

The appearance block uses the cache protocol's primary-composition NPC sentinel
and type ID. The secondary composition retains actual worn equipment, mapped
through the declared appearance schema. Name, icons, colors and quantity
extensions retain their existing layout. The client preserves the NPC ID and
includes it in model/batch cache keys. Clearing it restores normal composition.
Untransformed appearance bytes, JSON and debug/state-root representation retain
their old layout. A distinct hash marker prevents NPC zero from aliasing the
normal body.

The shared player ECS constructs an NPC base through `NpcModelLoader`, retaining
its own geometry, recolors, lighting, scale, baseline and skin groups. It skips
humanoid baseline/pivot alignment. Both opaque and alpha player passes use the
NPC animation path, applying sequences before template scaling. Temporary action
sequence equipment overrides retain the selected NPC body. Cached body geometry
is distinct from the normal player composition and from other NPC bodies.

NPC movement sequences come from the cached template. Missing directional walk
sequences fall back to that template's walk, missing run/crawl to walk, and
missing turn sequences to idle. Missing sequences remain absent; humanoid motion
is not substituted onto an NPC skeleton. Server-authored action sequences retain
their existing role; game policy must choose actions valid for the selected form.

## Evidence

`engine/fixtures/player-npc-body.json` is produced by the native player encoder
with a non-OSRS appearance schema, wide slot bases and NPC ID zero. The client
appearance test decodes it through the real player-update decoder and checks
identity, equipment, colors and icons. Existing appearance-schema and slot-base
fixtures remain byte-identical.

The client NPC-body test builds the Hello game's authored cache, constructs its
Greeter as a player through the actual shared ECS model path, compares the NPC's
geometry and baseline, animates its own walk skin groups, verifies stable base
caching and restoration to the authored humanoid body, and retains the player's
server identity. This is CPU/model acceptance; it does not claim a browser visual
review of all bodies or UI surfaces.

Native `native_player_npc_body_is_a_presentation_override` passes in 26.07s.
Malformed, reserved, absent and dynamic-template IDs are refused. A valid body preserves worn
items and carried coins, walks with the original footprint, survives a world
checkpoint, clears normally, avoids repeat dirtying, and resets to the normal
baseline after full reconnect while preserving equipment. An instrumented pack
exercises both set and clear through the actual JavaScript SDK, including its
optional empty-body getter.

The 16 protocol tests, 54 simulation unit tests, 22 SDK cases, 348 related OSRS
regressions, client model/appearance tests, content packing and client, kit and
game TypeScript projects pass. General presentation follow-up is
tracked in ENG-93 of the [backlog](BACKLOG.md); OSRS item/disguise policy remains
in PAR-60.

The OSRS classic monkey-form adapter
now owns greegree activation and gameplay. All eight pinned classic templates
have size one; broader body-size and presentation work remains in ENG-93.
