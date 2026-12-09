# World editor v2 ("room builder" v2): specification

> **Handoff note (2026-10-24).** Kept as history. Paths it names under `docs/research/`, `docs/north-star/`,
> `contracts/` (except `contracts/mvd/deployments/11011.json`), `tools/` (except `tools/cache-build`), the humanoid
> character pipeline and other ADRs were removed in the Runic handoff cleanup and are in the tag
> `archive/pre-runic-handoff-2026-10-24`.

Status: **accepted** 2026-10-21 (ADR 0014; every §10 decision as recommended). Builds on `docs/mvd/ROOM-BUILDER-SPEC.md` (v1, M1–M4
done, `docs/research/room-builder-m3-m4-report.md`) and supersedes its §10 "AI builder" sketch. Clickable
mockup: `docs/mvd/world-editor-v2-mockup.html` (open it in a browser; the "Mockup states" button in the
bottom-left corner jumps to the empty, loading, generation-error and failed-check states).

The owner's request, verbatim:

> "Lets now redesign the world editor ui/ux to make it world class and simple. I want the ability to edit the
> world live as I test play the room. I want the ability to use anthropic console to generate new assets and
> entire rooms with assets. I want live renderings of the assets in the asset viewer. I really want this to be
> simple and beautiful considering that in the future we will use the same uiux for public users to create
> their own rooms."

"Observed" below means read in code or run on this machine on 2026-10-21. "Inference" is marked as such.

## 0. Summary of the recommendations

| Question | Recommendation |
|---|---|
| Live edit while play-testing | **Embed the real client and stream a draft overlay into it.** In Play mode, the editor embeds the runecopy client (MOO mode, `?draft=<slug>`) in an iframe. On every edit, `services/builder` computes the overlay: the room's full desired loc set plus a `host.json` patch. The editor forwards it over `postMessage`, and the client applies it with its existing loc add/remove handlers and partial map-square rebuilds. There is no page reload and no transaction. New models are the one exception: the draft cache is rebuilt (about 2 s observed) and the iframe reloads at the player's position. |
| Live 3D asset rendering | **A small three.js renderer of the source format** (`Mesh`: vertices plus faces in packed HSL) in the editor. It uses one shared offscreen WebGL context for every thumbnail and the client's HSL→RGB table, so colours match. The client's software renderer is kept as an optional "true render" later. |
| AI generation | **Server-side in `services/builder/src/ai/`**, with the key in `~/.runic/anthropic.json` (mode 600). Strict tools: `submit_object` (a primitive DSL, never code), `submit_changes` (the editor's own `Op` list) and `submit_room` (a `room.json` draft plus new objects). The loop is validated by the real `cache-build check`; errors go back to the model for up to 3 repair rounds. The result arrives as a **proposal**, shown as a ghost layer; nothing changes until Accept, which is one undo step. Rooms use `claude-opus-5-5` (≈ $0.45–0.80 per room, ≈ $0.15–0.30 per edit) and assets use `claude-sonnet-5-5` (≈ $0.10–0.20 for three variants). Both models are configurable. |
| UX | **One screen, three modes: Build / Play / Publish.** The game is the canvas, with the library left (live turntable thumbnails), the inspector right, and a **Describe it** bar docked in the stage. A live "Game" picture-in-picture appears in Build. Publish speaks plain language ("safety delay", "stored onchain") and keeps pins, gas and calldata behind "Technical details". The same UI serves public creators later; only server-side capabilities differ. |

## 1. The problem

What exists works (M1–M4: 18/18 service tests, 74/74 editor tests, 19/19 smoke, 14/14 two-editor run, a fork
rehearsal 16/16). It has three gaps:

1. **Editing and playing are two worlds.**
   - The editor is a 2D top-down canvas (`apps/builder/src/canvas/draw.ts`, `BASE_TILE = 36`).
   - "Preview in game" runs `check`, then `build-room`, then a preview cache, then a second client on port 3134 against a private moo-host (`apps/builder/server/preview.ts:1-10`). The client opens in a new tab and is rebuilt on every click.
   - Nothing you change shows up in the game you are walking around in.
2. **Objects can only be authored in code**, in `assets/src/objects/library.ts`. The palette is a list of names with no rendering.
3. **The deploy panel is an engineering panel.** It shows calldata, pins, BundleStore chunks and return exits. This is right for the owner key on Sepolia and wrong for anyone else.

The redesign has to close these gaps without throwing away what is right:
- the service (SIWE, git drafts, the one sequencer with last-writer-wins per tile, live WebSocket);
- the `Op` model (`apps/builder/src/model/ops.ts:11`);
- `cache-build check/build-room/build-world`;
- content-addressed bundles and pins.

## 2. Principles

1. **The game is the canvas.** The room is shown as the game draws it, and play-testing is one keypress away. It is never a separate tab.
2. **Nothing is real until accepted.** AI output, a collaborator's pending batch and a publish all go through *propose → see it in place → accept*. Proposals are a visible layer, not a modal of text.
3. **One loop for every change.** Hand edits, AI edits and collaborator edits are all `Op`s through the same sequencer. Each one is a single undo step and a single history line.
4. **The chain is a publishing detail.** Building and playing never send a transaction. Publish uses plain words, and the technical facts are one click away, never removed.
5. **Mechanism in the engine, policy above it (ADR 0007).** Each of these is a mechanism:
   - the overlay apply in the client;
   - the AI loop;
   - the check;
   - the renderer.

   Each of these is a policy, held in configuration and checked on the server:
   - who may publish;
   - which model is used and how much may be spent;
   - which room source the client reads (chain or draft).

   The public-creator UI is the same UI with a different policy.
6. **Model output is data, never code.** Objects are a primitive DSL interpreted by our generator. Rooms are `room.json`. Edits are `Op`s. Nothing a model writes is executed.
7. **Simple, then deep.** The first screen shows the room, the library and a prompt. Tools, the plan view, walls, exits, technical details and history are progressively disclosed.

## 3. What the code supports today (evidence)

### 3.1 How an object is authored, and how it becomes a cache entry (observed)

1. **Source:**
   - **Primitives.** A TypeScript generator function per object in `assets/src/objects/library.ts` uses the primitives in `assets/src/objects/mesh.ts`: `MeshBuilder.box`, `bevelBox`, `cylinder`, `wallPrism`, `quad`/`quad2` and `panel` with insets.
   - **Units.** RS model units: 1/128 tile, x east, y down (negative is up), z north. One storey is 240.
   - **Colours.** Named entries in `assets/src/objects/palette.ts`, in packed HSL (`packHsl(h 0..63, s 0..7, l 0..127)`).
   - **Construction rules.** No coplanar overlaps and no interpenetrating volumes; these are enforced by `tools/cache-build/src/overlap.ts:109` (`modelOffenders`) and `:186` (`sceneOffenders`).
   - **Budgets.** Each object carries a triangle budget (STYLE.md §2), checked at `library.ts:508-524`.
2. **Mesh:** `MeshBuilder.build()` produces `Mesh = {vertices: [x,y,z][], faces: {a,b,c,color,renderType?,priority?,alpha?}[]}` (`tools/cache-build/src/model.ts:11-31`).
3. **Encoding:** `encodeModelV1(mesh)` (`model.ts:44`) writes RS model format v1, mirroring the client's `ModelData.decodeV1`. `decodeModelV1` (`model.ts:141`) is the round-trip check.
4. **Cache entry:**
   - `build-world` (`tools/cache-build/src/world.ts:1-6`, `:97`) appends each object to the stock rev-237 cache: its model in index 7, its loc definition in index 2 archive 6, and floors in archives 1 and 4.
   - Ids are positional, `FIRST_LOC_ID = FIRST_MODEL_ID = 61000` plus the library index (`bundle.ts:22-23`). That is why the library is **append-only**: reordering it would change every bundle hash.
   - Each room's region files (`terrain.bin`, `locs.bin`) go into index 5. The cache is named by content, `mvd-world-<12 hex>`, and `caches.json` is appended to.

**Rebuild timings** (observed on this machine, output to the scratch directory, not `build/cache`):

| Command | Wall time | Notes |
|---|---|---|
| `cache-build library` | 0.27 s | 27 objects, 6.9 KB of JSON |
| `check office` | 0.88 s | 0.23 s with `--no-overlaps` |
| `build-room office` | 0.79 s | |
| `build-world --rooms office` | **1.9 s** | writes a 209 MB patched cache directory (a copy of the stock cache plus our archives) |

A full world rebuild is therefore cheap. What is expensive is the client picking it up, because a new cache name means a new CacheStorage namespace (§4).

### 3.2 What the client already supports (runecopy-mvd `feat/mvd`, `apps/client`, read-only)

**Boot**
- MOO mode is enabled by `?moo=1` or `VITE_MOO_MODE=1` (`moo/flag.ts:13-27`).
- `installMooMode` sets `window.__moo` and `window.__mooUi` (`moo/index.ts:24`, `:45`).
- Chain reading happens in `moo/shape/WorldIndex.ts:147-165`.
- The cache is chosen by room coverage (`moo/cacheSelect.ts:18-49`, `moo/bundles.ts:354`).
- Bundles are fetched and verified by pin (`moo/bundles.ts:39-59`, `:117-136`, `:202-251`). A bundle carries only `manifest.json` and `host.json`; the geometry is in the patched cache's map files.

**Runtime loc changes: supported**
- Add: `OsrsClient.onLocAddChange` (`game/OsrsClient.ts:6507`) → `render/render/locs.ts:442-483`.
- Delete: `onLocDel` (`OsrsClient.ts:6526` → `locs2.ts:193`).
- Change, move or rotate: `onLocChange` (`OsrsClient.ts:6467` → `locs.ts:193-339`).
- Each schedules a debounced **partial rebuild of the resident map square** in a worker (`locs2.ts:362-379` → `map.ts:227-251` → `streaming2.ts:193`). Collision is rebuilt with it (`rs/scene/SceneBuilder.ts:909`, `:1105`).
- MOO already drives these through its own packets (`moo/bridge/ClientSession.ts:178-213`).
- They are reachable from the page as `window.runic.client.onLoc*` (the client sink, `network/serverConnection/clientSink.ts`).

**Region reload: supported**
- `clearMaps` (`render/render/map.ts:418-441`) drops every map square and re-streams.

**Hot cache swap: not supported**
- Type loaders hold a fixed `Archive` (`rs/config/TypeLoader.ts:87-102`).
- The only path is `OsrsClient.initCache` (`game/OsrsClient.ts:5742-5794`), which re-inits the workers and reruns the loading phases (inference: back through the title flow).
- A same-name rebuild also needs site data cleared.

**Gaps in the client**
- No `postMessage` listener, no dev WebSocket and no draft mode (only audio worklets use `postMessage`).
- MOO walk limits come from the bundle's `host.json` through the private `RoomModel` (`moo/bridge/RoomModel.ts:99`), not from client collision. The bridge's `sessions` and `outbox` are private (`moo/bridge/LocalBridge.ts:86`, `ClientSession.ts:40`).
- The overlay reset is not exposed: `clearSessionCaches` (`render/render/session.ts:194-215`) does not clear `addedLocs`.
- Loc ids must already exist in the loaded cache; LOC_ADD_CHANGE carries 16-bit ids.

**Model rendering**
- The game is WebGL2 (PicoGL, `render/render/init/core.ts:211`).
- A software rasterizer renders a model to a canvas: `ui/model/Model2DRenderer.ts:69`, `:157`, `:170`, with `xan2d/yan2d/zan2d/zoom2d` parameters.
- It needs a `CacheSystem` with the model groups already fetched, and uses global static rasterizer state (`Model2DRenderer.ts:487-495`).
- Colours go through `HSL_RGB_MAP` (`rs/util/ColorUtil.ts:94`).

**Camera and player**
- The camera can be set with `OsrsClient.setCamera` (`game/OsrsClient.ts:7226-7240`).
- The MOO avatar is placed by the bridge with `Avatar.placeAt` (`moo/bridge/Avatars.ts:165-171`).

## 4. Decision 1: live edit while play-testing

### Options

| Option | What it is | Verdict |
|---|---|---|
| A. Draft overlay channel | The service turns the draft into "locs and host data that differ from what the client loaded", and the client applies them in place. | **Chosen, as the mechanism.** The client already has the apply path: §3.2 lists the loc add, delete and change handlers with partial rebuilds and collision. |
| B. Hot cache swap | Rebuild the cache on every edit and swap it into the running client. | **Rejected** as the per-edit path: there is no API for it (`initCache` re-runs loading), a new name means a new CacheStorage namespace, and the 2 s rebuild plus re-fetch is far from "live". Kept only as the "rebase" step for new models (below). |
| C. Iframe and `postMessage` bridge | The editor embeds the client; messages carry commands. | **Chosen, as the transport and the layout.** It gives Play inside the editor, a picture-in-picture in Build, and two-way messages (click in the game → select in the editor). It needs no auth in the client because the editor already holds the SIWE session and the WebSocket. |
| A' Overlay over a direct WebSocket from the client | The client subscribes to `/ws?room=` itself. | Deferred: it needs a read-only playtest token and CORS on the service. It is useful for a phone or a second screen, and is a policy change on the same mechanism (open decision 7). |
| Reload-per-edit | Rebuild and reload the iframe on each edit. | **Rejected:** inference is 5–15 s per edit. |

### The chosen design: embedded client with a draft overlay

1. **Base.**
   - When Play opens (or the picture-in-picture first shows), the service builds the **draft base cache**: `build-world --rooms <live rooms>,<draft> --name draft-<slug>-<hash> --out build/cache/drafts` (≈ 2 s).
   - It serves this cache next to the live one on 3135, under its own `caches.json`, the same way the preview does today.
   - The iframe loads `http://127.0.0.1:3124/?moo=1&draft=<slug>&cache=draft-<slug>-<hash>&parent=<editor origin>`.
2. **Draft room source.**
   - In draft mode the client reads the drafted room's pin and hints from the builder (`GET /api/draft/<slug>/hints`), not the registry log. This is a pluggable room source (`chain | draft`) in `moo/shape/WorldIndex.ts`, which is an ADR 0007 seam.
   - Chat, `look` and walking stay local because intra-room movement is client-side; `go` through an exit is answered locally with "exits work after publish".
   - Nothing is signed or sent.
3. **Overlay.**
   - After every applied op (`store.on("op")`, `services/builder/src/ws.ts:34`), the service computes a `DraftOverlay`: the **full desired loc set** for the room's bounds, plus the `host.json` fields that changed.
   - The desired loc set is computed with the same code as `regionFiles` (`tools/cache-build/src/bundle.ts:89`), without writing files. Ids are `61000 + library index`.
   - The editor receives it on its existing socket as `{type:"overlay", …}` and posts it into the iframe.
   - Full state is idempotent, so a dropped or reordered message heals on the next one.
4. **Apply** (new client module `apps/client/moo/draft/`):
   - Diff the desired set against the last applied set and the base locs (`moo/cache/locsFromCache.ts`).
   - Send `onLocDel` and `onLocAddChange` for the differences; a move is a delete plus an add.
   - Patch the bridge's `RoomModel` (blocked tiles, walls, specials, narration, spawn) through a new public `LocalBridge.applyDraftHost(hostPatch)`.
   - Reply `{type:"moo.draft.applied", rev, ms}`.
5. **New models (rebase).**
   - If a placement names an object that is not in the base cache (it was just generated), the overlay lists it under `pending`. The client shows nothing for it, and the editor shows "Showing 1 new object in a moment…".
   - The service rebuilds the base (≈ 2 s). The editor posts `moo.draft.rebase {cache, player:{x,y,level}, camera}`, and the iframe reloads with those parameters.
   - Target: the object is visible in the game ≤ 15 s after Accept (inference; measured in W2).
6. **Reset:** on leaving Play or switching rooms, a new `clearDraft()` in `moo/draft/` deletes every overlay loc, restores the base host data and clears `addedLocs`.

### Latency budget (target; inference, measured in W2)

| Hop | Budget |
|---|---|
| Op → service (existing WebSocket; local) | < 20 ms |
| Overlay computation (about 200 locs plus a host grid) | < 10 ms |
| `postMessage` | < 1 ms |
| Client apply plus partial map-square rebuild in a worker | 50–200 ms |
| **Edit visible in the game** | **p95 < 250 ms** |

### Messages (`postMessage`, both directions; dev and preview builds only)

```ts
// editor → client
type ToClient =
  | { type: "moo.draft.overlay"; v: 1; slug: string; rev: number; base: { cache: string; bundle: string };
      locs: Array<{ id: number; x: number; y: number; level: number; shape: number; rot: number }>; // full desired set within bounds
      host: Partial<HostJson>;            // blocked, walls, specials, narration, spawn, unreachable
      pending: string[] }                 // object keys not in the base cache yet
  | { type: "moo.draft.rebase"; cache: string; player: { x: number; y: number; level: number }; camera?: CameraState }
  | { type: "moo.draft.focus"; x: number; y: number }            // camera to a tile (inspector "show in game")
  | { type: "moo.draft.select"; x: number; y: number } | { type: "moo.draft.clear" };
// client → editor
type ToEditor =
  | { type: "moo.draft.ready"; cache: string; base: string; player: { x: number; y: number } }
  | { type: "moo.draft.applied"; rev: number; ms: number }
  | { type: "moo.draft.pick"; x: number; y: number; locId: number | null } // click in the game → select in the editor
  | { type: "moo.draft.player"; x: number; y: number };
```

**Security**
- The listener exists only when the client is built with `VITE_MOO_DRAFT=1`, which is never the production client.
- It accepts messages only from `VITE_MOO_DRAFT_ORIGINS` and only when `?draft=` is present.
- The overlay is local presentation. It cannot reach `SessionForwarder` or the relay.
- Embedding: cross-origin isolation headers are not checked yet. `Caches.ts` uses `canUseSharedArrayBuffer()` and has a fallback without it (§3.2); W2 checks both paths.

**Ownership.** The `moo/draft/` module and the two small public hooks (`LocalBridge.applyDraftHost` and the overlay reset) are runecopy changes. They go on a new branch off `feat/mvd` *after* the current perf pass lands, and the engine author reviews them; only the engine author merges `main`. Nothing in this design needs runecopy `main`.

## 5. Decision 2: live 3D rendering in the asset viewer

| Option | Verdict |
|---|---|
| a. The client's `Model2DRenderer` (software, Pix3D-style) | Exact pixels. But it needs a `CacheSystem` with the model groups fetched, it uses global rasterizer state, it only renders models already in a cache (so not a proposal that is not built yet), and it lives in runecopy. **Rejected as the main path**; open decision 8 keeps it as an optional "true render". |
| b. **three.js renderer of the source `Mesh`** | **Chosen.** It renders anything we can express as a `Mesh`, including AI proposals before any cache exists, in under a millisecond per thumbnail. |
| c. Screenshots from the preview client | Seconds per image, and it needs a headless browser (the machine allows one at a time). **Rejected**, except for documentation. |

**Design**
- **Endpoint.** `GET /api/library/meshes` returns `{key, mesh, cornerMesh?, ambient, contrast, footprint, shapes}[]`, serialised from `libraryObjects()` (`library.ts:508`). That is 27 objects under 240 triangles each; inference is about 100 KB of JSON, cached by the library hash. Proposals carry the same `Mesh` JSON.
- **Colour.**
  - Port the client's `HSL_RGB_MAP` (`rs/util/ColorUtil.ts:94`, `buildPalette` with its brightness constant) into `apps/builder/src/render/palette.ts` as a 64K lookup table, so a face renders the colour the game draws.
  - `renderType 1` faces use flat normals and the others use shared vertex normals (`ModelData.calculateVertexNormals`).
  - `alpha` becomes opacity. Lighting approximates `ModelData.light(ambient, contrast)` with a fixed direction.
- **One WebGL context for all thumbnails.**
  - Render each card's model into a scissored region of one offscreen renderer, then `drawImage` it into the card's 2D canvas.
  - An `IntersectionObserver` limits rendering to visible cards, a few cards are rendered per frame round-robin, and a hovered card spins faster.
  - The inspector turntable and the asset studio use the same renderer. The mockup does exactly this, and its stage is a second context.
- **Authoring stage.** The Build stage is the same renderer drawing the draft from `Mesh` JSON: placement, ghosts, selection, cutaway walls, the floor grid. It gives exact picking and instant ghosts that the game client cannot. Play, and the picture-in-picture, are the real client (§4).
- **Server-side render for AI self-review.**
  - `tools/cache-build/src/render.ts`: a zero-dependency software rasterizer (painter's sort, flat Lambert, the same palette table, PNG through `node:zlib`).
  - It produces 4 views at 256 px, each about 1.2k image tokens (inference).
  - This keeps the AI loop independent of any browser.
- **Fidelity check (W1 acceptance).** All 27 objects are rendered side by side, editor renderer against an in-game screenshot, at the same yaw. They are compared by eye and filed in `docs/research/`.

## 6. Decision 3: generating assets and rooms with Claude

### 6.1 Where it runs

- **Location.** `services/builder/src/ai/` holds `client.ts`, `context.ts`, `tools.ts`, `loop.ts`, `render.ts`, `proposals.ts` and `usage.ts`. Never the browser.
- **Key.** `~/.runic/anthropic.json`, mode 600, outside the repo:
  ```json
  { "apiKey": "sk-ant-…", "models": { "room": "claude-opus-5-5", "asset": "claude-sonnet-5-5" },
    "effort": { "room": "high", "asset": "medium" },
    "budgets": { "perRequestUsd": 2, "perAdminDailyUsd": 10, "monthlyUsd": 100 } }
  ```
  - The path comes from `BUILDER_ANTHROPIC_FILE` (default as above).
  - The service refuses the AI routes if the file is group- or world-readable, and logs the key's last 4 characters only.
  - No response or log ever contains the key, and a test greps every route's output and the built editor bundle for `sk-ant`.
- **SDK.** `@anthropic-ai/sdk` (TypeScript; the service runs under Node's type stripping, so no build step).
- **Model settings.**
  - Adaptive thinking, which cannot be turned off on Opus 5.5.
  - `output_config.effort` per kind.
  - Streaming, so step events reach the editor.
- **Refusal fallback.** The server-side refusal fallback: beta `server-side-fallback-2026-07-01` with `fallbacks: "default"`.
- **Tool choice.**
  - Forced `tool_choice` (`any`/`tool`) returns 400 on Opus 5.5 and Sonnet 5.5. The loop therefore uses `tool_choice: auto` plus `strict: true` on every tool, and the system prompt says to finish by calling the submit tool.
  - A text-only answer counts as a failed round.
- **Prompt caching.** The context prefix is stable and cached: rules, the style guide, the schema, the library index, the DSL with exemplars, and the world brief. The request (the room and the prompt) comes after the cache breakpoint. A refinement appends a user turn to the same conversation, so history stays append-only and the cache is reused.

### 6.2 Context (cached prefix, in fixed order)

| Part | Source | ≈ tokens (bytes ÷ 3.5, inference) |
|---|---|---|
| House rules | new `docs/assets/AI-RULES.md`: originality (no Jagex or show names or logos), the room conventions, output contract | 1.0k |
| Style guide | `docs/assets/STYLE.md` (8.1 KB) | 2.3k |
| Room schema | `rooms/schema/room.schema.json` (7.6 KB) | 2.2k |
| Library index | `cache-build library` (6.9 KB) | 2.0k |
| Object DSL and palette | §6.4, plus `palette.ts` names with HSL | 2.5k |
| Exemplars | 3 library objects re-expressed in the DSL (desk, plant, window) | 3.0k |
| World brief | `docs/world/01-the-office.md` (6.2 KB) | 1.8k |
| **Prefix total** | | **≈ 14.8k** |
| Per request | the target room (`rooms/office/room.json` 11.6 KB ≈ 3.3k), neighbour summaries, the prompt | 0.5–4k |

### 6.3 Tools (JSON schemas; `strict: true`, `additionalProperties: false` everywhere)

```jsonc
// 1. Edit this room: reuses the editor's Op model (apps/builder/src/model/ops.ts:11), restricted
{ "name": "submit_changes", "input_schema": { "type": "object", "required": ["summary", "ops", "newObjects"],
  "properties": {
    "summary": { "type": "string", "maxLength": 240 },
    "ops": { "type": "array", "maxItems": 80, "items": { "oneOf": [
      { "type": "object", "required": ["type","placement"], "properties": { "type": {"const":"place"}, "placement": { "$ref": "#/$defs/placement" } } },
      { "type": "object", "required": ["type","at"], "properties": { "type": {"const":"remove"}, "at": { "$ref": "#/$defs/tileRef" } } },
      { "type": "object", "required": ["type","at","x","y"], "properties": { "type": {"const":"move"}, "at": { "$ref": "#/$defs/tileRef" }, "x": {"type":"integer"}, "y": {"type":"integer"} } },
      { "type": "object", "required": ["type","at","rot"], "properties": { "type": {"const":"rotate"}, "at": { "$ref": "#/$defs/tileRef" }, "rot": {"enum":[0,1,2,3]} } },
      { "type": "object", "required": ["type","x","y","say"], "properties": { "type": {"const":"setSpecial"}, "x": {"type":"integer"}, "y": {"type":"integer"}, "say": {"type":"string","maxLength":200} } },
      { "type": "object", "required": ["type","enter"], "properties": { "type": {"const":"setNarration"}, "enter": {"type":"array","maxItems":4,"items":{"type":"string","maxLength":200}} } },
      { "type": "object", "required": ["type","tiles","floor"], "properties": { "type": {"const":"setFloor"}, "tiles": {"type":"array","items":{"type":"string","pattern":"^\\d+,\\d+$"}}, "floor": {"type":"string"} } } ] } },
    "newObjects": { "type": "array", "maxItems": 3, "items": { "$ref": "#/$defs/objectSpec" } } },
  "$defs": { "placement": { "type": "object", "required": ["object","x","y","rot"], "properties": {
      "object": { "type": "string", "description": "a library key, or a key from newObjects" },
      "x": {"type":"integer","minimum":0,"maximum":47}, "y": {"type":"integer","minimum":0,"maximum":47},
      "rot": {"enum":[0,1,2,3]}, "shape": {"type":"integer","minimum":0,"maximum":22} } },
    "tileRef": { "type": "object", "required": ["object","x","y"], "properties": { "object": {"type":"string"}, "x": {"type":"integer"}, "y": {"type":"integer"} } } } } }

// 2. New room: a room.json draft (schema §4 of ROOM-BUILDER-SPEC), without region/status/chain (the service owns those)
{ "name": "submit_room", "input_schema": { "type": "object", "required": ["slug","name","size","floor","shell","placements","spawn","specials","narration","newObjects"],
  "properties": { "slug": {"type":"string","pattern":"^[a-z][a-z0-9-]{1,31}$"}, "name": {"type":"string","maxLength":40},
    "size": {"type":"object","required":["w","h"],"properties":{"w":{"type":"integer","minimum":4,"maximum":32},"h":{"type":"integer","minimum":4,"maximum":32}}},
    "floor": {"type":"object","required":["default"],"properties":{"default":{"type":"string"},"tiles":{"type":"object"}}},
    "shell": {"type":"string"}, "placements": {"type":"array","maxItems":400,"items":{"$ref":"#/$defs/placement"}},
    "spawn": {"type":"object","required":["x","y","facing"],"properties":{"x":{"type":"integer"},"y":{"type":"integer"},"facing":{"enum":["north","east","south","west"]}}},
    "specials": {"type":"object"}, "narration": {"type":"object","required":["enter","look"],"properties":{"enter":{"type":"array"},"look":{"type":"array"}}},
    "exits": {"type":"array","maxItems":4}, "newObjects": {"type":"array","maxItems":4,"items":{"$ref":"#/$defs/objectSpec"}} } } }

// 3. New object: the DSL of §6.4; a variants request asks for up to 3 parallel submit_object calls in one turn
{ "name": "submit_object", "input_schema": { "$ref": "#/$defs/objectSpec" } }
```

The service runs the full `room.schema.json` and the `check` rules after the strict schema, because strict
tool schemas cannot express every rule (for example, a footprint inside the room bounds).

### 6.4 The object DSL (`ObjectSpec`): data the generator interprets

```ts
type ObjectSpec = {
  key: string;                 // /^[a-z][A-Za-z0-9]{2,31}$/, unique against the library and generated/
  name: string;                // ≤ 32, what the client shows
  category: "wall" | "wall-decoration" | "furniture" | "appliance" | "plant";
  footprint: { w: 1 | 2 | 3; h: 1 | 2 | 3 };
  placement: "normal" | "wall" | "wallDecoration";   // → Shape.NORMAL / WALL (+ mitred corner) / WALL_DECORATION_INSIDE
  solid: boolean; interactive: boolean; actions: string[];      // ≤ 3, e.g. ["Look at"]
  lighting: "office" | "bright" | "glow";                       // → ambient/contrast presets used by library.ts
  budget: number;              // ≤ 400 (STYLE.md ceiling); class budgets suggested in the prompt
  note: string;                // ≤ 120, becomes the PROVENANCE.md row
  parts: Array<{               // ≤ 40; units 1/128 tile, y up in the DSL (the interpreter flips to RS y-down)
    prim: "box" | "bevelBox" | "cylinder" | "cone" | "wallPrism" | "pane";
    min: [number, number, number]; max: [number, number, number];   // box/bevelBox/wallPrism/pane extents
    centre?: [number, number]; radius?: number; radiusTop?: number; segments?: 4 | 5 | 6 | 8 | 10 | 12; // cylinder/cone
    bevel?: number;
    colour: PaletteKey | { h: number; s: number; l: number };        // free HSL clamped to STYLE.md ranges
    faces?: Partial<Record<"top" | "bottom" | "side" | "px" | "nx" | "pz" | "nz", PaletteKey | { h: number; s: number; l: number }>>;
    flat?: boolean; alpha?: number;                                   // 0..200
    skip?: Array<"top" | "bottom" | "px" | "nx" | "pz" | "nz">;      // faces butting another part
    insets?: Array<{ face: "top" | "px" | "nx" | "pz" | "nz"; u0: number; u1: number; v0: number; v1: number; colour: PaletteKey | { h: number; s: number; l: number } }>;
  }>;
};
```

**Interpreter.** `assets/src/objects/dsl.ts`, about 150 lines, maps each part onto the existing `MeshBuilder` calls (`box`, `bevelBox`, `cylinder`, `wallPrism`, `quad2`, `panel` insets). It is a switch over `prim`; there is no `eval`. It returns a `LibraryObject` exactly like the hand-written generators.

**Validation**, in order; each step's output is what the model sees on failure:
1. Strict schema.
2. Semantics: extents inside the footprint (with a 2-unit tolerance), height ≤ 480, colours within STYLE.md saturation and lightness ranges, key unique.
3. Build the mesh.
4. Budget: faces ≤ `budget` ≤ 400.
5. Overlap: `modelOffenders` = 0.
6. `encodeModelV1` → `decodeModelV1` round trip.
7. Render 4 views (§5).
8. **Self-review round.** The views go back as image blocks in the `tool_result`, with the question "does this read as <name> in the house style? Resubmit or reply ACCEPT". There is at most 1 such round.

**Storage on Accept.** A commit on the draft branch, like any edit:
- `assets/src/objects/generated/<key>.json` holds the `ObjectSpec` plus provenance: `{model, requestId, prompt, admin, date, specSha256}`.
- `assets/src/objects/generated/index.json` holds the **append-only** order.
- `libraryObjects()` appends generated objects after the hand-written ones in index order. Ids stay stable and old bundle hashes are unchanged (W4 test).
- A `PROVENANCE.md` row is generated: "Method: DSL interpreted by `assets/src/objects/dsl.ts`; author: Claude (`claude-sonnet-5-5`) prompted by <admin>, <date>; licence CC-BY-4.0".

### 6.5 The loop and the preview-before-accept flow

```
editor  ── POST /api/ai/{changes|room|object} {slug?, prompt, variants?}  (SSE) ──▶ services/builder
service:  budget check → context (cached prefix) + request → Claude (stream)
          ◀─ submit_* tool call
          validate: schema → interpret objects → apply ops to an in-memory copy (ops.ts apply) or write the
                    room to a temp rooms dir → `cache-build check <slug> --rooms-dir <tmp> --extra-objects <tmp>/objects.json`
          errors?  → tool_result {is_error:true, issues:[{rule,message,at}]} → repair (≤ 3 rounds)
          objects? → render 4 views → self-review (≤ 1 round)
          ─ SSE: step{…} … proposal{id, kind, summary, ops|room|objects, meshes, check, usage, costUsd, ms} ─▶ editor
editor:   ghost layer (tracing paper) in the stage; change list; hold-to-compare; "Try it in game" (sends the
          proposal as a draft overlay to the Play iframe, with a PREVIEW banner)
          Accept  → POST /api/ai/proposals/:id/accept → one `batch` op through the sequencer (one undo step, one
                    history line "Describe it: … by <admin>"), generated objects committed, base rebuilt if needed
          Refine  → POST /api/ai/proposals/:id/refine {text} → same conversation, new user turn → new proposal
          Discard → DELETE /api/ai/proposals/:id
```

**`check` gains a flag.** `check` gains `--extra-objects <file>`, a JSON array of `ObjectSpec` interpreted and appended to the library for this run only. It joins the contract list in `tools/cache-build/README.md`.

**Proposals.**
- Stored in `build/dev/builder/proposals/<id>.json` with the full request, response usage and check output.
- They expire after 24 h and never enter git unless accepted.
- They are shared with co-editors, who see "Ann is reviewing a proposal" over presence.

**Usage log.**
- `build/dev/builder/ai-usage.jsonl`, one line per call: admin, kind, model, input, cache-read, cache-write and output tokens, USD, ms, rounds, accepted.
- Budgets are checked before each call: per request, per admin per day, and monthly. These are policy, read from the key file.

### 6.6 Cost per generation (rough)

Prices are the Claude API first-party rates in the `claude-api` skill table cached on 2026-10-06:

| Model | Input | Output | Cache reads |
|---|---|---|---|
| Opus 5.5 | $4 / MTok | $20 / MTok | $0.20 / MTok |
| Sonnet 5.5 | $2 / MTok | $10 / MTok | $0.20 / MTok |

Cache writes are assumed at 1.25× input. Token counts are inference, to be replaced by the W3/W4 logs.

| Kind | Model, effort | Input (warm cache) | Output (incl. thinking) | ≈ Cost |
|---|---|---|---|---|
| New object, 3 variants and 1 self-review | Sonnet 5.5, medium | 14.8k cached ($0.003) + 0.5k + 3 × 4 views ≈ 5k image ($0.011) | 3 × 2.5k DSL + 3k thinking + review 3k ≈ 13.5k ($0.135) | **$0.10–0.20** |
| Edit this room (≈ 6 ops, ≤ 1 new object) | Opus 5.5, high | 14.8k cached ($0.003) + 4k room ($0.016) | 1.5k ops + 3k object + 5k thinking ≈ 9.5k ($0.19) | **$0.15–0.30** |
| New room (≈ 20 placements, 1–2 new objects, ≤ 1 repair) | Opus 5.5, high | 14.8k cached + ≈ 8k across rounds ($0.04) | 5k room + 5k objects + 10k thinking + 5k repair ≈ 25k ($0.50) | **$0.45–0.80** |

The first call of a day writes the prefix cache: about $0.07 on Opus and $0.04 on Sonnet, once. Latency
(inference): 15–30 s for objects, 15–40 s for edits, 40–120 s for rooms. All streamed as steps. The mockup
shows $0.14, $0.18 and $0.62 as the respective examples.

## 7. UX

### 7.1 Direction (from the interface-design pass)

- **Domain:** a cubicle floor at 8:59 on a Monday, maquettes and floor plans, tiles, "employee #11", interoffice memos, EXIT signs, fluorescent tubes, a 48-hour notice period.
- **Colour world:**
  - drywall off-white for the page;
  - carpet grey and laminate beige for the surfaces;
  - dusk navy for the stage (the ground outside every shell in the real cache);
  - **exit-sign green** as the single accent (go, live, success);
  - **CRT blue** reserved for *proposed, not real yet*.
- **Signature:**
  - **Tracing paper.** AI proposals are drawn into the live room as breathing, translucent blue objects with dashed footprints. You walk past them, compare by holding a button, and accept them into solid matter.
  - **Turntables.** Every asset sits on its own carpet tile, turning, in the dusk light of the game.
- **Defaults rejected:**
  - Sidebar navigation with a page per feature → one stage with modes.
  - A chat panel for AI → a prompt docked in the world, with proposals shown in place.
  - A wizard for deploy → a calm checklist with a schedule.
  - Inter or system type → Schibsted Grotesk with IBM Plex Mono for ids.
- **Depth:** quiet layered shadows on paper surfaces; the stage is a lit box set into the page. Light and dark themes share one hue family.

### 7.2 Layout

```
┌ header ─────────────────────────────────────────────────────────────────────────────────────────────┐
│ ◆ The Office ● Live ▾        [ Build | Play | Publish ]            B D   ↶ ↷   ✓ Saved · v15   ◐    │
├ library 288 ───────┬ stage (the room, live) ─────────────────────────────────────┬ inspector 320 ───┤
│ Search             │ ● Applied live 41 ms                      ⟲ ⟳ ▦ ⛶          │ Selected│Room│Hist │
│ All Furniture …    │ ▢ tools                                  ┌ Game · live ┐    │ [turntable]      │
│ [▣][▣]  live       │                                           │  (real client)│    │ Desk  desk       │
│ [▣][▣]  turntables │            isometric room, cutaway walls  └──────────────┘    │ Faces S W N E    │
│ [+ Describe a new  │            ghosts = proposals                                  │ When looked at…  │
│    object]         │   ┌ This room | New object | New room   Describe a change… ⏎ ┐ │ 118 / 160 ▲      │
└────────────────────┴───┴──────────────────────────────────────────────────────────┴─┴──────────────────┘
```

- **Build.**
  - Library, stage and inspector.
  - **Stage:** the editor's 3D authoring view of the draft (§5).
  - **Picture-in-picture "Game · live":** the real client following your character, with every edit appearing in it within the latency budget. Clicking it enters Play.
  - **Tool rail:** Select, Floor, Walls, Arrival point, Doors.
  - **View controls:** turn the camera, grid, and focus-the-game.
  - **Describe it**, docked at the bottom of the stage (⌘K).
- **Play.**
  - The panels collapse, and the stage *is* the embedded client, full-bleed.
  - A pill reads "Playing · edits still land live" with an Edit button (B).
  - Clicking a thing in the game opens quick actions: Look at, Turn, Remove, Edit… (via `moo.draft.pick`). Collaborators' edits keep arriving.
  - The chat HUD shows the room's narration.
- **Publish.** The stage shows what changed, with footprints (added in green, moved in amber, removed as a dashed red outline). The right sheet holds, in order:
  - "What changed", in plain words;
  - **Checks**, running live: fits, walkable, detail budget, doors lead somewhere, originals with provenance;
  - **Publish to the world**, or **Ask for a review first**;
  - the schedule: "Goes live Thursday 14:02 · 47:59:58", with "Go live automatically" (arm);
  - **Technical details**, collapsed: pin, bundle files, transactions, gas estimate, branch.
- **Phone width.** The stage is on top, and the Describe it bar stays in the stage. Library, Inspect and History become a segmented control over one panel below. Play is full height. The mockup implements this below 820 px.

### 7.3 Flows

1. **Place:**
   1. Click a card, or drag it in.
   2. A ghost follows the cursor, with its footprint green where it fits and red where it does not.
   3. R turns it; click to place.
   4. It settles into place, and the live chip pulses "Applied live 38 ms".
2. **Edit:** select (click), drag to move, R to turn, ⌫ to remove. The inspector holds the facing control, "When someone looks at it" (the special's line), size, walkability and the triangle meter.
3. **Describe a change** (This room):
   1. Type, then ⏎. The panel shows the steps: reading, laying out, making a new object, checking.
   2. Ghosts appear one by one.
   3. The proposal card shows its title, a summary, the change list (hover highlights the ghost), the verdict (fits, walkable, notes, time, cost) and the actions **Accept · Refine · Hold to compare · Discard**.
4. **Describe a new object** opens the **asset studio**: a big turntable (drag to turn), three variants, the checks, a name, Add to library / Try again / Discard. The new card appears under "Generated" with a badge, already selected for placing.
5. **Describe a new room** (from the room menu, or from an empty room): the steps run, then the whole room appears as ghosts, then Accept creates a draft room.
6. **Play-test:** P, or click the picture-in-picture. WASD/arrows or click to walk; edits keep landing.
7. **Publish:**
   1. The checks pass, then Publish runs through Packaging, Stored onchain, Safety delay and Live, with a countdown.
   2. Or "Ask for a review first", which opens the PR.
   3. A failing check shows **Show me** (it selects the offender in Build) and **Fix it for me** (a scoped Describe it).
8. **Undo and history:** ⌘Z/⇧⌘Z. The History tab is a timeline of you, the engine author, Describe it (with cost) and saved versions, with Undo on the newest entry and Restore on versions, which are git commits.

### 7.4 States (all in the mockup)

| State | What the user sees |
|---|---|
| Empty room | A centred card in the stage, "An empty room. Describe what should be in it, or drag something in", with three suggestion chips that run "New room" |
| Loading | Progress in the stage ("Fetching the world cache · 62%", then "Building the room · drawing thumbnails") and shimmer skeleton cards in the library |
| Generating | The step list with spinners and timings, ghosts appearing, the model chip and an elapsed timer; Cancel and Esc work |
| Generation error | "That didn't fit." with the reason in plain words, "Nothing was changed", a suggested retry, Edit the request, and Close |
| Check failed (Publish) | A red row explaining the problem in words, with Show me and Fix it for me; Publish stays disabled until it passes |
| Offline or conflict | The existing chip states ("offline, retrying"; on `reject` a resync toast: "Your last change clashed with the engine author's; the room was updated") |
| Saved | "Saved · v15" in the header (each version is a git commit) |

### 7.5 Progressive disclosure: words in the UI against words in the system

| System | UI (default) | Where the system word stays visible |
|---|---|---|
| `proposeRoom`, `WorldVersions.publish` | Publish to the world | Technical details |
| 48 h timelock, `eta` | Safety delay; "Goes live Thursday 14:02" | Technical details |
| Pin, bundle hash, BundleStore chunks | Stored onchain | Technical details |
| Branch, commit, PR | Saved · v15; Ask for a review | History (commit sha on hover); Technical details |
| `check` rules (`overlap`, `reachability`, `budget`, `exit`) | Fits; Every tile can be walked to; Detail is within budget; Doors lead somewhere | The rule id on hover |
| Loc id, shape, rotation | Object, wall piece, Faces S/W/N/E | The key, in mono under the title |
| Gas, calldata | (hidden) | Technical details |

### 7.6 The same UI for public creators (later)

What changes is policy, served by the service as capabilities and never as a forked UI. `GET /auth/me` gains:

```json
{ "caps": { "publish": "owner" | "review" | "none", "ai": { "dailyUsd": 2 }, "rooms": { "max": 3 }, "assets": { "generate": true, "approve": false } } }
```

The UI hides or relabels by capability ("Publish to the world" becomes "Submit for review").

Server-side policy:
- allow-list → any registered player;
- review queue → owner approval;
- per-player AI quotas;
- a moderation hook on prompts and generated names and narration;
- generated assets enter a shared library only after approval.

The drafts store becomes an interface (`DraftStore: git | db`) so public drafts need not be git branches (open decision 7).

## 8. Data contracts (summary)

| Contract | Where | Notes |
|---|---|---|
| `Op` (unchanged) | `apps/builder/src/model/ops.ts:11` | AI edits are `Op`s; Accept is one `batch` |
| `GET /api/library/meshes` | service, new | `{key, name, category, footprint, shapes, solid, budget, triangles, mesh, cornerMesh?, ambient, contrast, generated?}[]`; ETag is the library hash |
| WebSocket `{type:"overlay", …}` | service → editor, new | the `DraftOverlay` of §4, sent after every applied op while a Play session is open for the room |
| `POST /api/draft/:slug/session` | service, new | builds the draft base cache, returns `{cache, url, hints}`; `DELETE` ends it |
| `GET /api/draft/:slug/hints` | service, new | the draft room source for the client (`?draft=`) |
| `postMessage` `moo.draft.*` | editor ↔ client, new | §4; origin-checked, dev and preview builds only |
| `POST /api/ai/changes`, `/room`, `/object` | service, new (SSE) | events `step`, `proposal`, `error`, `done` |
| `POST /api/ai/proposals/:id/accept`, `/refine`, `DELETE …` | service, new | Accept applies through the sequencer and commits |
| `ObjectSpec` | `assets/src/objects/dsl.ts`, new | §6.4; stored in `assets/src/objects/generated/` |
| `cache-build check --extra-objects <file>` | `tools/cache-build`, new flag | appended to the README's contract table |
| `~/.runic/anthropic.json` | operator machine | §6.1; mode 600, never committed |
| `caps` on `/auth/me` | service | §7.6 |

## 9. Milestones (each shippable on its own)

| M | Deliverable | Acceptance |
|---|---|---|
| **W1 New editor shell and live library** | `apps/builder`: header with the Build/Play/Publish rocker, the 3D authoring stage from `Mesh` JSON (picking, drag, R, ⌫, ghosts, cutaway, grid), library with live turntables (one shared context), inspector (Selected/Room/History), undo/redo, light and dark themes, phone layout; `GET /api/library/meshes`; the 2D canvas kept as a "Plan" view toggle | The ported `npm run smoke` (19) and `live2` (14) pass; all 27 objects render in thumbnails and are compared against in-game screenshots (filed); the stage holds 60 fps with the office on this machine (inference target; measured); the layout works at 375 px; no change to the service's ops or WebSocket |
| **W2 Live play-test** | Service: draft session, base cache, overlay computation; client (runecopy branch off `feat/mvd`, after the perf pass, the engine author reviews): `moo/draft/` listener and apply, `LocalBridge.applyDraftHost`, reset, the `chain \| draft` room source; editor: Play mode iframe and the Build picture-in-picture | Over 50 scripted edits (place, move, turn, remove a desk; paint floor; move spawn), each visible in the running client **without a reload**, p95 < 250 ms (from `moo.draft.applied`); walking respects a newly placed desk; a new object shows ≤ 15 s after Accept with the player position restored; the RPC log shows **zero** `eth_sendRawTransaction` during the session |
| **W3 Describe it: changes and rooms** | `services/builder/src/ai/` (key file, context, `submit_changes`, `submit_room`, check loop, proposals, usage log, budgets), editor ghost layer, proposal card, accept/refine/discard, the new-room flow | 10 scripted prompts on the office and the lobby: ≥ 8 produce check-passing proposals within 3 rounds; Accept is one undo step and one history line; every call is logged with cost and stays under `perRequestUsd`; the key-leak test passes (no `sk-ant` in any response, log or bundle) |
| **W4 Describe it: objects** | `dsl.ts` interpreter, `--extra-objects`, `render.ts` (server PNGs), self-review round, asset studio with 3 variants, `generated/` storage and PROVENANCE rows | Round-trip tests for the DSL (spec → mesh → encode → decode); 10 object prompts: ≥ 8 pass budget and overlap on the first or second round; an accepted object appears in thumbnails, the authoring stage and (after rebase) the game; existing bundle hashes are unchanged (test) |
| **W5 Publish, in plain words** | The new Publish sheet over the existing deploy routes (`/api/deploy/:slug/*`), the check list with Show me and Fix it for me, schedule and countdown, arm, Technical details, Ask for a review | The fork rehearsal (store → propose → warp → publish → walk, `drive-lobby-fork.mts` 16/16) passes driven from the new UI; every value in Technical details matches `GET /api/deploy/:slug` |
| **W6 Public-ready seams** | `caps` on `/auth/me`, quotas, review-only publish, a moderation hook, the `DraftStore` interface | A non-admin test wallet in a sandbox can build, play-test and request a review but cannot publish; its AI quota is enforced server-side; the UI is unchanged except for labels |

W1 and W3 do not depend on runecopy. W2 is the only milestone that touches the client.

## 10. Open decisions (with a recommendation each)

1. **The authoring stage: the editor's own 3D view, or the real client everywhere?** Recommend **the editor's view for Build, the real client for Play and the picture-in-picture.** Picking, ghosts and drag need precise, instant control that the client cannot give, and the client's truth is always one glance away.
2. **runecopy changes (the `moo/draft/` module and two public hooks).** Recommend a **new branch off `feat/mvd` after the perf pass, with the engine author's review**. They are small, dev-only, and gated behind `VITE_MOO_DRAFT`.
3. **Where generated objects live.** Recommend **this repo as JSON data** (`assets/src/objects/generated/`), on the room's draft branch until merged. One library, one provenance file and append-only ids, with no new repository.
4. **The API key and spend.** Recommend **a dedicated Console workspace ("moo-builder") with a monthly limit of $100**, its key in `~/.runic/anthropic.json`, plus the service's own per-request ($2) and per-admin daily ($10) caps.
5. **Variants per object.** Recommend **3 by default** (one call, parallel tool use): about $0.15 instead of about $0.08 for one, and choosing is much faster than refining.
6. **Licence and credit for generated assets.** Recommend **CC-BY-4.0 like the rest of `assets/`**, with the provenance row naming the model and the prompting admin. Generated objects pass the same originality rule (no Jagex-derived geometry, names or textures); the prompt rules forbid copying named works.
7. **Public creators: drafts store and access.** Recommend **keeping git for admins now and defining `DraftStore` in W6**. Decide the public store (a database, or per-creator repos) when public creation is scheduled. A direct client WebSocket with a read-only playtest token (option A') comes with it.
8. **"True render" with the client's `Model2DRenderer`.** Recommend **deferring**, and revisiting only if the W1 comparison shows colour or lighting drift that the HSL table and the light approximation cannot fix.
9. **Re-pinning live rooms** (v1 open decision 3). The new Publish promises "edit a live room and publish". Recommend **adding `repin(roomId, uri)` to `WorldRegistry` in the next contract release**; until then the v1 `WorldVersions` changelog route is used, and Publish says "updates with the next world release".
10. **Model choice.** Recommend **Opus 5.5 for rooms and changes, Sonnet 5.5 for objects**, configurable in the key file. If W3 shows Sonnet passing room checks as often as Opus, switch changes to Sonnet. Use Fable 5.1 only on request; it is about 2.5× Opus's price.

## 11. Rejected alternatives (one line each)

- **Hot cache swap per edit:** there is no API, it re-runs the loading phases, and a new CacheStorage namespace is needed per build.
- **Reload the preview per edit:** 5–15 s per change.
- **A chat sidebar for AI:** it separates the request from the room. Proposals belong in the room.
- **Model-written TypeScript generators:** code execution of model output. The DSL is data.
- **Client-side API calls:** the key would reach the browser.
- **Screenshots from a headless preview for thumbnails:** slow, and the machine allows one browser at a time.
- **A separate "public" editor:** two UIs drift apart. Capabilities are policy (ADR 0007).

## 12. Sources read

- this repo, `main`:
  - specs and reports: `docs/mvd/ROOM-BUILDER-SPEC.md`, `services/builder/README.md`, `docs/research/room-builder-m3-m4-report.md`;
  - ADRs and style: `docs/adr/0007`, `0010`–`0013`, `docs/assets/STYLE.md`, `assets/PROVENANCE.md`;
  - asset sources: `assets/src/objects/{library,mesh,palette}.ts`;
  - cache-build: `tools/cache-build/{README.md, src/{model,world,bundle,overlap,cli}.ts}`;
  - service: `services/builder/src/ws.ts`;
  - editor: `apps/builder/src/{model/ops.ts, ui/Editor.tsx, canvas/draw.ts}`, `apps/builder/server/{preview,paths}.ts`;
  - rooms: `rooms/office/room.json`, `rooms/schema/room.schema.json`.
- runecopy-mvd `feat/mvd` `apps/client` (read-only, nothing modified):
  - MOO mode: `moo/{flag,index,bundles,cacheSelect}.ts`, `moo/shape/{WorldIndex,ShapeMooConnection}.ts`, `moo/bridge/{RoomModel,ClientSession,LocalBridge,Avatars}.ts`;
  - client core: `game/OsrsClient.ts`, `game/Caches.ts`;
  - renderer: `render/render/{locs,locs2,map,session}.ts`, `rs/config/TypeLoader.ts`, `rs/model/{ModelData,ModelLoader}.ts`, `ui/model/Model2DRenderer.ts`, `rs/util/ColorUtil.ts`.
- Timings: `tools/cache-build` commands run on this machine on 2026-10-21, with output to the scratch directory.
- Pricing and API behaviour: the `claude-api` skill (model table cached 2026-10-06; Opus 5.5 and Sonnet 5.5 notes on forced tool choice, adaptive thinking and the refusal fallback).
