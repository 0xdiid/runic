# Getting started

This page takes you from a fresh clone to a running game, then shows where everything lives and what to read next.

## What you need

- Node.js 22.18 or later, with Corepack (it ships with Node)
- A Rust toolchain (`rustup`), for the game server
- A browser with WebGL2

Nothing else. The sample game builds its own assets and downloads nothing.

## Run the sample game

```sh
git clone https://github.com/0xdiid/runic
cd runic
corepack yarn install
corepack yarn dev
```

The first run compiles the Rust workspace, which takes a few minutes. After that, `dev` does four things each time it starts. It does not watch your files, so stop it and start it again after a change:

1. Builds the game's cache (its models, maps, sprites and interfaces).
2. Builds the content pack: typechecks the game's TypeScript, bundles it and checks that it registers.
3. Starts the game server on `ws://127.0.0.1:43594`.
4. Starts the client dev server on `http://127.0.0.1:3000`.

Open http://127.0.0.1:3000, press **New User**, and choose a name and a password. You land in the Hello world: a small field with a bot to talk to and a minigame to run.

Character data is saved in `.runic/gamemodes/<gamemode>/game.sqlite`. Delete that file to start the world over. Set `RUNIC_DATA_DIR` to keep the data somewhere else.

## The commands you will use

| Command | What it does |
| --- | --- |
| `corepack yarn dev` | Build and run the game, server and client together |
| `corepack yarn server` | Run only the game server |
| `corepack yarn build-pack` | Build only the content pack. The fastest check for a content edit |
| `corepack yarn check` | The quick checks: guard tests, unit tests, formatting and clippy |
| `corepack yarn test` | Every check, including the cache tests and the production build |
| `corepack yarn studio` | The room and object editors |
| `corepack yarn docs` | Build this documentation and serve it locally |

Every command works on one game: the directory `RUNIC_GAME` names, or `games/hello` when it is unset.

```sh
RUNIC_GAME=games/mygame corepack yarn dev
```

`RUNIC_PORT` and `RUNIC_CLIENT_PORT` move the server and the client to other ports, so two games can run side by side.

## How the repository is laid out

| Directory | What is in it |
| --- | --- |
| `engine/` | The Rust engine: the tick, the simulation, the protocol and the server (`kit-server`) |
| `packages/kit` | The content API and the pack build |
| `packages/runic` | The React components over the content API |
| `packages/cache`, `packages/protocol` | Cache and wire code shared by the client and the tools |
| `packages/world-authoring` | Room, object and model authoring, used by Studio and by games |
| `apps/client` | The WebGL browser client |
| `apps/studio` | The editors and the operator console |
| `games/hello` | The sample game |
| `deploy/` | Scripts and configuration for a single-VM production deploy |
| `tools/` | The `dev`, `check` and test runners behind the commands above |

Two rules hold the layout together. The engine and the packages never name a game. Anything only one game needs lives in that game's directory.

## Start your own game

A game is one directory under `games/` with a `game.json` at its root. `games/hello` is the smallest complete one, so the usual start is to copy it:

1. Copy `games/hello` to `games/<name>`.
2. In the new `game.json`, change `name`, `title`, the gamemode ids and the cache `name`. [The game manifest](GAME-JSON.md) explains each field.
3. Delete the copied `engine` directory unless you need custom Rust. A game without one runs on the stock `kit-server`, which is what most games want.
4. Run `git init` in the new directory. `games/*` other than `hello` is ignored by git here, so without it your game is in no repository.
5. Run `RUNIC_GAME=games/<name> corepack yarn dev`.

Then change the content. [Hello, Runic](HELLO-WORLD.md) walks through every part of the sample: the manifest, the cache, the components, the interface and the rules data. Hello has no combat, gear, shops or game interface; [Beyond Hello](BEYOND-HELLO.md) covers adding them.

The copied cache files refer to each other (a model's `.obj` names its `.mtl`, a spot animation names its model and sequence). Delete them in groups, and read a cache build error as possibly naming the file that points at the missing one.

Keep your game in its own repository if you do not want it in a fork of the engine. `games/*` other than `hello` is ignored by git here, so a game repository cloned into `games/<name>` sits beside the engine without being part of it. Record the engine commit your game is tested against in a file in the game repository, so a deploy can check out the matching engine.

## What to read next

- To build content: [Hello, Runic](HELLO-WORLD.md), then [Beyond Hello](BEYOND-HELLO.md) and [Adventure HUD](ADVENTURE-HUD.md).
- To make art, maps and interfaces: [Cache authoring](CACHE-AUTHORING.md) and [Authoring VFX](VFX-AUTHORING.md).
- To choose how players log in: [Sign-in](SIGN-IN.md) and [Guest play](GUEST-PLAY.md).
- To check your work: [Testing](TESTING.md).
- To put it online: [Deploying](../deploy/README.md).
- To understand the engine: [Architecture](ARCHITECTURE.md), the [Determinism contract](DETERMINISM.md) and the original design, [Runic: the React of RPGs](RUNIC.md).
