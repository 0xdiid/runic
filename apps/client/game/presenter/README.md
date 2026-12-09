# Presenter port

`Presenter.ts` is the push-side boundary between game state/sync and a renderer.
`OsrsClient.presenter` is created once (an `OsrsPresenter`, the one implementation) and sync
handlers call it instead of reaching into `OsrsClient.renderer`.

## What crosses it

Scene:
- loc change / add / delete / animation, gamemode world locs
- instance scene load and clear (`REBUILD_REGION` / `REBUILD_NORMAL`)
- world entity scene load (plus its deferred loc rebuild), sequence, clear, clear all
- roof invalidation, scenery varp invalidation, ground item meshes, `clearMaps`

Entities and effects:
- hitsplats, player and NPC health bars, NPC health bar clear on despawn
- player, NPC and world spot animations
- projectile launches

Session: projectile/gfx clear and session cache clear on logout.

`ready` is false until a renderer exists; `HitsplatFlushController` queues
hitsplats and health bars until then and flushes them through the presenter.

## What does not cross it (by design)

Continuous entity state (position, path, appearance, sequences, overhead text,
colour overrides) is written by the sync decoders into `game/ecs/PlayerEcs.ts`
and `game/ecs/NpcEcs.ts`. The renderer reads the ECS every frame. That pull model
already decouples sync from drawing, so a second renderer reads the same ECS.

## View, camera and input

The presenter also owns the renderer's lifecycle and surface, so core code never
holds a renderer:

- construction: `new OsrsPresenter(client, createRenderer(rendererType, client))`, which
  builds the `GameRenderer`
- `view`: the frame loop and canvas (`game/render/Renderer.ts`). The shell
  (`GameContainer`, `OsrsClientApp`) mounts it; UI, CS2 and input code read
  `view.canvas` (texture cache, size; the shared UI state is `ui/UiBridge.ts`)
- `initCache`, `initOverlays`, `setFpsLimit`, `setMaxResidentMaps`, `setUiHidden`,
  `forceImmediateRender`
- `onMapStream`: map square loads and centre moves, for the NPC instance refresh and
  the mobile map budget
- `collisionFlagAt`: the loaded scene's collision, for player movement replay
- `widgetCanvas`: the canvas the widget overlay registers click targets on
- `npcGeometryHost`: what `NpcInstanceFlushController` builds per-map NPC geometry
  into; undefined from a ready presenter means it draws NPCs from `NpcEcs`, and the
  controller drops pending map refreshes instead of retrying
- `camera` (`CameraPort`): the server `camera` message (move, look, shake, reset)

Input: the view attaches `OsrsClient.inputManager` to its canvas in `init` and calls
`OsrsClient.frameInput(uiHidden, viewInput)` each frame: the frame's click state, the
view's own input (the 3D view passes its camera keys), then widget input and layout.

Camera: `OsrsClient.camera` is the client's camera model (position, pitch, yaw, zoom
and FOV ranges) that CS2 camera and viewport ops read and write and the `camera`
port drives. The 3D view renders from it; another view reads what it needs or ignores
it.

Widgets: the widget tree, layout and CS2 (`WidgetManager`) are renderer-free. The
overlay that draws them (`widgets/gl/`) is WebGL and drawn by the 3D view; another view
reuses it on its own GL canvas or draws the tree itself.

## Implementations

- `osrs3d`: `OsrsPresenter.ts`, owns the current `GameRenderer`
  (`render/WebGLOsrsRenderer.ts`). The 3D debug controls swap it with
  `OsrsPresenter.setRenderer` then `OsrsClient.onViewReplaced`.

`OsrsClient.renderer` is now a getter over the osrs3d presenter, for the 3D
presenter's own modules only: `render/`, `widgets/gl/` (the widget overlay, drawn
inside the 3D frame), `ui/devoverlay/`, `ui/UiScaleDiagnostic.ts`, `DebugControls`.
It is undefined under another presenter. `tools/test/client-boundary.test.js` keeps core
code off it.

## Adding a second renderer

1. Implement `Presenter` (e.g. `presenter/Osrs2dPresenter.ts`) with a `view` that
   extends `game/render/Renderer.ts`. Methods it cannot show can be no-ops.
2. Add its kind to `PresenterKind` and a case in `createPresenter`, and set
   `client.presenter` in game.json.
3. Read entity state from `PlayerEcs` / `NpcEcs` each frame, as the 3D renderer does,
   and call `OsrsClient.frameInput` from the view's frame.
