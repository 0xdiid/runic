// Registration: the IScriptRegistry surface with the same names and argument order, so the
// Rust registry (kit-content src/registry.rs) keys and fallbacks stay identical. Handlers stay
// in the sandbox; the engine stores keys and a binding id.

import type {
  ActionHandler,
  CustomIntentHandler,
  DragHandler,
  CommandHandler,
  EquipmentActionHandler,
  GroundItemInteractionHandler,
  ItemOnGroundHandler,
  ItemOnItemHandler,
  ItemOnLocHandler,
  ItemOnNpcHandler,
  ItemOnPlayerHandler,
  LocInteractionHandler,
  NpcAttackHandler,
  NpcInteractionHandler,
  NpcMagicHitHandler,
  NpcPreDeathHandler,
  Rank,
  RegionEventHandler,
  TickHandler,
  WidgetActionHandler,
  ZoneDefinition,
  ZoneEventHandler,
  ZoneEventType,
  ZoneHandlers,
} from "./events";
import type { CustomIntent, IntentFields, IntentSchema } from "./intents";

export interface Registration {
  unregister(): void;
}

/**
 * `find*` returns the handler currently bound for a key (a sandbox handler, or a proxy that asks
 * the engine to run its own default), so Runic can chain it as `event.next`.
 */
export interface Registry {
  registerNpcInteraction(
    npcId: number,
    handler: NpcInteractionHandler,
    option?: string,
  ): Registration;
  registerNpcScript(params: {
    npcId: number;
    option?: string;
    handler: NpcInteractionHandler;
  }): Registration;
  registerNpcAction(
    option: string,
    handler: NpcInteractionHandler,
  ): Registration;
  registerLocInteraction(
    locId: number,
    handler: LocInteractionHandler,
    action?: string,
  ): Registration;
  registerLocScript(params: {
    locId: number;
    action?: string;
    handler: LocInteractionHandler;
  }): Registration;
  registerLocAction(
    action: string,
    handler: LocInteractionHandler,
  ): Registration;
  registerItemOnItem(
    sourceItemId: number,
    targetItemId: number,
    handler: ItemOnItemHandler,
    option?: string,
  ): Registration;
  registerItemOnLoc(
    sourceItemId: number,
    locId: number,
    handler: ItemOnLocHandler,
    option?: string,
  ): Registration;
  registerItemOnNpc(
    sourceItemId: number,
    npcId: number,
    handler: ItemOnNpcHandler,
    option?: string,
  ): Registration;
  registerItemOnPlayer(
    sourceItemId: number,
    handler: ItemOnPlayerHandler,
    option?: string,
  ): Registration;
  registerGroundItemInteraction(
    itemId: number,
    handler: GroundItemInteractionHandler,
    option?: string,
  ): Registration;
  registerItemOnGround(
    sourceItemId: number,
    targetItemId: number,
    handler: ItemOnGroundHandler,
    option?: string,
  ): Registration;
  /** ANY_ITEM_ID supplies an option fallback after concrete item bindings. */
  registerItemAction(
    itemId: number,
    handler: ItemOnItemHandler,
    option?: string,
  ): Registration;
  registerEquipmentAction(
    itemId: number,
    handler: EquipmentActionHandler,
    option?: string,
  ): Registration;
  registerEquipmentOption(
    option: string,
    handler: EquipmentActionHandler,
  ): Registration;
  registerWidgetAction(params: {
    widgetId?: number;
    opId?: number;
    option?: string;
    handler: WidgetActionHandler;
  }): Registration;
  onButton(
    interfaceId: number,
    component: number,
    handler: WidgetActionHandler,
  ): Registration;
  registerNpcPreDeath(npcId: number, handler: NpcPreDeathHandler): Registration;
  registerNpcMagicHit(npcId: number, handler: NpcMagicHitHandler): Registration;
  registerNpcAttack(npcId: number, handler: NpcAttackHandler): Registration;
  registerZone(
    definition: ZoneDefinition,
    handlers: ZoneHandlers,
  ): Registration;
  /** `ANY_REGION_ID` handles every region. */
  registerRegionHandler(
    regionId: number,
    handler: RegionEventHandler,
  ): Registration;
  /** hot: tick handlers run every tick. */
  registerTickHandler(handler: TickHandler): Registration;
  /** `rank` defaults to developer. */
  registerCommand(name: string, handler: CommandHandler, rank?: Rank): Registration;
  /** A declared intent's handler; the pack ships the declaration (`customIntents()`). */
  registerCustomIntent<S extends IntentSchema>(
    intent: CustomIntent<S>,
    handler: CustomIntentHandler<IntentFields<S>>,
  ): Registration;
  /** Drags from or onto an interface group; same-container drags elsewhere are the engine's. */
  registerDragHandler(interfaceId: number, handler: DragHandler): Registration;
  registerActionHandler(kind: string, handler: ActionHandler): Registration;

  findNpcInteraction(
    npcId: number,
    option?: string,
  ): NpcInteractionHandler | undefined;
  findNpcInteractionDirect(
    npcId: number,
    option?: string,
  ): NpcInteractionHandler | undefined;
  findNpcAction(option?: string): NpcInteractionHandler | undefined;
  findLocInteraction(
    locId: number,
    action?: string,
  ): LocInteractionHandler | undefined;
  findItemOnItem(
    sourceItemId: number,
    targetItemId: number,
    option?: string,
  ): ItemOnItemHandler | undefined;
  findItemOnLoc(
    sourceItemId: number,
    locId: number,
    option?: string,
  ): ItemOnLocHandler | undefined;
  findItemOnNpc(
    sourceItemId: number,
    npcId: number,
    option?: string,
  ): ItemOnNpcHandler | undefined;
  findItemOnPlayer(
    sourceItemId: number,
    option?: string,
  ): ItemOnPlayerHandler | undefined;
  findGroundItemInteraction(
    itemId: number,
    option?: string,
  ): GroundItemInteractionHandler | undefined;
  findItemOnGround(
    sourceItemId: number,
    targetItemId: number,
    option?: string,
  ): ItemOnGroundHandler | undefined;
  findItemAction(
    itemId: number,
    option?: string,
  ): ItemOnItemHandler | undefined;
  findEquipmentAction(
    itemId: number,
    option?: string,
  ): EquipmentActionHandler | undefined;
  findWidgetAction(
    widgetId: number,
    opId?: number,
    option?: string,
  ): WidgetActionHandler | undefined;
  findButton(
    interfaceId: number,
    component: number,
  ): WidgetActionHandler | undefined;
  findNpcPreDeath(npcId: number): NpcPreDeathHandler | undefined;
  findNpcMagicHit(npcId: number): NpcMagicHitHandler | undefined;
  findNpcAttack(npcId: number): NpcAttackHandler | undefined;
  findZoneHandler(
    zoneId: string,
    type: ZoneEventType,
  ): ZoneEventHandler | undefined;
  findCommand(name: string): CommandHandler | undefined;
  findDragHandler(interfaceId: number): DragHandler | undefined;
  findActionHandler(kind: string): ActionHandler | undefined;
}

/**
 * Registration kinds, as the engine sees them: `register` sends `(kind, keys)`, `find` sends
 * `("find", kind, keys)`. Keys are the method's non-handler arguments in order.
 */
export const REGISTER_KINDS = [
  "registerNpcInteraction",
  "registerNpcScript",
  "registerNpcAction",
  "registerLocInteraction",
  "registerLocScript",
  "registerLocAction",
  "registerItemOnItem",
  "registerItemOnLoc",
  "registerItemOnNpc",
  "registerItemOnPlayer",
  "registerGroundItemInteraction",
  "registerItemOnGround",
  "registerItemAction",
  "registerEquipmentAction",
  "registerEquipmentOption",
  "registerWidgetAction",
  "onButton",
  "registerNpcPreDeath",
  "registerNpcMagicHit",
  "registerNpcAttack",
  "registerZone",
  "registerRegionHandler",
  "registerTickHandler",
  "registerCommand",
  "registerCustomIntent",
  "registerDragHandler",
  "registerActionHandler",
] as const satisfies readonly (keyof Registry)[];

export const FIND_KINDS = [
  "findNpcInteraction",
  "findNpcInteractionDirect",
  "findNpcAction",
  "findLocInteraction",
  "findItemOnItem",
  "findItemOnLoc",
  "findItemOnNpc",
  "findItemOnPlayer",
  "findGroundItemInteraction",
  "findItemOnGround",
  "findItemAction",
  "findEquipmentAction",
  "findWidgetAction",
  "findButton",
  "findNpcPreDeath",
  "findNpcMagicHit",
  "findNpcAttack",
  "findZoneHandler",
  "findCommand",
  "findDragHandler",
  "findActionHandler",
] as const satisfies readonly (keyof Registry)[];
