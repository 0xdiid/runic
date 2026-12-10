# Runic: the React of RPGs

> This is the original design proposal, kept for its reasoning. Sections 1 to 10 describe a plan and an older codebase (`apps/server`, a `Spellbook` package), not today's API. Section 11 says what was built. To build a game, read [Hello, Runic](HELLO-WORLD.md) and [Beyond Hello](BEYOND-HELLO.md) instead.

Runic is a proposal for distilling the Runic engine (`apps/server`, `apps/client`, revision 237 cache) into a small set of declarative primitives that compose the way React components do, with state that flows the way a Redux store does. This document is the design. It is grounded in an inventory of what the engine has today (section 1), maps each engine primitive onto a React or Redux concept (section 2), specifies the Runic system (sections 3 to 9), and lays out a migration path (section 10).

The one-line thesis: **Gielinor is already a DOM, and Jagex already split it into server and client components.** The cache is static markup. RuneScript ops are event handlers. Varps are a key-value store synced to the client. Interfaces are component trees with `onVarTransmit` subscriptions. The 600 ms tick is a commit cycle. Zone updates and player info are reconciliation diffs. Runic gives those things their React names and the API that follows from them.

Snapshot date: 2026-10-21, branch `claude/osrs-react-primitives-24e6a8` (from `codex/osrs-parity`).

---

## 1. What we have: the primitive inventory

The engine was swept by domain. Each table lists the primitive, the TypeScript type that implements it today, where it lives, and whether it is a clean reusable boundary or ad hoc code. Paths are relative to `apps/server` unless noted.

### 1.1 Items

| Primitive | Current type | Where | Clean? |
|---|---|---|---|
| Item definition (cache) | `ObjType` (name, examine, stackability, price, wearPos, `inventoryActions[5]`, `groundActions[5]`, note/placeholder links, params) | `apps/client/rs/config/objtype/ObjType.ts` | Yes, but server reaches into the client class |
| Item definition (server) | `ItemDefinition` (equipmentType, weaponInterface, bonuses 14-tuple, requirements 23-tuple, anims, alch) from `items.json` (26,367 rows) | `src/data/items.ts:117` | Two definition sources, chosen per call site |
| Per-item state | `ItemInstanceState {charges, compostType?}` on quantity-1 items | `src/game/items/ItemInstanceState.ts` | Yes |
| Inventory container | `PlayerInventoryState`, `InventoryEntry {itemId, quantity, state?}`, 28 slots, `ItemTransaction {requested, completed, slots}` | `src/game/state/PlayerInventoryState.ts` | Yes, RSMod-style |
| Bank, equipment, shop, trade, grave | `BankEntry`, `appearance.equip[]`, `ShopStockEntry`, `TradeOfferState`, `GraveItem` | various | No shared container type |
| Wire container | `ItemContainerSnapshot {containerId, capacity, slots}` | `packages/protocol/ItemContainerSnapshot.ts` | Yes |
| Item ops | `registerItemAction`, `registerItemOnItem/Loc/Npc/Player/Ground`, `registerEquipmentAction`; events `ItemOnItemEvent` etc.; wildcard `ANY_ITEM_ID = -1` | `src/game/scripts/types.ts`, `ScriptRegistry.ts` | Yes |
| Built-in ops | drop, equip, consume fallbacks | `src/game/services/InventoryMessageService.ts:117` | Hard-coded branches |
| Equipment | `EquipmentSlot` (14), `EquipmentHandler.equipItem`, `equipItemApply`, `EquipmentService.computeEquipmentStatBonuses`, `WeaponDataProvider` (7,305-line table) | `src/game/systems/EquipmentHandler.ts` | Flow is clean; bonuses have per-item special cases |
| Ground items | `GroundItemStack`, `GroundItemManager.spawn`, timers (private 100, tradeable 300, drops 200), `GroundItemFacade` | `src/game/items/GroundItemManager.ts` | Yes |
| Charges | three models: instance state, legacy per-id map, item-id chains (`DegradableItemConfig`) | `src/game/items/*`, `src/game/combat/DegradationSystem.ts` | No |
| Transformations | slot rewrites inside handlers (bucket to water, logs to planks, dyes) | content | No primitive |
| Rollback | copy-pasted snapshot/restore in every script; one helper `takeInventoryItems`/`restoreInventoryRemovals` | `InventoryService.ts:178` | No |
| Ids | numeric literals; `COINS = 995` redeclared about 20 times | content | No name registry |

### 1.2 Locs (world objects)

| Primitive | Current type | Where | Clean? |
|---|---|---|---|
| Loc definition | `LocType` (name, `actions[5]`, sizeX/Y, clipType, clipMask, shape `types[]`, `transforms` + `transformVarbit/Varp`, params) | `apps/client/rs/config/loctype/LocType.ts` | Yes |
| Placement | `LocTilePlacement {id, x, y, level, type, rotation}` via `LocTileLookupService` | `src/world/LocTileLookupService.ts` | Yes |
| Transform resolution | `resolveLocTransformId(player, loc)` | `src/world/LocTransforms.ts` | Yes (duplicated 3 times for NPCs) |
| Loc ops | `registerLocScript({locId, action?, handler})`, `registerLocAction(action, h)`; lookup exact > option-less > generic; `LocInteractionEvent {player, locId, tile, level, action?}` | `ScriptRegistry.ts:220-263, 528` | Yes |
| Walk-then-act | `PendingLocInteraction`, `LocInteractionHandler.updateLocInteractions`, route profile from cache def (`cardinal | adjacent | adjacent_overlap | range | inside`), clipMask approach mask | `src/game/interactions/LocInteractionHandler.ts` | Core clean; about 20 hard-coded route special cases |
| Global state change | `emitLocChange(oldId, newId, tile, level, opts)`; 0 = spawn/remove; `DynamicLocStateStore` replays on scene change | `src/game/services/LocationService.ts:199` | Yes |
| Per-player state | `sendLocChangeToPlayer`, `spawnLocForPlayer`, `replaceTemporaryLoc(scope {worldViewId, ownerPlayerId?}, ..., {lifetimeTicks})` | `LocationService.ts:25-196` | Yes, three overlapping mechanisms |
| Depletion | `IResourceNodeTracker<T>`, `GatheringSystemManager.registerTracker(name, tracker, onExpire)` | `src/game/systems/ResourceNodeTypes.ts` | Yes |
| Doors | `doors.json` (139 single, 11 double, 15 gates), `DoorStateManager` (1,803 lines, auto-close 500 ticks), `DoorCollisionService` | `src/world/DoorStateManager.ts` | Data clean; fallback also hard-coded in `LocInteractionHandler` |
| Traversal | `intermap-links.json` (400), `stair-floors.json`, `TraversalOverride` tables, `PAIRED_LADDER_OVERRIDES` (34) | `gamemodes/vanilla/scripts/content/climbing.ts` (756 lines) | Data clean; climbing is a monolith |
| Instances | `QuestInstanceSpec`, `InstanceAreaCopy`, `services.instances.create` | `src/world/InstancedAreaManager.ts` | Yes |
| Node definitions | `WoodcuttingTreeDefinition`, `MiningRockDefinition`, `FishingSpotDefinition` (fishing spots are NPCs) | `gamemodes/vanilla/skills/*` | Shapes differ; loc ids resolved by cache name heuristics |

Standard interactive kinds found in content, with one real id each: door 3/4, double door 24059/24064 to 24065/24066, gate 1558/1560, key door 1804, ladder 17384/17385, stairs 4568, trapdoor 32641, ledge 6455, oak tree (stump 1356), fire 26185, range 114 (Lumbridge), furnace (op `smelt`), anvil (op `smith`), bank booth (op `bank`), deposit box (op `deposit`), altar 409 (bones on 411), spinning wheel 4309, loom 787, fountain 879, cadava bush 23625 to 23627, chest 2709/2710, coffin 2145/15052, lever 33, tea stall 635/634, rooftop rough wall 11404, gnome net 23134, runecrafting ruins 34813 and portal 34748.

### 1.3 NPCs

| Primitive | Current type | Where | Clean? |
|---|---|---|---|
| NPC definition | `NpcType` (name, size, `actions[5]`, combat levels, `transforms` + varbit/varp, isFollower, params) | `apps/client/rs/config/npctype/NpcType.ts` | Yes |
| Runtime augmentation | about 10 id-keyed JSON files (combat defs, stats, aggression, sounds, weaknesses, slayer) merged into `NpcCombatProfile` | `data/*.json`, `src/game/npc.ts:65` | Data clean; no single NPC definition object |
| Spawns | `npc-spawns.json` (24,151 rows `{id, name, x, y, level, direction?, wanderRadius?}`), `NpcSpawnConfig {... worldViewId?, ownerPlayerId?, lifetimeTicks?, respawn?}` | `src/game/npc.ts:147` | Yes |
| Live actor | `NpcState extends Actor`, `NpcManager`, `NpcFacade` (spawnNpc, removeNpc, replaceNpc, forced chat, face, move, engageCombat) | `src/game/npcManager.ts`, `serviceInterfaces.ts:942` | Yes |
| Visibility | `isNpcVisibleToPlayer = same worldView && (owner undefined || owner === player)` | `npc.ts:1208` | Yes |
| NPC ops | `registerNpcScript({npcId, option?, handler})`, `registerNpcAction(option, h)`; `NpcInteractionEvent {player, npc, option?}`; attack bypasses scripts | `ScriptRegistry.ts`, `network/handlers/npcHandlers.ts` | Yes (attack special-cased) |
| Death hooks | `registerNpcPreDeath` returning `Allow | Prevent | PreventAllDamage`, `registerNpcAttack`, `registerNpcMagicHit` | `types.ts:91-149` | Yes |
| Dialogue | `DialogueStep` union (npc, player, message, options, exec, guard, item, items), `DialogueOption {text, echo?, next?: steps | () => steps}`, `startConversation` (about 938 call sites) | `gamemodes/vanilla/quests/dialogue.ts` | Yes, the best primitive in the repo |
| Shops | `ShopDefinition` (457 in `shops.json`), `ShopManager`, `registerActionHandler("npc.trade")`, `ShopTalkDefinition` | `gamemodes/vanilla/shops/*` | Yes |
| Drops | `NpcDropTableDefinition {always, pools: [{kind, category, entries, remainderTables}]}` with conditions | `src/game/drops/types.ts` | Yes |
| Per-player quest NPCs | hand-rolled `Map<playerId, npcId>` plus zone enter/exit plus login/logout listeners in every quest | e.g. `quests/definitions/demonSlayer/interactions.ts:80-167` | No |
| Followers, bosses | `FollowerItemDefinition`, `FollowerManager`, `registerBossScript` | `src/game/followers`, `src/game/combat/BossScriptFramework.ts` | Yes |

### 1.4 Quests, vars, progression

| Primitive | Current type | Where | Clean? |
|---|---|---|---|
| Quest | `QuestDefinition {key, name, varpId, stageBits?, startedValue, completionValue, requirements, rewards, buildJournal, register}` (67 registered) | `gamemodes/vanilla/quests/types.ts` | Yes |
| Stages | numeric constants per quest; `getQuestStage`, `setQuestStage` (write + send + rebuild quest list), `completeQuest` | `quests/QuestService.ts` | Helpers clean; stages are if-ladders |
| Vars | `PlayerVarpState` (varps, varbits packed via `PlayerVarbitDefinitionLoader {baseVar, startBit, endBit}`), persisted non-zero | `src/game/state/PlayerVarpState.ts` | Yes |
| Var sync | manual pair `player.varps.setVarpValue(...)` then `services.variables.sendVarp(...)`; `VariableService` orders sends in the frame | `src/game/services/VariableService.ts` | Mechanism clean; coupling is manual |
| Varcs | client only (`VarManager`), persisted in browser storage | `apps/client/rs/config/vartype/VarManager.ts` | Yes |
| Skills | `SkillId` (24, Sailing = 23), `XP_TABLE`, `SkillEntry {id, xp, baseLevel, boost}`, `SkillService.awardSkillXp` (emits events, gamemode multiplier) | `apps/client/rs/skill/skills.ts`, `src/game/services/SkillService.ts` | Yes |
| Level-up | chatbox popup, jingle, interrupts skill actions, resume-pause | `gamemodes/vanilla/scripts/levelup.ts` | Yes |
| Diaries | `PlayerDiaryState` (Set of task ids) duplicating varp bits; copy-paste credit functions; declarative `DiaryTaskLine {varp, bit, text}` | `gamemodes/vanilla/diaries/*` | No |
| Collection log | `PlayerCollectionLogState`, explicit `trackCollectionLogItem` calls | `src/game/collectionlog.ts` | Partly |
| League tasks | `LeagueTaskDefinition`, `TaskTrigger` union (npc_kill, item_equip, item_obtain, item_craft, quest_complete, level_reach, xp_gain, area_enter, custom), `LeagueTaskService.completeTask` (pure, returns var updates) | `gamemodes/leagues-v/*` | Yes; half the triggers unwired |
| Event bus | `GameEventBus.on(event, handler, priority) -> {unsubscribe}`; 11 events: `player:login`, `player:logout`, `player:emote`, `skill:xpGain`, `skill:levelUp`, `combat:levelUp`, `equipment:equip`, `equipment:unequip`, `npc:death`, `interfaces:closeInterruptible`, `item:craft` | `src/game/events/*` | Yes; no `quest:*`, `varp:changed`, `item:obtain` |
| Script services | `ScriptServices` facade bag: messaging, variables, skills, data, system, inventory, equipment, animation, sound, appearance, dialog, movement, camera, projectiles, scheduler, sequence, instances, location, combat, npc, groundItems, collectionLog, viewport, providers (+ gamemode-added banking, shopping, production, sailing, followers) | `src/game/scripts/types.ts:666`, `serviceInterfaces.ts` | Yes |

### 1.5 Skilling and production

| Primitive | Current type | Where | Clean? |
|---|---|---|---|
| Script registry (all kinds) | 26 `register*` methods, each returning `ScriptRegistrationResult {unregister()}`; handlers stacked, newest wins | `src/game/scripts/types.ts:439-593` | Yes |
| Custom action loops | `registerActionHandler(kind, ctx => ActionExecutionResult)`, `ActionRequest {kind, data, delayTicks, groups, cooldownTicks}`, group locks, `ActionInterruptionRegistry` (`skill.*`, `inventory.use_on`) | `src/game/actions/*` | Yes |
| Gathering | per-skill self-rescheduling executors (`skill.woodcut`, `skill.mine`, `skill.fish`), success rolls out of 256, tool tables | `gamemodes/vanilla/skills/*` | Duplicated level/tool/space/adjacency/rollback logic |
| Make-X | `ScriptSkillMultiRequest {action, title, products, maxQuantity, onSelect}` via `dialog.openSkillMulti` (group 270) | `WidgetDialogHandler.ts:551` | Yes |
| Recipes | `CookingRecipe`, `SmeltingRecipe`, `SmithingRecipe`, `FletchingProductDefinition`, `SpinningRecipe`, `TanningRecipe`, `AmmunitionRecipe`, leather `as const` rows, `SAWMILL_PLANKS`, `DYE_MIXES` | `gamemodes/vanilla/skills/*` | Incompatible shapes and timing field names |
| Spells | `SpellDataEntry` (runeCosts, spellbook, category, unlockRequirements), `RuneDataProvider` (staff substitution, combination runes), `TeleportSpellData` | `src/game/spells/*`, `src/data/teleportDestinations.ts` | Data clean; spell-on-target not script-registerable |
| Agility | `Course {key, level, marks, obstacles: Record<string, Obstacle>}`, `registerJump/registerRope/registerBalance`, `BalanceConfig` | `gamemodes/vanilla/skills/agility/*` | Partly |
| Gamemode | `GamemodeDefinition` (about 60 hooks), `BaseGamemode`, `VanillaGamemode`, `LeaguesVGamemode extends VanillaGamemode`, `ProviderRegistry` slots, extrascripts `register(registry, services)` | `src/game/gamemodes/*`, `gamemodes/*` | Yes |

### 1.6 Runtime

| Primitive | Current type | Where | Clean? |
|---|---|---|---|
| Tick | `GameTicker` (600 ms, `step()` for replay), `TickPhaseOrchestrator` phases: client_input, pre_movement, movement (queues and timers cycle here), music, scripts, actions, combat, death, post_scripts, post_effects, orphaned_players, scheduled_scripts, broadcast_phase | `src/game/ticker.ts`, `src/game/tick/*` | Yes |
| Tick frame | `TickFrame` accumulator (locChanges, varps, widgetEvents, hitsplats, snapshots...) flushed by 8 broadcasters in fixed order | `src/network/wsServerTypes.ts:127` | Yes |
| Coroutines | `QueueTask` generators, `TaskPriority WEAK | STANDARD | STRONG`, `WaitCondition`, `PredicateCondition`, `QueueTaskSet.cycle()` (STANDARD pauses while a modal is open; STRONG kills WEAK) | `src/game/model/queue/*` | Yes, RSMod port |
| Scheduler | `ScriptScheduler` (tick-keyed callbacks, owner `{kind: "player" | "npc" | "quest"}`), all script handlers run through it | `src/game/systems/ScriptScheduler.ts` | Yes |
| Async handlers | `Promise` returns are `.catch`-logged, continuations run outside tick phases | `ScriptRuntime.ts:786` | No |
| Timers | `TimerKey`, `TimerMap` (ACTIVE_COMBAT, FROZEN, STUN, POISON, ATTACK_DELAY, FOOD_DELAY, STAMINA, PRAYER_DRAIN, TELEBLOCK...) | `src/game/model/timer/*` | Yes; not persisted; some clocks live elsewhere |
| Locks | `LockState` (NONE, DELAY_ACTIONS, FULL_WITH_ITEM_INTERACTION, FULL_WITH_DAMAGE_IMMUNITY, FULL_WITH_LOGOUT, FULL), `LockStateChecks`, `acquireSequenceLock` | `src/game/model/*` | Yes |
| Player | `PlayerState extends Actor` with composed sub-states (skills, status, combat, items, bank, equipment, prayer, energy, varps, account, collectionLog, diary, followers, deathRecovery, aggression) plus `gamemodeState` Map (234 uses) and WeakMap side tables in 54 files | `src/game/player.ts:252` | God object; side tables invisible to the serializer |
| Persistence | `PlayerPersistentVars` document, hand-written `exportPersistentVars` / `applyPersistentVars`, SQLite `player_states(account_name, state_json)` | `src/game/state/*` | Yes, but hand-written field by field |
| Input | `ClientInputService` (deterministic drain, 30 msgs per connection per tick), `MessageRouter`, `PlayerInteractionSystem` (walk-then-act states keyed by WebSocket) | `src/game/services/ClientInputService.ts` | Yes |
| Determinism | `GameRuntime {random, now}` in `AsyncLocalStorage`, `createReplayRuntime(seed)` with snapshot/restore, `yarn replay` traces | `src/game/runtime.ts` | Yes (one `Math.random` leak) |
| DI | `ServerServices` mutable locator; `GameContext` half-migration; `buildScriptServices(deps)` | `src/game/ServerServices.ts`, `ScriptServiceAdapter.ts:261` | Mixed |

### 1.7 Client and protocol

| Primitive | Current type | Where | Clean? |
|---|---|---|---|
| React surface | 15 `.tsx` files (3,025 lines): app shell, canvas host, settings dialog, RuneLite-style plugin sidebar, debug panels. No OSRS interface is React | `apps/client/game/*.tsx` | Sidebar stores are clean (`useSyncExternalStore`) |
| Interface tree | `WidgetNode` (uid `(group << 16) | child`, `actions[]`, flags, `eventHandlers` for about 38 event types including `onVarTransmit`, `varTransmitTriggers`) | `apps/client/widgets/WidgetNode.ts` | Yes |
| Client scripts | CS2 VM (about 11.5k lines) runs cache scripts on `onClick`, `onOp`, `onLoad`, transmit triggers; `TransmitCycles.markVarTransmit(id)` fires dependent widgets once per cycle | `apps/client/rs/cs2/*` | Yes |
| Server UI API | `PlayerWidgetManager.open(groupId, {scope, targetUid, varps, varbits, hiddenUids, preScripts, postScripts})`, `WidgetAction` union (open, close, set_root, open_sub, set_text, set_hidden, set_item, set_npc_head, set_animation, set_player_head, set_quest_list, set_flags, set_flags_range, run_script, set_varbit) | `src/widgets/WidgetManager.ts` | Yes |
| Interface service | `InterfaceService` (openModal, openChatboxModal at 162:567, openSidemodal, onInterfaceOpen/Close hooks, focusTab), dialog groups NPC 231, PLAYER 217, SPRITE 193, OPTIONS 219, SKILLMULTI 270 | `src/widgets/InterfaceService.ts` | Yes |
| Buttons | `registry.onButton(interfaceId, component, handler)`, `WidgetActionEvent {widgetId, groupId, childId, option?, opId?, slot?, itemId?}` | `types.ts:253-270` | Yes |
| Menus | `MenuOpcode` (OSRS opcodes), `MenuState`, `normalizeMenuEntries` (last inserted is the default), `menuAction()` single dispatch to packets | `apps/client/ui/menu/*` | Yes |
| Protocol | two opcode spaces on one socket: OSRS packets 1 to 105 (`OPLOC1-5`, `OPNPC1-5`, `IF_BUTTON1-10`, `RESUME_PAUSEBUTTON 62`...) and high-level 180+ (`WALK 210`, `LOC_INTERACT 231`, `INVENTORY_USE 240`, `WIDGET_ACTION 251`...); server packets `PLAYER_SYNC 20`, `NPC_INFO 21`, `VARP_SMALL 40`, `VARBIT 42`, `ITEM_CONTAINER_SNAPSHOT 56`, `WIDGET_* 100-117`, `LOC_CHANGE 130`, `GAMEMODE_DATA 210` | `packages/protocol/*`, `apps/client/common/network/ClientPacketId.ts` | Yes |
| Custom widgets | `CustomWidgetRegistry {groupId, widgets: any[]}` shipped in `GAMEMODE_DATA` | `src/game/scripts/CustomWidgetRegistry.ts` | Untyped |

### 1.8 What is already declarative

Three things in the repo are already components in all but syntax, and Runic is built outward from them:

1. **The dialogue DSL** (`DialogueStep[]` with lazy `option(text, () => steps)`): a tree of typed nodes, consumed by one runner, with branches that converge. 938 call sites.
2. **The script registry** (`register*` returns `{unregister()}`): mount and unmount. Every handler key is `(id, option)`, exactly an element plus an event name.
3. **The varp store** (`PlayerVarpState` with varbit selectors, persisted, synced in frame order): a Redux store missing only `dispatch`.

---

## 2. The mapping

| OSRS concept | Engine today | React / Redux concept | Runic name |
|---|---|---|---|
| Cache map: placed locs, NPC spawn list, obj spawns | `LocTilePlacement`, `npc-spawns.json`, `groundItemSpawns.ts` | Server-rendered HTML that the app hydrates | **Hydration**: `<loc hydrate>` attaches ops to an existing placement |
| LocType / NpcType / ObjType | cache config classes | `HTMLElement` definitions (tag semantics, attributes, default behaviour) | **Rune** (host element) |
| Ops (Talk-to, Open, Climb-up, Eat) | `actions[5]` + `register*Script` | Event handlers (`onClick`) | `ops={{ "climb-up": fn }}` |
| Walk here, Examine, Cancel | menu composition | Default browser behaviours | Renderer defaults |
| Varp | `PlayerVarpState.varpValues` | Redux state slice | `store.varps` |
| Varbit | `{baseVar, startBit, endBit}` | Memoized selector over a slice | `useVarbit(id)` |
| Varc | client `VarManager` | Client-only component state (`useState` in a `'use client'` component) | `useVarc(id)` (client) |
| Quest stage | numeric constants + if ladder | Reducer state machine | `<Quest>` + `useStage()` |
| `setVarpValue` + `sendVarp` | manual pair | `dispatch` + sync middleware | `dispatch(setVarp())` |
| Inventory transaction with rollback | copy-pasted snapshot/restore | Immer `produce` inside a reducer; throw discards the draft | `transaction()` middleware |
| ScriptRegistry stacking (newest wins, `unregister`) | `registerStackedHandler` | Mount / unmount, effect cleanup | Reconciler commit |
| `emitLocChange`, `spawnNpc`, `removeNpc`, `groundItems.spawn` | `LocationService`, `NpcFacade`, `GroundItemFacade` | `appendChild` / `commitUpdate` / `removeChild` in a host config | Host config |
| `loc_change`, `NPC_INFO`, `PLAYER_SYNC` | broadcasters | The DOM diff reaching the screen | Renderer flush |
| `DynamicLocStateStore` replay on scene change | `maybeReplayDynamicLocState` | Re-render on mount of a new subtree | Scene subtree mount |
| Per-player NPC (`ownerPlayerId`), per-player loc (`replaceTemporaryLoc` with owner), per-player transform (varbit) | three mechanisms | A component rendered inside a per-user scope | `<PlayerScope>` |
| Tick (600 ms) | `GameTicker` | Render + commit cycle | Runic flushes in the `scripts` phase |
| Tick phases | `TickPhaseOrchestrator` | Render phase, commit phase, passive effects | Same order |
| Queues WEAK / STANDARD / STRONG | `QueueTaskSet` | Scheduler lanes; a higher lane interrupts a lower one | Script priority |
| `yield new WaitCondition(2)` | `QueueTask` generators | redux-saga effects (`delay`, `take`) | `yield wait(2)` |
| `p_pausebutton` (click to continue) | `onContinue` callbacks | Suspense: render pauses until a promise resolves | `yield* say(...)` |
| Dialogue tree | `DialogueStep[]` | A component tree (children = steps) | `<Dialogue>` |
| Interfaces (IfType) | `WidgetNode` trees | Component trees | `<Interface>` |
| `onVarTransmit` + `varTransmitTriggers` | `TransmitCycles.markVarTransmit` | `useSelector`: re-run when a dependency changes | Client subscription |
| CS2 (clientscript) | `Cs2Vm` | `'use client'` components | Client component |
| RuneScript (server) | `IScriptRegistry` handlers | React Server Components | Server component |
| `WidgetAction` union (set_text, set_hidden, set_item...) | `PlayerWidgetManager` | A second renderer target (like `react-dom` vs `react-native`) | Interface renderer |
| Gamemode | `GamemodeDefinition` with 60 hooks | Context Provider that overrides behaviour below it | `<Gamemode>` |
| Extrascript | `extrascripts/<name>/index.ts` | A component mounted into the root | Plugin |
| Event bus (11 events) | `GameEventBus` | Redux middleware / saga `takeEvery` | `useEvent` |
| Instances | `InstancedAreaManager` | Portals | `<Instance>` |
| Replay runtime | `createReplayRuntime(seed)` | Redux DevTools time travel | Action log + seed |
| Dialogue termination test | calls every handler at 26 stages | Render every branch of every component | `renderAllStages()` |

Two mappings deserve emphasis because they are exact, not metaphorical:

- **Server/client components.** Jagex split scripting into RuneScript (authoritative, server) and CS2 (presentational, client) in 2008. React arrived at the same split in 2020 with Server Components. Varps flow server to client the way RSC props do; varcs are client state. Runic does not invent this boundary, it names it.
- **Transmit triggers are selectors.** A widget with `varTransmitTriggers: [29]` re-runs its `onVarTransmit` script only when varp 29 changes. That is `useSelector(s => s.varps[29])` with referential equality, implemented in the cache fifteen years ago.

---

## 3. Runic: the system

Runic is three layers plus a component library:

```
┌──────────────────────────────────────────────────────────────┐
│  Spellbook          Door Ladder Tree Bank Altar Shop Quest …  │  composite components
├──────────────────────────────────────────────────────────────┤
│  Hooks + Scripts    usePlayer useVarbit useEvent  yield wait  │  behaviour
├──────────────────────────────────────────────────────────────┤
│  Runes              <loc> <npc> <obj> <area> <interface> …    │  host elements
├──────────────────────────────────────────────────────────────┤
│  Reconciler         mount = register/spawn, unmount = …       │  host config over the engine
├──────────────────────────────────────────────────────────────┤
│  Store              varps, items, skills; reducers; middleware│  state
└──────────────────────────────────────────────────────────────┘
          │ flushes in the `scripts` tick phase
          ▼
   existing engine: ScriptRegistry, LocationService, NpcManager, PlayerWidgetManager,
   PlayerVarpState, PlayerInventoryState, BroadcastScheduler  →  client
```

Proposed package layout:

```
packages/runic/
  src/jsx.ts            rune (intrinsic element) prop types, JSX namespace
  src/reconciler.ts     react-reconciler host config over the engine facades
  src/store/            PlayerStore, WorldStore, reducers, middleware, selectors
  src/hooks/            usePlayer, useVarbit, useEvent, useZone, useTimer ...
  src/script/           coroutine runtime (generators), dialogue runner, wait/until/say
  src/testing/          render(), act(ticks), renderAllStages()
packages/spellbook/
  src/world/            Door, Ladder, Staircase, Tree, Rock, Bank, Altar, Range, ...
  src/npcs/             Npc, Shopkeeper, Banker, Monster, QuestNpc, Pet ...
  src/ui/               Dialogue, Say, Options, MakeX, LevelUp, Journal, Modal ...
  src/progress/         Quest, Stage, Diary, Task, Recipe, Spell ...
```

Runic uses `react` and `react-reconciler` on the server, in legacy (synchronous) root mode, the way `ink` does. The two hard requirements that follow from the engine:

1. **Determinism.** Runic never renders from a microtask, timer, or `MessageChannel`. All state changes made during a tick are batched (`batchedUpdates`) and flushed once, synchronously, at the end of the `scripts` phase, before `actions`. Passive effects flush in the same call. The replay runtime stays deterministic because render order is tick order.
2. **No per-tick render.** Nothing re-renders unless store state it subscribes to changed. World components subscribe to world state (loc changes, spawns); player components subscribe to that player's slices. The tick itself is not a React state.

### 3.1 Runes: host elements

Runes are the irreducible nodes of Gielinor. They are lowercase JSX intrinsic elements, like `div`. Each maps to one engine facade.

```tsx
declare namespace JSX {
  interface IntrinsicElements {
    /** A scenery object. `hydrate` attaches to the cache placement at `at`; without it the loc is spawned. */
    loc: {
      id: number;                       // LocType id (visible form; see transforms)
      at: Tile;                         // {x, y, level}
      rotation?: 0 | 1 | 2 | 3;
      shape?: LocModelType;             // default from placement or NORMAL
      hydrate?: boolean;
      ops?: Ops<LocOpEvent>;            // keyed by lowercased cache option text
      itemOn?: ItemOnHandler<LocOpEvent>;
      lifetime?: number;                // ticks, then unmounts itself (replaceTemporaryLoc lifetimeTicks)
      key?: string;                     // defaults to `${x},${y},${level}`
    };
    /** An NPC. `hydrate` attaches to the spawn-list entry; without it the NPC is spawned. */
    npc: {
      id: number;                       // NpcType id
      at?: Tile;                        // required when spawning
      wander?: number;                  // wanderRadius (default 5)
      respawn?: number | false;         // respawnDelayTicks (default 17) or no respawn
      lifetime?: number;
      hydrate?: boolean;
      ops?: Ops<NpcOpEvent>;            // "talk-to", "trade", "pickpocket", custom strings
      itemOn?: ItemOnHandler<NpcOpEvent>;
      onPreDeath?: (e: NpcPreDeathEvent) => NpcPreDeathDecision | void;
      onAttack?: (e: NpcAttackEvent) => NpcAttackDecision | void;
      onMagicHit?: (e: NpcMagicHitEvent) => void;
      drops?: NpcDropTableDefinition;
      combat?: Partial<NpcCombatStats>;
    };
    /** A ground item ("obj" in Jagex naming). */
    obj: {
      id: number; quantity?: number; at: Tile;
      respawn?: number;                 // static spawn respawnTicks
      private?: number;                 // privateUntil ticks
      duration?: number;                // expires ticks
      ops?: Ops<GroundItemOpEvent>;
    };
    /** An item type's behaviour: inventory ops, equipment ops, item-on-x. Renders nothing. */
    item: {
      id: number | number[];
      ops?: Ops<ItemOpEvent>;           // "eat", "bury", "rub", "empty", "drop" ...
      worn?: Ops<EquipmentOpEvent>;     // worn ops ("operate", "edgeville")
      on?: { item?: ItemOnHandler<ItemOpEvent>; loc?: ...; npc?: ...; player?: ...; ground?: ... };
    };
    /** A rectangle of tiles with enter / exit / step handlers (registerZone). */
    area: { bounds: Bounds; levels?: number[]; worldViews?: number[]; onEnter?; onExit?; onStep?; trackTraversal?: boolean };
    /** A mounted interface group. Children are component mutations. */
    interface: { group: number; scope?: WidgetScope; target?: number; type?: 0 | 1 | 3; varps?; varbits?; hidden?: number[]; onClose?: () => void };
    /** A component inside the enclosing <interface>. */
    component: { at: number; text?: string; hidden?: boolean; item?: {id: number; quantity?: number}; flags?: number; npcHead?: number; playerHead?: true; animation?: number; onButton?: (e: WidgetActionEvent) => void };
    /** A ::command. */
    command: { name: string; permission?: string; run: (e: CommandEvent) => string | void };
  }
}

type Ops<E> = Record<string, OpHandler<E>>;
type OpHandler<E> = (e: E) => void | Script;        // Script = Generator<ScriptYield, void>
```

What the renderer does with each rune (the host config):

| Rune | mount (`appendChild`) | update (`commitUpdate`) | unmount (`removeChild`) |
|---|---|---|---|
| `<loc hydrate>` | `registerLocScript` per op; `registerItemOnLoc` | re-register changed handlers; if `id` changed, `emitLocChange(old, new)` (or set the transform varbit when the cache defines one and we are in a PlayerScope) | `unregister()` all; restore original id |
| `<loc>` (spawn) | `emitLocChange(0, id, at)` in world scope; `replaceTemporaryLoc({worldViewId, ownerPlayerId}, ...)` in player scope; register ops | `emitLocChange(old, new)` | `emitLocChange(id, 0)` / `removeTemporaryLoc` |
| `<npc hydrate>` | `registerNpcScript` per op, pre-death / attack / magic-hit hooks, `registerItemOnNpc` | re-register | `unregister()` |
| `<npc>` (spawn) | `npc.spawnNpc({id, x, y, level, wanderRadius, respawn, lifetimeTicks, ownerPlayerId: scope?.player.id})` plus the above | `replaceNpc(npc, newId)` on `id` change; `moveNpcTo` on `at` change | `removeNpc` |
| `<obj>` | `groundItems.spawn(...)` or `registerStaticSpawn` when `respawn` is set; `registerGroundItemInteraction` | respawn | `groundItems.remove` |
| `<item>` | `registerItemAction`, `registerEquipmentAction`, `registerItemOn*` | re-register | `unregister()` |
| `<zone>` (the `<area>` of the design) | `registerZone(def, handlers)` once per zone id; a PlayerScope adds its handlers under the player | re-register | `unregister()` when the last scope unmounts |
| `<interface>` | `player.widgets.open(group, {...})` | diff children into `WidgetAction`s (`set_text`, `set_hidden`, `set_item`, `set_flags`, `set_npc_head`...) | `player.widgets.close(group)` |
| `<command>` | `registerCommand` | | `unregister()` |

Keys and identity: a loc is identified by its tile and level (the engine's own `buildTileKey`), an NPC by its spawn key or runtime id, an obj by stack id, an interface by group id within a player. React keys default to those so lists of world objects reconcile correctly without authors thinking about it.

Scope: every rune resolves its scope from context.

- **World scope** (the default): one registration shared by everyone; spawns are global; state changes are `emitLocChange`.
- **Player scope** (`<PlayerScope player>`): ops are routed to the handler belonging to the event's player; spawns carry `ownerPlayerId`; loc changes use the owner-scoped temporary loc API or the cache transform varbit; interfaces open for that player only. This is the engine's three per-player mechanisms unified under one rule.

Where the engine has a native way to do the same thing, Runic prefers it. If `LocType.transformVarbit` is set for a loc, a `<loc id>` change inside a player scope is implemented by setting that varbit (the client transforms the model itself, zero packets beyond the varbit). Only locs without a transform fall back to per-player loc packets.

### 3.2 Scripts: what happens when an op fires

Op handlers are the engine's existing handler shape (`LocInteractionEvent`, `NpcInteractionEvent`...) with one addition: they may return a **Script**, a generator that the engine runs as a `QueueTask` coroutine. This replaces the four overlapping deferral mechanisms (QueueTask, ScriptScheduler, ActionScheduler, loose Promises) with one authoring model, while keeping the engine's queue semantics.

```ts
type ScriptYield =
  | Wait            // wait(ticks)                   -> WaitCondition
  | Until           // until(() => boolean)          -> PredicateCondition
  | Continue        // from say()/choose()/showItem  -> waits for RESUME_PAUSEBUTTON
  | Lock            // lock(LockState.FULL)          -> acquireSequenceLock until the script ends
  | Fork<T>;        // fork(script)                  -> queueWeak / queueStrong

function* climb(e: LocOpEvent) {
  const p = e.player;
  yield lock(LockState.FULL);
  p.anim(828);
  yield wait(1);
  p.teleport(dest);
}
```

Priorities map to the engine's queues: scripts from ops run STANDARD (so they pause while a modal is open, as `QueueTaskSet.cycle` already does); `fork(script, "weak")` is interruptible by walking; `fork(script, "strong")` kills weak ones. Dialogue helpers (`say`, `choose`, `showItem`) are scripts that yield `Continue`; the resume packet is drained at `client_input`, so the continuation runs in the next `scripts` phase of the same tick, never from a microtask.

A handler that returns `void` is the fast path and behaves exactly as today.

### 3.3 The store (Redux)

Per player there is one store; per world view there is one world store. The store is not a new copy of state. It is a **dispatch layer over the existing state objects** (`PlayerVarpState`, `PlayerInventoryState`, `PlayerSkillSystem`, `TimerMap`, `DynamicLocStateStore`...), because those already have dirty tracking, serialization, and wire encoding. What they lack is a single write path.

```ts
type PlayerAction =
  | { type: "varp/set"; id: number; value: number }
  | { type: "varbit/set"; id: number; value: number }
  | { type: "inv/add"; itemId: number; quantity: number; state?: ItemInstanceState }
  | { type: "inv/take"; itemId: number; quantity: number }
  | { type: "inv/setSlot"; slot: number; itemId: number; quantity: number; state? }
  | { type: "inv/move"; from: number; to: number }
  | { type: "equip/wear"; slot: number }
  | { type: "equip/remove"; equipSlot: EquipmentSlot }
  | { type: "skill/addXp"; skillId: SkillId; xp: number; source: XpSource }
  | { type: "skill/boost"; skillId: SkillId; delta: number }
  | { type: "hp/damage"; amount: number; source?: CombatEntityRef }
  | { type: "hp/heal"; amount: number }
  | { type: "timer/set"; key: TimerKey; ticks: number }
  | { type: "lock/set"; lock: LockState }
  | { type: "pos/teleport"; to: Tile }
  | { type: "quest/stage"; quest: QuestRef; stage: number }
  | { type: "quest/complete"; quest: QuestRef };

type WorldAction =
  | { type: "loc/change"; at: Tile; from: number; to: number; rotation?; shape? }
  | { type: "npc/spawn"; config: NpcSpawnConfig }
  | { type: "npc/remove"; npcId: number }
  | { type: "obj/spawn"; ... } | { type: "obj/remove"; ... }
  | { type: "node/deplete"; tracker: string; key: string; until: number };
```

Reducers are the existing mutators, wrapped so each returns a result instead of mutating silently. `PlayerInventoryState.addItem` already returns `ItemTransaction {requested, completed, slots}`; `LeagueTaskService.completeTask` already returns `{varpUpdates, varbitUpdates, notifications}` as a pure function. Those are the model: every reducer returns what changed.

Middleware, in order:

1. **transaction**: `dispatch(transaction(actions[]))` applies a batch; if any reducer reports a partial result or throws, the batch is rolled back from the recorded slot writes. This deletes the copy-pasted snapshot/restore in sawmill, water, kittens, dough, ground pickup and every quest hand-in (`takeQuestItems`).
2. **sync**: every `varp/set` and `varbit/set` queues the client send through `VariableService` (frame ordering preserved); every inventory action marks the inventory snapshot; equipment actions refresh appearance. This deletes the manual `setVarpValue` + `sendVarp` pair and the Demon Slayer re-send of varbit 2568.
3. **events**: emits `varp:changed`, `item:obtain`, `item:lose`, `quest:complete`, `skill:xpGain` on the existing `GameEventBus`. The five league trigger types that are declared but unwired (`quest_complete`, `level_reach`, `xp_gain`, `area_enter`, `item_obtain`) become one-line subscriptions.
4. **persist**: marks dirty for the autosave; the serializer stays as is.
5. **log**: in replay mode, appends `{tick, playerId, action}` to the trace. This is the Redux DevTools equivalent: the seed plus the action log reproduce any state, and `firstReplayDifference` already compares traces.

Selectors are the read side and are what hooks subscribe to:

```ts
selectVarp(id)                 // s.varps.get(id)
selectVarbit(id)               // masked read via PlayerVarbitDefinitionLoader
selectQuestStage(quest)        // varp + stageBits mask
selectHasItems(reqs)           // inventory scan
selectSkill(id, {boosted})     // baseLevel + boost
selectEquipped(slot)
selectInArea(bounds)
```

Every selector is a pure function of the store so it is usable from render (`useVarbit`), from scripts (`e.player.select(selectHasItems(reqs))`), and from tests.

### 3.4 Hooks

Render-time hooks subscribe a component to a selector; the component re-renders when the value changes, nothing else does.

| Hook | Reads | Notes |
|---|---|---|
| `usePlayer()` | the `PlayerScope` player | throws outside a player scope |
| `useVarp(id)` / `useVarbit(id)` | `[value, set]` | `set` dispatches; sync is automatic |
| `useQuestStage(quest)` | `[stage, setStage]` | masked by `stageBits` |
| `useHasItems(reqs)` | boolean | drives dialogue branches and journal lines |
| `useSkill(id)` | `{level, boosted, xp}` | |
| `useEquipped(slot)` | item id | |
| `useArea(bounds)` | boolean | is the player inside |
| `useWorld()` | world store | world scope |
| `useLocState(at)` | `[id, setId]` | the current visible loc id at a tile |
| `useGamemode()` | nearest `<Gamemode>` value | context |

Effect hooks register something for the life of the component and unregister on unmount. They are the `register*`/`unregister()` pairs with cleanup made automatic.

| Hook | Wraps |
|---|---|
| `useEvent(name, handler, priority?)` | `eventBus.on(...)` ; the WeakSet guards and `knownPlayers` maps disappear because handlers are per-scope |
| `useTick(every, fn)` | `registerTickHandler` or `scheduler.repeat` |
| `useTimer(key)` | `TimerMap` read + set |
| `useZone(def, handlers)` | `registerZone` (same as `<area>`) |
| `useCommand(name, fn)` | `registerCommand` |
| `useLogin(fn)` / `useLogout(fn)` | `player:login` / `player:logout` scoped to this player |
| `useInterrupt(fn)` | `interfaces:closeInterruptible` and queue interruption |

Events can declare `players: readonly Player[]` through `GameEventAudience`.
Player-scoped `useEvent` delivery uses that explicit audience before singular
subject fields, deduplicates players and captures their session identities before
dispatch. An empty array selects no player scopes; world subscribers still see
the event. A scope replaced during delivery cannot inherit the remaining event.
Game handlers decide what each participant may do; inclusion is not a reward rule.

Imperative player API, available on `e.player` in scripts and from `usePlayer()` in effects (never in render):

```ts
player.vars.set(id, v); player.vars.setBit(id, v)
player.inventory.give(id, qty); .take(id, qty); .has(id, qty); .count(id); .transaction(() => { ... })
player.equipment.wear(slot); .remove(slot)
player.skills.addXp(skill, xp)
player.message("..."); player.say("...") ; player.anim(seq); player.spot(gfx); player.sound(id); player.jingle(id)
player.teleport(tile, {delay, anim}); player.face(tile)
player.lock(LockState.FULL)  // returns release()
player.ui.open(group, opts); player.ui.close(group); player.ui.notify(kind, ...)
```

### 3.5 Dialogue as JSX

The existing `DialogueStep` union maps one to one onto elements. Children are steps in order; an `<Option>`'s children are its branch; a function child is the lazy branch (`option(text, () => steps)`), which is what makes self-referencing menus safe.

```tsx
<Dialogue npc={4626} name="Cook">
  <Say npc>What am I to do?</Say>
  <Options>
    <Option text="What's wrong?" echo={false}>{whatsWrong}</Option>
    <Option text="Well, you could give me all your money!">
      <Say npc>Haha, very funny!</Say>
    </Option>
    <Option text="Nice hat!">
      <Say npc>Err thank you. It's a pretty ordinary cook's hat really.</Say>
    </Option>
  </Options>
</Dialogue>
```

| Element | DialogueStep | Widget |
|---|---|---|
| `<Say npc animation?>` | `{npc: lines, animationId?}` | 231 |
| `<Say player>` | `{player: lines}` | 217 |
| `<Message>` | `{message}` | 229 |
| `<Options title?>` + `<Option text echo?>` | `{options: [{text, echo, next}]}` | 219 |
| `<ShowItem id qty?>` / `<ShowItems left right>` | `{item}` / `{items}` | 193 / 11 |
| `<Run>{fn}</Run>` | `{exec}` | |
| `<Guard>{pred}</Guard>` | `{guard}` | |

Lines are wrapped to the chatbox width by the renderer (today authors hand-split lines at about 48 characters). A `<Dialogue>` compiles to `DialogueStep[]` and runs through the existing `startConversation`, so nothing about the chatbox, chatheads, continue packets or the termination test changes. For logic-heavy conversations the generator form (`yield* say.npc(...)`, `const i = yield* choose([...])`) is equivalent.

### 3.6 Interfaces: server components over the widget renderer

The interface tree is a second render target. A `<interface>` rune mounts a cache group through `PlayerWidgetManager.open`; `<component>` children are diffed into the `WidgetAction` union the client already understands. This is the `react-dom` of Runic: the host config maps prop changes to `set_text`, `set_hidden`, `set_item`, `set_flags`, `set_npc_head`, `set_animation`, `run_script`.

```tsx
function QuestCompleteScroll({ quest }: { quest: QuestDefinition }) {
  const lines = rewardLines(quest);             // ["1 Quest Point", "300 Cooking XP", ...]
  return (
    <interface group={153} slot="modal">
      <component at={4} text={`You have completed ${quest.name}!`} />
      <component at={5} item={{ id: quest.rewardItemId }} />
      {lines.map((l, i) => <component key={i} at={8 + i} text={l} />)}
      <component at={16} ops={[1]} onButton={close} />
    </interface>
  );
}
```

The server/client split is the RSC split and should be stated as such in the code:

- Anything in `packages/runic` and `packages/spellbook` is a **server component**: it runs on the tick, reads the store, and renders runes.
- CS2 scripts are **client components**: they run on the client, read varcs and transmitted varps, and never see the store. Runic does not replace CS2; it drives it (`varps`, `run_script`).
- Custom groups (`CustomWidgetRegistry`, today `any[]`) become typed JSX trees serialized into `GAMEMODE_DATA`, and the client's `GameContainer` can render React (the sidebar already does) for anything outside the cache gameframe.

### 3.7 Gamemodes and plugins

`GamemodeDefinition` is a context value. `<Gamemode value={leaguesV}>` wraps the world and every player scope; hooks like `useGamemode().getSkillXpMultiplier(player)` read it, and reducers (`skill/addXp`) consult it the way `SkillService.awardSkillXp` does today. `LeaguesVGamemode extends VanillaGamemode` becomes `{...vanilla, getSkillXpMultiplier: ...}`.

Today the layering is data: a game's `game.json` maps each gamemode id to its layers, bottom first (`"leagues-v": ["vanilla", "leagues-v"]`), and the pack entry calls `registerGamemode(kit, game, { vanilla: registerVanilla, "leagues-v": registerLeaguesV })`, which hands each layer what the one below returned. An unlisted gamemode id gets `defaultGamemode`. OSRS vanilla returns its `ModuleGamemode` (the OSRS game's `vanilla/module.ts`): an ordered list of modules, each with its handlers, components, pieces of the gamemode hooks and saved state sections. Leagues swaps vanilla modules by name and adds its own.

Extrascripts (`extrascripts/<name>/index.ts` exporting `register`) become components mounted at the root: `<ItemSpawner />`. Hot reload (`SCRIPT_HOT_RELOAD=1`) becomes a re-render.

### 3.8 The root tree

```tsx
<Gamemode value={vanilla}>
  <World>                                     {/* world scope: shared, hydrated from the cache */}
    <Doors catalog={doors} />                 {/* every doors.json entry as <Door> */}
    <Traversal links={intermap} overrides={paired} />
    <Forestry trees={treeDefs} />             {/* every "Chop down" loc as <Tree> */}
    <Mining rocks={rockDefs} />
    <Banks /> <Altars /> <Ranges /> <Furnaces /> <Anvils />
    <Shops definitions={shops} />             {/* 457 <Shopkeeper> */}
    <Monsters spawns={spawns} />
    <ItemSpawner />                           {/* extrascript */}
  </World>
  <Players>                                   {/* one PlayerScope per online player */}
    {players.map(p => (
      <PlayerScope key={p.id} player={p}>
        <Tutorial />
        <Quests>                              {/* 67 quests; each subscribes only to its varp */}
          <CooksAssistant /> <DoricsQuest /> <DemonSlayer /> ...
        </Quests>
        <Diaries /> <CollectionLog /> <LeagueTasks />
        <LevelUpPopups /> <Followers />
      </PlayerScope>
    ))}
  </Players>
</Gamemode>
```

`<Players>` mounts a scope on `player:login` and unmounts it on logout (or orphan removal after 100 ticks). Everything a quest registered per player (NPC ownership, zone listeners, event subscriptions, timers) is released by unmount. This is the single biggest removal of ad hoc code in the inventory.

Memory: 2,047 players times about 100 light components is well inside what React handles for a list; each component holds a few closures and subscribes to one or two selectors. Quests that have not been started render nothing but one subscription.

---

## 4. The Spellbook: component library

The Spellbook is the design system: standardized, interactive objects built from runes and hooks, each wrapping an engine subsystem that already exists. Props carry real cache ids. Groups are named after the in-game spellbooks for flavour; the subtitle says what each group is.

### 4.1 Standard spellbook: world objects

| Component | Props | Wraps | Example |
|---|---|---|---|
| `<Door>` | `closed, opened, at, openDir?, autoClose=500` | `DoorStateManager.toggleDoor`, catalog `SingleDoorDef`, sound 60 | `<Door closed={1535} opened={1536} at={{x:2949,y:3450,level:0}} />` |
| `<DoubleDoor>` | `closed:{left,right}, opened:{left,right}, at` | `DoubleDoorDef` | Falador castle 24059/24064 to 24065/24066 |
| `<Gate>` | `closed:{hinge,extension}, opened, openStyle?` | `GateDef`, sound 71 | 1558/1560 |
| `<KeyDoor>` | `door, key, consume?` | `KeyDoorDef` | brass key door 1804 |
| `<OneWayDoor>` | `at, side, onWrongSide?` | `draynorManorDoors.ts` | manor 134/135/136 |
| `<Ladder>` | `at, to?, direction?, requires?` | `climbing.ts` resolveDestination: override, intermap link, plane offset; anims 828/827 | Mining Guild 30367 `requires={{skill: Mining, level: 60}}` |
| `<Staircase>` | `at, floors?, dest?` | `StairFloorEntry` | 4568 |
| `<Trapdoor>` / `<Ledge>` | | climbing option-only handlers | 32641, 6455 |
| `<Tree>` | `def: WoodcuttingTreeDefinition, at` | `skill.woodcut` loop, `woodcutting` tracker, `emitLocChange(loc, stump)` | oak, stump 1356 |
| `<Rock>` | `def: MiningRockDefinition, at` | `skill.mine`, `mining` tracker | essence `neverDepletes` |
| `<FishingSpot>` | `def: FishingSpotDefinition, at` | an `<npc>` with `skill.fish` | spots are NPCs |
| `<BerryBush>` | `states:[full, one, empty], at, regrow=200` | `wildBerryBushes.ts` | cadava 23627/23626/23625 |
| `<Bank>` / `<DepositBox>` | `at` | `services.banking.openBank`, deposit handler | op `bank` / `deposit` |
| `<Altar>` | `at, prayer?, bones?, effect?` | `altars.ts`, `triggerLocEffect` | 409, bones on 411 |
| `<Range>` / `<Fire>` | `at, lumbridge?` ; `at, lifetime, ashes` | `cooking.ts` heat source, firemaking tracker | 114 ; 26185 |
| `<Furnace>` / `<Anvil>` / `<SpinningWheel>` / `<Loom>` / `<Sawmill>` | `at, recipes` | `openSkillMulti` + the skill's action kind | 4309, 787 |
| `<Fountain>` | `at` | `water.ts` fill action | 879 |
| `<Searchable>` | `at, open?, lifetime=5, contents` | `replaceTemporaryLoc` owner scope | chest 2709 to 2710 |
| `<Lever>` | `at, varp, bit` | varp-driven transform | clock tower 33 |
| `<Stall>` | `at, empty, def` | tea stalls tracker | 635/634 |
| `<Obstacle>` | `course, stage, kind: "jump" | "balance" | "rope", start, end, seq, delay, xp` | `registerJump/registerBalance`, `sequence.run` with `LockState.FULL` | Draynor rough wall 11404 |
| `<Portal>` / `<Ruins>` | `at, to, talisman?` | `runecrafting/travel.ts` | 34813 / 34748 |
| `<Instance>` | `template, destination, exit` | `services.instances.create` (a portal in React terms) | Tamayu hunt |

### 4.2 Ancient spellbook: NPCs

| Component | Props | Wraps |
|---|---|---|
| `<Npc>` | `id, at?, hydrate?, talk?: Dialogue, ops?` | `registerTalkTo` (both `talk-to` and option-less) |
| `<Shopkeeper>` | `shop: ShopDefinition, greeting?, options?` | `ShopTalkDefinition`, `npc.trade` action, `ShopManager` |
| `<Banker>` | `id` | bank dialogue + open |
| `<Tutor>` | `id, supplies, once` | tutor handouts |
| `<Monster>` | `id, at, drops?, aggressive?, respawn?, combat?` | `NpcCombatProfile`, drop registry, aggression |
| `<Boss>` | `id, script: BossScript` | `registerBossScript` |
| `<QuestNpc>` | `id, at, when: boolean` | per-player spawn with `ownerPlayerId` inside a PlayerScope (replaces every hand-rolled `Map<playerId, npcId>`) |
| `<Pickpocketable>` | `def: PickpocketNpcDef` | `skill.pickpocket` |
| `<Pet>` / `<Follower>` | `def: FollowerItemDefinition` | `FollowerManager` |
| `<Transform>` | `npc, varbit, forms` | cache multi-NPC; the renderer sets the varbit |

### 4.3 Lunar spellbook: interfaces

| Component | Props | Wraps |
|---|---|---|
| `<Dialogue>` `<Say>` `<Options>` `<Option>` `<ShowItem>` `<Run>` `<Guard>` | see 3.5 | `DialogueStep` runner, groups 231/217/229/219/193 |
| `<MakeX>` (the OSRS game's `kit/src/makex.tsx`, `openMakeX`, from the OSRS kit package) | `action, title, products:[{item, label, max?}], max?, defaultQty?, onPick, onClose?` | group 270 in the chatbox: pre script 2379, post script 2046, one declared resume input per product; replaced `dialog.makeX` and the bolt-enchant clone |
| `<LevelUp>` | `skill, level` | `levelup.ts` chatbox 233, jingle, spot anim 199/1388 |
| `<Journal>` | `quest, lines` | group 119, `<str>`/`<col>` markup |
| `<QuestScroll>` | `quest` | group 153 completion scroll |
| `<QuestList>` | derived | `set_quest_list` action, varbits 6347/11877/1782 |
| `<Modal>` / `<Chatbox>` / `<SideModal>` | `group, varps, ...` | `InterfaceService.openModal` / `openChatboxModal` / `openSidemodal` |
| `<Notification>` | `kind, title, message, item?` | `queueNotification`, interface 660 |
| `<Scroll>` / `<IndexedMenu>` | | `openScrollMenu`, `Cs2ModalManager` |
| `<Overlay>` | `text` | tutorial overlay (`GamemodeUiController`) |

### 4.4 Arceuus spellbook: progression

| Component | Props | Wraps |
|---|---|---|
| `<Quest>` | `def: QuestDefinition` | `QuestRegistry`; provides `useStage()` to children |
| `<Stage>` | `at: number | [min, max], children` | renders children only while the stage matches (replaces if-ladders) |
| `<Requirement>` / `<Reward>` | | `QuestRequirements` / `QuestRewards` |
| `<HandIn>` | `quest, items, message?, transition?: { from, to, give? }` | Atomic items + completion rewards, or expected-stage intermediate exchange |
| `<Diary>` + `<Task>` | `area, tier, varp, bit, text, trigger` | replaces copy-paste credit functions; `DiaryTaskLine` |
| `<CollectionLogItem>` | `id` | `trackCollectionLogItem` via `item:obtain` |
| `<LeagueTask>` | `def, trigger: TaskTrigger` | `LeagueTaskService.completeTask`; all nine trigger kinds wired through middleware events |
| `<Recipe>` | `station, inputs, output, level, xp, ticks, tool?` | one shape for cooking, smelting, smithing, fletching, spinning, tanning, dough, planks |
| `<Spell>` / `<Teleport>` | `def: SpellDataEntry | TeleportSpellData` | provider registry |
| `<Skill>` | `id, config` | `SkillConfiguration` |

---

## 5. Worked examples

### 5.1 Cook's Assistant, today versus Runic

Today the quest is five files (`constants.ts`, `dialogue.ts`, `interactions.ts`, `journal.ts`, `index.ts`, 416 lines) with an if-ladder on the stage, double registration of Talk-to, a wrapper around the generic cook handler, and a journal that re-reads the inventory. In Runic it is one component.

```tsx
// packages/spellbook/src/quests/CooksAssistant.tsx
import { Quest, Stage, HandIn, Dialogue, Say, Options, Option, Journal, Range } from "@runic/spellbook";
import { useQuestStage, useHasItems } from "@runic/runic";

const COOK = 4626, RANGE = 114, VARP = 29;
const INGREDIENTS = [
  { itemId: 1927, quantity: 1, journalLabel: "A bucket of milk" },
  { itemId: 1944, quantity: 1, journalLabel: "An egg" },
  { itemId: 1933, quantity: 1, journalLabel: "A pot of flour" },
];

export const cooksAssistant: QuestDefinition = {
  key: "cooks_assistant", name: "Cook's Assistant", varpId: VARP,
  startedValue: 1, completionValue: 2, rewardItemId: 1891,
  rewards: { questPoints: 1, xp: [{ skillId: SkillId.Cooking, amount: 300, label: "Cooking" }],
             other: ["Access to the Cook-o-matic 100"] },
};

export function CooksAssistant() {
  const [stage, setStage] = useQuestStage(cooksAssistant);
  const ready = useHasItems(INGREDIENTS);

  return (
    <Quest def={cooksAssistant}>
      <Journal>
        <Stage at={0}>I can start this quest by speaking to the <Red>Cook</Red> in <Red>Lumbridge Castle</Red>.</Stage>
        <Stage at={1}>
          It is the <Red>Duke of Lumbridge's</Red> birthday. His <Red>cook</Red> needs the following ingredients:
          {INGREDIENTS.map(i => <Line key={i.itemId} struck={useHas(i)}>{i.journalLabel}</Line>)}
        </Stage>
        <Stage at={2}>It was the Duke of Lumbridge's birthday, and I brought his cook an egg, some flour and some milk. <Complete /></Stage>
      </Journal>

      <Npc id={COOK} hydrate talk={
        <Dialogue name="Cook">
          <Stage at={0}>
            <Say npc>What am I to do?</Say>
            <Options>
              <Option text="What's wrong?" echo={false}>{whatsWrong}</Option>
              <Option text="Well, you could give me all your money!"><Say npc>Haha, very funny!</Say></Option>
              <Option text="You don't look very happy."><Say npc>No, I'm not.</Say><Options>…</Options></Option>
              <Option text="Nice hat!"><Say npc>Err thank you. It's a pretty ordinary cook's hat really.</Say></Option>
            </Options>
          </Stage>
          <Stage at={1}>
            <Say npc>How are you getting on with finding the ingredients?</Say>
            {ready
              ? <HandIn quest={cooksAssistant} items={INGREDIENTS} message="You give some milk, an egg and some flour to the cook.">
                  <Say player>I now have everything you need for your cake! Milk, flour, and an egg!</Say>
                  <Say npc>I am saved, thank you!</Say>
                </HandIn>
              : <Progress items={INGREDIENTS} />}
          </Stage>
          <Stage at={2}>
            <Say npc>How is the adventuring going, my friend?</Say>
            <Options>…</Options>
          </Stage>
        </Dialogue>
      } />

      <Range at={LUMBRIDGE_KITCHEN_RANGE} gate={stage >= 2 ? undefined :
        <Dialogue name="Cook"><Say npc>Hey! Who said you could use that? Help me with my cake first, then you can use it.</Say></Dialogue>} />
    </Quest>
  );

  function whatsWrong() { /* returns the "What's wrong?" branch, built lazily */ }
  function complete({ player }) { player.quests.complete(cooksAssistant); }
}
```

What changed structurally: the stage is read once with a hook and selects a subtree; the hand-in is a transaction; the journal is derived from the same stage and the same item check as the dialogue; the range gate is a prop on the shared `<Range>` instead of a wrapper that re-finds the generic handler; the component unmounts cleanly per player.

### 5.2 A door, from the catalog

```tsx
export function Door({ closed, opened, at, autoClose = 500 }: DoorProps) {
  const [id, setId] = useLocState(at, closed);
  const open = id === opened;
  useTimer(open ? autoClose : null, () => setId(closed));     // DOOR_AUTO_CLOSE_TICKS
  return (
    <loc hydrate id={id} at={at}
         ops={{ open: ({ player }) => { setId(opened); player.sound(60, { radius: 5 }); },
                close: ({ player }) => { setId(closed); player.sound(60, { radius: 5 }); } }} />
  );
}
// <Doors> maps doors.json: 139 single, 11 double, 15 gates, and the 59 runtime tile mappings.
```

Collision and rotation stay in `DoorStateManager`; the component only decides which id is visible and when.

### 5.3 A tree, from the woodcutting table

```tsx
export function Tree({ def, at }: { def: WoodcuttingTreeDefinition; at: Tile }) {
  const [depleted, deplete] = useNodeState("woodcutting", at);        // IResourceNodeTracker
  return (
    <loc hydrate id={depleted ? def.stumpId : def.id} at={at}
         ops={{ "chop down": (e) => e.player.act("skill.woodcut", { tree: def, at, onDeplete: deplete }) }} />
  );
}
```

The `skill.woodcut` executor is unchanged; `deplete(ticks)` is `tracker.addWithRandomDuration` and the id swap is the render.

### 5.4 A per-player quest NPC

```tsx
// inside <DemonSlayer /> under a PlayerScope
const [stage] = useQuestStage(demonSlayer);
const inTent = useArea(ARIS_ZONE);
return <>
  {inTent && <QuestNpc id={11868} at={ARIS_TILE} wander={0} talk={<ArisDialogue />} />}
  {stage === STAGE_SUMMONED && <Monster id={DELRITH} at={CIRCLE} onPreDeath={weaken} />}
</>;
```

That is the whole replacement for `ensureAris`, `knownPlayers`, the zone enter/exit pair, the login/logout listeners and the module-level `Map<playerId, {npcId}>`.

### 5.5 A shop

```tsx
<Shopkeeper id={5905} shop={shops.bettys_magic_emporium_2}
  greeting="Welcome to the magic emporium." options={["Can I see what you are selling?"]} decline="No, thanks." />
```

---

## 6. Reconciliation and the renderer, precisely

1. **Render.** Components run only when a subscribed selector changed (store subscriptions) or a parent re-rendered. Rendering is pure: it reads selectors and returns runes. Hooks that touch the engine are effects.
2. **Commit (end of `scripts` phase).** The host config applies mutations through the existing facades. Mutations are themselves store actions (`loc/change`, `npc/spawn`), so they go through the same middleware (sync, events, log) and land in the current `TickFrame`.
3. **Effects.** `useEvent`, `useZone`, `useTick` register in `componentDidMount` order and unregister in cleanup. Op handlers registered on runes are regular registry entries whose `unregister()` the reconciler holds.
4. **Flush (broadcast phase).** Unchanged. Loc changes, NPC info, varps, widget events, inventory snapshots leave in the fixed broadcaster order.
5. **Scene mount.** When a player's scene key changes, the world subtree for that scene is already mounted (it is global); `DynamicLocStateStore` replays current loc ids to the new viewer exactly as now. Runic adds nothing here.
6. **Login.** `<PlayerScope>` mounts: quest components subscribe, hydrate ops register for that player, login varps are sent by the existing `VarpSyncService`.
7. **Logout / orphan.** Unmount: every per-player registration, spawn and subscription is released.

Hydration rule: a `<loc hydrate>` or `<npc hydrate>` must match a cache placement or spawn-list entry; the reconciler warns at mount if it does not (the current silent failure mode is a handler registered for an id that never appears in the world, as in the Dragon Slayer maze keys on NPCs 748 to 753).

Cache transforms rule: in a player scope, when the rune's `id` is one of the cache `transforms` of the placement's base id, the reconciler sets `transformVarbit`/`transformVarp` instead of sending loc packets.

---

## 7. Testing

- `render(<CooksAssistant />, { player })` mounts a scope against a real `PlayerState` and `ScriptRegistry`, the way `restless-ghost-journey.test.ts` hand-assembles services today.
- `act(ticks)` steps the `GameTicker` deterministically under `createReplayRuntime(seed)`.
- `talk(npcId)`, `choose(text)`, `op(locId, "open")`, `useItemOn(item, loc)` drive the registry exactly as the journey tests do.
- `renderAllStages(<Quest />)` renders every `<Stage>` and every `<Option>` branch (lazy branches included) and asserts termination: this is `quest-dialogue-termination.test.ts` for the tree form, and it also catches a branch that renders nothing.
- The replay trace becomes the action log; `firstReplayDifference` is the time-travel diff.

---

## 8. What Runic does not do

- It does not replace the WebGL client, the CS2 VM, the combat engine, pathfinding, or the protocol. Those are the "browser".
- It does not render on every tick. Combat, movement and gathering loops keep running as actions; Runic touches the tree only when state changes.
- It does not create a second copy of player state. The store is the dispatch and subscription layer over the state objects that already serialize and sync.
- It does not require the whole world to be rewritten. Hydration means a `<Door>` can mount next to the existing `doors.ts` handler; the registry's "newest wins" stacking makes the component take over that key while mounted.

---

## 9. Risks and open questions

| Risk | Mitigation |
|---|---|
| React reconciler scheduling breaks determinism | Legacy sync root; all updates inside `batchedUpdates`; a single `flushSync` at the end of the `scripts` phase; a test that a replay trace is byte-identical with Runic mounted |
| Render cost at 2,000 players | Per-player subtrees subscribe per selector; budget: Runic flush under 2 ms per tick at 200 players before widening. Measured on the Rust engine (`runic_render_budget_at_200_players` in the OSRS game's engine tests (`content_rules.rs`), release, `--ignored`): every `useTick` now runs from one engine tick handler per root with one flush (99 handlers and flushes a tick before), which took the scripts phase from 4.5 ms to 1.7 ms at 20 players. Since KIT-17 a player mounts only the player trees off their defaults (a tree whose default render only binds waits for one of its bindings to fire for that player, or for a selector it read to leave its fallback): at 200 new accounts (2026-10-24, load average 50 to 110) the sandbox holds 0.68 MB a player (4.0 before), content is 1.3 ms median, 1.5 to 1.6 ms mean and 2.0 to 2.4 ms p95 a tick, the whole tick 68 to 75 ms median, and 38 ms at load average 14 once player info used slot tables and borrowed views (ENG-60; 65 ms without it at that load), and 26 ms at load average 6 once player info built each frame's viewer-independent blocks, appearances and movement once a tick and kept per-viewer state in slot tables (ENG-62; 36 ms before at load average 3 to 5, player info 16% of the tick from about 40%), and 200 logins take 3 to 7 s (23 s before). Since KIT-18 a player whose state leaves the defaults renders as a variant probe instead: one probe render of the tree per distinct state of its selectors (up to 4 a tree, a spare one replaced), shared by everyone in that state, so a finished quest stays lazy; and the Demon Slayer, Troll Stronghold, Lunar Diplomacy and Regicide listeners render only while their quest is in progress (`<On>` and `<Tick>` in the vanilla glue), the Regicide close hooks once in its world tree. At 200 accounts (BENCH_VETERAN=1 for ones that finished every quest; 2026-10-24, load average 9 to 12) the sandbox holds about 0.07 MB a player, new or veteran (3.4 MB and 0.68 MB before, at load average 3 to 7), content is 1.1 ms median a tick (1.2 before), the whole tick 35 ms median, and 200 logins take 1.3 s (7.7 s for veterans and 2.3 s for new accounts before); since KIT-19 a tree a binding mounted unmounts again once the player fits a probe that keeps no React state (no `useState` or `useRef`) and no script or dialogue its handlers started is still running (checked after each dispatch and refresh, never per tick): 5 veterans who each talk to 7 quest NPCs grow the heap 0.42 MB, 1.85 MB before (`veterans_release_quest_trees_once_their_talk_is_over`), what is left being each player's last tree and six quest trees that kept React state; since KIT-24 those keep it in selectors and per-player sandbox cells (`sandboxRef`) instead, and 5 veterans who each talk to 12 quest NPCs, those six's among them, grow the heap 0.54 MB (4.9 MB before); the veteran bench is unchanged (2026-10-24, load average 9: 64 MB at 200 logins, content 1.2 ms median and 1.5 ms p95 a tick, the whole tick 28 ms median), and the vanilla heap stays 2 GB for players mid-quest in many quests. Before that, at 200 players (2026-10-24, a 14-core box at load average 54): content is 2.1 ms median a tick (8.4 ms mean, 52 ms p95 from QuickJS cycle collections over an 850 MB heap, BACKLOG KIT-17), the whole tick 386 ms median, and 20 logins take 5 to 11 s with no growth as the world fills. That followed: the vanilla per-player tick sleeping until something wakes it (`player.timers.wake`, `ANY_REGION_ID` region handlers) and the home teleport, Pandemonium and Lunar dream tickers skipping idle players (KIT-13); shop stock walked only when a restock is due (KIT-14); a player dispatch skipping its re-reads unless an engine entry or host write happened since (`hostStamp`) and refreshes sharing repeated host reads (`sharedReads`, 4.8 to 3.4 ms per refresh) (KIT-15); player-scope `useEvent` sharing one bus subscription routed to the subject player, memoized scope elements, and a 4 GB vanilla heap (512 MB ran out near 90 players; about 4 MB per player) (KIT-16); and NPC sync indexing only what each viewer sees (45% of the whole tick before). Before them, at 200 players: content 130 ms mean on a sandbox already out of heap, whole tick 469 ms mean |
| Two item definition sources (`ObjType` vs `items.json`) | Out of scope for Runic; it reads through `services.data` and does not add a third |
| Generic option handlers share one stack (only the newest `registerLocAction("cook")` runs) | Rune ops are per-id registrations, so the generic stack is only the fallback; `<Range>` registers on 114, not on the verb |
| Async handlers today run outside the tick | Scripts are generators; Runic refuses `async` op handlers in type and at mount |
| Name-based loc resolution (trees and rocks by cache name) | `<Forestry>` keeps the scan but emits explicit `<Tree id at>` runes, so the mapping becomes visible data |
| Interfaces diffed per player every tick | Interface diffs only run when a prop changed; text-heavy journals should be rendered on open, not kept mounted |
| Where does combat live | Unchanged. `<Monster>` configures; the combat engine runs |

Zones (decided): both, as one mechanism. The engine zone is world-scoped and registered once per zone id, however many scopes mount it; a `<zone>` under a PlayerScope adds its handlers to that one binding under the player's id, and a dispatch runs the entering player's own handlers first, which shadow world handlers (as for every rune op). So the per-player form costs a map lookup per zone event, not a registration per player, and the engine still does one zone check per player per step. Prefer `<zone>` under the PlayerScope when the handler reads or writes that player's state (a quest stage, a per-player NPC); use a world-scoped `<zone>` when it is the same for everyone. Give a zone a stable `id` when several scopes mount it, so they share the binding (`packages/runic/test/runic-core.test.tsx`, "<zone> in player scopes").

---

## 10. Migration path

Each phase ships on its own, keeps every existing test green, and leaves the old path working beside the new one.

**Phase 0: types and a hydration-only root (1 to 2 weeks).**
- `packages/runic`: rune prop types, `createRunicRoot(registry, services)` that mounts JSX by calling the existing `register*` methods and holding their `unregister()`.
- `<PlayerScope>` implemented as per-player handler routing over the shared registry key.
- Port Cook's Assistant. `cooks-assistant-quest.test.ts`, `cooks-assistant-dialogue.test.ts` and the leveling replay must pass unchanged with the Runic quest mounted instead of `registerCooksAssistantInteractions`.

**Phase 1: the store (1 to 2 weeks).**
- `dispatch` over `PlayerVarpState`, `PlayerInventoryState`, `PlayerSkillSystem`; sync middleware replaces every `setVarpValue` + `sendVarp` pair in `QuestService` and the gamemodes.
- `transaction()` replaces the rollback copies in `sawmill.ts`, `water.ts`, `kittenFeeding.ts`, `dough.ts`, `GroundItemHandler.ts:616` and `takeQuestItems`.
- New events: `varp:changed`, `item:obtain`, `quest:complete` (no `quest:stage`: scopes re-read the varp around every dispatch, and quest tests count every bus emit). Wire the five unwired league triggers.

**Phase 2: per-player lifetime (1 week).**
- `<Players>` mounts and unmounts scopes on login/logout.
- `<QuestNpc>` and `useZone` replace the hand-rolled per-player NPC code in Demon Slayer, Vampyre Slayer, Witch's Potion, Prince Ali Rescue and Desert Treasure.

**Phase 3: the Standard spellbook (2 to 3 weeks).**
- `<Doors>` over `doors.json`, `<Traversal>` over the climbing data, `<Forestry>`, `<Mining>`, `<Banks>`, `<Altars>`, `<Ranges>`. Data files stay; the 756-line `climbing.ts` and the 20 route special cases become component props (`approach`, `requires`, `to`).
- A `<Recipe>` shape that the cooking, smelting, smithing, fletching, spinning, tanning, dough and plank tables all satisfy, with one timing vocabulary (`firstTicks`, `repeatTicks`, `cooldownTicks`).

**Phase 4: the interface renderer (2 weeks).**
- `<interface>` / `<component>` host config over `WidgetAction`. Port the quest journal, quest scroll, level-up, Make-X and notifications.
- Type `CustomWidgetRegistry` as JSX; serialize to `GAMEMODE_DATA`.

**Phase 5: client (ongoing).**
- Mark the CS2 boundary explicitly. Move RuneLite-style panels and custom modern-mode UI to React components fed by the typed widget trees. Retire `canvas.__ui`.

The inventory (section 1) is the checklist: every row marked "No" in the Clean column is addressed by a specific phase above, and every row marked "Yes" is kept and wrapped, not replaced.

---

## 11. Implementation status (2026-10-22)

Runic is no longer a layer over a TypeScript engine. The plan in `docs/ARCHITECTURE.md` (revision 3) has been carried out:

| Phase | Status | Where |
|---|---|---|
| 0 Deterministic, journaled tick | done | `docs/DETERMINISM.md`; implemented in the TypeScript server first, then in Rust |
| 0.5 The server checks every input | done | rank-gated debug/admin messages, mounted-interface and event checks, prompt kinds, canonical ops, session tokens |
| 1 Content packs | done | content in `content/` depends only on `@runic/kit` (`packages/kit`) and the OSRS game's kit package; Runic in `packages/runic`; `corepack yarn workspace @runic/kit build-pack` builds the game's `dist/{pack.js,pack-data.json,pack.manifest.json}` |
| 2 Rust engine | done | `engine/` (kit-core, kit-cache, kit-world, kit-items, kit-combat, kit-tasks, kit-ground, kit-protocol, kit-content, kit-sim, kit-server); the TypeScript engine is deleted |
| 3 Protocol v2 and declarative interfaces | done | one schema (`engine/kit-protocol/src/wire.rs`) generating Rust and TypeScript codecs; intent envelopes in, one frame per tick out; interface prop diffing, input contracts, `<MakeX>`, typed custom widgets |
| 4 Accountable and binding | done | per-tick state roots in the journal, a validator thread on the same journal, halt and rebuild on mismatch, saves only from validated state |

Run it with `corepack yarn dev` (Rust server plus the client). A game is a directory with a `game.json`; `build-pack --game <dir>` builds it, `RUNIC_GAME=<dir>` points `yarn dev` and the client at it, and `games/hello` is the smallest game. The engine reads content data through the typed `EngineProviders` contract (`packages/kit/src/engineProviders.ts`, checked at build), and the client draws through a presenter port (`apps/client/game/presenter/`) with the OSRS 3D renderer as its one implementation. Parity with the retired TypeScript server is the next stretch of work; the known gaps are listed in the stacked pull request and in `engine/README.md`.
