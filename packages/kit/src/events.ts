// Handler events. On the wire they are Json with entity refs; the kit hydrates refs into views
// and adds `host`, `tick` and (when a handler sits under another binding) `next`.

import type { AttackType, NpcAttackDecision, NpcPreDeathDecision } from "./constants";
import type { Host } from "./host";
import type { Npc } from "./npc";
import type { CombatTarget, Player } from "./player";
import type { Script } from "./script";
import type { ActionResult, Coord, GroundItem, InventoryEntry, SkillLevel, Tile } from "./types";
import type { Json } from "./wire";

/** A handler may return a Script; the engine queues it on the event's player. Promises are not allowed. */
export type HandlerResult = void | Script;

/** One successfully committed production unit. Detached inventory snapshots
 * are captured before postcommit callbacks or delivery run. The normal event
 * bus queues notification; this is not a durable receipt. Reconnect and reward/XP
 * delivery retries do not replay it. Content owns achievement policy. */
export interface ProductionCommitEvent {
  player: Player;
  sessionIdentity: string;
  kind: string;
  skillId: number;
  /** Primary skill before unit preparation/XP delivery, when available. */
  skillBefore?: Readonly<SkillLevel>;
  actionTick: number;
  before: readonly Readonly<InventoryEntry>[];
  after: readonly Readonly<InventoryEntry>[];
}

export interface EventContext {
  /** hot */ readonly tick: number;
  readonly services: Host;
}

/** `next` runs the binding registered under this one, or the engine default. */
export type Chained<E> = E & { next?: (event?: E) => unknown };

export interface SlotItem {
  slot: number;
  itemId: number;
}

export interface NpcInteractionEvent extends EventContext {
  player: Player;
  npc: Npc;
  option?: string;
}
export interface LocInteractionEvent extends EventContext {
  sourceKey?: string;
  locationIdentity?: string;
  player: Player;
  locId: number;
  tile: Tile;
  /** Authored source plane; a bridge source can be one above the actor. Use
   * locs.isAdjacentToLoc for geometry rather than comparing player planes. */
  level: number;
  action?: string;
}
export interface ItemOnItemEvent extends EventContext {
  player: Player;
  source: SlotItem;
  target: SlotItem;
  option?: string;
}
export interface ItemOnLocEvent extends EventContext {
  player: Player;
  source: SlotItem;
  /** `level` is the authored source plane, including upper bridge sources. */
  target: { locId: number; tile: Tile; level: number; sourceKey?: string; locationIdentity?: string };
  option?: string;
}
export interface ItemOnNpcEvent extends EventContext {
  player: Player;
  source: SlotItem;
  target: Npc;
  option?: string;
}
export interface ItemOnPlayerEvent extends EventContext {
  player: Player;
  source: SlotItem;
  target: Player;
  option?: string;
}
export interface GroundItemInteractionEvent extends EventContext {
  player: Player;
  target: GroundItem;
  option: string;
  opNum?: number;
}
export interface ItemOnGroundEvent extends EventContext {
  player: Player;
  source: SlotItem;
  target: GroundItem;
  option?: string;
}
export interface EquipmentActionEvent extends EventContext {
  player: Player;
  slot: number;
  itemId: number;
  option: string;
  rawOption?: string;
}
export interface WidgetActionEvent extends EventContext {
  player: Player;
  widgetId: number;
  groupId: number;
  childId: number;
  option?: string;
  target?: string;
  opId?: number;
  subOpId?: number;
  slot?: number;
  itemId?: number;
  isPrimary?: boolean;
  cursorX?: number;
  cursorY?: number;
  /** What the player submitted from a custom group's input node (op 1). */
  text?: string;
}

export interface ZoneTile extends Coord {
  worldViewId: number;
}
export interface ZoneDefinition {
  id: string;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  levels?: readonly number[];
  worldViewIds?: readonly number[];
  trackTraversal?: boolean;
}
export type ZoneEventType = "enter" | "exit" | "step";
export interface ZoneEvent extends EventContext {
  player: Player;
  zone: ZoneDefinition;
  type: ZoneEventType;
  previous: ZoneTile;
  current: ZoneTile;
  traversed?: readonly ZoneTile[];
}
export interface RegionEvent extends EventContext {
  player: Player;
  regionId: number;
  type: "enter" | "leave";
  previous: ZoneTile;
  current: ZoneTile;
}
export interface TickEvent extends EventContext {}
export interface CommandEvent extends EventContext {
  player: Player;
  command: string;
  args: string[];
}
/** A declared custom intent (`registerCustomIntent`), its fields checked by the engine. */
export interface CustomIntentEvent<F = { readonly [field: string]: number | string | boolean }> extends EventContext {
  player: Player;
  name: string;
  fields: F;
}
/** A slot dragged onto another (`registerDragHandler`); item ids are the engine's, -1 when empty or not a container. */
export interface DragEvent extends EventContext {
  player: Player;
  sourceWidgetId: number;
  sourceSlot: number;
  sourceItemId: number;
  targetWidgetId: number;
  targetSlot: number;
  targetItemId: number;
}
/** A custom ActionScheduler kind (skill loops). */
export interface ActionContext extends EventContext {
  player: Player;
  data: Json;
}

export interface NpcPreDeathEvent extends EventContext {
  npc: Npc;
  killer?: Player;
  killerPlayerId?: number;
  hit: {
    proposedDamage: number;
    style: number;
    maxHit?: number;
    hitpointsBefore: number;
    hitpointsAfter: number;
    cause: "combat" | "effect" | "status";
  };
}
export interface NpcMagicHitEvent extends EventContext {
  player: Player;
  npc: Npc;
  spellId: number;
  damage: number;
}
export interface NpcAttackEvent extends EventContext {
  npc: Npc;
  target: Player;
  /** The prepared attack (style, max hit, delays) as data. */
  attack: { readonly [key: string]: Json | undefined };
}

export type NpcInteractionHandler = (
  event: Chained<NpcInteractionEvent>,
) => HandlerResult;
export type LocInteractionHandler = (
  event: Chained<LocInteractionEvent>,
) => HandlerResult;
export type ItemOnItemHandler = (
  event: Chained<ItemOnItemEvent>,
) => HandlerResult;
export type ItemOnLocHandler = (
  event: Chained<ItemOnLocEvent>,
) => HandlerResult;
export type ItemOnNpcHandler = (
  event: Chained<ItemOnNpcEvent>,
) => HandlerResult;
export type ItemOnPlayerHandler = (
  event: Chained<ItemOnPlayerEvent>,
) => HandlerResult;
export type GroundItemInteractionHandler = (
  event: Chained<GroundItemInteractionEvent>,
) => HandlerResult;
export type ItemOnGroundHandler = (
  event: Chained<ItemOnGroundEvent>,
) => HandlerResult;
export type EquipmentActionHandler = (
  event: Chained<EquipmentActionEvent>,
) => HandlerResult;
export type WidgetActionHandler = (
  event: Chained<WidgetActionEvent>,
) => HandlerResult;
export type ZoneEventHandler = (event: ZoneEvent) => HandlerResult;
export type RegionEventHandler = (event: RegionEvent) => HandlerResult;
export type TickHandler = (event: TickEvent) => HandlerResult;
export type CommandHandler = (event: CommandEvent) => string | void;
/** The account permission ladder; a command declares the lowest rank that may run it. */
export type Rank = "player" | "moderator" | "admin" | "developer";
export type CustomIntentHandler<F = CustomIntentEvent["fields"]> = (
  event: Chained<CustomIntentEvent<F>>,
) => HandlerResult;
export type DragHandler = (event: Chained<DragEvent>) => HandlerResult;
export type ActionHandler = (ctx: Chained<ActionContext>) => ActionResult;
export type NpcPreDeathHandler = (
  event: Chained<NpcPreDeathEvent>,
) => NpcPreDeathDecision | boolean | void;
export type NpcMagicHitHandler = (event: Chained<NpcMagicHitEvent>) => void;
export type NpcAttackHandler = (
  event: Chained<NpcAttackEvent>,
) => NpcAttackDecision | void;

export interface ZoneHandlers {
  enter?: ZoneEventHandler;
  exit?: ZoneEventHandler;
  step?: ZoneEventHandler;
}

/** Engine bus events, payloads with views. */
export interface GameEventMap {
  /** Once after restoring a content epoch, before any player reattachment; also
   * emitted for empty worlds. Rebuild shared declaration ownership here. */
  "world:reattach": Record<string, never>;
  "player:login": { player: Player };
  /** A host relocation, captured at application before deferred observers run.
   * Each move retains its own endpoints even when later moves occur in the same callback.
   * generation is the exact decimal teleport-generation identity after this relocation. */
  "player:relocated": {player:Player;from:ZoneTile;to:ZoneTile;generation:string;tick:number};
  /** A player already in the world when a new content epoch starts (boot from a snapshot, a
   *  rebuild). Rebuild sandbox-local tracking here; login side effects belong to `player:login`. */
  "player:reattach": { player: Player };
  /** Connection dropped, before logout eligibility and removal are evaluated. */
  "player:disconnect": { playerId: number };
  "player:logout": { playerId: number; username: string };
  "player:emote": {
    player: Player;
    emoteIndex: number;
    seqId: number;
    loop: boolean;
  };
  "skill:xpGain": {
    player: Player;
    skillId: number;
    xpGained: number;
    totalXp: number;
    source: XpSource;
  };
  "skill:levelUp": {
    player: Player;
    skillId: number;
    oldLevel: number;
    newLevel: number;
  };
  "combat:levelUp": { player: Player; oldLevel: number; newLevel: number };
  "equipment:equip": {
    player: Player;
    itemId: number;
    slot: number;
    previousItemId?: number;
  };
  "equipment:unequip": { player: Player; itemId: number; slot: number };
  /** A changed, resolved set from combat.applyStatuses. Rejected requests and
   * no-ops do not activate statuses. Direct state restoration is not an action.
   * Inventory and session belong to the accepted command, before deferred delivery. */
  "combat:statusesChanged": {
    player: Player;
    sessionIdentity: string;
    active: readonly string[];
    activated: readonly string[];
    deactivated: readonly string[];
    inventory: readonly Readonly<InventoryEntry>[];
  };
  /** An accepted native attack after payment and hit enqueueing, including misses.
   * Notification only: listener failure does not undo the committed attack.
   * Not replayed on reconnect; retired/replaced participants are not hydrated. */
  "combat:attack": {
    attacker: CombatTarget;
    target: CombatTarget;
    attackType: AttackType;
    spellId?: number;
    tick: number;
  };
  /** Applied ordinary native hit, after HP, death scheduling and hitsplat commit.
   * Includes misses and zero damage. Equipment is frozen at impact, before any
   * deferred listeners. Retired/replaced participants are not hydrated. Listener
   * failure cannot roll back a hit; reconnect does not replay notifications.
   * Direct scripted/status damage does not emit this ordinary combat event. */
  "combat:hit": {
    attacker: CombatTarget;
    target: CombatTarget;
    attackType: AttackType;
    spellId?: number;
    tick: number;
    appliedTick: number;
    damage: number;
    landed: boolean;
    hitpointsAfter: number;
    targetEquipment: readonly {slot: number; itemId: number; quantity: number}[];
  };
  /** In-range attack intent before cooldown/payment. Includes waiting ticks;
   * does not establish a paid cast or successful hit. Native preparation
   * revalidates identities, target and reach after listeners finish. */
  "combat:attempt": {
    attacker: CombatTarget;
    target: CombatTarget;
    attackType: AttackType;
    spellId?: number;
    manualSpell: boolean;
    autocast: boolean;
    tick: number;
  };
  "npc:death": {
    /** Bound in-world contributors. Explicit even when empty, so removed or
     * unknown sources never route a scoped listener through a legacy numeric ID. */
    players: readonly Player[];
    npc: Npc;
    npcTypeId: number;
    combatLevel?: number;
    /** Numeric damage attribution; may outlive the source connection.
     * Does not combine an account's different connections or authenticate ownership. */
    killerPlayerId: number | undefined;
    finalHitPlayerId?: number;
    /** Highest account damage, first contributor on ties. Includes disconnected
     * players retained in combat; absent after world removal or for unknown provenance.
     * Never promotes a runner-up. */
    primaryDamagePlayer?: Player;
    /** Account-bound live view; cannot resolve to a different owner of a reused ID. */
    finalHitPlayer?: Player;
    /** Positive applied damage, grouping known accounts in first-hit order.
     * Unbound legacy entries precede them and have no player or typed damage. */
    contributions: readonly {player?: Player; damage: number; attackDamage: Readonly<Record<AttackType, number>>}[];
    /** Captured from the fatal combat hit; absent when no typed hit was recorded. */
    finalHitAttackType?: AttackType;
    tile: Coord;
  };
  "interfaces:closeInterruptible": { player: Player };
  "production:commit": ProductionCommitEvent;
  "item:craft": { playerId: number; itemId: number; count: number };
  "item:obtain": { player: Player; itemId: number; quantity: number };
  "varp:changed": {
    player: Player;
    varpId: number;
    value: number;
    previous: number;
  };
  /**
   * Best-effort notification after completion commits. Not persisted or replayed;
   * a throwing listener may prevent later listeners from observing it. Read quest
   * state to recover on reconnect. Rewards and required progression must commit
   * with the quest transaction, never depend on this notification.
   */
  "quest:complete": { player: Player; questKey: string; questPoints: number };
}
export type GameEventName = keyof GameEventMap;
export type XpSource = "skill" | "combat" | "quest" | "other";
/** An explicit audience for player-scoped event subscriptions. The array takes
 * precedence over singular subject fields; an empty array reaches no player scope.
 * World subscribers still observe the event. Repeated players are delivered once. */
export interface GameEventAudience {
  readonly players?: readonly Player[];
}
/** What every bus handler also receives. */
export interface GameEventBase extends GameEventAudience {
  readonly name: GameEventName;
  readonly tick: number;
}
