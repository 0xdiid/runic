# Authoring VFX

Companion to [RENDERER-VFX-AUDIT.md](RENDERER-VFX-AUDIT.md) (E8, E9). This is the data path only: the fields below
are validated, carried into the cache and the game config, and shown in Studio. The renderer reads them from Phase 2 on
(see "What the renderer does with it" below).
Nothing here changes how a room looks until the client has fx turned on (`client.fx`, `?fx=`, `::fx`).

## Per-object `fx`

An optional `fx` on a `LibraryObject` (`packages/world-authoring/src/objects/library.ts`, type `ObjectFx`):

| field | type | meaning |
| --- | --- | --- |
| `emissive` | number 0..1 | how much of the object's colour is self-lit (glow caps, lamps, screens) |
| `glow` | `"#rrggbb"` | the glow / bloom colour |
| `effect` | `"none" \| "sway" \| "shimmer" \| "flow" \| "pulse"` | vertex or colour animation |
| `period` | seconds, above 0, at most 600 | one cycle of the effect |
| `particles` | preset name (letters, digits, `-`, `_`; 32 max each), or a comma separated list (`"mist,spray"`) | particle presets to emit from the object |
| `lit` | `"all"` (default) \| `"glow"` | which faces `emissive` lifts: all, or only faces whose own colour is near `glow` (a composite object whose nectar glows but whose petals and rock do not); `"glow"` requires `glow` |

```ts
{ key: "glow-cap", /* ... */ fx: { emissive: 0.8, glow: "#7fffd4", effect: "pulse", period: 2.5 } }
{ key: "palm",     /* ... */ fx: { effect: "sway", period: 4 } }
{ key: "campfire", /* ... */ fx: { emissive: 1, glow: "#ff8a2b", particles: "embers" } }
```

All fields are optional; leave `fx` off for the stock look. `room check` reports a bad value as an `fx` error on the
placed object. Objects made from DSL specs (Describe it) do not carry `fx` yet.

### In the cache

`encodeLocDef` writes the fields as loc params (opcode 249, `packages/world-authoring/src/loc.ts`) under reserved
keys. Only the fields that are set are written, so an object without `fx` encodes byte for byte as before.

| key | field | value |
| --- | --- | --- |
| `0xF00000` (15728640) | `emissive` | int, thousandths (0..1000) |
| `0xF00001` | `glow` | int `0xRRGGBB` |
| `0xF00002` | `effect` | int: 0 none, 1 sway, 2 shimmer, 3 flow, 4 pulse |
| `0xF00003` | `period` | int, milliseconds |
| `0xF00004` | `particles` | string (one name or a comma list) |
| `0xF00005` | `lit` | int: 0 all faces self-lit (default), 1 only faces near the glow colour; written only for `"glow"` |

The block `0xF00000..0xF000FF` is reserved for renderer hints. Stock param ids and the runic ones are all far below
it (the key is 24 bits wide). The client reads them with `loc.params.get(key)`.

## Per-room `fx`

`room.json` may carry `fx`: a look name (`"off"`, `"subtle"`, `"lush"`), `"on"`, or a partial `FxConfig`
(`apps/client/render/vfx/config.ts`). The asset script copies it to `game.json` `client.environments[].fx`, and the
client applies it as the "environment region" layer, above `client.fx` and below `?fx=`, localStorage and `::fx`.

```json
{ "fx": "lush" }
{ "fx": { "look": "subtle", "bloom": { "intensity": 0.5 }, "wind": { "dir": 90, "strength": 0.4 } } }
```

Unknown keys, a wrong type or an unknown look are errors in `room check`; out-of-range numbers are a warning (the
client clamps them). The looks, qualities and ranges live in `packages/world-authoring/src/fx.ts`, which the client
imports. Its rules are a copy of the client's validator (a package cannot import the client);
`apps/client/tests/vfx-authoring-sync.test.ts` fails if the two drift.

## Checking

```
RUNIC_GAME=games/<name> corepack yarn workspace @runic/world-authoring room check <room>
```

Studio shows a small `fx` badge on library cards and an "Effects" row on the room tab. Changing a room's `fx` changes
`game.json`, and `packages/world-authoring/src/scene.ts` digests `client.environments` and `client.fx`, so it triggers a rebuild.

## What the renderer does with it (Phase 2)

The client turns a loc's `fx` params into a 16-bit per-draw word at map build (`render/vfx/locFx.ts`), written to the
model-info texture `.a`. The shaders read it only when fx is on (`#define VFX`).

| field | renderer |
| --- | --- |
| `emissive` | 0..15 steps. The loc lerps toward its glow, ignoring baked shading and the environment tint by that amount (it still fades into fog). Scaled by `FxConfig.emissive.strength`; `?fxemissive=0` or `::fx emissive off` turns it off. Bright results feed bloom. |
| `lit: "glow"` | per-draw word bit 14. The shader scales the emissive amount per face by `1 - smoothstep(0.25, 0.55, distance(own, glow))`, both colours normalised to full value (`FX_LIT_MATCH_LO/HI` in `fx-material.glsl`). |
| `glow` | snapped to the nearest of 15 fixed palette colours (`FX_PALETTE`); without `glow` the loc glows in its own hue. |
| `effect: "pulse"` | the emissive breathes over `period` (needs `emissive`). |
| `effect: "shimmer"` | a subtle brightness swing travelling over the surface. |
| `effect: "flow"` | scrolls the texture of textured faces; on flat-coloured faces only translucent ones (alpha below 1) get falling streaks, so a waterfall's water streams and its rock does not. |
| `effect: "sway"` | vertex wind bend, scaled by the vertex's height above the model's base and by `wind.strength`. Needs quality `medium` or above; capped at 0.2 tile (see `fx-sway.glsl`) so picking, which sees the undisplaced mesh, stays usable. A swaying loc is never merged into a shared draw. |
| `period` | snapped to 1, 1.5, 2, 3, 4, 6, 8 or 12 s (default 4 s). |
| `particles` | a preset name, or a comma separated list, from `render/vfx/particles/presets.ts` (see "Particles" below). An unknown name draws nothing. |

The material table reserves per-texture fx bits (`render/vfx/materials.ts` packs them, `material.glsl` decodes them);
no texture sets them.

## Particles (Phase 4)

A loc with the `particles` param (key `0xF00004`) becomes an emitter at map build: the render-data worker
(`loc/SceneLocs.ts`) turns it into `{preset, position, footprint, rotation, seed}` in map-square tiles, the main thread
registers it per map square (`WebGLMapSquare.applyFxEmitters`) and frees it when the square unloads. Each frame
`vfxAfterAlpha` culls emitters by distance and frustum, spends the tier's particle budget nearest first
(low 300, medium 1500, high 4000 slots), and draws one instanced batch per preset, depth tested against the scene, no
depth writes (profiler phase `vfx:particles`). A particle is a pure function of (emitter seed, slot, `u_fxTime`), so
there is no state: a paused clock gives identical frames. Particles never read or write gameplay state.

Presets (data, `PARTICLE_PRESETS`): `fireflies`, `mist`, `spray`, `pollen`, `sparkle`, `dust` (the footstep puff, see Interactive environment). Each sets spawn rate and lifetime,
size and colour over life, velocity and jitter, gravity, wind response, wobble, blink, emissive (it can bloom), blend
(`add` or `alpha`), spawn shape (`point`, `box`, `disc`, optionally scaled by the loc's footprint) and a max count. Their
horizontal offsets and velocity turn with the loc's rotation. Off switches: `?fxparticles=0` (also `off`, or a 0..1
strength that thins every emitter), `::fx particles off`, or `particles: false` in an fx config. Under PSX the quads snap to
the scene pixel grid and size to whole pixels, and `soft` shapes step in rings. Soft particles (a depth texture, E7) are not
done.

## Game defaults (Phase 8)

`"client": { "fx": { "quality": "auto" } }` in `game.json` gives every room auto quality with the default strengths, and rooms
with their own `fx` layer theirs on top. **A room `fx` that names a look must also set `quality`**: `"fx": "lush"` alone would
set the tier to `high` and switch auto off for that room (a look sets `quality` first, then the rest of the same input may
override it). Room `fx` cannot carry emitters; particles hang on objects.

`?fxanim=0|off` (`::fx anim off`, `anim: false` in an fx config, `FxConfig.anim.enabled`) clears the always-on animation bit, so
shimmer, flow and the pulse breathing draw as their static stock look (a pulse sits at full emissive).

## Procedural water (Phase 3)

Authored `water` and `puddle` floors (flat-colour overlays, no texture) get animated water under fx with no content change
and no texture assets. The render-data worker tags the tiles whose overlay colour is the palette's water or puddle
(`render/vfx/waterFloors.ts`, a test keeps the two colours in step with `FLOORS`) in the per-square water mask's alpha
byte, in the range 1..127 that the stock shader reads as "not water, depth 0", with an edge-distance level. Only
`fx-water.glsl` (under `#ifdef VFX`) reads it, so with fx off nothing changes and no cache or content file is touched. A
pixel is painted as water when it is on a tagged tile and is a flat, opaque, teal surface (so the waterfall sheet, rocks
and the underlay sliver of a cut overlay tile are left alone).

The look: two or three drifting sine wave layers for the surface normal, a glint from `u_fxLight`, the room's sky colour at
glancing angles, a deeper colour toward the middle of the pool, foam along the shore and the falls, and rings that radiate
from the bases of waterfalls (the mist emitters, `u_fxRipples`; without a falls above it a pool gets no rings). Tier: `low`
one wave layer, no ripples or foam; `medium` two layers, ripples and foam; `high` three layers and sparkle. Under PSX the
pattern moves in 1/8 tile cells and the glint, depth and foam are quantised. Off switches: `?fxwater=0` (also `off`, or a 0..1
strength that fades the effect), `::fx water off`, `water: false` in an fx config. No vertex wave: pool tiles share their
vertices with the shore and the stepping stones, and a displaced surface would open cracks or z-fight for no gain over the
normals.

## Interactive environment (Phase 5)

Moving players and NPCs near the controlled player ripple the water, bend the foliage and kick up dust. It is derived only
from positions the client already renders (`playerEcs`, `npcEcs`): no server, protocol, content or cache change, and nothing
to author. `render/vfx/interactive.ts` tracks nearby actors (same level, overworld, within 24 tiles, 64 tracked at most)
and packs up to 16 into `u_fxInfluencers[i] = (x tiles, z tiles, radius, strength)`, nearest to the controlled player first.
An actor's strength follows its recent motion: it ramps to 1 in 0.2 s, holds 0.15 s after the last movement, then falls to
zero in 0.8 s. **A standing actor has no strength**, so an idle scene writes all-zero slots and draws exactly as it did
without the feature (a scene with an idle controlled player stays pixel-identical). Gathering costs a few
microseconds per frame and allocates nothing (profiler phase `vfx:influencers`).

* **Water ripples** (`fx-water.glsl`, `fxInfluencerSlope`): rings expand around each influencer that stands on a tagged
  authored water tile, added to the surface slope, and the crest breaks into foam (chunky white arcs under PSX). Fragment
  shading only, so picking is untouched.
* **Foliage bend** (`fx-sway.glsl`, `fxBend`): draws with `fx.effect: "sway"` are pushed away from nearby influencers, falling
  off with distance and growing with height above the model's base (roots do not move). At most 0.22 tile, and the sum with
  the wind sway is clamped to a quarter tile (`FX_OFFSET_MAX_TILES`), the picking bound.
* **Footstep puffs**: when a moving actor enters a new tile (at most one per 0.14 s per actor) its position and time go
  into a 24 entry ring buffer (`FootstepHistory`, preallocated). Each live entry is a one-shot `dust` emitter in the particle
  planner: closed form from (seed, slot, time since the footstep), so there is no per-particle state. They draw over the
  ground in the same pass and share the tier particle budget (nearest first).

Tiers: `low` none; `medium` ripples and bend; `high` adds the puffs (they need `particles` on too). Off switches:
`?fxinteractive=0` (also `off`, or a 0..1 strength that scales ripple and bend strength and the number of puff particles),
`::fx interactive off`, `interactive: false` in an fx config; the default is on wherever fx is on at `medium` or above. The
effect bit is 16 in `u_fxFlags.y`. Dev handle: `window.__fxInject([x, z, radius, strength])` pins an extra influencer (null clears
it) and `window.__fxParticles().interactive` lists the live ones.

## Actor glow

A player's own body can glow emissively in a colour a game module chooses.

* **API** (`apps/client/render/vfx/actorFx.ts`, pure, no GL): `setActorGlow(kind: "player" | "npc", serverId, rgb | undefined,
  amount = 1, periodSeconds = 3)` starts, updates or (rgb `undefined`) ends a glow; `clearActorGlows()` drops all. `rgb` is
  0xRRGGBB, `amount` 0..1, the period is the breathing cycle (use a value from `FX_PERIODS` so it divides 3600 s). Keyed by
  server id. Only "player" is drawn; the "npc" kind is reserved (TODO: the npc renderer does not read the registry yet).
* **Drawing**: `PlayerRenderer.bindActorGlow` runs before each per-player draw (opaque and alpha passes), looks the slot's ECS
  index up (`getServerIdForIndex`) and sets `u_fxActor` = (rgb, amount) and `u_fxActorB` = (period, phase). Phase is a hash of
  the server id, so neighbours do not breathe together. Nothing happens when fx is not loaded (the shader has no such
  uniform) and the per-actor data texture is untouched. `player.frag.glsl` calls `fxActorShade` (fx-material.glsl) under
  `#ifdef VFX`: the loc emissive idea (lerp toward the glow colour, shading relief kept, environment tint bypassed by the
  amount, HDR energy for bloom) tuned for a whole body: 95 % of the surface is replaced at most, the body's own hue is
  dropped for its brightness (a green body would otherwise turn honey to lemon and the sea to aqua) and only a little
  HDR energy (up to 1.3x) is added, because a body is a lot of lit surface. A gentle breathing (75 to 100 % of the amount)
  runs when the animation bit is on. It needs the emissive effect on (`::fx emissive`); amount 0 is an exact pass-through.
  The loc path of `fxShade` is untouched (not refactored into a shared helper), so loc output is bit-identical.

## Quality tiers, auto quality, HDR and the Effects setting (Phase 7)

**Tiers.** `off`, `low`, `medium`, `high` (what each draws and its budgets: bloom mips, particle counts, sway, ripples and
puffs, see the sections above). A room's `quality` may also be `auto`; so may `client.fx`, `?fxquality=`, localStorage
and `::fx`.

**Auto** (`quality: "auto"`, `?fxquality=auto`, `::fx quality auto`) picks the live tier from measured GPU frame time
(`apps/client/render/vfx/autoTier.ts`; every number is in `AUTO_PRESET`):

* It starts at `medium`, or `low` on cheap capability signals (a max texture size under 8192, or a drawing buffer over
  8.3 Mpx). Never `high` at the start, never keyed on a GPU brand or renderer string.
* The budget is 72 % of the display refresh interval, clamped to 8..14 ms (12 ms at 60 Hz). It steps down one tier when
  the p95 of the last 3 s is over the budget and the median is above 80 % of it (sustained load, not a one-second hitch),
  and up one tier when the p95 of the last 12 s is under 65 % of it. At most one change per 10 s (the start counts, so the
  first decision comes after 10 s); a step down within 60 s of a step up doubles the next up window (to 8x).
* The ceiling is `autoCeiling` (`?fxceiling=low|medium|high`, `::fx ceiling ...`, default `high`); the floor is `low`:
  auto never turns effects off.
* The sample is the whole-frame GPU timer query (`EXT_disjoint_timer_query_webgl2`, one query at a time; results are read
  when they arrive, never waited for; the per-pass bench timer never feeds it). With no GPU timer it uses the frame delta instead, which is capped by the refresh
  rate, so it can only show missed refreshes: it steps down above 1.3x the refresh interval and needs 30 s of
  under 1.08x to step up. Frames over 250 ms (a backgrounded tab) are ignored.
* **An explicit tier disables auto entirely** (`?fxquality=high`, `?fx=lush`, `::fx quality low`, a look): the setting is no
  longer `auto`, so the controller's reports change nothing. The screenshot harness pins `fx=lush`.
* A tier change costs one bloom re-allocation (keyed on tier and size, the old textures are freed first); no shader is
  recompiled (the tier is a uniform), and fx off is untouched.
* The engine default stays `off` (fx is opt-in per page and the fx-off gate depends on it). Auto is the recommended
  setting: the Effects setting below labels it so, and a deployment can make it the default with
  `"client": { "fx": { "quality": "auto" } }` in game.json. Debug handle: `window.__fxAuto()` (tier, ceiling, change
  history with reasons, the last sample and its source).

**HDR** (`hdr: "off" | "on" | "auto"`, `?fxhdr=on|off|auto`, `::fx hdr on`, default `off`). With HDR on and
`EXT_color_buffer_float` present, the scene renders into RGBA16F (renderbuffer and frame texture), the bloom chain is
RGBA16F, emissive surfaces carry up to 2.5x energy (`FX_BIT_HDR`, bit 128 of `u_fxFlags.y`, appended `#ifdef VFX`
blocks; the stock final clamp is unchanged and the lifted copy only runs when the bit is set), and the bright-pass
threshold is lifted by `HDR_THRESHOLD_LIFT` (0.25). Before the present, `vfxResolve` maps the float frame to 8 bits
(`post/hdrResolve.ts`): the identity up to 0.8, then an exponential shoulder on the brightest channel into 0.8..1, so
nothing an LDR frame could show changes and the extra range rolls off instead of clipping. Overlays (hitsplats, text)
draw into the float frame before the resolve. Without the capability `on` degrades silently to LDR; `auto` means on
when the capability exists and the quality setting is `high` or `auto`. Changing it at runtime rebuilds the scene and frame
targets on the next frame. Under PSX the bloom composite still samples once per low-resolution scene pixel and the
resolve is a 1:1 `texelFetch`, so the pixel grid is untouched.

**The Effects setting** (a game's settings panel, "Effects": Off, Low, High, Auto (recommended); Medium appears only when the
current tier is `medium`). It writes `{ quality: <option> }` through `setFx`, the same localStorage layer (`fx:config`) as
`::fx`, so `::fx` (highest layer) and the URL still work as documented; choosing it replaces earlier `::fx` field tweaks
(the last command wins). On a page that did not load the effect shaders, choosing anything but Off reloads the page, as
`::fx on` does.

Off switches and gates: unchanged (`hdr` is off by default, so `fx=lush` against `baselines-fx` stays exact); the HDR look
is reviewed with `--query "fx=lush&fxhdr=on"` into a separate directory, not as a baseline.
