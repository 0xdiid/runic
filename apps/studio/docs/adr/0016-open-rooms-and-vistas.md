# ADR 0016: Open rooms and vistas (rooms grow to fit; the world never ends at a hard edge)

> **Handoff note (2026-10-24).** Kept as history. Paths it names under `docs/research/`, `docs/north-star/`,
> `contracts/` (except `contracts/mvd/deployments/11011.json`), `tools/` (except `tools/cache-build`), the humanoid
> character pipeline and other ADRs were removed in the Runic handoff cleanup and are in the tag
> `archive/pre-runic-handoff-2026-10-24`.

- Status: accepted (owner direction, 2026-10-21: "rooms … could be expanded larger and larger based on the
  needs … a chapel which could be a single room but … an expansive forest … creates out of bounds but
  continues expanding the environment … instead of a hard cutoff"; design by the orchestrator)
- Builds on: ADR 0007 (mechanism in the engine, policy in packs), ADR 0014 (world editor v2), ADR 0015 (the
  adventure world), `docs/research/outdoor-rooms-report.md` (boundary, outdoor, C5 draw distance)

## Context

A room is created at a fixed size (the New room dialog's w x h, the AI's "4..32 tiles") and never changes.
It is baked into one 64 x 64 map square with an 8-tile margin (so 48 x 48 at most); outside it the square
is dusk (indoors) or flat ground (outdoors), and the squares around it are empty. An outdoor room therefore
ends at a visible edge: flat grass to the region border, then nothing. The client caps the draw distance at
40 tiles in open-air rooms to hide it (C5), but a large clearing still shows a flat green apron and a void.

Facts read for the ceiling (runecopy `feat/moo-draft` cf26e9c2 and this repo):

- **The client streams map squares.** `game/MapManager.ts` loads every square in the 104-tile scene round
  the player and the scene re-bases as the player nears its border (`moo/xrsps/PlayerSyncSession.ts`), as in
  OSRS. A room and its surroundings may span several squares; nothing in the client assumes one.
- **Fog is a Chebyshev box round the player** (`render/shaders/includes/fog.glsl`): it starts at
  `autoFogDepthFactor x renderDistance` and is full sky colour at `renderDistance` (40 in an open-air room).
  So terrain must exist out to 40 tiles past any walkable tile for the world to fade instead of end.
- **The MOO walk is clamped to `host.json` `bounds`** (`moo/bridge/Avatars.ts` `canStep`, `nearestFree`): a
  click outside the room ends at the nearest free tile inside it. Nothing outside the bounds is walkable,
  whatever is drawn there.
- **One square's terrain is about 57.5 KB whatever the room's size** (every tile of 64 x 64 x 4 levels is
  encoded; measured: office 58,368 B, clearing 57,520 B). The other bundle files scale with content (room
  and host json, ~3 B per loc). `BundleStore` stores any size in 24,000-byte SSTORE2 chunks; it has no notion
  of room dimensions, and `WorldRegistry`/`Room` store only the pin (`osrs.bounds` is text in the uri). **No
  contract changes are needed for larger rooms.**
- **The map file's loc and tile positions are 6-bit square-local**, and every editor/schema tile key is
  "x,y" with up to two digits.

## Decision

### 1. Rooms have no preset size; they grow

- A new room starts small (8 x 8, the "fit to content" minimum is 3 x 3) and grows while you build: a floor
  paint, placement, height brush or exit at or past an edge extends the room on that side in **8-tile
  steps** (clamped to the ceiling); content keeps its world position (the region origin moves with it).
  **Fit to content** trims empty margins (one step back to the content's bounding box plus a 1-tile border).
  Both are one op (`resize`, with an exact inverse) and one undo step.
- **Ceiling.** One room is one map square:
  - **interior** rooms (no vista) keep the 8-tile margin of today: **48 x 48**;
  - **exterior** rooms with a vista may fill their whole square: **64 x 64**; their surroundings live in the
    eight squares round it (below).

  Why one square and not more: a square is the unit the client streams, the map files address (6-bit local
  positions) and the draft play-test rebuilds per edit (`p95 451 ms` for one square, W2 report); and the
  onchain cost is per square (57.5 KB of terrain each), so a 2 x 2 room would cost four times a 1 x 1 one.
  A 64 x 64 room is already larger than an OSRS town square; bigger places are several rooms joined by exits,
  which is what MOO rooms are. The tall-placement budget scales with area (`max(64, w x h / 12)`).
- **Cost shown while building.** The Room tab shows the size, the ceiling and an estimate of the bundle's
  bytes and BundleStore gas (`size.ts estimateCost`: terrain 57.5 KB per square plus room.json, host.json
  and locs, ~216 gas per byte plus 55,000 per 24 KB chunk). It warns from 48 x 48 (exterior) / 40 x 40
  (interior) and stops growth at the ceiling.

### 2. Interior and exterior

- **Interior** (boundary `walls`, or any room without `vista`): ends in walls and the dusk ground, like an
  OSRS building or dungeon. Unchanged.
- **Exterior** (an outdoor room with `vista`): the room's edge is not drawn as an edge; a **vista** surrounds it.
  `check` requires `outdoor` for a vista.

### 3. The vista: the out-of-bounds environment, as rules

`room.json` gains an optional `vista: {seed, sides: {north, east, south, west}, depth?}` (each side a biome
name). From it the build derives, deterministically, every tile and scenery loc outside the room in the
room's 3 x 3 block of squares: `tools/cache-build/src/vista.ts generateVista(room, rules, objects)`, a pure
function of the room's size, its edge floors, edge heights and exits, the seed and the style pack's vista
rules (`vista` block of `assets/src/styles/<pack>.json`). Same inputs, same bytes (tested).

- **Biomes** (adventure pack): `forest` (a treeline wall at the edge, tree density rising with distance,
  undergrowth), `meadow` (open grass, a fence line at the edge, scattered trees and a far treeline), `hills`
  (terrain rising into slopes and rocky crests), `river` (a muddy bank, a wide band of water, a wooded far
  bank), `coast` (sand, then water to the horizon). Sides blend at corners with noise; the room's edge floors
  continue a few tiles out with noise; each exit's tile continues as a path into the vista (a hint of where
  it goes) through a gap in the barrier.
- **Scenery** comes from the adventure kit, by key, NORMAL shape only. It is drawn as **non-interactive
  copies**: the world build writes, for every library object, a second loc definition at `63000 + index`
  with no actions and `interactive 0`, so a vista oak has no "Chop down".
- **Never walkable**: the walk is clamped to the room's bounds (`host.json`, unchanged in shape); every vista
  tile also carries the terrain's blocked-floor flag (0x1), so the client's own collision agrees. What the
  player sees at the boundary is a natural barrier (the treeline, the fence, the water, the slope), never an
  invisible wall in an open field.
- **Fog**: depth defaults to 40 tiles (the open-air draw distance) and the block's terrain continues to the
  block's edge (≥ 64 tiles past the room), so the fog reaches full sky colour over terrain, not over a void.
- **Where it lives**: the room's own square (its `terrain.bin`/`locs.bin`, in the bundle as before) carries
  the vista tiles inside that square; the eight surrounding squares are **derived** by `build-world` (and the
  draft base) from `room.json` and never stored on chain. On chain an exterior room costs what a room costs
  today plus a few bytes of rules and a seed. A verifier rebuilds them from the pinned `room.json` like any
  other derived data (the shell is the precedent). The pack's biome definitions are, like library objects,
  append-only once a room that uses them is proposed (a change is a new biome name).
- **Allocation**: an exterior room needs its 3 x 3 block to itself, so `check` allocates it a square in a
  separate band (centres `mapX` 1, 4, 7, 10, 13 by `mapY` 66, 69, …), never next to another room; an
  unproposed draft that gains a vista (or grows past its margin) is re-allocated / re-centred by `check`. A
  proposed room's region stays immutable.

### 4. MOO semantics

Exits still connect rooms and stay on the room's edge, facing out. A vista may show a path continuing toward
an exit; it is scenery, never a place: no exit, special, spawn or placement may lie in it.

### 5. AI generation

`submit_room` loses the fixed `4..32` size: Claude sizes the room to the request (a chapel 8-14 tiles, a
cottage 6-10, a clearing 16-24, a forest or riverside 32-64) within the ceiling, and for an outdoor room
chooses `vista` biomes per side (the tool's `conform` defaults keep the plain-tool pattern). The prompt
states the ceiling, the interior/exterior split and the biomes.

### 6. Editor and client

- Build: grow-on-edge and Fit to content; the vista drawn ghosted round the playable area (the same
  generator, served by the editor's API); a Vista section in the Room tab (biome per side, a new seed).
- Play (W2): the vista is baked into the draft base (it changes only with the room's size, edge floors,
  heights or vista rules, all of which already rebuild the base); the overlay never carries vista locs.
- Client: renders the vista with no code change (squares stream, the walk is clamped). The open-air draw
  distance and fog of C5 apply; see the report for what was checked.

## Consequences

- Old room files without `vista` build byte-identically (office, lobby, green pinned; stability test).
- The world cache gains up to eight squares per exterior room and one loc definition per library object.
- Follow-ups: rooms larger than one square (only if a place truly needs it; costs per square on chain);
  per-biome ambient sound; a "vista preview from the room's centre" thumbnail for the Publish sheet.
