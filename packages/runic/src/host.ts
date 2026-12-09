import type { PlayerTree, Probe } from "./reconciler";
import type {
  ActionContext,
  ActionResult,
  DragEvent,
  CommandEvent,
  EquipmentActionEvent,
  GroundItemInteractionEvent,
  ItemOnGroundEvent,
  ItemOnPlayerEvent,
  ItemOnItemEvent,
  ItemOnLocEvent,
  ItemOnNpcEvent,
  LocInteractionEvent,
  Npc,
  NpcAttackDecision,
  NpcAttackEvent,
  NpcInteractionEvent,
  NpcMagicHitEvent,
  NpcPreDeathDecision,
  NpcPreDeathEvent,
  Rank,
  Player,
  RegionEvent,
  Script,
  WidgetActionEvent,
  ZoneEvent,
} from "@runic/kit";

// Runes are the host elements of Runic: the irreducible nodes of the world, written
// lowercase like `div`. Each maps onto one kit host namespace (see reconciler.ts).

export type Tile = { x: number; y: number; level: number };

export type { Script };

/** `next` is the handler that was registered for this key before Runic took it over. */
export type OpEvent<E> = E & { next?: (event: E) => unknown };
/** May return a Script to run it on the player's queue; other return values pass through (pre-death decisions). */
export type OpHandler<E> = (event: OpEvent<E>) => unknown;
export type Ops<E> = Readonly<Record<string, OpHandler<E>>>;
/** One handler for any item (`ANY_ITEM_ID`), or a map from item id to handler. */
export type ItemOn<E> = OpHandler<E> | Readonly<Record<number, OpHandler<E>>>;

export interface LocRuneProps {
  id: number;
  /** Stable spawn identity within the world/plane and visible owner scope.
   * Player-scoped or lifetime-limited declarations use owned temporary geometry.
   * Requires at; cannot be combined with hydrate or replaces. */
  sourceKey?: string;
  /** Shared spawned location's scene; defaults to the overworld. */
  worldView?: number;
  at?: Tile;
  rotation?: 0 | 1 | 2 | 3;
  shape?: number;
  /** Attach ops to the cache placement at `at` instead of spawning a loc. */
  hydrate?: boolean;
  ops?: Ops<LocInteractionEvent>;
  itemOn?: ItemOn<ItemOnLocEvent>;
  /** Spawned locs only: ticks until the loc is removed again. */
  lifetime?: number;
  /**
   * Spawned locs in a player scope only: the loc this one temporarily replaces for the player
   * (default 0, an empty tile), with its shape and rotation. Reverted on unmount.
   */
  replaces?: number;
  oldShape?: number;
  oldRotation?: number;
}

export interface NpcRuneProps {
  id: number;
  at?: Tile;
  /** Display name override for a spawned NPC. */
  name?: string;
  /** Called with the spawned Npc (not in the probe scope), for combat engagement or scripted lines. */
  onSpawn?: (npc: Npc) => void;
  wander?: number;
  /** Respawn delay in ticks, or false to remove the NPC on death. Spawned NPCs only. */
  respawn?: number | false;
  lifetime?: number;
  /** Attach ops to the spawn-list NPC type instead of spawning one. */
  hydrate?: boolean;
  ops?: Ops<NpcInteractionEvent>;
  itemOn?: ItemOn<ItemOnNpcEvent>;
  onPreDeath?: (event: NpcPreDeathEvent) => NpcPreDeathDecision | void;
  onAttack?: (event: NpcAttackEvent) => NpcAttackDecision | void;
  onMagicHit?: (event: NpcMagicHitEvent) => void;
}

export interface ItemRuneProps {
  id: number | readonly number[];
  /** Inventory ops: "eat", "bury", "rub", "empty", "drop" ...
   * ANY_ITEM_ID declares fallbacks; concrete item bindings take precedence. */
  ops?: Ops<ItemOnItemEvent>;
  /** Worn ops: "operate", "edgeville" ... */
  worn?: Ops<EquipmentActionEvent>;
  on?: {
    item?: ItemOn<ItemOnItemEvent>;
    loc?: ItemOn<ItemOnLocEvent>;
    npc?: ItemOn<ItemOnNpcEvent>;
    /** Item used on another player; keyed by option or one handler for all. */
    player?: OpHandler<ItemOnPlayerEvent> | Ops<ItemOnPlayerEvent>;
    /** Item used on a ground item, keyed by the ground item id (ANY_ITEM_ID for all). */
    ground?: ItemOn<ItemOnGroundEvent>;
  };
}

/**
 * A ground item type's ops ("take" is the engine default), or a spawned ground item when
 * `at` is given. Spawned items are removed when the rune unmounts.
 */
export interface ObjRuneProps {
  id: number | readonly number[];
  ops?: Ops<GroundItemInteractionEvent>;
  at?: Tile;
  quantity?: number;
  /** Spawn options: private ticks for the scope's player, lifetime in ticks. */
  private?: number;
  duration?: number;
}

/** A custom action kind executed by the ActionScheduler (skill loops). World scope. */
export interface ActionRuneProps {
  kind: string;
  run: (ctx: ActionContext & { next?: (ctx: ActionContext) => ActionResult }) => ActionResult;
}

/** A widget action by widget id / op / option (registerWidgetAction); omit all three for the catch-all. */
export interface WidgetRuneProps {
  id?: number;
  op?: number;
  option?: string;
  run: OpHandler<WidgetActionEvent>;
}

/** A button by (interface group, component) outside an <interface> tree. */
export interface IfButtonRuneProps {
  group: number;
  at: number;
  run: OpHandler<WidgetActionEvent>;
}

/** A map region (64x64) with enter and leave handlers. */
export interface RegionRuneProps {
  id: number;
  onEnter?: OpHandler<RegionEvent>;
  onLeave?: OpHandler<RegionEvent>;
}

/** Drags from or onto an interface group (bank items onto tabs ...). */
export interface DragRuneProps {
  group: number;
  run: OpHandler<DragEvent>;
}

export interface ZoneRuneProps {
  id?: string;
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  levels?: readonly number[];
  worldViews?: readonly number[];
  trackTraversal?: boolean;
  onEnter?: OpHandler<ZoneEvent>;
  onExit?: OpHandler<ZoneEvent>;
  onStep?: OpHandler<ZoneEvent>;
}

export interface CommandRuneProps {
  name: string;
  /** The lowest rank that may run it; developer when left out. */
  rank?: Rank;
  run: (event: CommandEvent) => string | void;
}

/** Internal: marks the subtree as one player's view of the world. */
export interface ScopeRuneProps {
  player: Player;
  probe?: boolean;
  /** A variant probe scope's probe (reconciler `Probe`). */
  variant?: Probe;
}

/** Where an interface mounts: a container uid (overlays, tabs) or one of the named slots. */
export type InterfaceSlot = "modal" | "chatbox" | "sidemodal" | "toplevel" | number;

/**
 * A mounted interface group for the scope's player. Children are <component> and <clientscript>
 * runes; a prop change sends only what changed, a new group, slot or type reopens it.
 */
export interface InterfaceRuneProps {
  group: number;
  /** Default "modal". */
  slot?: InterfaceSlot;
  /** Sub-interface type for a container slot (0 modal, 1 overlay). */
  type?: number;
  varps?: Record<number, number>;
  varbits?: Record<number, number>;
  hidden?: number[];
  /** The engine closed it (Escape, walking, another interface taking the slot); not called when the tree unmounts it. */
  onClose?: () => void;
}

/**
 * One component of the enclosing <interface>. Its declared inputs (ops, slots, resume) are the
 * interface's input contract: the engine drops any other op or resume on the group.
 */
export interface ComponentRuneProps {
  at: number;
  text?: string;
  hidden?: boolean;
  item?: { id: number; quantity?: number };
  /** Ops 1-10 the component accepts. */
  ops?: readonly number[];
  /** The dynamic slot range the ops and flags cover; the static component when omitted. */
  slots?: readonly [number, number];
  /** Extra IF_SETEVENTS bits (drag, targets) sent with the declared ones. */
  flags?: number;
  npcHead?: number;
  playerHead?: boolean;
  animation?: number;
  onButton?: OpHandler<WidgetActionEvent>;
  /** Declares a resume (pause button) input; called with its value (a Make-X quantity). */
  onResume?: (value: number) => Script | void;
}

/** A client script for the enclosing <interface>: inline with the open (pre or post, in tree order), re-run when `deps` (default `args`) change. */
export interface ClientScriptRuneProps {
  id: number;
  phase?: "pre" | "post";
  args?: readonly (string | number)[];
  deps?: readonly unknown[];
}

type Leaf<P> = P & { key?: React.Key | null; children?: never };

export interface RuneElements {
  loc: Leaf<LocRuneProps>;
  npc: Leaf<NpcRuneProps>;
  item: Leaf<ItemRuneProps>;
  zone: Leaf<ZoneRuneProps>;
  command: Leaf<CommandRuneProps>;
  component: Leaf<ComponentRuneProps>;
  clientscript: Leaf<ClientScriptRuneProps>;
  obj: Leaf<ObjRuneProps>;
  action: Leaf<ActionRuneProps>;
  widget: Leaf<WidgetRuneProps>;
  ifbutton: Leaf<IfButtonRuneProps>;
  region: Leaf<RegionRuneProps>;
  drag: Leaf<DragRuneProps>;
  interface: InterfaceRuneProps & { key?: React.Key | null; children?: React.ReactNode };
  "runic-scope": ScopeRuneProps & { key?: React.Key | null; children?: React.ReactNode };
  "runic-tree": { tree: PlayerTree; key?: React.Key | null; children?: React.ReactNode };
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements extends RuneElements {}
  }
}
