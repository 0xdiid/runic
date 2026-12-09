# Renderer VFX audit

This document asks how to turn Runic's WebGL renderer into a visual-effects platform without replacing it. The targets are procedural animated water, emissive materials and bloom, GPU particles, animated shader materials, and interactive environmental effects.

It is an audit and plan only: no renderer code has changed. Paths are relative to `apps/client/` unless noted. Line numbers are from branch `renderer-vfx` (from `third-place`, October 2026) and will drift.

**Summary.** The renderer is better prepared for this than it looks.
- **The scene already renders offscreen.** It draws into its own framebuffer and reaches the canvas through a full-screen pass. Post-processing can therefore hook in without touching any 3D pass.
- **A material table already exists.** It is per texture, with spare bytes. The water shader is a working example of a material that switches on custom shading.
- **The PSX look is a template.** It is a complete, data-driven precedent for look presets: a compile-time define, appended uniforms, named looks in `game.json`, URL overrides and a chat command.

The real constraints are:
- **WebGL 2 only:** there is no WebGL 1 path today.
- **The vertex format is full:** zero spare bits.
- **Picking runs on the CPU** against undisplaced meshes.
- **Transparent faces write depth.**
- **Shaders can't read scene depth:** it lives in a renderbuffer.
- **Hand-duplicated layouts:** the scene uniform block and the per-draw texture bindings are each copied by hand into many places.

---

## 1. Renderer architecture map

### Context and platform
- **Library:** PicoGL 0.17, from `render/render/init/core.ts:34`, `PicoGL.createApp(host.canvas)`. PicoGL requests `webgl2` with default context attributes.
- **WebGL 2 only.** Every shader is `#version 300 es`, and `picogl/PicoTexture.ts:47` throws "Only WebGL2 is supported". The shaders use `texelFetch`, UBOs, integer and array samplers, `flat` varyings and `uint` arithmetic throughout. There is no WebGL 1 fallback, and adding one would mean a second renderer.
- **Extensions:**
  - `WEBGL_multi_draw` (`core.ts:60`) is optional. Safari is forced to single draws, and `DrawBackend.ts` hides the difference.
  - `WEBGL_provoking_vertex` is optional. Flat varyings assume first-vertex provoking.
  - `EXT_float_blend` is requested but unused.
  - Anisotropic filtering is clamped to what the GPU supports.
  - PicoGL itself requests `EXT_color_buffer_float`, `OES_texture_float_linear`, `KHR_parallel_shader_compile` and the disjoint timer query. **Nothing in Runic checks the float-render-target result**, so HDR targets would need an explicit check.

### Shaders and programs
- **Source assembly is at build time.** A Vite plugin expands `#include "…"` (`tooling/vite-plugins.mjs:10-20`). Defines (`MULTI_DRAW`, `DISCARD_ALPHA`, `PSX`) are spliced after `#version` by `shaders/ShaderUtil.ts`.
- **Programs** are created in one async batch at boot (`render/render/init/shaders.ts:45`):

  | Program | Draws |
  |---|---|
  | main, opaque and alpha-cutout | terrain and locs |
  | npc ×2 | NPCs |
  | player ×2 | players, with a stripped copy of `main.frag` |
  | projectile ×2 | projectiles and spot anims |
  | frame | plain blit |
  | frame-fxaa | FXAA; separate and guarded, since it fails to link on some iOS |
  | hover-line, hitsplat, ui-tabs | inline GLSL |

  Variants are fixed at boot, and there is no hot recompile. Flipping a define, as PSX does, means a reload.
- **The vertex format is one `uvec3` per vertex (12 bytes)**, packed in `render/buffer/VertexBuffer.ts:51-67` and decoded in `shaders/includes/vertex.glsl`. It holds 15-bit x, y and z, 11-bit packed UVs, a 16-bit HSL (which for textured faces holds 7-bit lightness plus 9 texture-id bits), 8-bit alpha, a 3-bit face priority and a 10th texture-id bit. **All 96 bits are used.**
- **Per-model data** lives in a "model info" texture (`usampler2D`, one texel per draw). It holds tile position, plane, contour mode, priority, cull level and height in `.r`, `.g` and `.b` (`main.vert.glsl:71-76`). **`.a` is unused**, a free 32-bit word per draw.
- **The scene uniform block** is `SceneUniforms`, a std140 UBO in `shaders/includes/scene-uniforms.glsl`. It holds the three matrices, sky colour, scene HSL override, camera and player position, render distance, fog depth, `u_currentTime`, brightness, colour banding, the texture-animation mode, fog colour and environment tint. Four more vec4s follow under `#ifdef PSX`. Values are written by index each frame in `render/render/frame/render.ts:~504-523`.

### Textures and materials
- **Texture storage.** All OSRS textures sit in one `TEXTURE_2D_ARRAY` of 128×128 layers, with up to 1024 layers and mipmaps (`render/textures/array.ts`). Layer 0 is white, for untextured faces. Every sample uses a −2.0 LOD bias and a `.bgra` swizzle (`main.frag.glsl:280`).
- **Material table.** `u_textureMaterials` is an `RGBA8I` texture with 6 rows per texture layer (`render/textures/materials.ts`, decoded by `getMaterial()` in `shaders/includes/material.glsl`). The rows hold:
  - UV scroll (animU and animV), alpha cutoff, frame count and anim speed;
  - a flags byte, where bit 0 marks water;
  - water flags, surface and depth colours, normal and specular strength, and foam colour.

  Free capacity: row 1 `.a`, row 5 `.a`, flag bits 1–7, and water-flag bits 2–7. More rows only cost a constant bump (`MATERIAL_TEXTURE_ROWS`, `constants.ts:7`).
- **Texture animation.** UV scrolling runs in the vertex shader from `u_currentTime` (`main.vert.glsl:91-97`). Frame-cycling is plumbed into the fragment shader, but every frame count is set to 1 (`textures/setup.ts:27`), so it is inert.

### Existing water
Water is not a separate pass. It is a branch in `main.frag.glsl:323-332`, taken when:
1. the texture's material has the water flag, which is set for `KNOWN_WATER_TEXTURE_IDS` 1, 25, 91, 208 and 130–189 (`render/water/WaterTextureIds.ts`); **and**
2. the per-square water mask says this tile is water.

`shadeWater()` (`main.frag.glsl:160-274`) samples:
- two scrolling normal maps,
- a flow map,
- a foam mask,
- fresnel,
- specular,
- a sky term,
- a synthetic seabed with caustics.

Its time is periodic (`mod(time, duration)`), so it is float-safe. There is no vertex displacement: the waves are all in the normals. The lighting constants are hard-coded for a daytime overworld (`main.frag.glsl:50-62`).

**This matters for authored floors.** A game's authored floors (`water`, `puddle`) are flat-colour overlays with no texture, so they never reach this shader today.

### Geometry and draw organisation
- **Per map square,** a worker (`render/loader/SdMapDataLoader.ts`) builds `SceneBuffer`s:
  - terrain, mutable locs, doors and an NPC bundle;
  - each recorded in 8 variants: {opaque, alpha} × {full, LOD} × {normal, interact}, where the interact variants are unused (`render2.ts:51`);
  - models merged per {transparent, LOD, level, priority, cull level}.

  Buffers are static. Animated locs swap which index range is drawn (`render/render/draw2.ts:351-385`); they do not re-upload.
- **Actors** use baked per-frame geometry, with no GPU skinning. Position, rotation and HSL come from a shared `RGBA16UI` actor-data texture that is rebuilt each frame. Players re-upload their own geometry. Players, projectiles and spot anims are one draw each.
- **Multi-draw** is one GL call per square per pass. Without it (Safari), there is one call per range.

### Frame structure (`render/render/frame/render.ts`)
1. Bind the **scene framebuffer**: `RGBA8` colour and `DEPTH_COMPONENT24` depth, both **renderbuffers**, sized to canvas × scene scale (`render/render/init/framebuffers.ts`). MSAA is off by default.
2. Tick: loc animation by client cycle, actor ECS and actor data.
3. Clear, then the UBO write.
4. **Opaque:** map squares near to far (terrain, locs, ground items, doors), then actors (NPCs, players, opaque spot anims and projectiles).
5. **Alpha:** map squares far to near, then NPC alpha, then player alpha. Blending is `SRC_ALPHA, ONE_MINUS_SRC_ALPHA`, and **depth writes stay on**.
6. `ToSceneFramebuffer` overlays: tile markers, drawn with depth.
7. **Blit** the scene to `textureFramebuffer`, an app-sized `RGBA8` texture. The filter is linear, or nearest for PSX (`render.ts:634`).
8. `ToFrameTexture` overlays: overhead text and the click cross.
9. **Present:** a full-screen quad samples `textureFramebuffer` with `frame` or `frame-fxaa` into the default framebuffer (`render.ts:1192-1210`).
10. `PostPresent` overlays: hover outlines, hitsplats, health bars, paths and widgets, drawn on the canvas.

The scene is never drawn straight to the canvas.

### Depth, transparency and priority
- **Depth range.** 24-bit depth with near 0.1 and far 4096, and `LEQUAL`.
- **Face priority is a view-space z bias, not a sort.** Terrain and locs use 0.001 per step (`main.vert.glsl:145-165`), which is below depth precision at mid range. Actors use 0.015 per layer (`includes/priority-depth.glsl`).
- **Alpha is unsorted within a square.** Alpha faces also write depth, which is the classic OSRS behaviour. Anything translucent drawn afterwards is occluded by glass and water in front of it.

### Picking and interaction
- **Picking is all CPU.**
  - The ray is unprojected from canvas space (`render/render/interact/menu2.ts:51-91`).
  - It is tested against map AABBs, a tile DDA, loc triangles (Möller–Trumbore against the static mesh at animation frame −1), and NPC and player boxes (`game/scene/SceneRaycaster.ts`).
  - The hover tile comes from CPU terrain triangles (`render/terrain/pick.ts`).
  - Nothing reads pixels, colour IDs or depth.
- **Effects never break picking, but displacement makes it drift.** A displaced mesh is picked and outlined at its rest pose.
- **Two things to keep in step with the CPU:**
  - **Fog:** the raycaster copies the shader's fog cut-off (`SceneRaycaster.ts:266-368`), so fog changes must change both.
  - **Displacement:** ship bobbing is the precedent for keeping a GPU transform in sync. The raycaster inverse-transforms the ray (`getWorldEntityAdjustedRay`).
- **Hover outlines** rasterise CPU triangles into their own mask (`ui/devoverlay/InteractHighlightOverlay.ts`), so bloom and colour grading can't touch them as long as the effects run before the `PostPresent` overlays.

### Timing
- **Render loop.** `requestAnimationFrame` drives it (`game/render/Renderer.ts:169`), with a pacing limiter (120–240 fps by default).
- **Client cycle.** A separate `setTimeout` loop runs 20 ms client cycles (`game/OsrsClient.ts:5310-5360`). The 600 ms server tick reaches the renderer as `clientTickPhase` in [0, 1].
- **Animation timing.** Loc and NPC animation step in whole client cycles. Spot anims use `performance.now()`.
- **Shader clock.** The only clock in shaders is `u_currentTime`: page uptime in seconds, as a float32. It loses precision after hours, so anything like `sin(t·k)` drifts. Water avoids this by wrapping.

### Settings and data paths
- **`game.json` reaches the client at build time.** Vite inlines it as `__RUNIC_GAME__` (`apps/client/vite.config.mjs:9-20`, `config/gameConfig.ts:41`). The client never fetches it at runtime, and `/game/` serves only whitelisted art.
- **`client.render`** (`render/RenderSettings.ts`) is the validated look contract: sky, fog, draw distance, brightness, filtering and lighting. It has a unit test.
- **`client.environments`** holds per-region sky, fog and tint (`render/EnvironmentRegions.ts`). It is generated from each room's `outdoor` block by the game's asset script, and applied per frame from the player's tile with no blending.
- **PSX** (`render/psx/psx.ts`) is the full preset precedent:
  - named looks (`PSX_LOOKS`) chosen by `game.json client.psx`;
  - `?psx=` URL and per-field overrides, plus `localStorage`;
  - `::psx` chat, a dev panel, and JSON preset import and export;
  - a compile-time define, so the uniform block keeps its stock size when off;
  - live per-frame uniforms.
- **World builder to client.**
  - **Authored data:** the world-authoring `LibraryObject` holds mesh, shapes, `ambient`, `contrast` and other fields. The game's asset script writes them into cache records (model, loc def, overlay and underlay as `{id, rgb}` only), and `scripts/ensure-cache.ts` builds the cache.
  - **Loc `params` (opcode 249)** is decoded by the client (`LocType.ts:554`) and the engine (`engine/kit-cache/src/loc.rs:160`), but the JS `encodeLocDef` doesn't write it yet.
  - **Overlay `texture`** is supported by the cache builder (`engine/kit-cache/src/build.rs:211-221`).
  - **Studio** previews with its own three.js scene (`apps/studio`), not with this renderer.

### Performance and testing today
- **Profiler.** `render/PerformanceProfiler.ts` (`window.profiler`) records CPU phases, GPU time from the timer query, draw and triangle gauges, and FPS history.
- **Quality profiles.** `desktop`, `mobile-touch` and `ios-safari` set scene scale, FXAA and render-distance caps. A frame-pressure policy exists (`RenderDistancePolicy.ts`) but has no caller.
- **Unit tests.** 119 client test files run under Node without WebGL. These include picking, render-settings, environment-region and scene-alpha tests.
- **No visual regression.** There are no screenshot baselines. Playwright scripts only write PNGs.

---

## 2. Recommended extension points

Ordered by how little they disturb.

| # | Extension point | Where | Use it for |
|---|---|---|---|
| E1 | **Post chain between blit and present** | after `render.ts:648`, before the present at `:1192`; replace `textureFramebuffer.colorAttachments[0]` at `:1204/:1207` with the chain's output | bloom, colour grade, vignette, tone map. No 3D pass changes. |
| E2 | **Material effect id** | `RGBA8I` material table: an `effect` byte in row 1 `.a`, params in a new row 6; decode in `getMaterial()`; branch next to the water branch in `main.frag.glsl:323` | emissive textures, shimmer, lava, animated materials, per OSRS texture id |
| E3 | **Per-draw effect word** | model-info texture `.a` (unused), written where `SceneBuffer` builds model info (`buffer/SceneBuffer.ts:726-761`) | per-placement effects: one loc glows, one tree sways, an interacted loc pulses |
| E4 | **Appended UBO tail, define-gated** | end of `SceneUniforms`, after the PSX block, under `#ifdef VFX` | wrapped time, wind, ripple sources, global fx params. The PSX pattern keeps the stock size when off. |
| E5 | **Particle pass** | after the alpha passes (`render.ts` after step 5), before `drawSceneTileOverlays` | GPU particles: depth test on, depth write off, additive or premultiplied blending |
| E6 | **Water texture on authored floors** | give `water` and `puddle` in `FLOOR_TYPES` a known water texture id and emit it in `overlay.json` (`build.rs` supports `texture`) | brings authored ponds and pools into the existing `shadeWater()` at no shader cost |
| E7 | **Readable depth** | after the opaque passes, blit depth into a `DEPTH_COMPONENT24` *texture* (`NEAREST`, same size); no change to the scene FBO | soft particles, shoreline foam, fog and haze in post |
| E8 | **Preset config** | `game.json client.fx`, validated like `RenderConfig`; per-region `fx` added to the `environments[]` the asset script already emits | data-driven looks per game and per room |
| E9 | **Per-object authoring hint** | `fx` field on `LibraryObject`, encoded as loc `params` (opcode 249) | the world builder marks a glow cap as emissive or a palm as swaying; nothing compiled in |

Not recommended:
- **Per-face data in the vertex.** There are no spare bits, and it breaks vertex de-duplication (`VertexBuffer.ts:70`).
- **A separate program per effect.** Draw ranges, `DrawBackend` variants and draw-call lists would all multiply.
- **Effects in the `PostPresent` overlays.** They would bloom the UI.

---

## 3. Compatibility risks

| Risk | Impact | Mitigation |
|---|---|---|
| **WebGL 2 only**, no WebGL 1 path | "Prefer WebGL 1" is not achievable without a second renderer | Treat WebGL 2 as the baseline (about 97% of browsers). Degrade by turning *effects* off, not by changing API. Write effects without float targets or extensions where possible. |
| **`EXT_color_buffer_float` never checked** | HDR or half-float targets fail on some mobile GPUs | Check `PicoGL.WEBGL_INFO.FLOAT_RENDER_TARGETS`. Fall back to LDR bloom (threshold in `RGBA8`). |
| **Vertex format full** | no room for per-face effect data | Use the material table (E2) and the model-info `.a` (E3). |
| **`SceneUniforms` layout hand-copied in five places** (glsl, `core.ts`, the indices in `render.ts`, inline strings in `shaders.ts:57,62`, `InteractHighlightOverlay.ts:~48`) | inserting a member silently corrupts other programs | Only ever append, under a define, after the PSX tail. Better: generate the CPU list and the inline copies from one table (phase 0). |
| **Per-draw texture bindings duplicated** in about 8 blocks in `WebGLMapSquare.ts` | a new sampler is easy to miss in one path, which gives a black or garbage draw | Factor out one `bindSceneTextures(drawCall)` helper before adding samplers. Watch `MAX_TEXTURE_IMAGE_UNITS`. |
| **`player.frag.glsl` is a separate stripped fragment shader** | material effects don't reach players, and it lacks the `textureId == 0` guard | Move material shading into an include used by both, or decide that players stay vanilla. |
| **CPU picking uses undisplaced, frame −1 meshes**, and the CPU copies the fog cut-off | swaying or waving geometry is picked and outlined at rest, and tile markers float over displaced water | Cap displacement amplitude (foliage tips under about a quarter tile, water under about 8 units). For anything larger, mirror the function on the CPU, as ship bobbing does. |
| **Alpha writes depth; alpha is unsorted** | particles behind glass and water vanish, and translucent particles composite in draw order | Draw particles after all alpha. Use additive or premultiplied blending, with sorting per emitter where needed. |
| **Priority bias below depth precision** | new decals and foam layers z-fight | Don't rely on tiny z offsets. Use polygon offset or draw-order passes. |
| **`u_currentTime` is unwrapped float32 seconds** | shimmer and waves stutter after long sessions | Add wrapped clocks to the VFX UBO tail (e.g. `t mod 3600` plus the client cycle and tick phase). Write every effect periodically. |
| **Fog and tint applied last, then PSX quantise** (`main.frag.glsl:337-340`) | emissive gets fogged and tinted, and bloom sees PSX dither | Write emissive *before* the fog mix, scaled by fog, so distant glows fade. Run bloom on the pre-dither colour, or accept the dithered look as the aesthetic. |
| **Scene vs frame resolution differ** (scene scale, PSX low-res, blit to app size) | a post chain after the blit runs at app resolution | Run bloom at half app resolution. For PSX, consider a post chain at scene resolution *before* the blit, so it pixelates with the world. |
| **MSAA + scaled blit** | `blitFramebuffer` from a multisampled buffer can't resize (`INVALID_OPERATION`, inferred from the spec) | MSAA is off by default. Resolve first if it is ever enabled with scale ≠ 1. |
| **Boot-time defines** | toggling an effect *class* needs a reload | Compile `VFX` in whenever any effect is enabled in config. Toggle individual effects through uniforms at runtime, and only the class at reload. |
| **`game.json` is build-time** | preset edits need a dev-server restart, and the studio live preview digest won't see a new `fx` field | Add `client.fx` and `environments[].fx` to the digest in `packages/world-authoring/src/scene.ts`. Keep runtime tuning in a dev panel, like PSX. |
| **Studio previews with three.js** | authors won't see effects in Studio | Give the `fx` hint a Studio badge or approximate preview. Full parity is out of scope. |
| **Global GL state leaks between passes** (blend and depth mask left set) | a new pass alters the next pass | Every new pass sets and restores its own state. Add an assertion helper in dev builds. |
| **Asset compatibility** | — | Nothing proposed changes cache formats, model decoding or texture data. Effects are keyed by existing texture ids, existing loc params and new optional config. A cache without fx data renders exactly as today. |

---

## 4. Minimal shader material interface

The goal is one small, data-driven contract that covers emissive, animated and water-like materials, without new programs.

### Data (CPU)

```ts
// render/vfx/materials.ts (new)
export type FxMaterial = {
    /** which branch in main.frag; 0 = vanilla (the default for every texture) */
    effect: "none" | "emissive" | "pulse" | "scroll" | "shimmer" | "water";
    /** 0..1; how much of the colour bypasses lighting and feeds bloom */
    emissive?: number;
    /** effect-specific, 0..1 each */
    p0?: number; p1?: number; p2?: number;
    /** seconds; every effect is periodic over this, so time stays float-safe */
    period?: number;
};
/** keyed by OSRS texture id (as WaterTextureIds is); merged from code defaults and game.json client.fx.materials */
export type FxMaterialTable = Record<number, FxMaterial>;
```

Each entry packs into the existing `RGBA8I` table:
- the effect enum goes in row 1 `.a`;
- emissive, p0, p1 and p2 go in a new row 6;
- the period goes in row 4 `.a`, already the "duration" column used by water.

Untouched textures write zeros, which is the vanilla path.

### Per placement (CPU)

The model-info `.a` word holds:

| Bits | Field |
|---|---|
| 0–7 | an fx override index into a small `FxInstance` table (0 = none) |
| 8–15 | an emissive boost |
| 16–23 | a phase offset, so neighbouring glow caps don't pulse in sync |
| 24–31 | reserved |

This is written from loc `params` at map build, so authored per-object hints (E9) reach the GPU without new buffers.

### Shader (GLSL)

```glsl
// shaders/includes/fx-material.glsl (new, included by main.frag and player.frag under #ifdef VFX)
struct FxSurface { vec3 albedo; float alpha; vec3 emissive; };

FxSurface fxShade(Material m, uint instanceWord, vec3 albedo, float alpha, vec2 uv, vec3 worldPos);
// switch (m.fxEffect) { case FX_EMISSIVE: ...; case FX_PULSE: ...; case FX_SHIMMER: ...; default: passthrough }
// Time is always fxTime(m.period) = mod(u_fxTime, period) / period, so it is periodic and float-safe.
```

Rules for every effect:
1. **Vanilla stays vanilla.** Effect 0 is a pure passthrough, and with `VFX` undefined the include compiles to nothing.
2. **Emissive is added before the fog mix and multiplied by the fog factor.** Glows fade into fog the way OSRS geometry does.
3. **No new texture samples** unless the effect needs them. Effects use the bound `u_textures` with the same −2.0 bias and `.bgra` swizzle, plus at most one extra sampler from a shared `u_fxTextures` array, analogous to `u_waterTextures`.
4. **Vertex effects stay small:** sway amplitude is capped, and anything larger is mirrored on the CPU for picking.
5. **Emissive output.** With MRT available, emissive goes to a second colour attachment (location 1). Otherwise the bloom threshold pass extracts it from luminance. The material interface is the same either way.

---

## 5. Proposed post-processing architecture

```
scene FBO (RGBA8 or RGBA16F, + emissive attachment when MRT) ──blit──▶ frame texture (app size)
                                                                 │
                                       ┌─────────────────────────┘
                                       ▼
                      PostChain.run(input) → output texture
                        ├─ bright/emissive extract   (½ res)
                        ├─ blur down/up chain        (¼, ⅛ … dual-filter, 4-5 levels)
                        ├─ composite: bloom + grade + vignette (+ optional tone map)
                        └─ (later) depth-aware: haze, shoreline, DOF using E7 depth texture
                                       │
                                       ▼
            ToFrameTexture overlays (overhead text, click cross), drawn on the output
                                       ▼
                     present: frame / frame-fxaa samples the chain's output
                                       ▼
                     PostPresent overlays (outlines, hitsplats, widgets): never post-processed
```

- **`PostChain`** (new, in `render/vfx/post/`) owns its targets, rebuilding them on resize alongside `initFramebuffer`. It holds an ordered list of `PostPass { id, enabled(settings), resolutionScale, run(ctx) }`.
- Every pass sets its own GL state (blend, depth and viewport) and restores it.
- **Overlay order.** The chain runs *before* `ToFrameTexture` overlays, so overhead text stays crisp. Moving the `ToFrameTexture` draw from before the present to after the chain is one call move.
- **PSX.** When PSX is on, the composite runs at scene resolution before the nearest-filter blit, so bloom pixelates with the world. Otherwise it runs after the blit at app resolution.
- **LDR first.** Phase 1 bloom works on `RGBA8`, with threshold plus emissive mask. HDR (`RGBA16F` scene colour) is opt-in when `FLOAT_RENDER_TARGETS` is true, and buys softer, more physical highlights.
- **Zero cost when off.** If no post pass is enabled, present samples the frame texture exactly as today, with no extra targets allocated.
- **Profiler.** Each pass gets a `profiler.startPhase("post:<id>")` and appears in the GPU timer.

### Presets

The presets are data-driven, with the same precedence as PSX: code defaults < `game.json` < per-region < URL < localStorage < `::fx` chat.

```jsonc
// game.json
"client": {
  "fx": {
    "quality": "auto",                    // off | low | medium | high | auto
    "look": "lush",                       // named preset (FX_LOOKS), like PSX_LOOKS
    "bloom": { "threshold": 0.8, "intensity": 0.6, "radius": 0.7 },
    "materials": { "130": { "effect": "water" }, "61125": { "effect": "pulse", "emissive": 0.9, "period": 4 } },
    "particles": { "budget": 4000 }
  },
  "environments": [ { "bounds": { … }, "sky": "#a8bdb0", "fx": { "look": "humid", "bloom": { "intensity": 0.8 } } } ]
}
```

`resolveFxConfig()` validates this exactly as `resolveRenderSettings()` does, with errors naming `game.json client.fx.<field>` and a unit test. Region `fx` blends over about 1 s when the player crosses a boundary; today environments switch hard. The asset script emits per-room `fx` from a room's optional `fx` block, as it already does for `outdoor`.

---

## 6. Phased implementation plan

Each phase is shippable and ends with the regression gate (section 7) green.

**Phase 0: groundwork (no visible change).**
- Single-source the `SceneUniforms` layout: generate the CPU type list and the inline copies.
- Factor `bindSceneTextures()` out of the duplicated blocks in `WebGLMapSquare.ts`.
- Add the `VFX` define, the appended UBO tail (`u_fxTime` wrapped, the client cycle, the tick phase, wind) and `fxAvailable()`, mirroring `psxAvailable()`.
- Add `client.fx` and its validator, the `FxConfig` type and the `::fx` command (status only).
- Build the screenshot and perf harness (section 7) *before* any effect lands.

**Phase 1: post chain and bloom (LDR).**
- `PostChain` with extract, a dual-filter blur and composite.
- Presets `off` and `soft`.
- The PSX ordering rule (bloom before the blit when PSX is on).

Exit criteria: pixel-identical to today with `fx.quality: off`, and under 1 ms GPU at 1080p on the reference Mac.

**Phase 2: material effects (E2) and emissive.**
- `fx-material.glsl` in `main.frag` and `player.frag`.
- The material table packing, with the `emissive`, `pulse`, `scroll` and `shimmer` effects.
- Emissive into the bloom mask (luminance, or MRT where available).

**Phase 3: water.**
- Wire authored `water` and `puddle` floors to water textures (E6) so they use `shadeWater()`.
- Feed water lighting from the environment (sky, tint and light direction) instead of the hard-coded constants.
- Add an optional *small* vertex wave for water locs, such as the grove waterfall and pool surface, within the picking amplitude cap.
- Add a falling-water material (`scroll` plus foam) for waterfall sheets.

**Phase 4: GPU particles.**
- An instanced billboard program with ring-buffer emitters.
- Simulation is analytic in the vertex shader (position = f(spawn, velocity, age)), so it is WebGL 2 without transform feedback, and stateless and cheap.
- Emitters come from config and from loc params (mist at the falls, fireflies, spores, sparkles on the bell).
- The pass runs after alpha (E5). Particle budgets are set per quality tier.
- Soft particles come with the E7 depth copy, at medium quality and above.

**Phase 5: interactive environment.**
- Per-frame "influencers" go in the UBO tail: up to 16 positions of nearby players and NPCs from `playerEcs` and `npcEcs` (client-only, already readable in the renderer).
- Uses:
  - ripples on water (normal perturbation, with no picking impact);
  - foliage bend (small vertex offset);
  - footstep puffs (particle emitters).
- The simulation is untouched: everything is derived from positions the client already renders.

**Phase 6: builder integration.** (Authoring guide: [VFX-AUTHORING.md](VFX-AUTHORING.md).)
- `fx` on `LibraryObject`, encoded as loc params (opcode 249) in `encodeLocDef`, with a round-trip test.
- Per-room `fx` in `room.json`, flowing to `environments[].fx`.
- A Studio badge or approximate preview.
- Digest `fx` in the studio live preview.

**Phase 7: polish and tiers.**
- Auto quality from measured GPU frame time; the dead `RenderDistancePolicy` is a starting point.
- HDR scene colour where supported.
- A player-facing "Effects: Off / Low / High" setting.

---

## 7. Performance and regression testing strategy

### Visual regression (build first, in phase 0)
- **Harness.** A Playwright script, using the team's `playwright-core` with `--use-angle=metal --enable-gpu --ignore-gpu-blocklist`. It logs in a fixed test account and pins the camera through `window.runic.client`. It captures a set of **reference views**:
  - the Third Place from spawn and from the falls;
  - an OSRS-cache water scene;
  - a night or indoor scene;
  - the PSX look.
- **Determinism.** The renderer clock is frozen through a test hook (`u_fxTime` from a fixed value), and actors are idle.
- **Two gates:**
  1. **Off means identical.** With `fx.quality: off`, every reference view must be pixel-identical (tolerance 0) to the pre-VFX baseline. This is the "preserve the original aesthetic" guarantee, and it runs on every PR.
  2. **On means reviewed.** Effect-on views are compared to their own baselines with a perceptual tolerance (e.g. pixelmatch threshold 0.1, under 0.5% of pixels changed). Updating a baseline is an explicit, reviewed act.
- **Software GL.** A swiftshader run of the same views (`--use-angle=swiftshader`) catches shader compile and link failures on a strict implementation. It is used for "does it compile and draw", not for pixels.

### Unit tests (Node, no GL)
- `resolveFxConfig` validation and precedence, like `render-settings.test.ts`.
- Material table packing round-trip: an `FxMaterial` packed to bytes and decoded by a TS mirror of `getMaterial()`.
- Loc params opcode 249 encode and decode round-trip in world-authoring.
- UBO layout: the generated CPU list matches the GLSL declaration (parse the `.glsl`).
- **Picking invariants.**
  - Existing picking tests must stay green.
  - New tests assert that displacement functions stay within the amplitude cap, or are mirrored on the CPU, for every effect that declares vertex motion.
  - A tile-marker test checks the marker height against a displaced surface.

### Performance
- **Bench script.** A fixed camera fly-through of the reference scenes, about 30 s each.
  - It reads `window.profiler` and records p50 and p95 frame time, GPU time per phase (including each `post:*` and `vfx:*` phase), draw calls and triangles.
  - It writes JSON per run for comparison across commits.
- **Budgets per tier, at 1080p:**

  | Tier | Total VFX GPU | Particles |
  |---|---|---|
  | high | ≤ 2.0 ms | 4000 |
  | medium | ≤ 1.0 ms | 1500 |
  | low | ≤ 0.3 ms | 300; no post chain except optional cheap bloom |

  A PR that exceeds its tier's budget on the reference Mac fails the bench.
- **Graceful degradation.**
  - `quality: auto` starts at medium and steps down when p95 GPU time exceeds budget for a sustained 3 s window. It never steps up mid-session; it picks the tier on the next load.
  - Missing float targets mean LDR bloom. No MRT means luminance-extracted emissive. A failed `VFX` program link means `fx` off, logged once, and the game runs vanilla. This is the same guard FXAA already has.
- **Mobile.** The `ios-safari` and `mobile-touch` profiles default to `low`. The single-draw backend on Safari makes draw count the limit there, so particles must be one instanced draw per emitter batch, never one per particle.

### Process
- Every phase lands behind `fx.quality: off` by default until its gate is green. It is then enabled per game in `game.json`.
- No change touches the server, the engine simulation, cache formats or OSRS asset decoding. A grep check in CI (as `tools/test/client-boundary.test.js` does) can enforce that `render/vfx/` imports nothing from `network/`.
