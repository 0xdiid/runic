# Porting content to Runic

This is the working guide for converting a gamemode module from imperative registry calls to Runic components. Read it in full before touching a module. The reference ports are `gamemodes/vanilla/quests/definitions/cooksAssistant/CooksAssistant.tsx`, `gamemodes/vanilla/quests/definitions/dorics/DoricsQuest.tsx` and `gamemodes/vanilla/spellbook/BerryBushes.tsx`.

## The rule

Every registration a module makes becomes a rune or a hook in a component. When you are done, the module contains no `registry.register*`, `registry.onButton` or `services.system.eventBus.on` calls outside Runic runes and hooks, and no module-level per-player `Map`s. The old implementation is replaced, not wrapped.

Keep the module's exported `registerX(registry, services)` function as a one-line mount entry, because tests and `gamemodes/vanilla/index.ts` call it:

```ts
export function registerWoodcutting(registry: IScriptRegistry, services: ScriptServices): void {
    getRunicRoot(registry, services).mountWorld(createElement(Woodcutting));
}
```

Everything else in the file is the component and the data it reads.

## Scopes

- **World scope** (`mountWorld`): one component instance shared by every player. Use it for everything that is not per-player: skill handlers, doors, shops, widgets, item ops, generic verbs. Handlers get the engine event with `event.player`. World state lives in `useState`/`useRef` in the component (per-tile depletion, trackers), never in module-level variables.
- **Player scope** (`mountPlayer`): rendered once per online player, plus once in a probe scope. Use it for quests, diaries, per-player NPCs, and anything that kept a `Map<playerId, …>`. Hooks (`usePlayer`, `useQuestStage`, `useSelect`, `useVarp`) read that player's state. Per-player NPCs are `<QuestNpc>`; zone presence is `<Area>`; per-player bus listeners are `useEvent`.
- **Probe scope**: player trees also render once with a fake player before anyone logs in, so unconditional runes register their keys up front. `useSelect` returns its fallback there, `useEvent`/`useEngine` do nothing, spawns are skipped. Declare hydrated runes unconditionally and gate behaviour inside handlers; a rune that only exists at a later stage is bound when a real scope reaches that stage.

## Registry call → rune

| Old call | Rune |
|---|---|
| `registerLocScript({locId, action, handler})` / `registerLocInteraction` | `<loc id={locId} hydrate ops={{ [action]: handler }} />` |
| `registerLocAction(action, handler)` | `<loc id={ANY_LOC_ID} ops={{ [action]: handler }} />` |
| `registerItemOnLoc(itemId, locId, handler)` | `<loc id={locId} hydrate itemOn={{ [itemId]: handler }} />` or `itemOn={handler}` for `ANY_ITEM_ID`; or on the item: `<item id={itemId} on={{ loc: { [locId]: handler } }} />` |
| `registerNpcScript({npcId, option, handler})` / `registerNpcInteraction` | `<npc id={npcId} hydrate ops={{ [option]: handler }} />`; talking NPCs use the glue's `<Npc id hydrate talk={…}>` which binds "talk-to" and the option-less key |
| `registerNpcAction(option, handler)` | `<npc id={ANY_NPC_ID} ops={{ [option]: handler }} />` |
| `registerItemOnNpc(itemId, npcId, handler)` | `<npc id={npcId} hydrate itemOn={{ [itemId]: handler }} />` |
| `registerNpcPreDeath` / `registerNpcAttack` / `registerNpcMagicHit` | `<npc id hydrate onPreDeath onAttack onMagicHit />` |
| `registerItemAction(itemId, handler, option)` | `<item id={itemId} ops={{ [option]: handler }} />` (`id` may be an array) |
| `registerItemOnItem(a, b, handler)` | `<item id={a} on={{ item: { [b]: handler } }} />` (both directions are registered) |
| `registerItemOnPlayer(itemId, handler, option)` | `<item id on={{ player: handler }} />` or `player: { [option]: handler }` |
| `registerItemOnGround(itemId, targetId, handler)` | `<item id on={{ ground: { [targetId]: handler } }} />` |
| `registerEquipmentAction(itemId, handler, option)` | `<item id worn={{ [option]: handler }} />` |
| `registerEquipmentOption(option, handler)` | `<item id={ANY_ITEM_ID} worn={{ [option]: handler }} />` |
| `registerGroundItemInteraction(itemId, handler, option)` | `<obj id={itemId} ops={{ [option]: handler }} />` |
| `registerActionHandler(kind, handler)` | `<action kind={kind} run={handler} />` (world scope; `ctx.next` is the prior kind handler) |
| `registerWidgetAction({widgetId, opId, option, handler})` | `<widget id op option run={handler} />` |
| `onButton(group, component, handler)` | `<ifbutton group at run={handler} />`, or `<component at onButton>` inside an `<interface>` |
| `registerZone(def, {enter, exit, step})` | `<zone id bounds levels worldViews onEnter onExit onStep />` |
| `registerRegionHandler(regionId, handler)` | `<region id onEnter onLeave />` |
| `registerTickHandler(handler)` | `useTick((tick) => …)` |
| `registerCommand(name, handler)` | `<command name run />` |
| `registerDragHandler(group, handler)` (was `if_buttond`) | `<drag group run />` |
| `eventBus.on(event, handler)` | `useEvent(event, handler)` (per scope in player trees, once in world trees) |
| `services.gathering.registerTracker`, providers, `InterfaceService.onInterfaceOpen`, `services.widgetCloseHandlers.set`, boss scripts | `useEngine(() => { …register…; return () => …unregister… })` |

Handlers receive the same event objects as before plus `event.next`, the handler that held the key before Runic bound it. Use `event.next?.(event)` where the old code looked a handler up at register time and delegated (quest gates over skill handlers, item-on-loc fallbacks). A handler may return a generator to run it as a script (`yield wait(n)`).

Temporary loc swaps: `temporaryLoc(services, { id, at, replaces, rotation, lifetime, owner })` places an owner-scoped (or world-view) swap and returns its revert; `<loc at={tile} replaces={oldId} lifetime>` inside a player scope does the same declaratively, reverting on unmount. `id: 0` removes the loc. Cleanup is conditional on the write’s native ownership token, so a newer swap in the same slot survives old cleanup. The returned native `TemporaryLocChange` includes `token`; imperative native callers can pass it as the sixth argument of `locs.clearTemporary(scope, oldId, tile, level, oldShape, token)`. Omission retains unconditional legacy clear. `temporaryLoc` uses the normalized receipt automatically. JSX owner cleanup retries native refusal after unmount within the current sandbox; expired, cleared or superseded ownership settles without deleting a replacement. Tokens survive checkpoints and cannot be reused after scope deletion or player-ID reuse.

Persistent shared spawns can declare a stable source name:

```tsx
<loc sourceKey="garden:fountain" id={100} at={{x: 3224, y: 3220, level: 0}} shape={10} />
<loc sourceKey="garden:lantern" id={100} at={{x: 3224, y: 3220, level: 0}} shape={10} />
```

`sourceKey` is unique among mounted declarations within a world/plane; `worldView` selects a shared scene and defaults to the overworld. Identical IDs, shapes and tiles remain independent. Geometry and saved ownership publish in one native transaction. Unmount consumes only its own ownership generation; old cleanup cannot delete a newer mount. `namedLoc(services, {sourceKey, id, at, shape, rotation, worldView})` offers the same contract for imperative adapters and returns an idempotent cleanup. Named declarations reclaim ownership on `world:reattach`, after the snapshot is restored and before player reattachment, including empty worlds. Inactive ownership generations remain as tombstones to prevent stale cleanup reuse. A successful imperative replacement retires the previous mount’s epoch subscription; failed replacement leaves the current owner active. Once removal starts, epoch callbacks cannot reclaim the source. JSX cleanup retries refused native removal on ticks within the current sandbox, even after root unmount, and generation checks protect newer declarations. Imperative callers can retry the returned cleanup themselves. Durable disposal across a fresh content epoch remains part of KIT-30/KIT-31.

This shared persistent path currently rejects `hydrate`, `replaces`, `lifetime` and player-scoped use. Use the temporary APIs for those scopes. `locs.livePlacement(player, tile, level, id, sourceKey)` selects a named source after composing visible layers. `captureLocTarget(player, host, id, tile, level, sourceKey)` and `resolveLocTarget` retain that key and reject stale identities. A key does not bypass private masks or transform visibility. Keyed input/handler routing remains tracked in the backlog; assigning a source key does not yet give identical-ID locations separate interaction handlers.


Static gamemode `clientData()` may supply `locSpawns` in its gamemode entry:

```ts
locSpawns: [
  { sourceKey: "garden:fountain", locId: 100, x: 3224, y: 3220, level: 0, shape: 10, rotation: 0 },
]
```

The native pack loader commits the selected gamemode's complete spawn list before content registration. These are overworld shared sources with collision, live identity and normal zone replay; the entry dataset no longer sends a second client-only copy. Omitted source keys are derived from the complete placement, independent of row order. Identical rows need distinct explicit names. Invalid geometry and duplicate names reject the batch at boot. Use explicit keys when gameplay must address or change a source.

Static declarations initialize a fresh world. Content epochs restore saved runtime changes, including moved and removed spawns; they do not reapply the original static list over those changes. Migrating edited datasets across pack revisions remains KIT-30. Static `locChanges` and `terrain` still follow the legacy client-only path and are tracked by ENG-91.

Per-player NPC spawns: `<npc id at name wander respawn={false} onSpawn={npc => …} />` (`onSpawn` hands over the NpcState for combat engagement or scripted lines) inside a player scope spawns with `ownerPlayerId`; `<QuestNpc>` is the glue alias. World spawns are the same rune outside a player scope.

Two components in one root binding the same key (two quests sharing an NPC) stack: the one mounted last runs first and its `event.next` is the one mounted before it, then the pre-Runic registry handler. Mount order follows the quest index, so a later quest delegates to an earlier one with `event.next?.(event)` exactly as the imperative wrap did.

A re-render that only changes handler closures does not rebind or respawn a rune: bound handlers read the rune's current props at dispatch time, and a spawn is redone only when a non-function prop (id, tile, name, lifetime) changes. There is no need to memoise `<QuestNpc>` elements.

A player scope mounts when the player logs in, or on their first op through a root. A player-scope `useEvent` only hears about players the root knows; a listener that must see every player on the bus from boot belongs in a world tree.

State that `gamemodes/vanilla/index.ts`, serialization or another module reads through an exported function (surge, grave markers, Desert Treasure bosses) may stay a module `WeakMap` keyed on `PlayerState`. Say so in a comment where it is declared.

`useSelect` selectors must return a primitive or a stable reference: the scope compares results with `Object.is`, so a selector returning a fresh object every read re-renders forever.

## Content primitives

Reach for these before writing the loop by hand. Each keeps the module's action kinds, data shapes, RNG draw order and messages, because tests and the seeded replay pin them.

- **Imports.** Generic host types come from `@runic/kit`; OSRS vocabulary (`Timer`, `SpellbookType`, `DisplayMode`, `GameframeTab`, `BaseComponentUids`, `<MakeX>`/`openMakeX`, teleport and door types) from the OSRS kit package. OSRS rules are content: doors live in `scripts/content/doorState.ts`, music in `music.ts`, the scroll menu and PIN keypad in the OSRS kit (`openScrollMenu`, `openPinEntry`).
- **Requirements** (`gamemodes/vanilla/runic/requirements.ts`, re-exported by the glue): `check(player, services, reqs)`, `enforce` (sends the first failure), `meets`, `skillLevel(player, services, skill, base?)`, `useRequirement(reqs)` for render time. Skill gates format the three level templates (`style: "level-n" | "a-level-of" | "n-skill"`, `to: "mine this rock"`); other kinds carry their own `message`. Keep base vs boosted as the site had it (`base: true`).
- **Timed effects** (`packages/runic/src/effects.ts`): `defineTimedEffect({ key, duration, varbit?, interval?, clearOnTeleport?, onEnd?, encode?, decode? })` gives `read`/`remaining`/`clear`/`serialize`/`restore` usable outside components; `useTimedEffect(def, { onPulse, preparePulse })` advances it with `start(player, tick)` and `advance(player, tick)`. `prepareStart(player, tick)` returns a single-use neutral production transaction so startup can commit with costs or inventory; its `afterCommit` installs derived tracking and sends the countdown only after the enclosing commit succeeds. `preparePulse` returns a reversible transaction committed with the next clock/countdown; rejection retains the original cursor for retry. Legacy `onPulse` is a post-commit callback and is not compensated. Clearing also couples stored state/countdown, and reused connection IDs cannot advance a retired actor. Death, zero hitpoints and optionally a teleport end it; offline time does not count. References: `skills/consumables/{prayerRegeneration,goading,surge}.tsx`.
- **Periodic effects** (`packages/runic/src/periodicEffect.ts`): `usePeriodicEffect({key, interval, eligible, onPulse})` repeats indefinitely while eligible. Its player-owned clock survives checkpoints and content reattachment, catches up skipped simulation ticks and ignores duplicate advances. Full logout pauses the remainder; a transport reconnect to a retained avatar keeps advancing. Leaving eligibility clears the phase. `advance`, `remaining` and `clear` controls are available for explicit lifecycle policies. Clock writes are read back before callback delivery; callbacks run after the clock commits and are not replayed on handler failure. Durable side effects need their own receipt/transaction. `world.players({includeDisconnected:true})` includes retained avatars for simulation work; the default list remains connected-only.
- **Gathering** (`gamemodes/vanilla/spellbook/gathering.tsx`): `useDepletion(name, { live, depleted, onRespawn })` registers a node tracker and swaps locs on depletion and respawn; `<GatheringLoop skill locOps|npcOps>` runs a `GatheringSkill` spec (`prepare`, `interval`, `start`, `rollNow`, `attempt`, `canContinue`, `next`) and owns the action rune, the busy message, snapshots and rescheduling. The loop draws no random numbers; the skill's callbacks do. References: woodcutting, mining, fishing, `thieving/marketStall.tsx`.
- **Production** (`gamemodes/vanilla/spellbook/production.tsx`): `production({ kind, skill, facade, recipe, unit, more, delay })` returns `{ run, request }` for the Make-X loop; `makeX` opens interface 270; `commit` applies slot writes with read-back and rollback; `preparation` covers two-item one-shots. References: `skills/crafting/gemCutting`, `skills/herblore/index.tsx`.

## Dialogue

Dialogue becomes JSX compiled by `compileDialogue`; the runner is unchanged.

```tsx
<Dialogue name="Doric">
  <Stage at={[0, STAGE_STARTED - 1]}>
    <Say npc>Hello there.</Say>
    <Options>
      <Option text="I'd like to use your anvils." echo={false}>{askAnvils}</Option>
      <Option text="Goodbye." />
    </Options>
  </Stage>
</Dialogue>
```

- Text is wrapped greedily at 48 characters (the OSRS chatbox; another game sets `<Dialogue wrap={n}>` or `compileDialogue(node, { wrap })`). Where the original hand-split lines in a way the greedy wrap does not reproduce, or a single line exceeds 48 characters, pass `lines={[…]}`. Every player-visible line must be verbatim.
- A lone function child of `<Option>` is built only when chosen (self-referencing menus). A function among siblings is spliced in eagerly.
- `<Say npc={otherNpcId} name="Greldo">` speaks a line as another NPC (multi-speaker scenes); `<Say npc>` is the dialogue's own NPC.
- `<Run>{ctx => …}</Run>` for side effects, `<Guard>{ctx => bool}</Guard>` to stop, `<ShowItem id>`, `<ShowItems left right>`, `<Message>`.
- Stage branching: `<Stage at={n | [min, max]}>` inside the dialogue, with `stage` passed to `<Npc stage={stage}>`. Item-dependent branches read hooks in render (`useHasItems`, `useCarries`, `useSelect`); the scope re-renders before every op, so talk-time evaluation is preserved.
- Step arrays built with the old `sayNpc()`/`choose()` helpers are still accepted by `talk` and `startDialogue` as an escape hatch for very large trees, but new quest code should be JSX.
- `startDialogue(player, services, node, { npcId, stage })` plays a dialogue from a loc or item handler (gates). Use the services the module registered with (`useServices()`), not `event.services`: the replay harness passes different services per subsystem, and the imperative code captured the registration-time services.

## State

- Quest stage: `useQuestStage(quest)`; writes go through `setQuestStage` (sync and quest list rebuild included).
- Varps/varbits: `useVarp`, `useVarbit`.
- Inventory batches: `dispatch(player, services, actions)` is one transaction with rollback and one snapshot. `<HandIn quest items message>` commits a quest hand-in with completion rewards. For an intermediate exchange, add `transition={{ from, to, give }}`; failed writes preserve both items and stage.
- World state (depletion, open doors, stall stock): component `useState`/`useRef`. A hydrated `<loc hydrate id at>` whose `id` prop changes emits the loc change.

## Production

Use `recipeProduction` from `@runic/kit/production` for declared recipes. Register its `run` with an `<action>` and call `request` after the game's menu validates a selection. Numeric item and skill identifiers come from the game; the executor imports no OSRS policies.

```ts
const weaving = recipeProduction({
  kind: "workshop.weave", skill: craftingSkillId, delay: 3, maxCount: 20,
  recipe: ({ product }: { product: number; count: number }) => recipes.get(product),
  ready: (player, host, recipe) => canWeave(player, host, recipe),
});
// A recipes entry declares:
// { exchange: { take: [{ item: fiberId, quantity: 2 }],
//               give: [{ item: clothId, quantity: 1 }] }, xp: 5 }
```

Every unit rechecks `ready`, plans capacity after consuming inputs, and commits inventory, optional `state`/`vars`, and pending XP together. Failed writes restore inputs and recipe state. XP retries through the Runic root without repeating production. Requests replace their scheduler group; scheduled units use decreasing counts and stop when materials run out. `production` remains available for custom slot planners and roll-dependent outcomes; use transaction fields for authoritative changes, not a post-write callback. Make-X presentation and OSRS requirement messages stay in the vanilla adapter. KIT-26 in [BACKLOG.md](BACKLOG.md) tracks the broader extraction.

## Gathering and depletion

`runGathering` in `@runic/kit/gathering` owns the ordered execution phases and tick rescheduling. `GatheringLoop` in `@runic/runic` binds a declared skill's action and loc/NPC verbs. Game callbacks retain formulas, eligibility and yields. Optional presentation runs separately; vanilla's adapter supplies banking and its error sound. The shared loop consumes no random draws itself.

`useDepletion` owns one named native tracker for a mounted component. Plain packs can use `createDepletion` from `@runic/kit/depletion` and call its `mount`/cleanup pair. Declare live/depleted loc IDs and an optional respawn callback, then call `deplete` with tile, level, world instance, current tick and duration. The engine expires the timer. Repeated depletion keeps the original deadline and does not draw another random duration. A missing tracker or rejected registration cannot hide a resource without a timer. Each name must have a single mounted owner.

Resource identity is independent of game payloads: tracker `add`/`addWithRandomDuration` accept `{ worldViewId }` after `data`, and nodes expose that scope. Native `getByTile`/`hasTile` match it; omitted scope means the main world (`-1`). Existing OSRS payloads containing `worldViewId` remain compatible. `useDepletion` uses explicit scope for both depletion and respawn swaps, so arbitrary JSON payloads work across instances.

## Imports and the engine contract

- Content imports `@runic/kit`, the OSRS kit package and `@runic/runic`, never `apps/client`. OSRS vocabulary (`SkillId`, varps and varbits, fonts, widget uids, custom items, side journal and other interface ids) is the OSRS kit's `<module>` module (`skills`, `vars`, `fonts`, `widgetUid`, `customItems/CustomItemBuilder`, `ui/sideJournal`, ...); generic pieces (`CollisionFlag`, `Direction`) are `@runic/kit/<module>`. `tools/test/content-boundary.test.js` and the pack's allowed roots both fail on a client import.
- Data the engine reads (spells, runes, weapon profiles, ammo, prayers, specials, projectiles, task-target bonuses) goes through `kit.hooks.setEngineProviders` with the section and member names in `packages/kit/src/engineProviders.ts`. Vanilla does that once in the OSRS game's `vanilla/data/engineProviders.ts`; add a member there when the engine starts reading one. `hooks.providers` is the pack's own registry.
- Gamemode hooks the engine calls are on the kit's `GamemodeHooks`.
- A panel the client draws from server data is a custom message: declare it with `defineMessage` in the OSRS game's `vanilla/messages.ts`, send it with `host.client.send`, and register its client handler with `registerCustomMessage`. Do not add a `ServerMessage` variant for one game's UI.
- The game's `game.json` names its entry, data files and gamemode layers. A new data file content reads with `data.packFile` is a line under `files`.

## Combat policy observations

Combat policy actor facts expose optional detached `health: { current, max }`
for players and NPCs. Attacker health is captured at launch and persisted with
pending hits; target facts describe the policy's observed opponent. Do not
assume current health is capped at the maximum. Older snapshots/callers may lack
health; content must define its fallback without requiring a live host read.
Game-specific low-health formulas belong in content (for example, OSRS Dharok),
using the existing read-only maximum/roll hooks.

Actor facts also expose optional `protection` (the protected attack type).
`getCombatAccuracyProc` declares a read-only chance, optional guaranteed hit,
protection bypass and maximum cap. The native rolling stream draws once for a
valid positive chance, including chance one; zero/null/invalid/refused policies
consume no proc draw. The proc precedes ordinary accuracy. Its cap clips both
RNG bounds before the damage-range policy. Costs still apply, and queued hits
retain the already rolled result through checkpoints. Chance, actor eligibility
and effect values belong in game content.

`getCombatLifeLeech` returns a read-only chance and damage fraction for a
positive applied ordinary hit. Both must be finite in [0,1]. Its context carries
launch attacker facts, impact target facts, the actual HP removed (`damage`),
pending post-protection `rolledDamage`, source/damage types and both ticks.
Healing floors the actual damage times the fraction, caps at native maximum HP,
preserves existing excess and cannot revive a source. The impact stream draws
once for positive chance/fraction, including chance one or full health. Null,
zero, invalid/effectful policies, zero damage and dead/stale sources do not draw.
Reflection/status damage is excluded. Policies run at impact; freeze eligibility
in launch facts when later gear/state changes should not affect it.

`getCombatTargetSkillDrain` chooses a chance, target skill ID and integer amount
from applied-hit facts and `targetSkills` observations. It runs for living player
targets even on misses/blocked zero hits; content decides eligibility. A positive
chance/amount draws once, subtracts up to the amount, respects the configured skill minimum and changes
no XP. HP is excluded: use damage policies for damage. Native combat stat roles
update immediately, so later hits in the same tick observe the new levels.
Invalid/effectful policies do not draw or drain.

Player actor facts expose optional movement `runEnergy: { current, max }` in
native units. `getCombatTargetRunEnergyDrain` chooses a chance and integer unit
amount for an applied hit against a living player. Content decides whether
misses or blocked hits qualify. Positive chance/amount draws once at impact;
success clips at zero and marks native energy output dirty. No HP/XP change or
energy transfer occurs. Zero/invalid/effectful declarations do not draw; queued
hits and actor lifetime guards give the same checkpoint contract as other impact
policies. Energy projection follows the existing movement-frame dirty-state path.

## Which tests to run

- **While changing code:** `node tools/test-suite.mjs --affected [base]` runs only the test files whose static import graph (relative imports and `@runic/*` aliases from tsconfig `paths` and workspace `exports`) reaches a file changed against `base` (default `HEAD`, untracked files included), plus the tests you name with `--files`. Files run in parallel (`RUNIC_TEST_CONCURRENCY`, default cores minus two; `1` restores sequential order) with a per-file timeout (`RUNIC_TEST_TIMEOUT_MS`).
- **At a phase gate:** the full suite (`node tools/test-suite.mjs`) and the seeded leveling replay, once, compared against the recorded baseline failure list and replay trace.
- **Rust engine:** `cargo test` for the crates touched, and kit-sim's differential scenarios, which replay journals recorded from the retired TypeScript server and require byte-identical engine-owned output every tick.

## Verification before you report

1. `corepack yarn build-pack`: the pack typechecks against the kit, bundles from the game's roots only, registers against a fake transport and passes the engine provider check.
2. The Rust tests for the engine behaviour the module relies on (`cargo test -p <crate>`), and a login through `kit-server` with the pack for anything a player sees.
3. Cache-environment tests run here: `caches/` is linked to the main checkout's cache.

Report: files changed, checks run with results, core gaps you hit (do not patch `packages/runic` or the OSRS game's `vanilla/runic`; work around and report), and anything not reproduced exactly.
