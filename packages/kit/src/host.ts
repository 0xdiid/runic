// Host services: everything content asks the engine to do that is not a member of a Player or
// Npc view. Each method is one host call "<namespace>.<method>"; Player and Npc arguments cross
// as refs, functions as FnHandles.

import type { ContentServices, GroundStoragePlan } from "./content";
import type { CustomMessage, MessageFields } from "./messages";
import type { AttackType, LockState } from "./constants";
import { DataShape, type Data, type LocType } from "./data";
import type { GameEventAudience, GameEventBase, GameEventMap, GameEventName } from "./events";
import type { Npc } from "./npc";
import type { Player, PlayerStore } from "./player";
import type { ScriptFn, ScriptOptions, ScriptTask } from "./script";
import type { Shape } from "./shape";
import type {
  ActionRequest,
  ActionReceipt,
  AreaSound,
  ChatMessage,
  Coord,
  DialogOptionsRequest,
  DialogRequest,
  ForcedMovement,
  GroundItem,
  GroundItemSpawnOptions,
  HitResult,
  InstanceAreaCopy,
  InstanceHandle,
  InstanceSpec,
  InventoryAddResult,
  InventoryEntry,
  ItemContainerSnapshot,
  ItemStack,
  LocAnimation,
  LocChangeOptions,
  LocGraphic,
  LocSound,
  ModalOptions,
  NpcSpawn,
  OwnedItemLocation,
  OwnedItemCount,
  PathRequest,
  PathResult,
  PathStepsResult,
  PlaneTile,
  StatusChange,
  ProjectileLaunch,
  RaycastResult,
  Result,
  SpellCost,
  SpellCostCheck,
  SidePanelOptions,
  SoundOptions,
  SpellProjectile,
  SpotAnimation,
  StaticGroundItemSpawn,
  SubInterfaceOptions,
  TakeItemsResult,
  TeleportRequest,
  TemplateChunks,
  WorldEntityMove,
  WorldEntityPose,
  WorldEntitySpec,
  TemporaryLocChange,
  TemporaryLocOptions,
  TemporaryLocScope,
  Tile,
  TravelKind,
  WidgetAction,
  WidgetEntry,
  SpellCastContext,
  SpellCastOutcome,
  SpellUnlockRequirement,
} from "./types";
import type { Json } from "./wire";

/** The host surface the engine serves. Game kits add namespaces to `Host`. */
export interface HostCore {
  readonly world: WorldCore;
  readonly log: Log;
  readonly events: Events;
  readonly messages: Messages;
  readonly vars: Vars;
  readonly skills: Skills;
  readonly data: Data;
  readonly inventory: Inventory;
  readonly equipment: Equipment;
  readonly animation: Animation;
  readonly sound: Sound;
  readonly persistence: Persistence;
  readonly dialog: Dialog;
  readonly interfaces: Interfaces;
  readonly viewport: ViewportCore;
  readonly client: Client;
  readonly movement: Movement;
  readonly pathing: Pathing;
  readonly camera: Camera;
  readonly projectiles: Projectiles;
  readonly scheduler: Scheduler;
  readonly scripts: Scripts;
  readonly instances: Instances;
  readonly worldEntities: WorldEntities;
  readonly locs: Locs;
  readonly scenes: Scenes;
  readonly groups: Groups;
  readonly combat: CombatCore;
  readonly actions: Actions;
  readonly magic: MagicCore;
  readonly npcs: Npcs;
  readonly groundItems: GroundItems;
  readonly rewards: ItemRewards;
  readonly itemInstances: ItemInstances;
  readonly gathering: Gathering;
  readonly secrets: SecretsCore;
  readonly sessions: Sessions;
  /** Services content modules provide to each other (never host calls; see content.ts). */
  readonly content: ContentServices;
}
export interface Host extends HostCore {
  readonly world: World;
  readonly combat: Combat;
  readonly magic: Magic;
  readonly viewport: Viewport;
  readonly secrets: Secrets;
}

/**
 * Minigames the client plays at their own clock (kit-session). `open` deals the seed the
 * client plays from; `close` replays the client's input log on the server and returns the
 * replayed score to pay from, or why the log or the claimed score was refused.
 */
export interface Sessions {
  open(player: Player, game: string): number;
  close(
    player: Player,
    log: readonly number[],
    claimedScore: number,
  ): { game?: string; score: number; frames: number } | { game?: string; refused: string };
}

/** Salted scrypt hashing for content secrets (OSRS: bank PINs). The sandbox has no crypto; the host owns salts. */
export interface Secrets extends SecretsCore {}
export interface SecretsCore {
  hash(secret: string): { salt: string; hash: string };
  verify(secret: string, salt: string, hash: string): boolean;
}

// Game kits augment World, Combat and Magic; the *Core shapes are what the engine serves.
export interface World extends WorldCore {}
export interface WorldCore {
  /** hot */ tick(): number;
  /** Connected players by default. Include disconnected avatars that are still
   * retained in the world when advancing simulation effects. */
  /** hot */ players(options?: { includeDisconnected?: boolean }): Player[];
  player(id: number): Player | undefined;
  /** The gamemode this world runs (`vanilla`, `leagues-v`). */
  gamemodeId(): string;
  /** Whether the active world has an authored flag (independent of tile/area flags). */
  hasFlag(flag: string): boolean;
  isMultiCombat(x: number, y: number, level: number): boolean;
  /** Whether a content-defined area flag covers this tile in the given scene.
   * Defaults to the shared scene (-1); uses authored area and scene eligibility. */
  hasAreaFlag(flag: string, tile: Coord, worldViewId?: number): boolean;
  /** The PvP level of the tile (the pack's level-range PvP zone); 0 outside it. */
  pvpLevel(x: number, y: number, level?: number): number;
  /** Whether the tile has a PvP level above 0. */
  inPvpLevelArea(x: number, y: number, level?: number): boolean;
  /** Whether the player stands in any PvP area (a PvP level area or the pack's PvP zones). */
  inPvpArea(player: Player): boolean;
  /** Whether PvP-only supplies work where the player stands (a PvP level area or a `pvpSupplies` zone). */
  allowsPvpSupplies(player: Player): boolean;
  /** Content-owned world key/value state (doors, minigames): in snapshots, not saved. */
  readonly state: PlayerStore;
}

export interface Log {
  debug(...args: Json[]): void;
  info(...args: Json[]): void;
  warn(...args: Json[]): void;
  error(...args: Json[]): void;
  /** A line for the people running the world; the server forwards it to its notify webhook. */
  notify(...args: Json[]): void;
}

export interface EventSubscription {
  unsubscribe(): void;
}
export interface Events {
  on<E extends GameEventName>(
    event: E,
    handler: (
      payload: GameEventMap[E] & GameEventBase & { handled: boolean },
    ) => void,
    priority?: number,
  ): EventSubscription;
  emit<E extends GameEventName>(event: E, payload: GameEventMap[E] & GameEventAudience): void;
}

export interface Messages {
  /** hot. Chatbox game message. */
  game(player: Player, text: string): void;
  forcedChat(player: Player, text: string): void;
  notify(playerId: number, payload: Json): void;
  chat(message: ChatMessage): void;
}

export interface Vars {
  /** Set and transmit. */
  sendVarp(player: Player, varpId: number, value: number): void;
  sendVarbit(player: Player, varbitId: number, value: number): void;
  /** Transmit only, in the widget stream order. */
  queueVarp(playerId: number, varpId: number, value: number): void;
  queueVarbit(playerId: number, varbitId: number, value: number): void;
  /** Transmit every saved varp and varbit (world entry). */
  sendSaved(player: Player): void;
}

export interface Skills {
  /** Fact preview including pending committed XP, excluding already receipted
   * delivery. Extra XP supports planning multiple awards before one commit. */
  projected(player: Player, skill: number, extraXp?: number): { baseLevel: number; boost: number; xp: number };
  /** Deliver the increase in a persistent cumulative XP total for this player/key.
   * Repeated or older totals are no-ops. A key remains bound to one skill/source;
   * one receipt per key supports unlimited repeated actions. */
  grantXpTotal(player: Player, skill: number, total: number,
    context: { grantKey: string; source?: "combat" | "skill" | "quest" | "other"; baseXp?: number }): void;
  addXp(
    player: Player,
    skill: number,
    xp: number,
    context?: {
      source?: "combat" | "skill" | "quest" | "other";
      /** Persistent once-only grant per player. Matching retries are no-ops;
       * a different skill/rounded XP/source under the same key is rejected.
       * Use stable keys for bounded rewards (e.g. quest ID + reward index),
       * not for every combat hit: receipts remain in the player save. */
      grantKey?: string;
      /** Original amount bound to a frozen policy-adjusted receipt. */
      baseXp?: number;
    },
  ): void;
  /** hot */ get(
    player: Player,
    skill: number,
  ): { baseLevel: number; boost: number; xp?: number };
}

export interface Inventory {
  /** Queue a cache-authored inventory option using an exact entry from items().
   * True means accepted, not consumed. Before invoking the current item handler,
   * the engine rechecks selection metadata, actor lifetime/scene and game input policy.
   * Does not reset movement/combat before dispatch; the handler owns effects and cooldowns. */
  invokeOption(player: Player, selected: InventoryEntry, option: string): boolean;
  /** Validate all resource/state expectations, then publish once with no callbacks.
   * False changes nothing. A lost response requires readback, never a refund. */
  commit(player: Player, plan: import('./engineProviders').PaymentPlan): boolean;
  /** hot */ items(player: Player): InventoryEntry[];
  add(
    player: Player,
    itemId: number,
    quantity: number,
    state?: InventoryEntry["state"],
  ): InventoryAddResult;
  setSlot(
    player: Player,
    slot: number,
    itemId: number,
    quantity: number,
    state?: InventoryEntry["state"],
  ): void;
  consumeSlot(player: Player, slot: number): boolean;
  /** hot */ has(player: Player, itemId: number): boolean;
  findSlot(player: Player, itemId: number): number | undefined;
  findOwned(player: Player, itemId: number): OwnedItemLocation | undefined;
  /** Sorted by item ID; account-bound ground and pending NPC rewards are global,
   * independent of distance, privacy, plane or current instance. Read only. */
  ownedCounts(player: Player): OwnedItemCount[];
  hasFreeSlot(player: Player): boolean;
  canStore(player: Player, itemId: number): boolean;
  carriedItemIds(player: Player): number[];
  /** Remove a set of stacks atomically (production inputs). */
  takeItems(player: Player, inputs: ItemStack[]): TakeItemsResult;
  /** Transmit the inventory at end of tick / now. */
  sync(player: Player | number): void;
  syncNow(player: Player): void;
  sendContainer(player: Player, snapshot: ItemContainerSnapshot): void;
}

export interface Equipment {
  ids(player: Player): number[];
  item(player: Player, slot: number): number;
  unequip(player: Player, slot: number): boolean;
  performAction(
    player: Player,
    action: { slot: number; itemId: number; optionLabel: string },
  ): boolean;
  refreshAfterTutorialDeparture(player: Player): void;
  refreshWeapon(player: Player): {
    categoryChanged: boolean;
    weaponItemChanged: boolean;
  };
}

export interface Animation {
  /** Display a player hitsplat without changing health, combat timers or death state.
   * Damage is a whole number from 0 to 32767; style defaults to the game's damage
   * hitsplat role and accepts a type ID from 0 to 32765. Queue after committing costs. */
  playerHitsplat(player: Player, damage: number, style?: number): void;
  playerSeq(player: Player, seqId: number, delay?: number): void;
  playerSeqNow(player: Player, seqId: number): void;
  stopPlayer(player: Player): void;
  playerSpot(
    player: Player,
    spotId: number,
    height?: number,
    delay?: number,
    slot?: number,
  ): void;
  locAnimation(opts: LocAnimation): void;
  locGraphic(opts: LocGraphic): void;
  spotAnimation(event: SpotAnimation): void;
}

export interface Sound {
  play(player: Player, soundId: number, opts?: SoundOptions): void;
  area(opts: AreaSound): void;
  loc(opts: LocSound): void;
  broadcast(
    soundId: number,
    x: number,
    y: number,
    level: number,
    worldViewId?: number,
  ): void;
  jingle(player: Player, jingleId: number, delay?: number): void;
  song(player: Player, trackId: number, trackName?: string): void;
}

export interface Persistence {
  save(player: Player): void;
  trySave(player: Player): boolean;
}

export interface Dialog {
  open(player: Player, request: DialogRequest): void;
  options(player: Player, request: DialogOptionsRequest): void;
  close(player: Player, dialogId?: string): void;
  closeModal(player: Player): void;
  closeInterruptible(player: Player): void;
  interruptSkillActions(player: Player): void;
  openSubInterface(
    player: Player,
    targetUid: number,
    groupId: number,
    type?: number,
    opts?: SubInterfaceOptions,
  ): void;
  closeSubInterface(player: Player, targetUid: number, groupId?: number): void;
  /** Transient override; nonzero wins over claims, zero releases it. */
  setMinimapState(player: Player, state: number): void;
  getMinimapState(player: Player): number;
  /** Session-owned, named presentation. Higher priority wins; newest breaks ties.
   * Replacing the same key renews its receipt. Claims clear on content reattach,
   * not a retained transport reconnect. State is a byte; priority is an int32. */
  claimMinimapState(player: Player, key: string, state: number, priority?: number): string;
  /** Only this receipt can release this key; stale cleanup returns false. */
  releaseMinimapState(player: Player, key: string, token: string): boolean;
}

/** A close or open hook on an interface group. */
export interface InterfaceHookContext {
  data: Json;
  service: Interfaces;
}
export type InterfaceHook = (player: Player, ctx: InterfaceHookContext) => void;

export interface Interfaces {
  /** The player's top-level interface. A modal opened while there is none mounts there. */
  openRoot(player: Player, interfaceId: number): void;
  openModal(
    player: Player,
    interfaceId: number,
    data?: Json,
    options?: ModalOptions,
  ): void;
  closeModal(player: Player, silent?: boolean): void;
  currentModal(player: Player): number | undefined;
  isModalOpen(player: Player, interfaceId: number): boolean;
  openChatboxModal(
    player: Player,
    interfaceId: number,
    data?: Json,
    options?: ModalOptions,
  ): void;
  closeChatboxModal(player: Player, silent?: boolean): void;
  currentChatboxModal(player: Player): number | undefined;
  chatboxModalData(player: Player): Json | undefined;
  isChatboxModalOpen(player: Player, interfaceId: number): boolean;
  openSidemodal(player: Player, options: SidePanelOptions): void;
  closeSidemodal(player: Player, silent?: boolean): void;
  currentSidemodal(player: Player): number | undefined;
  openInventorySidePanel(player: Player, options: SidePanelOptions): void;
  restoreNormalInventory(player: Player): void;
  focusTab(player: Player, tab: number): void;
  runScript(player: Player, scriptId: number, args: (string | number)[]): void;
  setVarbit(player: Player, varbitId: number, value: number): void;
  setWidgetFlags(
    player: Player,
    uid: number,
    fromSlot: number,
    toSlot: number,
    flags: number,
  ): void;
  setWidgetText(player: Player, uid: number, text: string): void;
  onClose(interfaceId: number, hook: InterfaceHook): void;
  onOpen(interfaceId: number, hook: InterfaceHook): void;
  triggerCloseHooks(player: Player, entries: WidgetEntry[]): void;
  /** One ordered widget mutation in the player's stream. */
  queueWidgetEvent(playerId: number, event: WidgetAction): void;
  queueClientScript(
    playerId: number,
    scriptId: number,
    ...args: (string | number)[]
  ): void;
  isGroupOpen(playerId: number, groupId: number): boolean;
}

export interface Viewport extends ViewportCore {}
export interface ViewportCore {
  mainmodalUid(displayMode: number): number;
  sidemodalUid(displayMode: number): number;
  trackerFrontUid(displayMode: number): number;
  popoutUid(displayMode: number): number;
  /** The uid of the gameframe component `name` (rules.json `ids.gameframe.components`) in a display mode; -1 when it has none. */
  uid(name: string, displayMode: number): number;
  rootInterfaceId(displayMode: number): number;
}

/** Custom client payloads: content describes them as Json, the engine encodes them. */
export interface Client {
  queueGamemodeSnapshot(key: string, playerId: number, payload: Json): void;
  registerSnapshotEncoder(
    key: string,
    encoder: (
      playerId: number,
      payload: Json,
    ) => { message: Json; context: string } | undefined,
    onSent?: (playerId: number, payload: Json) => void,
  ): void;
  /** Sends a declared custom message (`defineMessage`); the engine checks it against the schema. */
  send<S>(player: Player, message: CustomMessage<S>, fields: NoInfer<MessageFields<S>>): void;
  /** A cast's outcome, sent as the pack's `spell_result` message when it declares one. */
  queueSpellResult(
    playerId: number,
    payload: {
      outcome?: "success" | "failure";
      targetId?: number;
      tile?: PlaneTile | Tile;
    },
  ): void;
}

export interface Movement {
  /** Direct physical relocation; omitted travelKind records scripted travel. */
  teleport(
    player: Player,
    x: number,
    y: number,
    level: number,
    forceRebuild?: boolean,
    travelKind?: TravelKind,
  ): void;
  requestTeleport(player: Player, request: TeleportRequest): Result;
  forcedMovement(player: Player, params: ForcedMovement): void;
  faceTile(player: Player, tile: Tile): void;
  /** Queue a scripted step; the handle reports completion and can cancel. */
  walkStep(
    player: Player,
    tile: Tile,
    opts?: { run?: boolean },
  ): { completed(): boolean; cancel(): void };
  setTemporaryAnimations(
    player: Player,
    anims: { stand?: number; walk?: number; run?: number } | undefined,
  ): void;
  /** Save `exit` while on the selected tiles in this scene/travel generation.
   * Missing tile levels use the registration plane; omitted tiles mean here.
   * Re-register after an authorized relocation. Pass the current token to renew
   * its ownership; a stale token refuses. Returns the ownership token. */
  registerTransientSceneExit(player: Player, exit: Coord, allowedTiles?: { x: number; y: number; level?: number }[], token?: number): number;
  /** Resolve this registration's fallback only while its context and tile match.
   * Read-only; the caller owns any live relocation and destination scene policy. */
  transientSceneExit(player: Player, token: number): Coord | undefined;
  /** With a token, never clears a replacement registration. Omit it for an unconditional release. */
  releaseTransientSceneExit(player: Player, token?: number): boolean;
}

/** The step, flag and ray helpers read shared scene collision (including entity
 * decks) when passed an explicit worldViewId.
 * Omitting it retains the current host collision context. Unknown views block
 * step/ray queries and return undefined for collisionFlagAt. */
export interface Pathing {
  findPath(req: PathRequest): PathResult;
  findPathSteps(
    req: PathRequest,
    opts?: { maxSteps?: number },
  ): PathStepsResult;
  canActorStep(
    from: PlaneTile,
    to: Tile,
    size?: number,
    worldViewId?: number,
  ): boolean;
  canNpcStep(
    from: PlaneTile,
    to: Tile,
    size?: number,
    worldViewId?: number,
  ): boolean;
  collisionFlagAt(
    x: number,
    y: number,
    plane: number,
    worldViewId?: number,
  ): number | undefined;
  projectileRaycast(
    from: PlaneTile,
    to: Tile,
    worldViewId?: number,
  ): RaycastResult;
}

export interface Camera {
  reset(player: Player): void;
  lookAt(player: Player, tile: Tile, height: number, instant?: boolean): void;
  move(player: Player, tile: Tile, height: number, instant?: boolean): void;
  shake(
    player: Player,
    slot: number,
    randomAmplitude: number,
    sineAmplitude: number,
    sineFrequency: number,
  ): void;
}

export interface Projectiles {
  launch(projectile: ProjectileLaunch): void;
  launchForViewers(projectile: ProjectileLaunch): void;
  buildSpellLaunch(params: SpellProjectile): ProjectileLaunch | undefined;
}

export type TaskOwner =
  | { kind: "player"; id: number }
  | { kind: "npc"; id: number }
  | { kind: "quest"; id: string };
export interface Scheduler {
  after(
    delayTicks: number,
    handler: (tick: number) => void,
    owner?: TaskOwner,
  ): number;
  repeat(
    delayTicks: number,
    repeatTicks: number,
    handler: (tick: number) => void,
    owner?: TaskOwner,
  ): number;
  at(
    tick: number,
    handler: (tick: number) => void,
    repeatTicks?: number,
    owner?: TaskOwner,
  ): number;
  cancel(taskId: number): void;
}

export interface Scripts {
  /** Run a cutscene-style sequence on the player's queue. */
  run(
    player: Player,
    fn: ScriptFn,
    options?: ScriptOptions & { lock?: LockState },
  ): ScriptTask;
}

export interface Instances {
  /** Spawn an ordinary owned NPC in the player's current instance and bind it
   * to disposal. Coordinates must be inside that scene's 104-tile build area.
   * Optional conditional player-state edits commit with actor and membership;
   * allocation refusal writes nothing, stale/malformed edits throw. */
  spawnNpc(player: Player, config: Omit<NpcSpawn, "worldViewId" | "ownerPlayerId" | "follower">, state?: readonly StoredStateEdit[]): Npc | undefined;
  buildTemplate(copies: readonly InstanceAreaCopy[]): TemplateChunks;
  create(player: Player, spec: InstanceSpec): InstanceHandle | undefined;
  /** Puts `player` in the shared instance `key`, creating it from `spec` when there is
   * none. `capacity` counts entrances, not occupancy. Only the creator's `spec` builds the
   * scene: its `templateChunks` and `locs` belong to the group and stand for every visitor
   * until the group goes; a joiner's are ignored. `npcs` are refused (instance NPCs belong
   * to one player). A group goes when its last entrance has been used and it is empty, or
   * once nobody in the world has stood in it for five minutes of game time; the next call
   * with its key then builds a fresh one (a new `worldViewId`). */
  createShared(
    player: Player,
    key: string,
    capacity: number,
    spec: InstanceSpec,
  ): InstanceHandle | undefined;
  get(playerId: number): InstanceHandle | undefined;
  /** Only actual scope/position changes record travel; defaults to scripted. */
  dispose(player: Player, destination?: Coord, travelKind?: TravelKind): boolean;
}

/** World entities (a boat, a moving platform): a world view a player can stand in. Each
 * belongs to a player, who names it by `index`; it takes a world view unique in the world
 * (`view`), and its owner stands in it while in that view. */
export interface WorldEntities {
  /** Creates the player's entity, or rebuilds the scene of a live one (which keeps its pose),
   * and sends its scene to whoever stands in it and the owner. Every spawn starts a new
   * lifetime: captured location targets and existing animation state are retired even
   * for identical geometry. Use `move` for pose updates within the same lifetime. */
  spawn(player: Player, spec: WorldEntitySpec): boolean;
  /** Puts `player` in `ownerId`'s entity at a local tile. */
  board(player: Player, ownerId: number, entityIndex: number, tile: Coord): boolean;
  /** Moves the entity in overworld coordinates, gliding (or jumping when `instant`).
   * Hull checks use shared overworld collision and terrain, independent of the caller's
   * scene or private scenery; refused where its hull may not go. */
  move(ownerId: number, entityIndex: number, pose: WorldEntityPose, instant?: boolean): WorldEntityMove;
  position(ownerId: number, entityIndex: number): WorldEntityPose | undefined;
  /** The entity's world view: `index` when no other entity holds it. */
  view(ownerId: number, entityIndex: number): number | undefined;
  /** Where a player standing in an entity is in the world. */
  worldTile(player: Player): Coord | undefined;
  /** The player's entity `entityIndex` goes; a player standing in it is back in the overworld. */
  remove(playerId: number, entityIndex: number): void;
}

/** Who may enter an owned scene: its owner (a group: its members), anyone, or those plus these account names. */
export type SceneAccess = "owner" | "public" | string[];

export interface OwnedSceneSpec {
  templateChunks: TemplateChunks;
  destination: Coord;
  exit: Coord;
  access?: SceneAccess;
}

/** A placed loc in an owned scene, by its offset from the scene's base. */
export interface SceneLoc {
  offsetX: number;
  offsetY: number;
  level: number;
  id: number;
  shape?: number;
  rotation?: number;
}

export type SceneEntry =
  | { ok: true; playerId: number; worldViewId: number; baseX: number; baseY: number }
  | { ok: false; reason: "no_scene" | "no_access" | "no_destination" | "scene_rebuild_required" };

/** A named group as a scene owner (see `groups`). */
export interface GroupRef {
  group: string;
}

/** An owned scene's owner: an account (an online player) or a group. */
export type SceneOwner = Player | GroupRef;

/** Persistent owned scenes (a house, a clan hall): saved with the owner, visited by others.
 *  Leaving is `instances.dispose`. */
export interface Scenes {
  /** Creates or updates the saved definition; placed locs are kept. Template and
   * destination changes apply after the last visitor leaves. Active visitors and
   * new admissions share the current live geometry. Access changes apply immediately. */
  define(owner: SceneOwner, key: string, spec: OwnedSceneSpec): void;
  /** Persists a loc; shown live to anyone inside. */
  placeLoc(owner: SceneOwner, key: string, loc: SceneLoc): void;
  removeLoc(owner: SceneOwner, key: string, at: Pick<SceneLoc, "offsetX" | "offsetY" | "level">): void;
  setAccess(owner: SceneOwner, key: string, access: SceneAccess): void;
  /** Reuses the occupied view. `scene_rebuild_required` means a legacy view
   * cannot prove its original geometry; existing visitors must leave before rebuilding. */
  enter(player: Player, owner: SceneOwner, key: string, travelKind?: TravelKind): SceneEntry;
}

/** Named groups (a clan): members by account name, persisted by the engine with the group's scenes. */
export interface Groups {
  /** Creates the group or replaces its members. */
  define(name: string, members: string[]): void;
  addMember(name: string, account: string): boolean;
  removeMember(name: string, account: string): boolean;
  /** Member account keys, or undefined for no such group. */
  members(name: string): string[] | undefined;
}

/** Explicit absence remains distinct from a stored JSON null across the host boundary. */
export type StoredStateValue = {kind: "missing"} | {kind: "value"; value: Json};
export interface StoredStateEdit {key: string; expected: StoredStateValue; next?: StoredStateValue}
export type LocationStateValue = StoredStateValue;
export interface LocationEdit {
  /** Stable spawn name (1–256 UTF-16 units, no NUL) within a world and plane. oldId:0 declares/upserts it;
   * otherwise oldId/oldTile must match its current geometry. newId:0 removes it.
   * A new name in an entity view creates an extra in deck coordinates. Existing
   * extras and removal tombstones retain that ownership; whole-entity replacement
   * replaces the complete extra list. Legacy zone declarations keep their existing path. */
  sourceKey?: string;
  oldId: number;
  newId: number;
  level: number;
  oldTile: Tile;
  newTile: Tile;
  oldRotation?: number;
  newRotation?: number;
  newShape?: number;
}
export interface LocationCommit {
  worldViewId: number;
  changes: LocationEdit[];
  state?: StoredStateEdit[];
}

export interface Locs {
  /** Atomically publish shared location edits and conditional world-state edits.
   * Sources resolve against the same pre-commit roots. Non-spawn roots must
   * identify exactly one mapped cache placement. Duplicate physical roots (including
   * transform aliases), unknown sources/scenes, stale state and invalid geometry
   * throw before any mutation. Missing next means a read-only condition; kind:missing deletes.
   * Collision, revisions and replay are derived after the complete batch. */
  commitChanges(transaction: LocationCommit): void;
  /** Publish a shared location change. Chaining by current ID/tile requires a unique
   * source; an existing authored root takes precedence over replacement IDs.
   * Ambiguous chains throw before mutating revisions or replay state.
   * An oldId of zero explicitly spawns a new root, including beside removed roots. */
  emitChange(
    oldId: number,
    newId: number,
    tile: Tile,
    level: number,
    opts?: LocChangeOptions,
  ): void;
  /** Publish a personal exact-root change. Existing authored roots take precedence;
   * ambiguous current-ID chains throw without changing identity or replay state.
   * A zero source explicitly spawns a new root on an empty composed anchor.
   * Missing/ambiguous sources and occupied spawns reject before publication.
   * Clearing a zero-source spawn removes its record, including after invalidation.
   * Entity template and unnamed extra targets retain their authored root across
   * replacement IDs and moved tiles; the requested tile remains the private destination. Scene replay
   * and collision are viewer-specific, and entity replacement retires the edit. */
  sendChangeToPlayer(
    player: Player,
    oldId: number,
    newId: number,
    tile: Tile,
    level: number,
  ): void;
  /** Replace this viewer's shape layer. Entity planes are deck-relative; geometry
   * is validated, masks include authored extras, and entity replacement retires it. */
  spawnForPlayer(
    player: Player,
    locId: number,
    tile: Tile,
    level: number,
    shape: number,
    rotation: number,
  ): void;
  replaceTemporary(
    scope: TemporaryLocScope,
    oldId: number,
    newId: number,
    tile: Tile,
    level: number,
    options?: TemporaryLocOptions,
  ): TemporaryLocChange;
  removeTemporary(
    scope: TemporaryLocScope,
    oldId: number,
    tile: Tile,
    level: number,
    options?: TemporaryLocOptions,
  ): TemporaryLocChange;
  /** With expectedToken, clear only that write; stale cleanup returns false without mutation.
   * Source-selected overlays require their returned token and sourceKey. An ambiguous
   * name-only cleanup never removes a base declaration or another overlay. */
  clearTemporary(
    scope: TemporaryLocScope,
    oldId: number,
    tile: Tile,
    level: number,
    oldShape?: number,
    expectedToken?: string,
    sourceKey?: string,
  ): boolean;
  /** Geometry against an authored source plane, including a verified bridge
   * source one plane above the actor's walking plane. */
  isAdjacentToLoc(
    player: Player,
    locId: number,
    tile: Tile,
    level: number,
  ): boolean;
  isAdjacentToNpc(player: Player, npc: Npc): boolean;
  /** Recheck native NPC reach in this player's scene. Range 1 preserves
   * adjacency; integer ranges 2–32 use the NPC footprint and projectile LOS. */
  isWithinNpcRange(player: Player, npc: Npc, range: number): boolean;
  /** Varbit/varp-transformed loc id for this player; `loc` is the base definition or its id. */
  resolveTransformId(
    player: Player,
    loc: LocType | number | undefined,
  ): number | undefined;
  /** Effective placement for the player, after supported scoped overrides.
   * Undefined for absent, invisible, ambiguous or unsupported scene targets.
   * Identity is opaque and changes on remove/restore, not just geometry changes.
   * sourceKey selects one named shared spawn after all visible layers compose. */
  livePlacement(player: Player, tile: Tile, level: number, id: number, sourceKey?: string): LiveLocPlacement | undefined;
  /** Cache placement of `id` (or a multiloc of it). With a player, use the
   * exact plane in that player's overworld/instance template; unknown scene
   * mappings return undefined. This does not apply live loc overrides.
   * Without a player, use the cache nearest-plane fallback. */
  placement(tile: Tile, level: number, id: number, player?: Player): LocPlacement | undefined;
}

export interface LiveLocPlacement extends LocPlacement {
  /** Effective geometry is owned by this player rather than the shared source. */
  privateOwnerPlayerId?: number;
  sourceKey?: string;
  /** Visible appearance definition after transforms. Geometry, collision and
   * approach dimensions use the inherited `id`, not this appearance ID. */
  resolvedId: number;
  worldViewId: number;
  identity: string;
  /** Physical source identity, stable across visible var transforms. Retains
   * scene, geometry and replacement history. Older hosts may omit this field;
   * source-bound capture must refuse when it is unavailable. */
  sourceIdentity?: string;
}

export interface LocPlacement {
  id: number;
  shape: number;
  rotation: number;
  level: number;
}
export interface PlacedLoc extends Tile {
  level: number;
  id: number;
  shape: number;
  rotation: number;
}

export interface Combat extends CombatCore {}
export interface CombatCore {
  isPlayerInCombat(player: Player): boolean;
  isPlayerStunned(player: Player): boolean;
  stunPlayer(player: Player, ticks: number): void;
  applySelfDamage(player: Player, damage: number, tick: number): void;
  /** Apply damage immediately and queue its hitsplat; a returned hitsplat effect is a separate hit. */
  applyPlayerHitsplat(
    player: Player,
    style: number,
    damage: number,
    tick: number,
    /** Conditional target-state edits committed with HP/hitsplat/death; stale edits refuse before mutation. */
    state?: readonly StoredStateEdit[],
  ): HitResult;
  /** Apply a direct NPC hit. Optional target-player state edits commit atomically
   * with HP, hitsplat and death effects. Stale/duplicate/malformed edits throw
   * before any mutation. Explicit absence and stored null remain distinct.
   * A lost response can be checked through the declared state receipt. */
  applyNpcDamageToPlayer(
    npc: Npc,
    player: Player,
    style: number,
    damage: number,
    tick?: number,
    state?: readonly StoredStateEdit[],
  ): HitResult;
  /** Validates and sets the player's active statuses, with the table's sounds. */
  applyStatuses(player: Player, statuses: string[]): StatusChange;
  clearPlayerFaceTarget(player: Player): void;
  queueCombatState(player: Player): void;
  /** Sets the map clock of the player's next attack (`combat.attack_delay`). */
  setAttackDelay(player: Player, clock: number): void;
  resolvePlayerAttackType(player: Player): AttackType;
  hasRecentPvpCombat(player: Player): boolean;
  /** Queues an instant special (no attack roll wait): the bar click on a weapon whose special hits now. */
  queueInstantSpecial(player: Player): { handled: boolean; insufficientEnergy: boolean };
}

export interface Actions {
  /** Enqueue on the player's ActionScheduler now. */
  request(player: Player, request: ActionRequest, currentTick: number): ActionReceipt;
  schedule(playerId: number, request: ActionRequest, tick: number): ActionReceipt;
  /** Whether this exact action is still queued (false once dequeued for execution). */
  pending(player: Player, actionId: string): boolean;
  /** Cancel only this queued action. Does not cancel one already dequeued for execution. */
  cancel(player: Player, actionId: string): boolean;
  /** Retire queued phases matching kind and data.token, only while this named lock is owned. */
  cancelSequence(player: Player, kind: string, token: number): number;
}

export interface Magic extends MagicCore {}
export interface MagicCore {
  /** Whether the supplies (with what the worn items cover) pay the policy-selected cost, and the bill.
   * Anonymous utility checks use spell id 0. */
  checkCost(costs: SpellCost[], inventory: ItemStack[], equippedItems: number[], spellId?: number): SpellCostCheck;
  /** Quote up to a positive safe-integer limit, reselecting costs against a private supply copy.
   * Anonymous utility quotes use spell id 0; real casts still validate and pay separately. */
  maxCasts(costs: SpellCost[], inventory: ItemStack[], equippedItems: number[], limit: number, spellId?: number): number;
  /** The quantity for a loc conversion batch `promptSpellQuantity` asked about; 0 drops it. */
  beginLocSpell(player: Player, quantity: number): boolean;
  /** Read-only eligibility and cost calculation. Commit effects through production or paid actions. */
  validateCast(ctx: SpellCastContext): SpellCastOutcome;
  unmetUnlockRequirement(player: Player, requirements: SpellUnlockRequirement[] | undefined): SpellUnlockRequirement | undefined;
}

/** Immutable evidence for an opt-in watch. Attribution and ownership are bound
 * to the subscribing account, independently of subsequent connection-ID reuse. */
export interface NpcDeathReceipt {
  token: string; tick: number;
  npcId: number; npcTypeId: number; npcCreatedTick: number;
  /** Interaction generation at subscription, retained across live teleports. */
  npcGeneration: number;
  worldViewId: number; sourceKey?: string;
  ownedByPlayer: boolean; primaryDamage: boolean; damage: number;
  playerCombatGeneration: number;
}
export interface Npcs {
  /** One outstanding watch per account/stream. Repeating the same live actor
   * returns its token, including after live teleports. Pending evidence cannot be
   * replaced. Unkilled removal cancels the watch; processed death evidence
   * survives removal and recovery. */
  watchDeath(player: Player, npc: Npc, stream: string): string;
  deathReceipt(player: Player, stream: string): NpcDeathReceipt | undefined;
  /** Atomically acknowledge the exact token with conditional player-state edits.
   * Missing/stale receipts or state conditions return false without mutation.
   * Duplicate/malformed edits throw. Lost responses are resolved by readback. */
  commitDeathReceipt(player: Player, stream: string, token: string, state?: readonly StoredStateEdit[]): boolean;

  /** hot */ get(id: number): Npc | undefined;
  spawn(config: NpcSpawn): Npc | undefined;
  /** Reconfigure collision reads, clearing a queued path only when changed.
   * Refuses a policy excluding the current footprint or recovery home. */
  setMovementPolicy(npc: Npc, policy: import("./types").NpcMovementPolicy): boolean;
  /** Claim an unnamed actor without changing its life or creation clock.
   * A different existing name or occupied slot refuses; repeating our claim succeeds. */
  claimSource(npc: Npc, sourceKey: string): boolean;
  /** Change its roaming radius while retaining home; identical settings keep its path. */
  setRoaming(npc: Npc, radius: number): boolean;
  /** Resolve a named slot, including a dormant respawning actor. Scope is exact;
   * omitted owner means unowned. Removing the actor frees the slot. */
  findBySource(sourceKey: string, worldViewId: number, ownerPlayerId?: number): Npc | undefined;
  remove(npcId: number): boolean;
  /** New actor life at the current pose, preserving home, roaming radius,
   * direction, idle movement mode, named slot, scene, ownership and instance/companion membership.
   * Allocation refusal leaves the original intact. Attributes/combat reset;
   * optional lifetime applies to the replacement, otherwise it has no expiry.
   * companionItemId updates an existing companion's carried identity atomically;
   * a non-companion refuses this option before mutation. */
  replace(npc: Npc, newTypeId: number, lifetimeTicks?: number, companionItemId?: number): Npc | undefined;
  despawnForRespawn(npc: Npc, delayTicks: number): boolean;
  findNearby(
    player: Player,
    npcTypeId: number,
    radius: number,
  ): Npc | undefined;
  /** NPCs visible to this player in their current world and plane. */
  nearby(player: Player, radius: number): Npc[];
  /** All owners in the explicitly selected world and plane. */
  nearbyAt(tile: Coord, worldViewId: number, radius: number): Npc[];
  moveTo(npc: Npc, tile: Tile, run?: boolean): boolean;
  stop(npc: Npc, holdTicks?: number): void;
  teleport(npc: Npc, tile: Tile & { level?: number }): void;
  /** Move the actor and its recovery/respawn anchor together. Keeps identity,
   * scene, ownership and roaming policy; invalidates pending interactions.
   * Unlike teleport, idle recovery will not walk back to the old home. */
  relocate(npc: Npc, tile: Tile & { level?: number }): void;
  faceTile(npc: Npc, tile: Tile): void;
  facePlayer(npc: Npc, player: Player): void;
  hasLineOfSightToPlayer(npc: Npc, player: Player): boolean;
  engageCombat(npc: Npc, player: Player): void;
  forcedChat(npc: Npc, text: string): void;
  seq(npc: Npc, seqId: number): void;
  spotAnim(npc: Npc, spotId: number, height?: number, delay?: number): void;
  /** Same owner/world scope and plane, with a present cache multinpc transform. */
  isVisibleTo(npc: Npc, player: Player): boolean;
}

export interface GroundReward {
  /** False when the originating action already committed acquisition credit.
   * Ground delivery then suppresses credit on later pickup; omitted means true. */
  creditOnPickup?: boolean;
  itemId: number;
  quantity: number;
  tile: Coord;
  worldViewId: number;
  state?: import("./types").ItemState;
  privateTicks?: number;
  durationTicks?: number;
}
/** Delivery receipt, retained after pickup/expiry; stackId is not a live-pile guarantee. */
export type GroundRewardReceipt =
  | { grantKey: string; sequence: number; status: "delivered"; stackId: number }
  | { grantKey: string; sequence: number; status: "retired" };
/** A native item reward with atomic destination selection and replay receipts. */
export interface ItemReward extends GroundReward { delivery: "ground" | "inventory-or-ground" }
export type ItemRewardReceipt =
  | { grantKey: string; sequence: number; status: "delivered"; destination: "inventory" }
  | { grantKey: string; sequence: number; status: "delivered"; destination: "ground"; stackId: number }
  | { grantKey: string; sequence: number; status: "retired" };
export interface ItemRewards {
  /** Same bounded/contiguous stream contract as GroundItems.grant. Delivery and
   * its receipt commit together; retries never reconsider the destination. */
  grant(player: Player, stream: string, reward: ItemReward, sequence?: number): ItemRewardReceipt | undefined;
  getGrant(player: Player, stream: string, sequence?: number): ItemRewardReceipt | undefined;
}
export interface ItemInstances {
  /** Allocate an opaque 32-character lowercase hex identity from a persisted
   * account stream. Allocation may leave gaps if the enclosing action refuses.
   * Related items may share it; possession alone conveys no game authority. */
  issue(player: Player): string;
}
export interface GroundItems {
  /** Atomically move the entire selected slot to the player's current ground tile.
   * Refuses changed slot contents/metadata, position/scene, malformed options or
   * rejected pile placement without debiting inventory. Owner identity follows the
   * account across reconnect. Game eligibility, privacy and lifetime are caller policy.
   * Undefined means no transfer; do not compensate or blindly retry a lost response. */
  drop(player: Player, expected: InventoryEntry, origin: Coord & { worldViewId: number },
    options?: { privateTicks?: number; durationTicks?: number }): GroundItem | undefined;
  /** Atomically transfer exactly quantity from the queried stack into inventory.
   * Refuses stale stack snapshots, hidden/expired piles, other scenes/planes and
   * insufficient capacity. Reach and game-specific eligibility remain caller policy.
   * Explicit discard is removed in the same commit; zero collection is allowed
   * only with a positive discard or storage destination. Storage state edits and
   * inventory guards are checked before the same atomic commit. Quantity is the
   * inventory portion; the storage portion is additional. Capacity refusal never
   * discards anything.
   * Undefined means no transfer; never compensate or blindly retry a lost response. */
  collect(player: Player, expected: GroundItem, quantity: number,
    options?: {discard: number; storage?: GroundStoragePlan} | {discard?: number; storage: GroundStoragePlan}):
    { removed: number; remaining?: number; collected?: number; discarded?: number; stored?: number } | undefined;
  /** Exact snapshot attribution to a stable account, independent of connection
   * owner IDs or privacy. False for stale, expired or unattributed piles. */
  isOwnedBy(player: Player, expected: GroundItem): boolean;
  /** Atomically deliver an owned reward once per player/stream/sequence. Conflicting
   * reuse of the latest sequence throws; retired sequences never spawn.
   * Sequences start at 1 and advance contiguously. Older delivered sequences return
   * retired receipts and cannot spawn again. One latest receipt per stream is retained
   * (up to 1024 streams per player). Undefined means rejected before delivery. */
  grant(player: Player, grantKey: string, reward: GroundReward, sequence?: number): GroundRewardReceipt | undefined;
  getGrant(player: Player, grantKey: string, sequence?: number): GroundRewardReceipt | undefined;
  spawn(
    itemId: number,
    quantity: number,
    tile: Coord,
    options?: GroundItemSpawnOptions,
  ): GroundItem | undefined;
  remove(
    stackId: number,
    quantity: number,
    requester?: Player,
  ): { removed: number; remaining?: number } | undefined;
  query(
    tile: Coord,
    options?: { radius?: number; observer?: Player; worldViewId?: number },
  ): GroundItem[];
  registerStatic(spawn: StaticGroundItemSpawn): void;
}

/** Timed resource nodes (fires, depleted rocks) held by the engine, with Json payloads. */
export interface ResourceTracker {
  add(
    key: string,
    tile: Tile,
    level: number,
    expiryTick: number,
    data: Json,
    options?: { worldViewId: number },
  ): void;
  addWithRandomDuration(
    key: string,
    tile: Tile,
    level: number,
    currentTick: number,
    range: { min: number; max: number },
    data: Json,
    options?: { worldViewId: number },
  ): void;
  get(key: string): TrackedNode | undefined;
  getByTile(
    tile: Tile,
    level: number,
    worldViewId?: number,
  ): TrackedNode | undefined;
  has(key: string): boolean;
  hasTile(tile: Tile, level: number, worldViewId?: number): boolean;
  remove(key: string): boolean;
  setExpiry(key: string, expiryTick: number): void;
}
export interface TrackedNode {
  /** Explicit scope; callers may supply data.worldViewId instead. */
  worldViewId?: number;
  key: string;
  tile: Tile;
  level: number;
  expiryTick: number;
  data: Json;
}
export interface Gathering {
  tracker(name: string): ResourceTracker | undefined;
  /** Bind expiry handling by stable name; existing saved nodes and deadlines are retained. */
  registerTracker(
    name: string,
    onExpire: (node: TrackedNode) => void,
  ): ResourceTracker;
  unregisterTracker(name: string): void;
  stopInteraction(player: Player): void;
  tileKey(tile: Tile, level: number, worldViewId?: number): string;
}

export const HostShape = {
  content: "local",
  world: {
    tick: "hot", players: "hot", player: "call", gamemodeId: "call", hasFlag: "call", isMultiCombat: "call", pvpLevel: "call", inPvpLevelArea: "call",
    hasAreaFlag: "call", inPvpArea: "call", allowsPvpSupplies: "call",
    state: { get: "call", set: "call", has: "call", delete: "call" },
  },
  log: { debug: "call", info: "call", warn: "call", error: "call", notify: "call" },
  events: { on: "call", emit: "call" },
  messages: { game: "hot", forcedChat: "call", notify: "call", chat: "call" },
  vars: {
    sendVarp: "call",
    sendVarbit: "call",
    queueVarp: "call",
    queueVarbit: "call",
    sendSaved: "call",
  },
  skills: { addXp: "call", grantXpTotal: "call", get: "hot", projected: "hot" },
  data: DataShape,
  inventory: {
    invokeOption: "call",
    commit: "call",
    items: "hot",
    add: "call",
    setSlot: "call",
    consumeSlot: "call",
    has: "hot",
    findSlot: "call",
    findOwned: "call",
    ownedCounts: "call",
    hasFreeSlot: "call",
    canStore: "call",
    carriedItemIds: "call",
    takeItems: "call",
    sync: "call",
    syncNow: "call",
    sendContainer: "call",
  },
  equipment: {
    ids: "call",
    item: "call",
    unequip: "call",
    performAction: "call",
    refreshAfterTutorialDeparture: "call",
    refreshWeapon: "call",
  },
  animation: {
    playerHitsplat: "call",
    playerSeq: "call",
    playerSeqNow: "call",
    stopPlayer: "call",
    playerSpot: "call",
    locAnimation: "call",
    locGraphic: "call",
    spotAnimation: "call",
  },
  sound: {
    play: "call",
    area: "call",
    loc: "call",
    broadcast: "call",
    jingle: "call",
    song: "call",
  },
  persistence: { save: "call", trySave: "call" },
  dialog: {
    open: "call",
    options: "call",
    close: "call",
    closeModal: "call",
    closeInterruptible: "call",
    interruptSkillActions: "call",
    openSubInterface: "call",
    closeSubInterface: "call",
    setMinimapState: "call",
    getMinimapState: "call",
    claimMinimapState: "call",
    releaseMinimapState: "call",
  },
  interfaces: {
    openRoot: "call",
    openModal: "call",
    closeModal: "call",
    currentModal: "call",
    isModalOpen: "call",
    openChatboxModal: "call",
    closeChatboxModal: "call",
    currentChatboxModal: "call",
    chatboxModalData: "call",
    isChatboxModalOpen: "call",
    openSidemodal: "call",
    closeSidemodal: "call",
    currentSidemodal: "call",
    openInventorySidePanel: "call",
    restoreNormalInventory: "call",
    focusTab: "call",
    runScript: "call",
    setVarbit: "call",
    setWidgetFlags: "call",
    setWidgetText: "call",
    onClose: "call",
    onOpen: "call",
    triggerCloseHooks: "call",
    queueWidgetEvent: "call",
    queueClientScript: "call",
    isGroupOpen: "call",
  },
  viewport: {
    mainmodalUid: "call",
    sidemodalUid: "call",
    trackerFrontUid: "call",
    popoutUid: "call",
    uid: "call",
    rootInterfaceId: "call",
  },
  client: {
    queueGamemodeSnapshot: "call",
    registerSnapshotEncoder: "call",
    send: "call",
    queueSpellResult: "call",
  },
  movement: {
    teleport: "call",
    requestTeleport: "call",
    forcedMovement: "call",
    faceTile: "call",
    walkStep: "call",
    setTemporaryAnimations: "call",
    registerTransientSceneExit: "call",
    transientSceneExit: "call",
    releaseTransientSceneExit: "call",
  },
  pathing: {
    findPath: "call",
    findPathSteps: "call",
    canActorStep: "call",
    canNpcStep: "call",
    collisionFlagAt: "call",
    projectileRaycast: "call",
  },
  camera: { reset: "call", lookAt: "call", move: "call", shake: "call" },
  projectiles: {
    launch: "call",
    launchForViewers: "call",
    buildSpellLaunch: "call",
  },
  scheduler: { after: "call", repeat: "call", at: "call", cancel: "call" },
  scripts: { run: "script" },
  instances: {
    spawnNpc: "call",
    buildTemplate: "call",
    create: "call",
    createShared: "call",
    get: "call",
    dispose: "call",
  },
  scenes: { define: "call", placeLoc: "call", removeLoc: "call", setAccess: "call", enter: "call" },
  groups: { define: "call", addMember: "call", removeMember: "call", members: "call" },
  locs: {
    commitChanges: "call",
    emitChange: "call",
    sendChangeToPlayer: "call",
    spawnForPlayer: "call",
    replaceTemporary: "call",
    removeTemporary: "call",
    clearTemporary: "call",
    isAdjacentToLoc: "call",
    isAdjacentToNpc: "call",
    isWithinNpcRange: "call",
    resolveTransformId: "call",
    placement: "call",
    livePlacement: "call",
  },
  combat: {
    isPlayerInCombat: "call",
    isPlayerStunned: "call",
    stunPlayer: "call",
    applySelfDamage: "call",
    applyPlayerHitsplat: "call",
    applyNpcDamageToPlayer: "call",
    applyStatuses: "call",
    clearPlayerFaceTarget: "call",
    queueCombatState: "call",
    setAttackDelay: "call",
    resolvePlayerAttackType: "call",
    hasRecentPvpCombat: "call",
    queueInstantSpecial: "call",
  },
  actions: { request: "call", schedule: "call", pending: "call", cancel: "call", cancelSequence: "call" },
  magic: {
    checkCost: "call", maxCasts: "call", validateCast: "call",
    beginLocSpell: "call",
    unmetUnlockRequirement: "call",
  },
  npcs: {
    watchDeath: "call", deathReceipt: "call", commitDeathReceipt: "call",
    get: "hot",
    spawn: "call",
    findBySource: "call",
    setMovementPolicy: "call",
    claimSource: "call",
    setRoaming: "call",
    remove: "call",
    replace: "call",
    despawnForRespawn: "call",
    findNearby: "call",
    nearby: "call",
    nearbyAt: "call",
    moveTo: "call",
    stop: "call",
    teleport: "call",
    relocate: "call",
    faceTile: "call",
    facePlayer: "call",
    hasLineOfSightToPlayer: "call",
    engageCombat: "call",
    forcedChat: "call",
    seq: "call",
    spotAnim: "call",
    isVisibleTo: "call",
  },
  rewards: { grant: "call", getGrant: "call" },
  itemInstances: { issue: "call" },
  groundItems: {
    drop: "call",
    collect: "call",
    isOwnedBy: "call",
    grant: "call",
    getGrant: "call",
    spawn: "call",
    remove: "call",
    query: "call",
    registerStatic: "call",
  },
  gathering: {
    tracker: "call",
    registerTracker: "call",
    unregisterTracker: "call",
    stopInteraction: "call",
    tileKey: "call",
  },
  secrets: { hash: "call", verify: "call" },
  sessions: { open: "call", close: "call" },
  worldEntities: { spawn: "call", board: "call", move: "call", position: "call", view: "call", worldTile: "call", remove: "call" },
} as const satisfies Shape<HostCore>;
