# The RuneScape aesthetic: a style guide from observation

How OSRS-era models look, written for our own original assets (ADR 0011 A1, ADR 0012, #92). Everything
below was observed by reading runecopy's decoders and renderer (`apps/client`, `feat/moo-host` at
`c4e463eb`) and by running `tools/cache-build/scripts/observe-stock.py` over the stock rev-237 cache
(statistics only; no geometry, texture, name or sprite of Jagex's is copied anywhere). "Observed" means
measured in the cache or read in the code; "inferred" is our reading of it. First asset set: Office v1
(`assets/src/objects`, the library; rooms in `rooms/<slug>/room.json`).

## 1. Space and scale (observed)

- A tile is 128 units (`Scene.MAP_SQUARE_SIZE`; `addLoc` places a loc at `(tileX << 7) + (sizeX << 6)`,
  `rs/scene/SceneBuilder.ts:793`). A 1 x 1 object spans x and z from -64 to 64 around the tile centre; a
  2 x 1 object spans -128..128 on its long axis.
- y is **down**: the floor is y = 0, a point 240 units up is y = -240. One storey is 240 units
  (`Scene.UNITS_LEVEL_HEIGHT`). Stock heights: doors and interior walls 240, bookcase 240, chair
  144-156, stool 56-65, table/desk 77-100, counter 120-176, lamp 173, sign 92-240 (its top at the
  ceiling), clock 200, potted plant 66-236.
- x is east, z is north (world y). Rotation r turns a model by r x 90 degrees (`ModelData.rotate90`:
  x' = z, z' = -x). For wall shapes rotation 0 is the **west** edge, 1 north, 2 east, 3 south
  (`CollisionMap.addWall`); a stock door leaf sits at x -73..-40, i.e. on the west edge of its tile.
- Furniture that sits against something is modelled against its +z side so that rotation 0 "faces
  south"; chairs' backs are at +z. Wall decorations (shape 4) are modelled in the x = -64 plane facing +x
  and the client pushes them `decorDisplacement` units (default 16) into the room
  (`SceneBuilder.displacementX/Y`).

## 2. Triangle budgets (observed in the stock cache, rev 237)

| Class | Stock examples (triangles / vertices) | Our budget |
|---|---|---|
| Small 1 x 1 furniture | stool 37-46/34-40, chair 78-92/66-70, crate 10-168/8-139, drawers 159-223 | 40-120 |
| Desk / table | desk 274/187, table 2x1 128/95, 2x2 102/88, bench 96-216 | 60-160 |
| Tall units | bookcase 476+136, wardrobe 294-499, display case 236-410 | 100-250 |
| Doors and walls | door 301/180 (leaf + frame), gate 378, wall piece 46/40 | 20-90 |
| Decorations on walls | sign 10-328, window 60-76, clock 128, lamp 121-314 | 20-80 |
| Props | barrel 86-490, potted plant 98-264, sink 331, water barrel 490 | 40-120 |

The brief's 100-400 ceiling holds for anything larger than a prop; most 1 x 1 stock objects are well
under 200. Office v1 ships 27 objects at 20-158 triangles each, 1,848 in all (`manifest.json`).

## 3. Shading (observed in `ModelData.calculateVertexNormals` / `light`, `LocModelLoader.getModel`)

- Lighting is per vertex (Gouraud). A vertex's normal is the sum of the normals of the faces that share
  it, so a cube with 8 shared vertices shades softly across every face: that soft, slightly rounded look
  on boxes is the OSRS look, and stock models share vertices heavily (3.5-5.5 triangle-corners per
  vertex). A face with render type 1 is flat-shaded by its own normal; stock uses it for a minority of
  faces (drawers 60 of 159, table 14 of 102, windows all).
- The face normal is `cross(b - a, c - a)` and the renderer culls back faces
  (`WebGLOsrsRenderer.cullBackFace = true`), so the winding must make that normal point outward;
  `assets/src/objects/mesh.ts` fixes the winding from an explicit outward vector.
- Light direction (-50, -10, -50): faces toward the **south and west** are lit, north- and east-facing
  faces are dark, tops are neutral. The lit value is `ambient + dot / contrastScale` with ambient
  `64 + loc.ambient` and contrast `768 + loc.contrast`; the result multiplies the face's HSL lightness
  (`blendLight`: `(L * light) >> 7`, clamped 2..126). Stock indoor pieces raise ambient (window 10-50,
  barrel 25 with contrast +625, wardrobe 20). Office v1 uses ambient +30 / contrast +500 as its default
  "flat white light", +40 for glass and the water bottle, +60..70 for the lights and the EXIT sign.
- Alpha: a face byte 1..253 is translucency (stock lamp 132 faces, shelves, display case glass); 254
  and 255 are reserved. Priorities 0..10 per face or per model order faces inside one object; stock
  uses per-face priorities on most furniture (bookcase 0..11); glass is given priority 10 here so the
  frame draws first.

## 4. Colour (observed: 16-bit HSL, `ColorUtil.buildPalette`)

- A face colour is `hue (6 bits) << 10 | saturation (3 bits) << 7 | lightness (7 bits)`. Hue index h is
  h / 64 of the circle (5 = 28 degrees orange-brown, 8 = 45, 21 = 118 green, 36 = 203, 40 = 225 blue).
  Saturation 0 is grey regardless of hue.
- Stock furniture hues cluster at 4-8 (woods, 28-45 degrees) and 0 (greys); greens at 16-21; blues at
  36-42 are rare and used for water, glass and cloth. Saturations 2-7, mostly 3-6 for wood and 0-2 for
  stone/metal. Lightness mostly 10-60 (medians 22-45); 100-127 only on highlights, paper, glass and
  texture placeholders. Aggregate over 90 observed furniture models: saturation histogram peaks at 0 and
  4-7, lightness at 16-40.
- The 2004 palette for an office (`assets/src/objects/palette.ts`): off-white drywall (8,1,108), grey
  carpet overlay 0x66686c, grey-blue partition fabric (36,1,64), beige laminate (7,2,92), beige CRT
  (7,1,98) with a dark blue screen, black chairs (0,0,24), wood (4,4,46), chrome (0,0,100) and one
  signal colour per thing that needs it (exit green 21, vending red 1, cooler blue 38). Keep saturations
  low (0-2) for everything built, 4-6 only for accents.

## 5. Walls, floors and placement (observed)

- A tile holds one wall object (`Scene.newWall`), which may have two pieces: shape 0 is a straight
  wall on one edge, shape 2 (corner) draws the same model twice (mirrored at rotation r, and at
  r + 1), closing the NW/NE/SE/SW corner for r = 0..3. Two straight walls on one tile replace each
  other, so where a glass run meets the drywall the shell tile becomes a drywall corner piece.
- Shapes 4/5 are wall decorations (one per tile beside the wall), 10 is a normal object (several per
  tile allowed), 22 a floor decoration. Several normal objects may share a tile in a map file (the
  paper stack sits on its desk's tile); the host's `LOC_ADD_CHANGE` allows only one per shape per tile.
- Floors: the map file stores per tile an overlay id (+1), a tile shape code (2 + shape x 4 + rotation;
  shape 0 is a full square), render flags (+49; 0x1 blocks, 0x2 bridge, 0x4 under a roof/"inside", 0x8
  draw the level below), an underlay id (+1) and an explicit height (code 1, byte; byte 1 means 0).
  Overlay colours are plain 24-bit RGB in config archive 4, converted to HSL by the client; an overlay
  hides the underlay unless opcode 5 says otherwise; the client lights floor tiles with its own
  shadowing from walls (`tileLightOcclusions`), which is why floors next to walls read darker.
- Interiors have no ceilings; roofs are separate shapes and the office has none. Lights are therefore
  wall-top strips (shape 4) rather than ceiling panels, which would occlude the floor from the camera.

## 6. Reading the brief in these terms

| Brief | Style decision |
|---|---|
| Grey carpet, drywall, drop ceiling | overlay 0x66686c, drywall (8,1,108) with dark skirting; no ceiling |
| Cubicles | chest-high (140) fabric panels in chrome, straight + corner, wall shape so desks share the tile |
| CRTs, keyboards, phones | part of the desk model (one loc), bevelled beige box with a flat blue screen |
| Glass rooms | chrome frame + double-sided alpha-150 quad; open doors are non-solid wall locs |
| Windows with blinds, dusk | wall shape: wall above/below, white frame, alpha-40 dusk glass, six flat slats |
| EXIT door, sign, clock at 8:59 | two grey steel leaves (wall shape) + decoration sign with block letters; clock hands set to 8:59 |

## 7. The adventure pack against stock (2026-10-21)

Measured comparison of the adventure kit with 58 stock OSRS analogues, the targets the adventure pack now carries,
and DSL v3 (blobs, part shape, seeded wobble): `docs/research/osrs-style-analysis.md`.
