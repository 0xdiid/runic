# Runic Studio service

Local persistence, collaborative room editing, object generation, the operator console, and Runic preview export, for the game `RUNIC_GAME` names (relative to `BUILDER_ROOT`, the checkout); its rooms are its `rooms/` and its own routes come from its `game.json` `studio.service` (../README.md, "What a game declares"). Start through `corepack yarn studio` at the repository root.

The service is part of the `@runic/studio` package; `corepack yarn workspace @runic/studio test` runs its tests with the editors'. External-provider tests remain opt-in. It shares the API's error and response types with the browser through `../src/api-types.ts`.

## Play

`POST /api/draft/<slug>/session` checks the room and starts a preview world of it with the game's preview tool; edits
after that update it and are reported on the room's socket as `draft.runic`. `DELETE /api/draft/<slug>/session` stops
it.

## The live world

The service also talks to the running game world (`src/live.ts`). `GET /api/live/rooms` is the game's room
catalog (world tiles per room). `POST /api/live/rooms/<slug>/edit` with `{op: place|rotate|remove, object?, x, y, rot?}`
(world tiles) is one in-world building step: it goes into the room's `room.json` through the room store and, in
the same request, is queued for the world as `kit-server operator loc` records, which the engine shows to
everyone in the room as shared temporary locs. `POST /api/admin/worlds/<id>/publish` (`{slug?}`, server-sent
events) rebuilds the game's assets (`studio.assets`) and pack, queues a pack upgrade, and queues the cache's
loc changes against what the world booted with; terrain, asset or environment changes report a needed restart.
`build/dev/builder/live/<world>.json` remembers the boot cache's scene and the edits since, keyed by the server's
`bootMs`; kit-server drops operator loc edits at boot, so a restart shows the rebuilt cache alone.

The game client calls these from its own origin with its wallet sign-in token as a bearer (`VITE_STUDIO_URL`
names the studio; a local game assumes `http://127.0.0.1:3180`). `BUILDER_GAME_ORIGINS` lists the origins allowed
(default the local game on `RUNIC_CLIENT_PORT`, else 3000; the root `studio` script sets 3713). `BUILDER_ADMINS` is the admin list (default the game's `rooms/admins.json`).

