# Runic

Runic is a declarative framework for multiplayer RPGs: React-style game content, a Rust simulation server, and a browser client. Its example game is Hello World (`games/hello`). The framework and games are **in progress**.

## Build a game in one prompt

Most games on Runic are built with a coding agent. Paste this into yours:

```text
Build me an old-school, tick-based MMORPG with Runic (https://github.com/0xdiid/runic).

Start by cloning the repo. Read docs/GETTING-STARTED.md, docs/HELLO-WORLD.md, docs/BEYOND-HELLO.md, docs/GAME-JSON.md, docs/CACHE-AUTHORING.md and docs/ADVENTURE-HUD.md, then run the sample game (corepack yarn install, then corepack yarn dev) so you know what working looks like. Build the new game as its own directory under games/, with its own git repository (git init inside it). Use the stock "default" ruleset with no engine crate. games/hello shows how a game is laid out; for combat, gear and the interface, follow BEYOND-HELLO.md and the types in packages/kit. Keep game code out of the engine.

The game needs, at the least:
- Four regions, each with its own look, monsters and things to do
- Ten weapons and wearables to find, with gear that changes how you play
- Six skills to train, with resources to gather and things to make
- Shops and a working economy: currency, prices, things worth buying and selling, a bank
- Homes that players own and furnish
- Two bosses, three multi-step quests, and NPCs with dialogue

Work in playable slices: get one region working end to end, then add the next. After each slice, run RUNIC_GAME=games/<name> corepack yarn build-pack, restart the dev server (it does not watch files) and play the game in a real WebGL browser, then fix what you find before moving on. Add developer-rank chat commands to teleport and grant items so you can test quickly, and also play the opening from a fresh account without them. Run corepack yarn check once at the end.

You may reuse the sample game's player models, animations, font and music; make the world, items, monsters and login screen your own. Do not copy names, characters, maps or art from any existing game. If I have not given you a name and theme, pick them yourself. Be thorough and do not cut corners. I want a full game I can log into and play, not a demo. When you finish, tell me how to run it, what you checked by playing and what you did not.
```

One run of that prompt, with nothing fixed by hand afterwards, produced this in about 70 minutes:

| | |
| --- | --- |
| ![A village with villagers and buildings](docs/site/shots/village.jpg) | ![A fight with a monster](docs/site/shots/combat.jpg) |
| ![A shop panel with stock and prices](docs/site/shots/shop.jpg) | ![The inside of a player's furnished home](docs/site/shots/home.jpg) |

More on the [documentation site](https://0xdiid.github.io/runic/).

Not ready to build? Ask your agent what Runic can do for you first:

```text
Research Runic (https://github.com/0xdiid/runic), an open source framework for tick-based multiplayer RPGs. Start from the document list at https://0xdiid.github.io/runic/llms.txt and read the README and the guides it names. Then tell me how Runic could help us build a full MMORPG from scratch: what it gives us out of the box, what we would still have to build, how a game is laid out, and a realistic first week of work. Be specific, and name the files you read.
```

A game runs on a pinned, BSD-licensed XRSPS WebGL client (`apps/client`) talking to the Rust server in `engine/` (`kit-server`), which runs all game content as a sandboxed `@runic/kit` pack built from the game's directory under `games/`. The client reads the OSRS cache format; the pinned stock cache is OSRS revision 237 (2026-03-25), a modern OSRS baseline, not a 2007 revision. See [THIRD_PARTY.md](THIRD_PARTY.md) for source and asset attribution and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.

See [engine/README.md](engine/README.md) for the current runtime and [docs/BACKLOG.md](docs/BACKLOG.md) for tracked work.

## Layout

One repository, three kinds of thing: the framework, the apps that run a game, and the games.

- `engine/`: the Rust engine crates (`kit-core` to `kit-server`). Game-free; the Cargo workspace is the root `Cargo.toml`. See [engine/README.md](engine/README.md).
- `packages/`: the TypeScript framework. `kit` is the content API and the pack build, `runic` the React components over it, `cache` and `protocol` the shared cache and wire code, `world-authoring` the room, object and model authoring used by Studio and the games (a game registers its own objects, floors and style packs through game.json `studio`).
- `apps/client`: the WebGL client (Vite). `apps/studio`: the room and object editors and the operator console, with their local service in `apps/studio/service` and specs in `apps/studio/docs`; a game adds its own areas from its `studio` directory.
- `games/<name>/`: one directory per game, with `game.json` at its root and everything only that game needs inside it. A game's client code (its interface, audio and widget quirks) is its client module, the directory game.json `client.module` names (`games/<name>/client`); the client imports it as `@runic/game-client` at build time, and a game without one (`games/hello`) runs on the core alone. Its tests sit in that directory's `tests` and use `@xrsps/client/testing` (the client's cache loaders) as their harness. Only `games/hello` lives in this repository. Any other game is its own repository, cloned into `games/<name>` (git-ignored here), with an `engine.lock` file naming the engine commit it runs on.
  - `games/hello`: the example game, on the generic kit only ([docs/HELLO-WORLD.md](docs/HELLO-WORLD.md)). `games/hello/engine` is its game crate: the `kit-server-hello` binary, which registers the `runner` minigame, and its engine tests.
- `docs/`: the framework documentation and reviews; `docs/attribution` holds the XRSPS notices.
- `tools/`: repository tooling (`dev`, `check`, `test-suite`, `ensure-cache`, the typed `game.json` reader `game.mjs`) and the guard tests in `tools/test`. The root `package.json` scripts call into it.
- `caches/`: downloaded caches (gitignored). A game that builds on an existing cache pins it in its own `cache-lock.json`, and `corepack yarn ensure-cache` downloads and verifies it. `games/hello` builds its own cache and downloads nothing.

Two rules keep it this way: `engine/` and `packages/` never name a game (the boundary tests and the consts guard enforce most of it), and anything only one game needs lives under that game.

## Quick start

Requires Node.js 22.18 or later, Corepack and a Rust toolchain. Run installs from the repository root.

```sh
corepack yarn install
corepack yarn dev
```

`dev` runs the game `RUNIC_GAME` names (a directory, default `games/hello`). It verifies (or downloads) the cache, builds the content pack (`corepack yarn build-pack`: typecheck gate, bundle and smoke registration, then `pack-data.json`), and runs the game's server in release on ws://127.0.0.1:43594 (`kit-server`, or `kit-server-<game>` for a game whose `engine` crate builds one) next to the client dev server on http://127.0.0.1:3000. `corepack yarn server` runs only the server. `RUNIC_GAME=games/<name> corepack yarn dev` runs another game. The first run compiles the Rust workspace and may take a few minutes.

Open http://127.0.0.1:3000, press New User and choose a name and a password. A game can offer wallet sign-in instead or as well (`signIn` in its `game.json`, [docs/SIGN-IN.md](docs/SIGN-IN.md)): the wallet signs a "Sign-In with Ethereum" message (EIP-4361) and the server checks the signature offline, so local sign-in needs no keys and nothing in `.env`. With no `RUNIC_SIGN_IN_HOSTS` or `PLAY_DOMAIN` set, the server takes messages signed for any localhost. Only externally owned accounts can sign in with a wallet; contract wallets (ERC-1271) are not supported.

Character data lives in `.runic/gamemodes/<gamemode>/game.sqlite`; set `RUNIC_DATA_DIR` to choose another runtime data root. Developer overlays are available with `?debug`.

The client uses Vite. `corepack yarn build` creates the production client in `apps/client/build`; `corepack yarn workspace @xrsps/client preview` serves it locally with the same cache range support and isolation headers as development. Client build configuration uses `VITE_*` variables (see the client `.env.example`).

## Tests

```sh
corepack yarn test    # node tools/check.mjs full
corepack yarn check   # node tools/check.mjs quick
```

`tools/check.mjs` holds every check at two levels. `quick` needs no game cache or browser: the guard tests in `tools/test` (including the engine consts guard), the typecheck of every game's `studio/` and `tests/` folders, the unit tests, `cargo fmt --check`, clippy (kit-server and hello-engine also without their default `chain` feature), the game data tools' Python tests when `python3` is installed, and the contracts when `forge` is installed. The pre-push hook runs it; enable the hook once with `git config core.hooksPath .githooks`. `full` adds the pinned cache, the full TypeScript check, the cache tests, the content pack, `cargo test --workspace`, the wasm32 build and the production client build; `corepack yarn test` and the manual-only CI workflow run it. GitHub Actions are disabled to avoid hosted-run costs.

`tools/test-suite.mjs` is the one TypeScript test runner. It runs the client, Runic and kit test folders, every game's `test/` and `tests/` folders (a game is a directory under `games/` with a `game.json`; its suite is named after the game), the kit runtime check, and each workspace package that has its own `test` script (studio with its service, world-authoring) through that script. Every test file in a test folder declares `// @test-environment: unit` or `cache`; unclassified files fail discovery. Run `node tools/test-suite.mjs unit` without game assets or `node tools/test-suite.mjs cache` for integration coverage, and `node tools/test-suite.mjs unit <suite>` for one suite; `--list` prints the inventory. Cache tests first verify the archive identity and SHA-256 checksums in `tools/cache-lock.json` for each game whose cache tests run (whatever `RUNIC_GAME` names), and a filesystem audit rejects unit tests that read a cache root (`caches/`, `RUNIC_CACHE_DIR` or an authored cache under the data dir). `RUNIC_TEST_CONCURRENCY` (default cores minus two) and `RUNIC_TEST_TIMEOUT_MS` (per file, default 120000) tune a run; a file that needs longer declares `// @test-timeout: <seconds>`. Engine tests on their own: `cargo test`.

## Runic: content as React components

Game content can be written as components over the kit registry. The design is in [docs/RUNIC.md](docs/RUNIC.md); the documentation is published at https://0xdiid.github.io/runic/ and builds locally from `docs/`:

```sh
corepack yarn docs
```

Open http://127.0.0.1:8788/. The core is `packages/runic`.

Reusable [character creation](docs/CHARACTER-CREATION.md) lets games declare appearance catalogues, persist per-player drafts, and apply a confirmed choice.

## Studio

The room editor lives in `apps/studio`, backed by its local service and the `world-authoring` package. Run `corepack yarn studio` for editing and Runic playtests of the game `RUNIC_GAME` names.

## Local validation policy

Run checks sparingly and according to the change. For content edits, `corepack yarn build-pack` is the gate (typecheck, bundle, smoke registration). Typecheck the affected workspace when interfaces or types change. Build the client when client code, dependencies, assets, or bundler configuration warrant it. Reserve the full suites for broad changes, releases, or an explicit request.

Run specific client regressions from the repository root, retaining their declared cache classification, required cache verification, and cache-access auditing:

```sh
node tools/test-suite.mjs --files games/<name>/client/tests/<file>.test.ts
```

Pass multiple repository-relative paths after `--files` to run them together. Unknown paths fail instead of silently running nothing or expanding to the full suite. Re-enabling hosted GitHub Actions requires an explicit decision; pushing commits must not trigger them.

For changes to player opacity or shader inputs, an optional GPU check is available:

```sh
node --import tsx apps/client/scripts/serve-player-alpha-check.mjs
```

Open `http://127.0.0.1:8844` in a WebGL2 browser and check the displayed PASS/FAIL result; stop the server with Ctrl-C. It checks production vertex packing/decoding and the player fragment shader using fixture triangles and textures, including RGB blending over an opaque background. It does not start the game, load caches, or run automatically.

The cache-backed implementation downloads game assets separately; their rights are not covered by the source license. RuneScape and Old School RuneScape are Jagex trademarks; this project is unaffiliated.
