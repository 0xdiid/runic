# Runic Studio

Room and object editors and the operator console for the game `RUNIC_GAME` names.

From the repository root:

```sh
corepack yarn install
corepack yarn studio
```

Open http://127.0.0.1:3180/. The local service (`service/`, started alone with `corepack yarn workspace @runic/studio service`) listens on 3181. `corepack yarn studio` edits the game `RUNIC_GAME` names; room changes save to the game's `rooms/`. Play builds an isolated Runic preview without a stock cache. `BUILDER_UI_PORT`, `BUILDER_PORT` (the service; Vite proxies to the same port), `RUNIC_PREVIEW_CLIENT_PORT` and `RUNIC_PREVIEW_SERVER_PORT` override the local endpoints.

## What a game declares

A game's `game.json` `studio` block names its own authoring modules, each a path under the game directory:

| Key | What it is |
|---|---|
| `objects` | its hand-made library objects (default export returning them); they and the generated ones follow the framework's in `order`; world-authoring's CLI and scripts load them too |
| `generated` | the directory of its generated object specs (the object DSL, written by Describe it) |
| `order` | a JSON array of every key from `objects` and `generated`, in loc id order; append a new object, never reorder (Describe it appends its accepts) |
| `floors` | its floor types (default export), appended after the framework's (world-authoring `floors.ts`) |
| `styles` | its style pack directory (`<pack>.json`, world-authoring `styles.ts`) |
| `assets` | the asset build an in-world publish runs (`RUNIC_ROOMS_DIR` names the rooms) |
| `preview` | Play's preview tool: `startPreview`, `stopPreview`, `updatePreview` (`service/src/game.ts` PreviewTool) |
| `service` | `routes(ctx)` for its own areas, `saveFacts(save)` for the console's players and overview, and `roomFeatures(dir)` for the console's room cards (`service/src/game.ts`) |
| `ui` | `areas`, its own studio areas, and `mark`, drawn beside the title on the sign-in screen (`src/game.ts`), aliased as `@game/studio` by `vite.config.ts` |

`corepack yarn studio:test` checks the editors, the service and the authoring package; `corepack yarn workspace @runic/studio typecheck` typechecks the editors and the service.
