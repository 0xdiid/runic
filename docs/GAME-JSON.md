# The game manifest

Every game has a `game.json` at the root of its directory. The tools read it to build the game's cache and content pack, pick its server and configure its client. This page lists every field. The type is `GameManifest` in `tools/game.d.mts`.

## The sample manifest

This is `games/hello/game.json`, trimmed:

```json
{
  "name": "hello",
  "title": "Hello",
  "entry": "pack.ts",
  "ruleset": "default",
  "defaultGamemode": "hello",
  "gamemodes": { "hello": ["hello"] },
  "engine": { "rules": "rules.json", "npcSpawns": "npc-spawns.json", "items": "item-rules.json" },
  "cache": { "name": "hello", "game": "oldschool", "source": "cache" },
  "client": { "title": "Hello", "render": { "sky": "#3b2a5c", "fog": "#d9824b", "fogStart": 0.3 } }
}
```

## Identity and build

| Field | Required | Meaning |
| --- | --- | --- |
| `name` | yes | The game id. It is written into the pack manifest, and a game with its own engine crate builds a server named `kit-server-<name>` |
| `title` | no | The display name |
| `entry` | yes | The TypeScript file the pack is bundled from, relative to the game directory |
| `tsconfig` | no | The tsconfig that typechecks the entry. Defaults to the one in the game directory |
| `out` | no | Where the built pack goes. Defaults to `dist` |
| `data` | no | The directory `engine` and `files` paths are relative to. Defaults to `data` |
| `roots` | no | Extra source directories the bundle may read, besides the game directory and the framework packages |

## Sign-in

`signIn` lists how players sign in besides guest play: `"password"`, `"wallet"` or both. It defaults to `["password"]`. An empty list leaves only guest play. See [Sign-in](SIGN-IN.md).

## Gamemodes

A gamemode is a named stack of content layers. One game can run several, for example a main world and a seasonal variant.

- `gamemodes` maps each gamemode id to its layers, bottom layer first. The entry file registers them with `registerGamemode`.
- `defaultGamemode` is used for any id `gamemodes` does not list.

## Engine

| Field | Meaning |
| --- | --- |
| `ruleset` | The engine ruleset the server boots: `default`, or one the game's engine crate registers |
| `engineProviders` | The `EngineProviders` sections the game says it registers. `build-pack` fails when one is missing |
| `engine` | The world tables, as file names under `data`: `rules`, `npcSpawns`, `npcSpawnTypes`, `npcTypes`, `items`, `dropTables`, `dropRules`. A table you leave out is empty. A game with combat needs `npcTypes`; see [Beyond Hello](BEYOND-HELLO.md) |
| `files` | Named data files content reads with `data.packFile`. A value is a path under `data`, or `{ "from": path, "compact": true }` to strip whitespace from JSON |

A game that needs custom Rust adds an `engine` directory holding a crate with a `kit-server-<name>` binary. The tools find it by that file name and run it in place of the stock `kit-server`. `games/hello/engine` does this to register one minigame.

## Cache

`cache` names the cache the client and the server read.

- `name`: the cache's name.
- `game`: the cache format family.
- `source`: a directory of authored cache sources in the game directory. With this set, the cache is built from your own files.
- `base`: an existing cache to build over. Leave it out to build standalone, as the sample does.

[Cache authoring](CACHE-AUTHORING.md) covers the source files.

## Client

`client` is what the browser client reads at build time: the window title, the loading text, the login screen's background, logo and music, font and sprite ids, and render settings such as sky and fog colours. `client.module` names a directory of the game's own client code, which the client imports as `@runic/game-client`. A game without one runs on the stock client, as the sample does.

## Studio

`studio` points the editors at the game's own authoring modules, as paths under the game directory: `objects`, `generated`, `floors`, `styles`, `assets`, `preview`, `service` and `ui`. Leave it out until you use Studio.

## Deploy

`deploy` is read by the scripts in `deploy/`:

- `build`: scripts to run after the pack is built.
- `site`: the folder holding the game's landing page.
- `art`: the token art folder under it, served to marketplaces.

See [Deploying](../deploy/README.md).
