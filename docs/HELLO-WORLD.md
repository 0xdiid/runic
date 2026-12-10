# Hello, Runic

How to start a new game on Runic, by way of the smallest one in the repo: `games/hello`. It uses the generic kit only, the `default` ruleset, its own tick length, movement speeds, appearance block and sync limits, one skill and no combat, and its only Rust is a server binary that registers its `runner` minigame (`games/hello/engine`). `games/hello/engine/tests/hello.rs` builds it, boots it on kit-server, plays it and checks that the validator replays every tick with no mismatches.

## The files

```
games/hello/
  game.json        what build-pack bundles and what kit-server boots
  pack.ts          the content: gamemodes, bindings, custom intents and messages
  data/rules.json  the engine's world rules for this game
  cache/           the source of the game's own dat2 cache (kit-cache-build)
  engine/          hello-engine: the kit-server-hello binary (the runner minigame) and the engine tests
```

### game.json

```json
{
  "name": "hello",
  "title": "Hello",
  "entry": "pack.ts",
  "ruleset": "default",
  "defaultGamemode": "hello",
  "gamemodes": { "hello": ["hello"] },
  "engine": { "rules": "rules.json", "npcSpawns": "npc-spawns.json", "npcSpawnTypes": "npc-spawn-types.json", "items": "item-rules.json" },
  "cache": { "name": "hello", "game": "oldschool", "source": "cache" },
  "client": { "title": "Hello", "loadingText": "Hello is loading - please wait..." }
}
```

- `ruleset` names the engine ruleset the server boots. The stock `kit-server` binary knows `default`, and a new game should use it with no `engine` directory. Hello runs `default` too, but on its own `kit-server-hello` binary, only because that is where its minigame is registered. A game with Rust of its own registers its rulesets and minigames in its own server binary (`kit_server::registry::Registry`, as `games/hello/engine` does for hello's `runner` minigame). `default` is `kit_sim::DefaultRules`: neutral policy everywhere, PvP only inside the pack's PvP zones.
- `gamemodes` maps each gamemode id to its layers, bottom first. Gamemode ids are free text.
- `engine` points at the world tables under `data/` (default data root). Every one is optional. Hello ships `rules`, one NPC spawn (the Greeter, npc 0) with its spawn type, and the rules of item 1 (a ground item needs one). The others are `npcTypes`, `dropTables` and `dropRules` (see `tools/game.d.mts`).
- `cache` names the game's own dat2 cache, built from `cache/` over an optional base cache; `client` sets the browser client's title and loading text.
- Add `files` for data content reads with `data.packFile`, `engineProviders` for the combat and magic sections a combat game registers (`packages/kit/src/engineProviders.ts`), `cache` and `client` for the browser client (`apps/client/config/gameConfig.ts`). Players sign in with a name and password unless `signIn` says otherwise ([SIGN-IN.md](SIGN-IN.md)).

### pack.ts

The entry exports `createKit`, `register(kit)` and the declarations build-pack writes into the pack data:

```ts
export const WAVE = defineIntent("wave", { times: "int" });
export const WAVED = defineMessage("waved", { total: "int" });

export function register(kit: Kit): void {
  const { host, registry } = kit;
  registerGamemode(kit, game, {
    hello: () => {
      host.events.on("player:login", ({ player }) => host.messages.game(player, "Welcome to Hello."));
      registry.registerCustomIntent(WAVE, ({ player, fields }) => {
        const total = Number(player.state.get("waves") ?? 0) + Math.max(0, fields.times);
        player.state.set("waves", total);
        host.messages.game(player, `You wave. That makes ${total}.`);
        host.client.send(player, WAVED, { total });
      });
    },
  });
}

export const customIntents = () => [WAVE];
export const customMessages = () => [WAVED];
```

Each wave also plays hello's own spot animation, `host.animation.playerSpot(player, 8000)`: config 8000 in `cache/spotanim.json`, a ring of sparks (`models/65030.obj`) that spins, rises and fades (seq 30004 playing `anims/30002.gltf`), scaled and relit ([CACHE-AUTHORING.md](CACHE-AUTHORING.md)). Hello's init also places a static ground item (`host.groundItems.registerStatic`, item 1 beside the spawn), counts logins in `player.state` (a new content epoch fires `player:reattach` instead, so it never counts twice), and opens a signpost on login: a custom group (`customWidgets()`, group 900) whose `input` node sends what the player types to `registry.onButton(900, 2, ...)` as the event's `text`.

- Content talks to the engine only through `@runic/kit`. OSRS vocabulary lives in the OSRS game's own kit package; a new game does not import it, and build-pack enforces that: a bundle may read only its game's directory and `roots` and the framework packages (`kit`, `runic`, `protocol`).
- A custom intent is the client's way to ask for something the engine has no intent for. The engine checks its fields against the declaration before content sees it.
- `player.state` is persisted with the account's save and replayed by the validator.
- Other bindings: `registry.register*` for NPCs, locs, items, interfaces, commands, zones and ticks; `host.scenes` and `host.groups` for owned scenes (a house, a clan hall); `host.client.send` for the pack's own server messages.

### data/rules.json

The pack is the only source of these facts. `ids` and `constants` have no useful defaults. Leave `ids` out and every id is zero; include it and it must name every group, or the load fails on the missing one. An unknown key under `ids`, `constants`, `timers` or `features` also fails the load. `playerSync`, `npcSync`, `movement`, `tickMs` and `appearanceSchema` fall back to the engine's defaults, and `build-pack --game` prints the ones a game leaves out. Hello's:

| key | hello | what it does |
|---|---|---|
| `spawn` | 3222, 3218, 0 | where a new account starts |
| `tickMs` | 400 | milliseconds per tick, fixed at genesis (DETERMINISM.md section 1) |
| `movement` | walk 1, run 3 | tiles per tick; more than two steps sync as a glide (a flagged near teleport) |
| `anim` | idle 30002, the rest 30003 | the player's idle, walk, run and turn seqs, hello's own (`cache/seq.json`, `cache/anims/30001.gltf`); a game that leaves it out sends none |
| `playerSync` | 20, 20 | view distance and new players added per frame (15 and 40 by default); `maxPlayers` caps the world's player slots (2048 by default, the most the player info format indexes) |
| `npcSync` | 20 | how far players see NPCs (15 by default); `maxLocal` caps the NPCs streamed at once (255, the format's most) |
| `skills` | one skill, ten levels | the XP table and the skill list (`initialXp` sets the count) |
| `ids` | every group; `skills` has every role 0, no `prayer` or `agility` | the interface, var, item, animation and sound ids the engine uses (hello carries the OSRS values it used to inherit). Skill roles are by index: `hitpoints` and the combat roles (checked against the skill list only with combat on), and the optional `prayer` and `agility`; a role past the skill list fails at load |
| `constants` | the OSRS tunables | container sizes, combat, ground, run energy, PvP, death and social limits |
| `features` | `combat: false` | leaves out the combat tick, NPC aggression, the PvP HUD and the combat panel |
| `appearance` | four kits, three colours | a new player's look; kits 10 to 40 are hello's own (`cache/idk.json`, one per schema kit slot), so a standalone build has a body |
| `appearanceSchema` | six slots, wide `slotBases`, two `recolors` | the appearance block's layout on the wire; `slotBases` (kit 1024, item 4096) lets kit ids pass 255; `recolors` are its hair and tunic palettes |

Other blocks a game may want:

- `equipment`: `slots` and `ammoSlot`. Without it players have no equipment slots.
- `timers`: tick counts for death, combat logout protection and regeneration. Without `hitpointRegen`, players heal every tick.
- `combat`: the hitsplat ids and the unarmed attack, needed once `features.combat` is on. [Beyond Hello](BEYOND-HELLO.md) lists everything combat reads.
- `ruleset`: the ruleset's own data.
- The zones file below.

### Zones

PvP, multi-combat and safe areas are a data file, `areas.json`, listed under `files`. Each zone has places (`rects`, `polygons`, `regions`) or `levels` (level bands) and flags:

```json
{ "zones": [
  { "name": "arena", "flags": ["pvp", "levelRange"], "levels": [{ "rect": [3200, 3230, 3220, 3250, 0], "level": 5 }] },
  { "name": "pit", "flags": ["pvp", "multi", "safeDeath"], "rects": [[3240, 3240, 3250, 3250, 0]] },
  { "name": "lobby", "flags": ["safe"], "rects": [[3200, 3230, 3205, 3235, 0]] }
] }
```

Flags: `pvp`, `levelRange` (the zone's level limits fights by combat level), `multi`, `safe` (carved out of every PvP zone), `safeDeath` (a death loses nothing), `pvpSupplies`, `mainWorld` (instanced copies drop `pvp` and `safeDeath`). The OSRS wilderness is one `levelRange` PvP zone in the OSRS game's `data/engine/areas.json`.

## Build and run

```sh
# the pack: dist/pack.js, pack.manifest.json, pack-data.json
node --import tsx packages/kit/scripts/pack.ts --game games/hello

# the cache: one map square (50, 50), a few objs, npcs and locs (docs/CACHE-AUTHORING.md)
cargo run -p kit-cache-build --bin kit-cache-build -- \
  games/hello/cache /tmp/hello-cache

# the server, on a port of its own (pack-data.json is read from beside the pack)
cargo run -p hello-engine --bin kit-server-hello -- --port 43601 --gamemode hello \
  --pack games/hello/dist/pack.js \
  --cache /tmp/hello-cache --db /tmp/hello/game.sqlite
```

To play it in the browser, `RUNIC_GAME=games/hello corepack yarn dev` builds the cache, serves it to the client and starts kit-server with it ([CACHE-AUTHORING.md](CACHE-AUTHORING.md), "Playing it in the client"). `RUNIC_PORT=43711 RUNIC_CLIENT_PORT=3711` moves kit-server and the client off the default ports. Hello's cache has no base: login, the world, the sign, chat and music come from hello's own source alone, and nothing is downloaded. `apps/client/tests/hello-client.test.ts` runs hello's entry frames through the client.

`--collision engine/fixtures/collision` instead of `--cache` boots on the engine's fixture map squares. The test builds hello's cache without the base and boots on the collision of its one authored square. The ruleset comes from the manifest; `--ruleset` overrides it.

Operators act from outside the world too: `kit-server operator --gamemode hello --db /tmp/hello/game.sqlite ban pip` queues a journaled ban the running world takes on its next tick (an offline account's save is edited the same way).

## Test it

```sh
cargo test -p hello-engine --test hello
```

It logs a new account in, checks the spawn tile and the 400 ms tick, runs three tiles in one tick, waves twice through the custom intent, settles the validator (zero mismatches) and reads the save back from the database.

## What a new game still meets

- The browser client renders from a dat2 cache, which `kit-cache-build` authors (models, sprites, interfaces, CS2; docs/CACHE-AUTHORING.md). A game with no gameframe opens its modals as the top-level interface (a player with no root); `host.interfaces.openRoot(player, group)` sets one. With no chatbox in its `client_layout` (`chatInput.group` -1) the client shows a plain chat over the view: the chat history and a line to type in, drawn in the cache's `FONT_PLAIN_12`. A game with no client module gets one world named for it and plain title buttons; game.json `client.ids` names the fonts its cache holds and `client.login` overrides the world list and title sprites. `client.login.titleSprites` maps login roles to sprite archive names, which an authored `sprites/<id>.json` `name` sets (hello's title box and button, sprites 8002 and 8003; [CACHE-AUTHORING.md](CACHE-AUTHORING.md)). `client.login.background` and `client.login.logo` name image files in the game dir (hello's `login/background.png` and `login/logo.png`); the client's dev server and `corepack yarn build` serve them at `/game/<path>`. `client.login.music` is the login screen's track, an id or a music archive name (hello's 9000; the OSRS module's "scape main"); without it the login is silent. The OSRS module supplies `/images/loading-bg.jpg` and draws its cache's `logo` title sprite; a game with neither image nor sprite draws none. game.json `client.render` sets the world's sky, fog, draw distance, brightness, texture filtering and light over the OSRS look; hello's sky is dusk purple and its fog starts a third of the way out ([CACHE-AUTHORING.md](CACHE-AUTHORING.md), "Playing it in the client").
- The `kit-server` binary links no game's Rust; a game's own registrations go in its `kit-server-<name>` binary. `features.combat` in the pack's rules turns the combat engine on.
- The protocol keeps the OSRS family's shapes: 2048 player indices, the update block masks, the appearance block's trailing fields (animations, combat level, names).
- A game with combat writes a ruleset only for what differs from `DefaultRules` (`impl WorldRules for Mine {}` boots) and registers the engine providers its combat reads.
  Movement policy is available without combat too: `WorldRules::players_block_each_other()` defaults to `true`. Return `false` to permit players to share destinations and walk through one another; map collision and movement locks still apply.
