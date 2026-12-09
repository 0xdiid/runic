# OSRS style analysis: our adventure kit against stock OSRS analogues

> **Handoff note (2026-10-24).** Kept as history. Paths it names under `docs/research/`, `docs/north-star/`,
> `contracts/` (except `contracts/mvd/deployments/11011.json`), `tools/` (except `tools/cache-build`), the humanoid
> character pipeline and other ADRs were removed in the Runic handoff cleanup and are in the tag
> `archive/pre-runic-handoff-2026-10-24`.

Goal (owner, 2026-10-21): analyse existing RuneScape objects against the ones we made and refine the style engine
until ours match the aesthetic as closely as possible. This document is the analysis (phase 1) and the record of
what changed (phase 2). Decisions in it are the orchestrator's (delegated); nothing here is outward-facing.

## What was read and how

- **Ours:** `main` at `9f49eb1a6` (DSL v2, the 70-object adventure kit, ids 61032-61101, specs in
  `assets/src/objects/generated/`), then the same objects after this pass (branch `feat/osrs-style`).
- **Theirs:** the stock OSRS cache rev 237 (`runecopy/apps/server/caches/osrs-237_2026-03-25`, the cache
  cache-build copies, `tools/cache-build/src/store.ts`). Loc definitions and models are decoded by **runecopy's own
  decoders** (`apps/client/rs/config/loctype/LocType.ts`, `rs/model/ModelData.ts` decodeV1/V2/V3/old, sprite and
  texture definitions), bundled read-only from `runecopy-mvd` (`feat/mvd` at `45158463`) with runecopy's
  esbuild into a git-ignored folder (`tools/cache-build/scripts/osrs-style/stock.ts`). Loc recolours, retextures,
  model resize and offsets are applied as `LocModelLoader` does; faces the client hides (render type 2, alpha -1/-2)
  are dropped.
- **Lighting, read in runecopy-mvd:** `ModelData.calculateVertexNormals` / `light` (Gouraud vertex normals, a face
  normal scaled to 256, halved until it fits ±8192), `LocModelLoader.getModel` (ambient 64 + loc ambient, contrast
  768 + loc contrast, light (-50, -10, -50)), `ColorUtil.blendLight` and `buildPalette` (HSL_RGB_MAP at brightness
  0.8), `render/shaders/includes/vertex.glsl` and `main.frag.glsl` (per-vertex RGB interpolated across a face; a
  textured face is texel x lit lightness / 127).
- **Selection:** 49 of our objects paired with 58 stock analogues, the most common model of the analogous name in
  rev 237, classic-era models first (the list with loc ids is `PAIRS` in
  `tools/cache-build/scripts/osrs-style/analyse.ts` and the per-pair table below). Some pairs are loose (our Jetty
  vs a pier deck, our 2x1 hand cart vs the 2x3 farm cart, our boulder vs a 2x2 smashable boulder); the aggregate
  uses each stock model once.
- **IP:** Jagex models are local measurement reference only. Nothing of theirs is committed: no geometry, palette
  files or textures, no renders of their models. Their renders and the side-by-side sheets live in the git-ignored
  `docs/research/osrs-style/local/` (`pairs-before.png`, `pairs-after.png`, `pairs/<key>-<tag>.png`). Committed:
  the measurements (`docs/research/osrs-style/measurements-before.json`, `measurements-after.json`), this prose,
  the derived numeric targets, and renders of OUR objects.

Reproduce (no browser, ~2 s): `cd tools/cache-build && node --disable-warning=ExperimentalWarning
scripts/osrs-style/analyse.ts --tag after` (add `--kit` to measure the specs as `adventure-kit.ts` builds them).

## One pipeline, lit as the game lights it

Before this work the server-side rasteriser (`services/builder/src/ai/render.ts`, used for the kit contact sheets
and the AI's self-review) drew flat Lambert faces under its own light, while the editor's three.js stage
(`apps/builder/src/render/light.ts`) already followed the client. That made our contact sheets flatter and brighter
than the game and the comparison unfair. Now `render.ts` lights a model exactly as the client lights a loc:
Gouraud vertex normals summed per shared vertex, flat render-type-1 faces with their own normal, ambient
64 + loc ambient, contrast 768 + loc contrast, the light (-50, -10, -50) fixed in the world, `blendLight`, the
client's HSL_RGB_MAP, corner colours interpolated across the face; textured stock faces are drawn as their mean
texel colour times the lit lightness. A test checks every corner colour against the editor's `light.ts`, which
also gained the client's normal halving and integer length (large faces were a step off). `room-preview.ts` (the
hamlet renders) lights its locs the same way. Every render in this document comes from that pipeline at one scale
per pair, seen from the south-west three-quarter view (the side the light comes from).

Limits: textures are drawn as their mean colour, so stock surfaces read flatter here than in game; lit metrics
are averaged over faces that face that one camera; per-loc normal merging between neighbours
(`mergeNormals`) is not modelled.

## Definitions

Space is RS model space (128 units a tile, y down, the floor at 0). Area-weighted unless stated. "Axis-aligned"
means within 4 degrees of x, y or z. *Base lightness* is the 7-bit HSL lightness of the face colours; *lit lightness*
is after `ModelData.light`; *lit / base* is their ratio, the light's net effect. *Layered vertex share*: vertices
whose exact height is shared by 3+ others (stacked construction). *Mirror asymmetry*: mean distance from each
mirrored vertex to its nearest vertex, over the larger extent. *Footprint fill*: the model's x/z bounding area over
the footprint's. Medians with the 25th..75th percentiles in brackets. Full definitions: `scripts/osrs-style/measure.ts`.

## The numbers

Aggregate, ours (49 objects) before and after this pass, against the 58 stock analogues:

| Metric | Ours before | Ours after | Stock analogues |
|---|---|---|---|
| Triangles | 97 (66..146) | 100 (81..147) | 160 (68..276) |
| Height (units) | 112 (76..190) | 127 (94..225) | 186 (92..240) |
| Height (tiles) | 0.88 (0.59..1.48) | 0.99 (0.73..1.76) | 1.45 (0.72..1.88) |
| Footprint fill | 0.5 (0.25..0.73) | 0.63 (0.36..0.78) | 0.71 (0.46..0.91) |
| Median edge (units) | 23 (16..30) | 20 (14..31) | 26 (17..41) |
| Corners per vertex | 3.83 (3.63..4) | 3.93 (3.67..4.5) | 4.33 (3.49..5.02) |
| Base taper | 1 (0.81..1) | 0.96 (0.8..1) | 0.97 (0.79..1) |
| Axis-aligned area share | 0.79 (0.57..0.95) | 0.41 (0.09..0.69) | 0.22 (0.04..0.76) |
| Axis-aligned edge share | 0.63 (0.52..0.73) | 0.23 (0.07..0.33) | 0.16 (0.08..0.54) |
| Normal directions per triangle | 0.13 (0.09..0.19) | 0.5 (0.38..0.67) | 0.36 (0.14..0.56) |
| Mirror asymmetry | 0.05 (0.01..0.1) | 0.07 (0.05..0.1) | 0.07 (0.02..0.12) |
| Layered vertex share | 1 (0.98..1) | 0.65 (0.5..0.81) | 0.89 (0.68..0.98) |
| Distinct colours | 5 (4..7) | 4 (3..6) | 3 (2..4) |
| Materials (hue/sat pairs) | 4 (3..5) | 3 (3..5) | 2 (1..3) |
| Shades per material | 1.33 (1..1.6) | 1.2 (1..1.5) | 1 (1..1.33) |
| Adjacent same-material faces that differ | 0.03 (0..0.09) | 0 (0..0) | 0 (0..0.01) |
| Base lightness, median | 44 (32..66) | 28 (20..34) | 26 (19..37) |
| Base lightness, p5 | 32 (28..32) | 18 (16..18) | 20 (14..28) |
| Base lightness, p95 | 70 (58..82) | 40 (34..56) | 41 (28..66) |
| Saturation, median | 4 (1..4) | 4 (3..4) | 4 (2..5) |
| Saturation, p95 | 4 (4..4) | 6 (4..6) | 5 (3..6) |
| Flat-shaded area share | 0.01 (0..0.44) | 0 (0..0) | 0 (0..0) |
| Textured area share | 0 (0..0) | 0 (0..0) | 0 (0..0.37) |
| Alpha area share | 0 (0..0) | 0 (0..0) | 0 (0..0) |
| Loc ambient | 40 (40..40) | 0 (0..0) | 0 (0..15) |
| Loc contrast | 500 (500..500) | 0 (0..0) | 0 (0..500) |
| Lit lightness, mean (SW view) | 44 (37..54) | 20 (16..25) | 22 (15..29) |
| Lit lightness, std | 12 (9..17) | 7 (5..10) | 8 (4..14) |
| Lit / base lightness | 0.93 (0.9..0.95) | 0.68 (0.64..0.74) | 0.69 (0.63..0.76) |


Per pair, ours / stock ratio (median, 25th..75th): height 0.84 (0.49..1.09) before, 0.95 (0.69..1.04) after;
depth 0.66 (0.40..0.97) before, 0.81 (0.57..0.97) after; triangles 0.58 before, 0.65 after.

Colour, observed in the stock analogues (top colours by area, hue/saturation/lightness): wood is hue 5-7 at
saturation 4-7 and lightness 14-37 (fence 7/6/16, door 6/7/24, bench 5/7/28, crate 7/4/26); bark 3/3/14;
foliage is textured and averages olive 12/4/19 (willow 12/3/26, reeds untextured 13/5/33); boulders and rock piles
are BROWN (7/6/16, 6/7/24), ore rocks one rock model recoloured per ore (copper 4/3/30, iron 2/4/16, coal 10/2/12);
iron and stone are grey at saturation 0 (anvil 0/0/28, well 10/0/45); hay, canvas and bone are pale and nearly
grey (9/1/63, 7/1/68, 8/1/39-80); fire is 6-7/7/64. Loc lighting: most stock locs keep ambient 0 / contrast 0;
trees, bushes, ferns and plants use 15 / 500; fires 75 / 1875. Stock textures cover up to 37% of an object's area
(the 75th percentile: leaves, walls, roofs, hay), and the classic walls are a single textured slab of 10 triangles.

Per pair (first stock analogue on the right of each slash triple):

| Ours | Stock analogue (loc id, size) | Tris ours before / after / stock | Height before / after / stock | Lit mean before / after / stock | Axis area before / after / stock | Colours before / after / stock |
|---|---|---|---|---|---|---|
| greatOak | Oak tree 9734 (3x3); Tree 1278 (2x2) | 153 / 148 / 114 | 600 / 430 / 435 | 38 / 19 / 14 | 0.28 / 0.02 / 0.04 | 5 / 4 / 3 |
| willowTree | Willow tree 10829 (2x2) | 188 / 146 / 208 | 520 / 361 / 354 | 39 / 16 / 19 | 0.57 / 0.05 / 0.22 | 4 / 3 / 2 |
| tallPine | Evergreen tree 1318 (3x3); Evergreen tree 2091 (2x2) | 93 / 93 / 462 | 640 / 501 / 558 | 35 / 16 / 22 | 0.05 / 0.01 / 0.04 | 4 / 3 / 3 |
| deadTree | Dead tree 1286 (1x1); Dead tree 1282 (2x2) | 86 / 88 / 234 | 480 / 381 / 289 | 29 / 13 / 11 | 0.75 / 0.1 / 0.02 | 2 / 2 / 1 |
| treeStump | Tree stump 1341 (1x1) | 82 / 99 / 40 | 50 / 43 / 30 | 35 / 15 / 13 | 0.49 / 0.09 / 0.14 | 3 / 3 / 2 |
| leafyBush | Bush 1124 (1x1); Bush 1118 (2x2) | 66 / 86 / 32 | 62 / 90 / 90 | 36 / 18 / 15 | 0.26 / 0 / 0 | 3 / 2 / 1 |
| berryBush | Bush 1119 (2x2) | 106 / 128 / 262 | 69 / 96 / 142 | 36 / 14 / 15 | 0.32 / 0.03 / 0.05 | 4 / 2 / 2 |
| mossBoulder | Boulder 2919 (2x2); Boulder 10790 (2x2) | 44 / 81 / 72 | 100 / 118 / 239 | 61 / 19 / 12 | 0.76 / 0 / 0 | 3 / 3 / 1 |
| rockPile | Pile of rocks 3265 (1x2) | 54 / 100 / 104 | 34 / 46 / 192 | 63 / 18 / 12 | 0.75 / 0.02 / 0.02 | 3 / 3 / 1 |
| fallenLog | Fallen tree 1296 (3x2) | 56 / 72 / 235 | 60 / 109 / 157 | 29 / 13 / 28 | 0.83 / 0.01 / 0.2 | 4 / 4 / 2 |
| copperRocks | Copper rocks 10079 (1x1) | 84 / 130 / 56 | 90 / 84 / 84 | 54 / 21 / 20 | 0.8 / 0.03 / 0.01 | 4 / 3 / 1 |
| ironRocks | Iron rocks 11364 (1x1) | 84 / 130 / 56 | 90 / 84 / 84 | 43 / 13 / 10 | 0.8 / 0.01 / 0.01 | 4 / 3 / 1 |
| coalRocks | Coal rocks 4676 (1x1) | 84 / 130 / 56 | 90 / 84 / 84 | 26 / 12 / 8 | 0.8 / 0 / 0.01 | 3 / 3 / 1 |
| picketFence | Wooden fence 5153 (1x1); Fence 28655 (1x1) | 62 / 62 / 50 | 84 / 105 / 128 | 37 / 17 / 15 | 1 / 0.9 / 0.33 | 3 / 2 / 3 |
| farmGate | Gate 89 (1x1) | 66 / 66 / 48 | 112 / 151 / 240 | 38 / 16 / 22 | 1 / 0.93 / 1 | 4 / 3 / 3 |
| signpost | Signpost 1034 (1x1) | 76 / 80 / 69 | 176 / 178 / 198 | 44 / 19 / 14 | 1 / 0.41 / 0.22 | 6 / 4 / 3 |
| villageWell | Well 878 (1x1) | 97 / 90 / 200 | 168 / 244 / 256 | 51 / 21 / 29 | 0.66 / 0.34 / 0.91 | 8 / 6 / 5 |
| slatCrate | Crates 3814 (1x1); Crate 2620 (1x1) | 44 / 44 / 424 | 98 / 119 / 238 | 47 / 22 / 20 | 1 / 0.5 / 0.99 | 4 / 3 / 6 |
| oakBarrel | Barrel 362 (1x1); Barrel 2619 (1x1) | 120 / 120 / 86 | 60 / 95 / 96 | 36 / 16 / 23 | 0.51 / 0.18 / 0.09 | 4 / 4 / 2 |
| marketStall | Market stall 634 (2x2) | 146 / 221 / 416 | 174 / 226 / 241 | 46 / 21 / 29 | 1 / 0.78 / 0.74 | 9 / 7 / 3 |
| handCart | Cart 307 (2x3) | 222 / 222 / 498 | 92 / 94 / 188 | 49 / 22 / 16 | 0.9 / 0.51 / 0.37 | 8 / 8 / 3 |
| lampPost | Lamp 200 (1x1) | 79 / 79 / 121 | 234 / 201 / 173 | 47 / 27 / 28 | 0.69 / 0.23 / 0.03 | 5 / 4 / 4 |
| torchSconce | Torch 13200 (1x1) | 59 / 59 / 160 | 182 / 183 / 121 | 43 / 27 / 29 | 0.5 / 0.48 / 0.68 | 5 / 5 / 2 |
| parkBench | Bench 1106 (2x1) | 30 / 58 / 110 | 50 / 110 / 106 | 53 / 21 / 17 | 1 / 0.52 / 0.89 | 4 / 3 / 1 |
| smithAnvil | Anvil 2031 (1x1) | 60 / 60 / 84 | 76 / 78 / 64 | 32 / 15 / 16 | 0.75 / 0.43 / 0.85 | 4 / 4 / 1 |
| stoneFurnace | Furnace 2030 (3x3) | 92 / 92 / 158 | 210 / 232 / 240 | 72 / 35 / 19 | 1 / 0.77 / 0.85 | 10 / 9 / 9 |
| cookingRange | Range 2859 (1x2) | 100 / 100 / 193 | 178 / 179 / 224 | 41 / 25 / 15 | 0.95 / 0.69 / 0.87 | 9 / 9 / 8 |
| spinningWheel | Spinning wheel 4309 (1x1) | 204 / 204 / 314 | 132 / 132 / 146 | 42 / 19 / 32 | 0.94 / 0.45 / 0.59 | 7 / 6 / 4 |
| fishingSpot | Fishing spot 42 (1x1) | 97 / 97 / 12 | 30 / 30 / 34 | 62 / 36 / 55 | 0.81 / 0.75 / 0.19 | 5 / 5 / 1 |
| brokenPillar | Broken pillar 26421 (1x1) | 86 / 86 / 224 | 168 / 170 / 154 | 56 / 23 / 54 | 0.49 / 0.25 / 0.04 | 3 / 3 / 8 |
| ruinedArch | Stone arch 25588 (5x1); Ruins 11072 (1x1) | 100 / 145 / 174 | 224 / 225 / 186 | 61 / 27 / 8 | 1 / 0.83 / 0.57 | 5 / 5 / 2 |
| goblinTent | Tent 3984 (1x1) | 64 / 64 / 52 | 138 / 235 / 288 | 26 / 12 / 38 | 0.31 / 0.34 / 0.32 | 8 / 8 / 2 |
| campFire | Fire 5249 (1x1); Campfire 25374 (1x1) | 135 / 210 / 121 | 78 / 127 / 195 | 65 / 42 / 27 | 0.66 / 0.16 / 0.14 | 8 / 8 / 6 |
| rowboat | Rowboat 27759 (2x3) | 114 / 114 / 358 | 56 / 56 / 92 | 38 / 16 / 31 | 0.84 / 0.69 / 0.26 | 5 / 5 / 4 |
| dockPlanks | Pier 58373 (1x1) | 132 / 132 / 52 | 72 / 72 / 15 | 38 / 15 / 13 | 0.79 / 0.77 / 0.78 | 5 / 4 / 3 |
| scarecrow | Scarecrow 297 (1x1) | 147 / 147 / 256 | 196 / 196 / 200 | 53 / 26 / 29 | 0.73 / 0.24 / 0.19 | 7 / 6 / 6 |
| hayBale | Hay bales 298 (2x1) | 44 / 54 / 60 | 92 / 111 / 192 | 69 / 34 / 40 | 1 / 0.67 / 1 | 3 / 3 / 1 |
| cottageWall | null 65 (1x1) | 48 / 48 / 10 | 190 / 239 / 240 | 63 / 28 / 29 | 1 / 1 / 1 | 6 / 5 / 2 |
| cottageDoor | Door 3 (1x1) | 164 / 164 / 301 | 190 / 239 / 240 | 55 / 25 / 17 | 1 / 0.94 / 1 | 7 / 6 / 6 |
| cottageWindow | Window 2683 (1x1) | 172 / 172 / 68 | 190 / 239 / 216 | 64 / 32 / 67 | 1 / 1 / 0.46 | 7 / 6 / 2 |
| reeds | Reeds 5139 (1x1) | 188 / 188 / 208 | 134 / 134 / 191 | 31 / 14 / 18 | 0.07 / 0.05 / 0.01 | 4 / 4 / 3 |
| lilyPads | Lily 43984 (1x1) | 94 / 94 / 687 | 16 / 15 / 164 | 44 / 13 / 49 | 0.74 / 0.72 / 0.13 | 5 / 4 / 11 |
| chickenCoop | Chicken coop 34500 (2x1) | 140 / 140 / 121 | 106 / 143 / 212 | 45 / 21 / 22 | 0.79 / 0.49 / 0.69 | 11 / 10 / 6 |
| wheatPatch | Wheat 313 (1x1) | 190 / 190 / 338 | 96 / 97 / 78 | 44 / 24 / 45 | 0.43 / 0.37 / 0.76 | 4 / 4 / 3 |
| bonePile | Bones 3665 (1x1) | 100 / 100 / 486 | 28 / 30 / 24 | 92 / 45 / 36 | 0.62 / 0.1 / 0.27 | 5 / 5 / 7 |
| goblinTotem | Totem Pole 870 (1x1) | 148 / 148 / 470 | 238 / 239 / 272 | 47 / 20 / 22 | 0.9 / 0.48 / 0.28 | 12 / 10 / 4 |
| crudeBarricade | Barricade 6856 (1x1) | 160 / 160 / 496 | 126 / 127 / 150 | 31 / 13 / 35 | 0.2 / 0.12 / 0.01 | 3 / 3 / 6 |
| netRack | Net 13608 (2x2) | 130 / 130 / 374 | 123 / 124 / 300 | 53 / 29 / 29 | 0.91 / 0.62 / 0.72 | 7 / 6 / 3 |
| hayCart | Cart 307 (2x3) | 258 / 258 / 498 | 200 / 201 / 188 | 52 / 25 / 16 | 0.86 / 0.77 / 0.37 | 8 / 7 / 3 |


## Ranked gaps: what made ours look "not RuneScape" (before)

1. **Twice too bright.** Base lightness median 44 against 26 (95th percentile 70 against 41), and our loc lighting
   (ambient +40, contrast +500, every object) flattened and lifted the light: lit / base 0.93 against 0.69. The lit
   result was double the stock: mean 44 against 22. This, more than any shape, is the pastel "not RS" look.
   *Target:* base lightness median 20-30 (5%..95%: 16..42), lighting 0 / 0 (plants 15 / 500, fire glow), lit mean
   about 22.
2. **Clean boxes.** 79% of our area was axis-aligned against 22%, 63% of edges against 16%, a third as many normal
   directions per triangle (0.13 against 0.36), and every vertex on a shared layer height (100% against 89%). Stock
   objects are tapered, leaning, faceted lumps; ours were stacks of rectangles. *Target:* axis-aligned area at most
   60% per object and about 25-40% across the kit; organic objects (trees, bushes, rocks) near 0%.
3. **Wrong greens and wood.** Our foliage was grass green (hue 17-21) where stock is olive (hue 12-13); our wood
   was light and dull (5/4/44, 6/3/52) where stock wood is dark and saturated (hue 5-7, saturation 4-7, lightness
   16-38); our rocks were neutral grey where stock rocks are brown. *Target:* the palette ramps now in the pack.
4. **Too many colours.** 5 distinct colours and 4 materials per object against 3 and 2, mostly from painting a
   lighter top or side of the same material. Stock objects let the Gouraud light do that. *Target:* at most 6, 2-4
   typical; no same-material face overrides.
5. **Too small for their tiles (trees too tall).** Ours were 0.84 of the stock height and 0.66 of the depth per
   pair, filling 50% of the footprint against 71%; walls, doors and windows were 190 tall against the stock 240; a
   well 168 against 256, a bench without a back 50 against 106, a barrel 60 against 96. Trees went the other way:
   600 against 435 (oak), 520 against 354 (willow), 640 against 558 (evergreen). *Target:* the stock heights in the
   pack's `scale` (walls 240, trees 350-450, evergreen to 560, well 250, stall 240, barrel 95-100), footprint fill
   at least 0.7.
6. **Flat shading.** A quarter of our objects were 44%+ flat-shaded (stones, ruins, bases); stock analogues are 0%
   at every quartile. *Target:* at most 15%; Gouraud everywhere by default.
7. **No surface texture.** Up to 37% of stock area is textured. We cannot reuse Jagex textures, and the engine has no
   texture path of its own yet: deferred (below).

Not gaps: triangle counts (ours are leaner, 0.6 of stock per pair, and classic stock models are cheap too: a tree
110-128, a bush 32-48, an ore rock 56), saturation (median 4 on both sides), alpha and priorities (rare on both
sides), per-face colour noise (stock adjacent faces of one material almost never differ: 0..1%, so automatic
per-face shade variation would make ours LESS like stock; the variation comes from irregular geometry under
Gouraud light).

## What changed (phase 2)

- **One faithful pipeline** (above): `render.ts` = client lighting, parity-tested against the editor; the editor's
  normals fixed; `room-preview.ts` lights locs the same way. What a builder sees in the editor, the contact sheets, the
  AI's self-review renders and the game now agree.
- **DSL v3** (`assets/src/objects/dsl.ts`, `mesh.ts`): `blob` (an organic lump inscribed in a box, `segments`
  5..12, `lumpy` 0..0.4, seated mounds or closed canopies, seeded); `shape {taper, lean, yaw}` on every part;
  object `wobble` 0..6 with a `seed`: a smooth seeded displacement field (three sine waves per axis, wavelengths
  37..71) that bends the whole model like hand-made work without cracks or overlaps, fixed at the floor and the
  footprint edge. All deterministic. Blobs and reshaped parts are "soft" for the volume rule (they may sink into
  their neighbours, as stock models do); the overlap rules check the authored, pre-wobble geometry. Lighting
  presets `natural` (0 / 0) and `foliage` (15 / 500). Plain parts build exactly as before, so the office, lobby and
  green bundles stay byte-identical (the stability test passes).
- **Style pack** (`assets/src/styles/adventure.json`): the palette retuned to the stock colours with named ramps
  (wood, bark, leaf, stone, rock, thatch, iron, moss, water, fire), saturation up to 7, lightness 4..100 for free
  colours; scale and budget rules from the measured heights, fills and triangle counts; do/don't rules; soft
  `targets` (lightness 16..42, at most 6 colours, at most 15% flat area, at most 60% axis-aligned area) that
  `styleLint` reports as warnings; DSL v3 exemplars (campfire, fence, well, boulder, oak, monitor shrine).
- **AI generation** (`services/builder/src/ai/tools.ts`, `context.ts`, `service.ts`): the strict tool schema gains
  `blob`, `shape` on every part, `wobble`/`seed` and the new lighting; the prompt explains them, lists the ramps and
  the targets, and a passing variant's style warnings go back to the model. No API call was made.
- **The kit, re-authored in place** (same ids 61032-61101; `tools/cache-build/scripts/adventure-kit.ts`): every
  object Gouraud, stock lighting, a seeded wobble (5 for objects, 2 for walls), same-material tops left to the
  light; organic objects rebuilt from blobs; posts, legs and limbs taper and lean; crates, hay and logs set askew;
  heights to the stock analogues. Provenance rows updated (`assets/PROVENANCE.md`).

Renders of ours, before and after, through the same pipeline: `docs/research/osrs-style/kit-before.png` →
`kit-after.png` (all 70), `ours-before.png` → `ours-after.png` (the 49 paired objects in pair order),
`hamlet-before.png` → `hamlet-after.png` (the showcase room); the kit's contact sheets and hamlet renders in
`docs/research/world-editor-v2/adventure-kit/` are refreshed.

## Where we are now, and what is left

After the pass ours sit on the stock numbers for brightness (lit mean 20 against 22, lit / base 0.68 against 0.69,
base lightness 28 against 26), shading (0% flat), lighting, and height per pair (0.95). Remaining gaps, in order:

1. **Axis-aligned area 41% against 22%.** Buildings, walls, crates, stalls, stations and most tech relics are still
   box-built (the lint flags 15 free-standing objects over 60%; walls are exempt). Next: roofs and walls with real slopes and chamfers, more blobs and
   wedges in stations, a `bevel` on every block-like prop.
2. **Colours 4 against 3** (materials 3 against 2; the lint flags 20 objects over 6). The tech relics and the stations carry 6-10 colours by design
   (they are hero pieces); the classic objects are at 2-4.
3. **Fill 0.63 against 0.71, depth 0.81 per pair.** Some pairs are loose (hand cart vs farm cart, jetty vs pier);
   others (hay, net rack, coop) could still grow into their tiles.
4. **Textures.** An original texture path (our own textures in the cache, the way stock uses them for leaves,
   walls, roofs and hay) would close the last visible gap: stock surfaces have texel detail, ours are plain.
   Needs its own ADR (cache textures, the editor's renderer, licensing); deferred.

Also deferred: an in-game before/after through the editor's Play mode (the renders here use the client's own
lighting and are parity-tested, so they stand in for it; one browser at a time across agents), and per-loc normal
merging between adjacent placements.
