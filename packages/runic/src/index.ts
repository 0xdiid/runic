export { useActionSequence } from "./actionSequence";
export { usePlayerRecovery } from "./recovery";
export { usePeriodicEffect, type PeriodicEffectOptions, type PeriodicEffectControls } from "./periodicEffect";
import type { Host, Registry } from "@runic/kit";
import { RunicRoot } from "./reconciler";
import { renderRoot } from "./scope";
export {
  defineTimedEffect,
  useTimedEffect,
  type EffectClock,
  type EffectEnd,
  type TimedEffect,
  type TimedEffectControls,
  type TimedEffectHandlers,
  type TimedEffectOptions,
} from "./effects";

export type {
  LocRuneProps,
  NpcRuneProps,
  InterfaceRuneProps,
  ComponentRuneProps,
  ClientScriptRuneProps,
  InterfaceSlot,
  ObjRuneProps,
  ActionRuneProps,
  WidgetRuneProps,
  IfButtonRuneProps,
  RegionRuneProps,
  DragRuneProps,
  ItemRuneProps,
  ZoneRuneProps,
  CommandRuneProps,
  Ops,
  OpHandler,
  OpEvent,
  ItemOn,
  Script,
  Tile,
} from "./host";
export { RunicRoot } from "./reconciler";
export { namedLoc, temporaryLoc, type NamedLocChange, type TemporaryLocChange } from "./locs";
export {
  PlayerScope,
  usePlayer,
  useRoot,
  useServices,
  useRegistry,
  useSelect,
  useVarp,
  useVarbit,
  useEvent,
  useTick,
  useEngine,
  useIsProbe,
  useWorldRef,
  usePlayerRef,
  useWorldState,
  usePlayerState,
  stateRef,
  type StateRef,
} from "./scope";
export { wait, until, runScript, isScript } from "./script";
export { dispatch, PlayerStore, type PlayerAction, type DispatchResult } from "./store";

const roots = new WeakMap<Registry, WeakMap<Host, RunicRoot>>();
const rootsByServices = new WeakMap<Host, RunicRoot>();

/** The root mounted for these services, when a gamemode has created one. */
export function getRunicRootForServices(services: Host): RunicRoot | undefined {
  return rootsByServices.get(services);
}

/** One root per (registry, host) pair; a world has one of each. */
export function getRunicRoot(registry: Registry, services: Host): RunicRoot {
  let byServices = roots.get(registry);
  if (!byServices) {
    byServices = new WeakMap();
    roots.set(registry, byServices);
  }
  let root = byServices.get(services);
  if (!root) {
    root = new RunicRoot({ registry, services });
    root.setRenderer(renderRoot);
    byServices.set(services, root);
    rootsByServices.set(services, root);
  }
  return root;
}
export { Layer, Rect, Text, Graphic, ItemIcon, Model, Input, compileWidgetGroup } from "./widgets";

export { GatheringLoop, useDepletion, ResourceNode } from "./gathering";
export { useProductionMenu } from "./productionMenu";

export { defineCharacterCreator, useCharacterCreator, type CharacterCreator, type CharacterVariant, type CharacterCreationOptions } from './characterCreation';

export {useAdventureHud} from "./adventureHud";
