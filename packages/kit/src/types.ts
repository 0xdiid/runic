// Plain data shapes that cross the host boundary. Nothing here holds behaviour: functions in
// request objects are content callbacks and cross as FnHandles.

import type { Json } from "./wire";
import type { AttackType } from "./constants";
import type { WorldEntityBuildArea, WorldEntityPose } from "@runic/protocol/wire";

export interface Tile {
  x: number;
  y: number;
}
export interface Coord extends Tile {
  level: number;
}
/** A tile in a world view; -1 is the top-level world. */
export interface WorldTile extends Coord {
  worldViewId: number;
}
/** PathService and projectile calls name the level `plane`. */
export interface PlaneTile extends Tile {
  plane: number;
}

export interface Result {
  ok: boolean;
  reason?: string;
}
export type Outcome<T extends object = {}> =
  ({ ok: true } & T) | { ok: false; reason: string };

/** Per-item instance data. Native hosts persist the declared fields; additional
 * metadata requires an explicit host contract. Json, versioned. */
export interface ItemState {
  readonly version: 1;
  /** Opaque 32-character lowercase hex instance/association identity. Preserved
   * across item transfers and saves; the engine infers no game eligibility. */
  instanceId?: string;
  charges?: number;
  /** Opt-in lifetime resource consumption; never an available balance. */
  consumedCharges?: number;
  compostType?: 1 | 2 | 3;
  readonly [key: string]: Json | undefined;
}

export interface ItemStack {
  itemId: number;
  quantity: number;
}
export interface InventoryEntry extends ItemStack {
  slot: number;
  state?: ItemState;
}
export interface InventoryAddResult {
  slot: number;
  added: number;
}
export interface ItemRemoval extends ItemStack {
  state?: ItemState;
}
export interface TakeItemsResult {
  ok: boolean;
  /** Keyed by inventory slot. */
  removed: Record<number, ItemRemoval>;
}
export interface ItemTransaction {
  /** Units actually moved. */
  completed: number;
}
/** Account-attributed physical holdings plus rolled NPC loot awaiting despawn.
 * Ground quantities include public/remote piles until expiry. Unattributed
 * legacy piles, recovery services, escrow and script reward journals are excluded. */
export interface OwnedItemCount {
  itemId: number;
  inventory: number;
  equipment: number;
  bank: number;
  ground: number;
  pending: number;
}

export const OwnedItemLocation = {
  Inventory: "inventory",
  Equipment: "equipment",
  Bank: "bank",
} as const;
export type OwnedItemLocation =
  (typeof OwnedItemLocation)[keyof typeof OwnedItemLocation];

export interface BankEntry extends ItemStack {
  placeholder?: boolean;
  filler?: boolean;
  tab?: number;
  state?: ItemState;
}

export interface GroundItem extends ItemStack {
  stackId: number;
  tile: Coord;
  worldViewId: number;
  ownerId?: number;
  /** False when acquisition was already credited by the originating action. */
  creditOnPickup?: boolean;
  /** Legacy host-side suppression hint; prefer creditOnPickup. */
  skipCollectionLog?: boolean;
  state?: ItemState;
}
export interface GroundItemSpawnOptions {
  ownerId?: number;
  skipCollectionLog?: boolean;
  privateTicks?: number;
  durationTicks?: number;
  isMonsterDrop?: boolean;
  isConsumable?: boolean;
  worldViewId?: number;
}
export interface StaticGroundItemSpawn extends ItemStack {
  tile: Coord;
  respawnTicks?: number;
  worldViewId?: number;
}

export interface SkillLevel {
  baseLevel: number;
  boost: number;
  xp?: number;
}
export interface HitpointsResult {
  current: number;
  max: number;
}
export interface HitResult {
  amount: number;
  style: number;
  hpCurrent: number;
  hpMax: number;
}

export interface ScriptInvocation {
  scriptId: number;
  args: (string | number)[];
}
export type VarMap = Record<number, number>;

/** One ordered interface mutation; the same union the widget stream carries. */
export type WidgetAction =
  | { action: "close" | "open"; groupId: number; modal?: boolean }
  | { action: "set_root"; groupId: number }
  | {
      action: "open_sub";
      targetUid: number;
      groupId: number;
      type: number;
      varps?: VarMap;
      varbits?: VarMap;
      hiddenUids?: number[];
      preScripts?: ScriptInvocation[];
      postScripts?: ScriptInvocation[];
    }
  | { action: "dialog_abort" }
  | { action: "close_sub"; targetUid: number }
  | { action: "set_text"; uid: number; text: string }
  | { action: "set_hidden"; uid: number; hidden: boolean; phase?: "close" }
  | { action: "set_item"; uid: number; itemId: number; quantity?: number }
  | { action: "set_npc_head"; uid: number; npcId: number }
  | { action: "set_flags"; uid: number; flags: number }
  | { action: "set_animation"; uid: number; animationId: number }
  | { action: "set_player_head"; uid: number }
  | {
      action: "set_flags_range";
      uid: number;
      fromSlot: number;
      toSlot: number;
      flags: number;
    }
  | { action: "run_script"; scriptId: number; args: (string | number)[] }
  | { action: string; readonly [key: string]: Json | undefined };

export interface InterfaceMount {
  targetUid: number;
  groupId: number;
  type: number;
  varps?: VarMap;
  varbits?: VarMap;
  postScripts?: ScriptInvocation[];
}
/**
 * A mount that owns its inputs (Runic trees): the engine accepts only the event flags sent for
 * its components while it is open, reports every close, and routes resume inputs to `onResume`.
 */
export interface DeclaredMount {
  declared?: boolean;
  onClose?: () => void;
  onResume?: (component: number, value: number) => void;
}
export interface SubInterfaceOptions extends DeclaredMount {
  varps?: VarMap;
  varbits?: VarMap;
  preScripts?: ScriptInvocation[];
  postScripts?: ScriptInvocation[];
  hiddenUids?: number[];
  modal?: boolean;
}
export interface ModalOptions extends DeclaredMount {
  varps?: VarMap;
  varbits?: VarMap;
  preScripts?: ScriptInvocation[];
  postScripts?: ScriptInvocation[];
  skipChatmodalUnclamp?: boolean;
}
export interface SidePanelOptions extends DeclaredMount {
  interfaceId: number;
  destination?: "sidemodal" | "inventory_tab";
  initScript?: ScriptInvocation;
  setFlags?: { uid: number; fromSlot: number; toSlot: number; flags: number };
  preScripts?: ScriptInvocation[];
  postScripts?: ScriptInvocation[];
  varps?: VarMap;
  varbits?: VarMap;
}
export type WidgetScope =
  "modal" | "chatbox" | "sidemodal" | "overlay" | "tab" | (string & {});
export interface WidgetOpenOptions extends SubInterfaceOptions {
  targetUid?: number;
  type?: number;
  scope?: WidgetScope;
  data?: Json;
}
/** What a close returned: the groups that were mounted. */
export interface WidgetEntry {
  groupId: number;
  targetUid?: number;
  type?: number;
  scope?: WidgetScope;
  data?: Json;
}

export interface DialogBaseRequest {
  id: string;
  lines: string[];
  modal?: boolean;
  clickToContinue?: boolean;
  closeOnContinue?: boolean;
  onClose?: () => void;
  onContinue?: () => void;
}
export type DialogRequest =
  | (DialogBaseRequest & { kind: "message" })
  | (DialogBaseRequest & {
      kind: "npc";
      npcId?: number;
      npcName?: string;
      animationId?: number;
    })
  | (DialogBaseRequest & {
      kind: "player";
      playerName?: string;
      animationId?: number;
    })
  | (DialogBaseRequest & {
      kind: "sprite";
      itemId: number;
      itemQuantity?: number;
      title?: string;
    })
  | (DialogBaseRequest & {
      kind: "double_sprite";
      leftItemId: number;
      rightItemId: number;
      leftItemQuantity?: number;
      rightItemQuantity?: number;
      title?: string;
    });
export const DialogKind = {
  Message: "message",
  Npc: "npc",
  Player: "player",
  Sprite: "sprite",
  DoubleSprite: "double_sprite",
} as const;
export type DialogKind = (typeof DialogKind)[keyof typeof DialogKind];
export interface DialogOptionsRequest {
  id: string;
  title?: string;
  options: string[];
  modal?: boolean;
  disabledOptions?: boolean[];
  onSelect: (choiceIndex: number) => void;
  onClose?: () => void;
}

/** Game-authored travel semantics; no item, form or eligibility policy is implied. */
export type TravelKind = "teleport" | "transport" | "traversal" | "scripted";
export type TravelGenerations = Readonly<Record<TravelKind, string>>;

export interface TeleportRequest extends Coord {
  /** Defaults to teleport. Recorded at physical execution, never at scheduling. */
  travelKind?: TravelKind;
  /** Commit and execute within this host call. Requires payment, zero delay and
   * zero scheduler cooldown; refusals publish neither movement nor payment. */
  immediate?: boolean;
  /** Optional source binding, checked before scheduling or payment. */
  origin?: ActionOrigin;
  /** Native atomic cost declaration; scheduling refusal publishes neither costs nor queued movement. */
  payment?: import("./engineProviders").PaymentPlan;
  delayTicks?: number;
  cooldownTicks?: number;
  forceRebuild?: boolean;
  resetAnimation?: boolean;
  endSpotAnim?: number;
  endSpotHeight?: number;
  endSpotDelay?: number;
  arriveSoundId?: number;
  arriveSoundRadius?: number;
  arriveMessage?: string;
  arriveSeqId?: number;
  arriveFaceTileX?: number;
  arriveFaceTileY?: number;
  preserveAnimation?: boolean;
  requireCanTeleport?: boolean;
  rejectIfPending?: boolean;
  replacePending?: boolean;
}
export interface ForcedMovement {
  /** Default true: place the actor at endTick while its lifetime, scene, plane,
   * teleport generation and origin remain unchanged. An observed departure
   * cancels placement even if it returns before endTick. False
   * sends only the presentation and cancels prior scheduled forced placement;
   * the caller owns authoritative movement. Both modes clear the walking path. */
  moveActor?: boolean;
  startTile: Tile;
  endTile: Tile;
  startTick?: number;
  endTick: number;
  direction?: number;
}
export interface WalkDestination extends Tile {
  run: boolean;
}

export interface LocAnimation {
  /** Select one declared location; the host validates its scope and effective geometry. */
  sourceKey?: string;
  worldViewId?: number;
  playerId?: number;
  locId: number;
  tile: Tile;
  level?: number;
  shape?: number;
  rotation?: number;
  animId: number;
  persistent?: boolean;
}
export interface LocGraphic {
  worldViewId?: number;
  ownerPlayerId?: number;
  spotId: number;
  tile: Tile;
  level?: number;
  height?: number;
  delayTicks?: number;
}
export interface AreaSound {
  /** Repeat count; omitted uses the transport default of one. */
  loops?: number;
  worldViewId?: number;
  ownerPlayerId?: number;
  soundId: number;
  tile: Tile;
  level?: number;
  radius?: number;
  attenuation?: number;
  delay?: number;
}
export interface LocSound {
  worldViewId?: number;
  ownerPlayerId?: number;
  soundId: number;
  tile?: Tile;
  level?: number;
  loops?: number;
  delayMs?: number;
  radius?: number;
  attenuation?: number;
}
export interface SoundOptions {
  loops?: number;
  delayMs?: number;
}

export interface LocChangeOptions {
  worldViewId?: number;
  oldTile?: Tile;
  newTile?: Tile;
  /** Authored orientation for a new root; retained across subsequent changes. */
  oldRotation?: number;
  /** Omit to inherit the current orientation. Equal IDs do not reset rotation. */
  newRotation?: number;
  /** Shape for an explicit shared spawn (oldId zero); omitted chains inherit it. */
  newShape?: number;
}
/** Who sees a temporary loc change: the whole world view, or one player. */
export interface TemporaryLocScope {
  worldViewId: number;
  ownerPlayerId?: number;
}
export interface TemporaryLocOptions {
  /** Bind to an unnamed private declaration in ownerPlayerId scope.
   * Uses its current live identity; expiry never rewrites the private base. */
  targetPrivateIdentity?: string;
  /** Replace/hide this existing named base source only. Mutually exclusive with sourceKey.
   * oldId/tile/plane must match; orientation defaults to the source. Cleanup requires
   * the returned token and sourceKey. A source reauthor invalidates the overlay.
   * Named entity extras use deck-relative coordinates and project shared/private
   * geometry and collision through entity scene rebuilds. Levels may be negative
   * below the deck, provided level + basePlane is a valid scene plane. */
  targetSourceKey?: string;
  /** Independent named addition; requires oldId 0 and positive newId.
   * In an entity view, deck coordinates create a shared/private extra whose lifetime
   * ends on expiry, cleanup, entity replacement or removal. Ordinary scene shape
   * overlays still mask named additions. */
  sourceKey?: string;
  oldShape?: number;
  oldRotation?: number;
  newShape?: number;
  newRotation?: number;
  lifetimeTicks?: number;
}
export interface TemporaryLocChange {
  sourceKey?: string;
  /** Opaque ownership for this write; survives checkpoints and never reuses a retired scope. */
  token: string;
  scope: TemporaryLocScope;
  oldId: number;
  newId: number;
  tile: Tile;
  level: number;
  oldShape: number;
  oldRotation: number;
  newShape: number;
  newRotation: number;
  expiresAtTick?: number;
}


export interface NpcMovementPolicy {
  /** Collision bits ignored by this actor's routing and movement readers. */
  ignoreFlags?: number;
  /** Inclusive area containing its complete footprint and recovery home. */
  bounds?: { minX: number; minY: number; maxX: number; maxY: number };
}
export interface NpcSpawn {
  /** Scripted idle suppresses autonomous roaming and home recovery between
   * authored steps. Combat leash recovery is retained. Default: autonomous. */
  idleMovement?: "autonomous" | "scripted";
  movementPolicy?: NpcMovementPolicy;
  /** Stable content slot name (1–256 UTF-16 units, no NUL), scoped by world view
   * and owner. Duplicate live or dormant declarations refuse without mutation. */
  sourceKey?: string;
  id: number;
  x: number;
  y: number;
  level: number;
  name?: string;
  /** Recovery/respawn home, independent of the actor's initial pose. */
  spawnOrigin?: Coord;
  respawn?: boolean;
  wanderRadius?: number;
  direction?: number;
  healthBarDefId?: number;
  worldViewId?: number;
  ownerPlayerId?: number;
  lifetimeTicks?: number;
  /** The NPC follows its owner as their companion; `itemId` is what `npc.follower` reports. */
  follower?: { itemId: number };
}
export interface NpcFollowerInfo {
  ownerPlayerId: number;
  itemId: number;
}

export interface InstanceAreaCopy {
  sourceBaseX: number;
  sourceBaseY: number;
  widthChunks: number;
  heightChunks: number;
  sourcePlanes?: readonly number[];
  destinationChunkX?: number;
  destinationChunkY?: number;
  rotation?: number;
}
export type TemplateChunks = number[][][];
export interface InstanceSpec {
  /** Public recovery location for private-instance dangerous-death losses; absent keeps the game's existing instance policy. */
  deathRecovery?: Coord;
  /** Classification of an actual entry; defaults to scripted. Shared-instance reuse does not count. */
  travelKind?: TravelKind;
  templateChunks: TemplateChunks;
  destination: Coord;
  npcs?: readonly (Omit<
    NpcSpawn,
    "x" | "y" | "worldViewId" | "ownerPlayerId"
  > & { offsetX: number; offsetY: number })[];
  locs?: readonly {
    id: number;
    offsetX: number;
    offsetY: number;
    level: number;
    shape: number;
    rotation: number;
  }[];
  exit?: Coord;
}
export interface InstanceHandle {
  readonly sharedGroup?: string;
  readonly playerId: number;
  readonly worldViewId: number;
  readonly baseX: number;
  readonly baseY: number;
  readonly exit?: Coord;
}

export interface ProjectileEndpoint {
  tileX: number;
  tileY: number;
  plane: number;
  actor?: { kind: "player" | "npc"; serverId: number };
}
export interface ProjectileLaunch {
  worldViewId?: number;
  ownerPlayerId?: number;
  projectileId: number;
  source: ProjectileEndpoint;
  target: ProjectileEndpoint;
  sourceHeight: number;
  endHeight: number;
  slope: number;
  startPos: number;
  startCycleOffset: number;
  endCycleOffset: number;
}
export interface SpellProjectile {
  readonly [key: string]: Json | undefined;
}
export interface SpotAnimation {
  readonly [key: string]: Json | undefined;
}

export interface PathRequest {
  /** Include this live player's private scenery. Defaults to their current scene
   * unless worldViewId explicitly selects another scene. */
  ownerPlayerId?: number;
  from: PlaneTile;
  to: Tile;
  size?: number;
  /** Explicit scene (or -1 for overworld). Without ownerPlayerId, reads shared
   * collision. Unknown views return ok:false. Omitting both retains host context. */
  worldViewId?: number;
  maxSteps?: number;
}
export interface PathResult {
  ok: boolean;
  waypoints?: Tile[];
  message?: string;
}
export interface PathStepsResult {
  ok: boolean;
  steps?: Tile[];
  end?: Tile;
  message?: string;
}
export interface RaycastResult {
  clear: boolean;
  tiles: number;
}

export interface ChatMessage {
  messageType: string;
  playerId?: number;
  from?: string;
  prefix?: string;
  text: string;
  playerType?: number;
  colorId?: number;
  effectId?: number;
  pattern?: number[];
  autoChat?: boolean;
  chatType?: number;
  targetPlayerIds?: number[];
}

/** An action's payload: Json, whose function members cross as handles the engine calls back. */
export type ActionData =
  | Json
  | { readonly [key: string]: Json | ((...args: never[]) => unknown) | undefined };
/** Accepted scheduler identity and actual due tick, including group reservations.
 * The opaque decimal ID avoids loss of precision for the native 64-bit counter. */
export type ActionReceipt = { ok: true; actionId: string; executeTick: number; reason?: never } | { ok: false; reason: string };
/** Captured scene identity checked before publishing paid work. */
export interface ActionOrigin { x: number; y: number; level: number; worldViewId: number; teleportGeneration: number }
export interface ActionRequest {
  /** Commit verified costs/state with queue insertion. Refusal preserves existing
   * actions, locks and resources. Requires the current tick and callback-free data.
   * A lost response must not trigger local refunds or an unguarded retry. */
  payment?: import("./engineProviders").PaymentPlan;
  origin?: ActionOrigin;
  kind: string;
  data: ActionData;
  delayTicks?: number;
  groups?: string[];
  cooldownTicks?: number;
  rejectIfGroupPending?: boolean;
  replacePendingInGroups?: boolean;
}
/** Hitsplats, messages, level-ups and so on: plain tagged objects the dispatcher applies. */
export interface ActionEffect {
  type: string;
  playerId: number;
  readonly [key: string]: Json | undefined;
}
export interface ActionResult {
  ok: boolean;
  effects?: ActionEffect[];
  cooldownTicks?: number;
  groups?: string[];
  reason?: string;
}

export type { WorldEntityBuildArea, WorldEntityPose };

/** A world entity: a moving sub-world (a boat) with its own world view and scene. */
export interface WorldEntitySpec {
  /** The world view id content and the client see; one per owner. */
  index: number;
  configId: number;
  sizeX: number;
  sizeZ: number;
  drawMode?: number;
  /** The local frame's home tile: tiles in the view are relative to it, and the pose
   * `anchor * 128` at orientation 0 shows the scene there. */
  anchor: { x: number; y: number };
  /** The template plane the scene's ground level comes from. */
  basePlane?: number;
  templateChunks: TemplateChunks;
  buildAreas: WorldEntityBuildArea[];
  /** Extra geometry in the anchored deck frame (same x/y as board targets), with
   * levels relative to basePlane (negative levels may address below-deck planes).
   * It is independent of source template coordinates; the resulting plane must be 0–3.
   * sourceKey identifies a pickable source within this view/plane; duplicate names reject.
   * Replacing the entity retires all source lifetimes, even for unchanged extras. */
  locs?: { sourceKey?: string; id: number; x: number; y: number; level: number; shape: number; rotation: number }[];
  npcs?: { id: number; x: number; y: number; level: number }[];
  /** The starting pose (fine units); the anchor when absent. A live entity keeps its own. */
  pose?: WorldEntityPose;
  /** The walkable local tiles; every other tile of the view is blocked. */
  deck?: Coord[];
  /** The hull about the pose in fine units, for the entity's own collision as it moves. */
  hull?: { minX: number; minZ: number; maxX: number; maxZ: number };
  /** Where the hull may go: on tiles without `blockFlags`, inside one of `areas` (absent: anywhere)
   *  and, when `textures` names any, over level-0 floor overlays with one of those textures, clear
   *  of the uncovered part of a tile the overlay only partly covers. */
  water?: {
    areas?: { minX: number; minY: number; maxX: number; maxY: number }[];
    textures?: number[];
    blockFlags: number;
  };
}

export type WorldEntityMove = { ok: true } | { ok: false; reason: "no_entity" | "blocked"; x?: number; y?: number };

export interface StatusChange {
  changed: boolean;
  errors: { status: string; message: string }[];
  active: string[];
  activated: string[];
  deactivated: string[];
}
/** One line of a spell's cost: an item (a rune, in OSRS) and how many. */
export interface SpellCost {
  runeId: number;
  quantity: number;
}
/** Whether the carried items pay a spell's cost, and what is short. */
export interface SpellCostCheck {
  canCast: boolean;
  missingRunes?: { runeId: number; need: number; have: number }[];
  runesConsumed?: SpellCost[];
}

export interface PlayerSnapshotSlot extends ItemStack {
  slot: number;
  state?: ItemState;
}
export type { ItemContainerSnapshot } from "@runic/protocol/ItemContainerSnapshot";

export interface SpellUnlockRequirement {
  message: string;
  readonly [key: string]: Json | undefined;
}
/** Square area selection; each opponent rolls independently and shares one
 * launch payment. The centre defaults to the primary target's root tile. */
export interface CombatAreaTargets {
  radius: number;
  center?: "target" | "attacker";
  /** Includes the primary opponent. */
  maxTargets: number;
  /** Optional player share, also including a player primary. */
  maxPlayerTargets?: number;
  requiresMultiCombat?: boolean;
  sameKind?: boolean;
  /** Intersect candidate footprints instead of checking only their root tile. */
  targetFootprint?: boolean;
}
/** Spell metadata retains its original public name and target-centred default. */
export interface SpellAreaTargets extends CombatAreaTargets {}
export interface SpellData {
  /** Alternate raw spell IDs below 65536. Canonical IDs take precedence; ambiguous aliases refuse. */
  aliases?: number[];
  areaTargets?: SpellAreaTargets;
  id: number;
  name?: string;
  /** The pack's spellbook key (OSRS: standard, ancient, lunar, arceuus). */
  spellbook?: string;
  category?: "combat" | "teleport" | "utility" | "binding";
  projectileId?: number;
  runeCosts?: SpellCost[];
  statDebuff?: { stat: "attack" | "magic" | "strength" | "defence"; flatAmount?: number; percent: number; durationTicks?: number };
  teleblockDuration?: number;
  unlockRequirements?: SpellUnlockRequirement[];
  widgetChildId?: number;
}
export interface SpellCastTarget {
  type: "player" | "npc" | "loc" | "obj" | "item";
  playerId?: number;
  /** An inventory item target: its slot and item. */
  slot?: number;
  itemId?: number;
  npcId?: number;
  objId?: number;
  locId?: number;
  /** Authored scene source, when the selected location is named. */
  sourceKey?: string;
  tile?: { x: number; y: number; plane?: number };
}
export interface SpellCastModifiers {
  isAutocast?: boolean;
  castMode?: "manual" | "autocast" | "defensive_autocast";
}
export interface SpellCastRequest {
  spellId: number;
  target: SpellCastTarget;
  modifiers?: SpellCastModifiers;
}
/** SpellCaster's context: the caster as a ref, the request and the tick. */
export interface SpellCastContext {
  playerId: number;
  request: SpellCastRequest;
  tick: number;
}
export interface SpellCastOutcome {
  success: boolean;
  reason?: string;
  /** The refusal's game message. */
  message?: string;
  spellData?: SpellData;
  runesConsumed?: ItemStack[];
}
export interface SpellResultPayload {
  casterId?: number;
  spellId?: number;
  outcome?: "success" | "failure";
  reason?: string;
  targetType?: SpellCastTarget["type"];
  targetId?: number;
  tile?: { x: number; y: number; plane?: number };
  modifiers?: SpellCastModifiers;
  castSpotAnim?: number;
  runesConsumed?: ItemStack[];
}
export interface XpAwardContext {
  source?: "combat" | "skill" | "quest" | "other";
  /** Captured native earning facts, never inferred from a later target or item. */
  combat?: {
    phase: "cast" | "damage";
    target: ({kind:"player";id:number} | {kind:"npc";id:number;typeId:number | null}) & {
      /** Host/ruleset combat level at the earning phase, not a later lookup. */
      combatLevel?: number | null;
    };
    attackType: AttackType;
    spellId: number | null;
    tick: number;
    launchTick: number;
  };
}
