# Beyond Hello: building a full game

`games/hello` shows how a game is laid out. It has no combat, no items to wear, no shops and no interface beyond one sign. This page covers what you meet when you add those, in the order you are likely to meet them. Every rule here was checked against the engine source; the file to read is named beside each one.

## The work loop

- `corepack yarn dev` does not watch your files. After any change to the pack, the cache source or the data files, stop it and start it again.
- `RUNIC_GAME=games/<name> corepack yarn build-pack` is the fast check: it typechecks and bundles your pack and proves it registers. Run it after every edit.
- `corepack yarn check` tests the engine and `games/hello`. It does not load your game. Run it once before you ship, not after every edit.
- `games/*` other than `hello` is ignored by git here. Run `git init` inside your game directory, or your work is in no repository at all.
- Use the stock server. Set `"ruleset": "default"` and delete the copied `engine` directory. `games/hello/engine` exists only to register Hello's one minigame.

## Bind what players click

An NPC or an object offers the options its cache definition lists (`actions` in `npc.json` and `loc.json`). Content binds a handler to them.

```ts
registry.registerNpcInteraction(ELDER, ({ player }) => talk(player), "Talk-to");
registry.registerNpcInteraction(TRADER, ({ player }) => shop(player), "Trade");
registry.registerLocInteraction(BANK_CHEST, ({ player }) => bank(player));
```

The two calls differ in one way that matters:

- `registerNpcInteraction` matches the option text exactly. Leave the option out and no click reaches the handler; the server logs `no handler for npc <type> op <n>`.
- `registerLocInteraction` with no action handles every option the object has.

An NPC option named in rules `ids.attackOps` (usually `"Attack"`) never reaches content. It starts combat.

## Turn combat on

`"features": { "combat": true }` in `rules.json` is the switch, but combat reads six other things. Miss one and you get a load error, or a fight that looks wrong. The whole list:

1. **Skill roles.** `ids.skills` gives the index of `attack`, `strength`, `defence`, `hitpoints`, `ranged` and `magic` in your skill list. Give hitpoints a starting level through `skills.initialXp` and `skills.minLevel`.
2. **Equipment.** `"equipment": { "slots": 14, "ammoSlot": 10 }`. Leave the block out and players have no slots at all. `ids.slots` names the weapon slot and maps each cache wear position to a slot; `ids.wearOps` lists the item options that wear an item.
3. **Timers.** `"timers": { "hitpointRegen": 100, "deathTicks": 5, "activeCombat": 17, ... }`. A missing `hitpointRegen` reads as 0, which heals every tick.
4. **Two hitsplats.** `combat.hitsplats` needs a `block` id and a different `damage` id, each one an entry in your cache's `hitsplat.json`. If the two ids are equal, every hit shows 0 and awards no XP, while the target still loses health. `observer` is a map and may be left out.
5. **The unarmed attack.** `combat.traits` (type, style, `rangeTiles`, `speedTicks`), `combat.attackAnim` and `combat.bonuses` (fourteen numbers) describe a player holding nothing.
6. **NPC combat data.** `engine.npcTypes` in `game.json` names a table keyed by NPC type: a `combat` block (levels, `maxHit`, `attackSpeed`, the defence numbers), `animations`, and aggression. The engine reads an NPC's combat numbers from its row. `engine.dropTables` and `engine.dropRules` give it loot.

Weapons come from the pack. List the section in `game.json` and register it:

```json
"engineProviders": ["weapons"]
```

```ts
kit.hooks.setEngineProviders({
  weapons: {
    // One profile per weapon item, plus item 0 for bare hands.
    profiles: () => [{ itemId: 0, category: 0, attackSpeed: 4, styles, sequences }],
  },
});
```

`build-pack` fails when a listed section is not registered. The section shapes are in `packages/kit/src/engineProviders.ts`, and the rules structures in `engine/kit-sim/src/rules.rs`.

Two things the stock ruleset leaves at zero: `player.skills.combatLevel` (a ruleset computes it; compute your own in the pack if you show one), and run energy, so running is free.

A load error such as `invalid type: integer 0, expected a map` names no field. It means a block in `rules.json` has the wrong shape; compare the block you last edited with its struct in `rules.rs`. Unknown keys under `ids`, `timers`, `features` and `constants` are also errors.

## Give the game an interface

The stock client draws the world, a plain chat and right-click menus. Everything else is yours. There are two routes:

- **The Adventure HUD.** You describe panels, buttons, an inventory and a tracker as data, and the client draws them. This is the short route, and [Adventure HUD](ADVENTURE-HUD.md) shows how to mount it.
- **Authored interfaces.** You build widget groups in the cache ([Cache authoring](CACHE-AUTHORING.md)) and open them with `host.interfaces`. This is how a classic inventory grid or minimap frame is made.

`host.dialog.open` and `host.dialog.options` draw into the chatbox dialog groups that rules `ids.dialog` names. A game whose cache has no such groups sees nothing, with no error. The engine has no ready-made dialogue tree, shop, bank or quest log either. Keep their state in `player.state`, and draw them with one of the two routes above.

## Homes and other private places

`host.scenes` gives a player a saved, private copy of part of your map.

```ts
host.scenes.define(player, "home", { templateChunks, destination, exit, access: "owner" });
const entry = host.scenes.enter(player, player, "home");
host.scenes.placeLoc(player, "home", { offsetX, offsetY, level: 0, id: BED });
host.instances.dispose(player, exit); // leave
```

- `templateChunks` copies 8 by 8 tile chunks of the authored map into the instance. Build the room once somewhere players cannot walk to.
- A copy lands at `destinationChunkX` and `destinationChunkY`, 6 when left out. Placed objects use offsets from the instance's base tile, so work that base out once from where `enter` puts the player.
- Placed objects are saved with the owner and shown live to visitors. What each one means (a bed that heals, a chest that stores) is ordinary content bound to the object id.

The types are `Scenes` and `OwnedSceneSpec` in `packages/kit/src/host.ts`.

## Commands and ranks

`registry.registerCommand(name, handler, rank)` adds a `::name` chat command. The rank defaults to `developer`, so a new account cannot run it. To make yourself a developer locally, start the server with your account named:

```sh
DEVELOPER_USERNAMES=myname RUNIC_GAME=games/<name> corepack yarn dev
```

`ADMIN_USERNAMES` and `MODERATOR_USERNAMES` work the same way. On a running world, `kit-server operator --gamemode <id> --db <game.sqlite> rank <account> <rank>` sets a rank for good.

Teleport, grant and heal commands at developer rank make playtesting far faster. Keep them at that rank so they cannot ship open to players.

## State that lasts

- `player.state` is saved with the account and replayed by the validator. Put quest stages, shop stock and house contents there.
- Variables in your pack's module scope are lost whenever the server restarts or the pack is upgraded. Use them only for values you can rebuild.
- Long-running scripts and scheduled callbacks have their own rules about what survives a walk, a logout and a restart: [Script lifecycle](SCRIPT-LIFECYCLE.md).

## Check it in a browser

The client needs WebGL2, so an agent needs a real browser tool, not a headless fetch. Sign-in is a canvas, so drive it with clicks and typed keys. Play each slice from a fresh account as well as a levelled one: a cheat-assisted run tells you the systems work, not that the game is paced well.

[Testing](TESTING.md) covers the automated checks.
