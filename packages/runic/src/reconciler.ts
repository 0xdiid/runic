import { deliverItemRewards } from "@runic/kit/itemRewards";
import { deliverXpGrants } from "@runic/kit/xpGrants";
import Reconciler from "react-reconciler";
import {
  DiscreteEventPriority,
  LegacyRoot,
  NoEventPriority,
} from "react-reconciler/constants";
import { cloneElement, isValidElement, type ReactNode } from "react";
import {
  ANY_ITEM_ID,
  ANY_LOC_ID,
  ANY_NPC_ID,
  NpcPreDeathDecision,
  logger,
  hostStamp,
  sharedReads,
  type Host,
  type Npc,
  type Player,
  type Rank,
  type Registration,
  type Registry,
  type Script,
  type ScriptTask,
  type WidgetAction,
} from "@runic/kit";
import type { ItemOn, OpHandler, RuneElements, Tile } from "./host";
import { namedLoc, temporaryLoc } from "./locs";
import { isScript, runScript } from "./script";
import { PlayerStore } from "./store";

type RuneKind = keyof RuneElements;
type AnyHandler = (event: any) => any;

/** A mounted host node. Scope is resolved by walking up to the nearest `runic-scope`. */
export interface RuneInstance {
  kind: RuneKind;
  props: Record<string, any>;
  parent: RuneInstance | Container | null;
  mounted: boolean;
  cleanups: Array<() => void>;
  children: RuneInstance[];
  /** Spawned NPC, when this is a non-hydrated <npc>. */
  npc?: Npc;
  /** An open <interface>: false once it closed, by the tree or by the engine. */
  open?: { live: boolean };
}

function nearest(instance: RuneInstance, kind: RuneKind): RuneInstance | undefined {
  let node: RuneInstance | Container | null = instance.parent;
  while (node && node.kind !== "container") {
    if (node.kind === kind) return node;
    node = node.parent;
  }
  return undefined;
}

interface Container {
  kind: "container";
  root: RunicRoot;
}

function scopeOf(instance: RuneInstance): RuneInstance | undefined {
  let node: RuneInstance | Container | null = instance.parent;
  while (node && node.kind !== "container") {
    if (node.kind === "runic-scope") return node;
    node = node.parent;
  }
  return undefined;
}

/**
 * One engine registration per key, routed to the handler owned by the event's player
 * scope (or the world scope). This is what lets every player's subtree bind the same
 * (npc 4626, "talk-to") without fighting over the registry's newest-wins stack.
 */
class Binding {
  /** Handlers in registration order; the newest wins unless the kind stacks (widget actions). */
  readonly world: AnyHandler[] = [];
  readonly players = new Map<number, AnyHandler[]>();
  registration?: Registration;
  /** Whatever the registry resolved for this key before Runic registered; exposed as `event.next`. */
  prior?: AnyHandler;
  /** Probes of lazy player trees that bind this key: a player's event mounts the tree first when they render as that probe. */
  lazy?: Set<Probe>;
  private readonly ranks = new WeakMap<AnyHandler, number>();
  private readonly selectors = new WeakMap<AnyHandler, (event: any) => boolean>();
  /** The player tree each player-scope handler belongs to. */
  private readonly owners = new WeakMap<AnyHandler, PlayerTree>();

  constructor(
    private readonly root: RunicRoot,
    readonly key: string,
    private readonly register: (dispatch: AnyHandler) => Registration,
    private readonly lookupPrior: () => AnyHandler | undefined,
    private readonly playerOf: (event: any) => Player | undefined,
    /** Registry kinds that overwrite instead of stacking get their prior handler put back on release. */
    private readonly overwrites = false,
    /** Registry kinds that run every handler for a key (widget actions) run every bound handler too. */
    private readonly stackAll = false,
    /** Result for an event with no player when only player scopes bound the key (pre-death with no killer). */
    private readonly playerless?: { value: unknown },
  ) {}

  set(player: Player | undefined, handler: AnyHandler, selector?: (event: any) => boolean): () => void {
    if (selector) this.selectors.set(handler, selector);
    if (!this.registration) {
      this.prior = this.lookupPrior();
      this.registration = this.register((event) => this.dispatch(event));
    }
    const list = player ? (this.players.get(player.id) ?? []) : this.world;
    const mounting = this.root.mounting;
    if (mounting?.probe) (this.lazy ??= new Set()).add(mounting.probe);
    // Handlers sit in mount order, except that a lazy tree's first mount takes the place it
    // would have had had it mounted at login.
    const rank = mounting?.rank ?? this.root.nextRank();
    this.ranks.set(handler, rank);
    if (player && mounting?.tree && !mounting.probe) this.owners.set(handler, mounting.tree);
    const at = list.findIndex((h) => (this.ranks.get(h) ?? 0) > rank);
    if (at < 0) list.push(handler);
    else list.splice(at, 0, handler);
    if (player) this.players.set(player.id, list);
    const probe = mounting?.probe;
    return () => {
      const index = list.indexOf(handler);
      if (index >= 0) list.splice(index, 1);
      // A variant's scope has a player of its own, so an empty list is the last of its handlers here.
      if (probe && list.length === 0) this.lazy?.delete(probe);
      if (player && list.length === 0) this.players.delete(player.id);
      if (this.world.length === 0 && this.players.size === 0) {
        this.registration?.unregister();
        if (this.overwrites && this.prior) this.register(this.prior);
        this.registration = undefined;
        this.root.bindings.delete(this.key);
      }
    };
  }

  /** Newest first: the scope's own handlers shadow world handlers, which shadow the prior registry handler. */
  private chainFor(player: Player | undefined): AnyHandler[] {
    const mine = player ? (this.players.get(player.id) ?? []) : [];
    return [...mine].reverse().concat([...this.world].reverse());
  }

  dispatch(event: any): unknown {
    const player = this.playerOf(event);
    if (player && this.players.size > 0) {
      // Mount the scope on first contact and re-read state written outside Runic since
      // the last render, so the handlers chosen below belong to the current stage.
      this.root.ensurePlayer(player);
      this.root.refresh(player, true, this.lazy);
    }
    const validLocation = () => !(this.key.startsWith("loc:") || this.key.startsWith("itemOnLoc:")) || this.root.validLocationEvent(event);
    if (!validLocation()) return;
    const chain = this.chainFor(player).filter(handler => this.selectors.get(handler)?.(event) ?? true);
    // Exact authored sources outrank generic type handlers; next retains the generic fallback.
    chain.sort((a, b) => Number(this.selectors.has(b)) - Number(this.selectors.has(a)));
    let result: unknown;
    const ran = new Set<PlayerTree>();
    const run = (handler: AnyHandler, incoming: any): unknown => {
      const tree = this.owners.get(handler);
      if (tree) ran.add(tree);
      return this.settle(player, handler(incoming), tree);
    };
    this.root.dispatching++;
    try {
      if (chain.length === 0 && !player && this.playerless && this.players.size > 0) {
        // The bound handler shadows the prior one in the registry, as an imperative registration would.
        result = this.playerless.value;
      } else if (chain.length === 0) {
        result = this.prior?.(event);
      } else if (this.stackAll) {
        for (let i = chain.length - 1; i >= 0; i--) result = run(chain[i], event);
      } else {
        // Each handler's `next` is the handler mounted before it; the last `next` is the prior
        // registry handler. `next` is written onto the event itself so handlers that compare
        // event identity (selected-item routing) still see the engine's object.
        const invoke = (index: number, incoming: any): unknown => {
          if (!validLocation()) return;
          if (index >= chain.length) return this.prior?.(incoming);
          if (typeof incoming === "object" && incoming !== null) {
            // Undefined when nothing is behind this handler, so `if (event.next)` reads as "an earlier handler exists".
            incoming.next = index + 1 < chain.length || this.prior ? (passed?: any) => invoke(index + 1, passed ?? incoming) : undefined;
          }
          return run(chain[index], incoming);
        };
        result = invoke(0, event);
      }
    } finally {
      this.root.dispatching--;
    }
    if (player && ran.size > 0) this.root.ran(player, ran);
    if (player) this.root.refresh(player, true);
    else this.root.flush();
    return result;
  }

  private settle(player: Player | undefined, result: unknown, tree?: PlayerTree): unknown {
    if (isScript(result)) {
      if (player) this.root.runScript(player, result, tree);
      return undefined;
    }
    return result;
  }
}

export interface RunicRootOptions {
  registry: Registry;
  services: Host;
}

interface ScopeEntry {
  player: Player;
  store: PlayerStore;
  /** `hostStamp` after the last refresh. */
  stamp?: number;
  /** Lazy trees mounted for this player: they matched no probe or one of their bindings fired. */
  on: Set<PlayerTree>;
  /** The variant each unmounted lazy tree renders as for this player; the default probe when absent. */
  at: Map<PlayerTree, Probe>;
  /** A lazy tree mounted since the last `release` that found the player idle. */
  release?: boolean;
  /** The probe each mounted lazy tree's player fit at their last re-read, if one that `release` can use. */
  fit: Map<PlayerTree, Probe>;
  /** Running scripts that a tree's binding returned, by tree. */
  scripts: Map<PlayerTree, number>;
  /** Trees whose handlers ran since the player was last seen with no modal open: a dialogue may be theirs. */
  held: Set<PlayerTree>;
  /** The trees this player's scope renders, for `treesOf`. */
  trees?: readonly ReactNode[];
  treesOf?: readonly ReactNode[];
}

/** The React fiber fields `stateless` reads. */
interface Fiber {
  tag: number;
  child: Fiber | null;
  sibling: Fiber | null;
  return: Fiber | null;
  memoizedState: any;
}

/**
 * No component under this fiber keeps React state: no class, and no state or reducer hook (a queue
 * with `dispatch`) or ref (`{ current }`). Effects are not state (`useSyncExternalStore` mounts one;
 * Runic's own effect hooks already make a probe eager).
 */
function stateless(top: Fiber): boolean {
  let fiber: Fiber | null = top.child;
  while (fiber) {
    if (fiber.tag === 1) return false; // class component
    if (fiber.tag === 0 || fiber.tag === 11 || fiber.tag === 15) {
      for (let hook = fiber.memoizedState; hook; hook = hook.next) {
        const value = hook.memoizedState;
        if (hook.queue ? typeof hook.queue.dispatch === "function" : value !== null && typeof value === "object" && "current" in value) return false;
      }
    }
    if (fiber.child) fiber = fiber.child;
    else {
      while (fiber && fiber !== top && !fiber.sibling) fiber = fiber.return;
      fiber = fiber && fiber !== top ? fiber.sibling : null;
    }
  }
  return true;
}

/**
 * A player tree as the probe scope rendered it. A tree whose default render only binds (no
 * events, effects, ticks, spawns or interfaces) is lazy: a player mounts it once one of its
 * bindings fires for them, or once their state matches no probe of it. Until then they would
 * render exactly what their probe did. It unmounts again once they fit a probe that keeps no
 * React state and none of its handlers' scripts or dialogues is running (`release`).
 */
export interface PlayerTree {
  readonly element: ReactNode;
  /** Mount order; the handlers of a tree's first mount in a scope sort by it. */
  readonly rank: number;
  /** The default probe (every selector at its fallback), then variants rendered from players' values. */
  readonly probes: Probe[];
  /** The element scopes render: the tree under its `runic-tree` rune (scope.tsx). */
  wrapped?: ReactNode;
}

/**
 * One render of a tree that binds for players without mounting it per player. The default probe
 * reads every selector as its fallback; a variant reads each as the player it was made for did
 * (a finished quest, say), so players in that state share it. A player renders as a probe while
 * every selector it read returns the same value for them and no `usePlayerRef` key it read is set.
 */
export interface Probe {
  readonly tree: PlayerTree;
  /** Its scope's stand-in player, off the map. */
  readonly player: Player;
  /** A variant's selectors read this player while it first renders. */
  template?: Player;
  /** Its `runic-tree` rune mounted. */
  probed: boolean;
  /** It does more than bind (or failed to render): a player in this state mounts the tree. */
  eager: boolean;
  readonly selects: Array<[select: (player: Player, services: Host) => unknown, value: unknown, fallback: unknown]>;
  readonly keys: Set<string>;
  /** Players rendering as this variant. */
  users: number;
  /** Its render keeps no React state (no state or ref hook), so a player who fits it can drop a mounted tree. */
  stateless?: boolean;
  /** A variant's scope element (scope.tsx). */
  element?: ReactNode;
}

/** Variants kept per tree. ponytail: past this a player in a new state mounts the tree; evict by LRU if that shows up. */
const VARIANTS = 4;

/** The value a selector reads for a player, its fallback when it throws (as `useSelect` does). */
function selected(select: (player: Player, services: Host) => unknown, player: Player, services: Host, fallback: unknown): unknown {
  try {
    return select(player, services);
  } catch {
    return fallback;
  }
}

/**
 * A Runic root renders two trees against one script registry: world trees (shared by
 * everyone) and player trees (rendered once per player scope). Rendering is synchronous
 * and only happens when something calls `render`, `refresh` or an op is dispatched, so
 * the seeded replay stays deterministic.
 */
export class RunicRoot {
  private readonly namedLocClaims = new Set<string>();
  readonly registry: Registry;
  readonly services: Host;
  readonly bindings = new Map<string, Binding>();
  private readonly scopes = new Map<number, ScopeEntry>();
  private readonly playerListeners = new Set<() => void>();
  private playersSnapshot: readonly Player[] = [];
  private playersVersion = 0;
  private readonly transient = new Map<number, ReactNode[]>();
  private worldTrees: ReactNode[] = [];
  private playerTrees: ReactNode[] = [];
  private readonly container: Container;
  private readonly fiberRoot: unknown;
  private renderElement: ((root: RunicRoot) => ReactNode) | undefined;
  private rendered = false;
  private readonly unsubscribe: Array<() => void> = [];
  private readonly tickers = new Set<{ current: (tick: number) => void }>();
  private tickRegistration: Registration | undefined;
  /** Set while a reattach mounts a player's trees: their `<npc>` runes adopt the NPCs already there. */
  private adopting: { playerId: number; taken: Set<number>; ground: Map<number, number> } | undefined;
  /** Set while rendering the probe scope; runes register bindings only, no world effects. */
  probePlayer: Player;
  private readonly trees = new Map<ReactNode, PlayerTree>();
  /** Every tree's variants, in creation order. */
  variants: readonly Probe[] = [];
  private rankSeq = 0;
  /** The rune `mountRune` is binding: its tree, probe (in a probe scope) and handler rank. */
  mounting: { tree?: PlayerTree; probe?: Probe; rank: number } | undefined;
  /** Binding handlers running: a tree is not released under its own handler. */
  dispatching = 0;

  constructor(options: RunicRootOptions) {
    this.registry = options.registry;
    this.services = options.services;
    this.container = { kind: "container", root: this };
    this.fiberRoot = reconciler.createContainer(
      this.container,
      LegacyRoot,
      null,
      false,
      null,
      "runic",
      reportError,
      reportError,
      reportError,
      () => undefined,
      null,
    );
    // Off the map, so position checks in initial state read "outside".
    this.probePlayer = {
      id: -1,
      name: "runic-probe",
      position: { x: -1, y: -1, level: -1, worldViewId: -1 },
    } as unknown as Player;
    const login = this.services.events.on("player:login", ({ player }) => {
      this.ensurePlayer(player);
      deliverXpGrants(player, this.services);
      deliverItemRewards(player, this.services);
    });
    const reattach = this.services.events.on("player:reattach", ({ player }) => {
      // The snapshot kept the NPCs this player's trees spawned: the remount adopts them.
      this.adopting = { playerId: player.id, taken: new Set(), ground: new Map() };
      try {
        this.ensurePlayer(player);
      } finally {
        this.adopting = undefined;
      }
    });
    const logout = this.services.events.on("player:logout", ({ playerId }) => {
      this.detachPlayer(playerId);
    });
    this.unsubscribe.push(
      this.onTick({ current: tick => {
        if (tick % 10 === 0) for (const player of this.services.world.players()) {
          deliverXpGrants(player, this.services);
          deliverItemRewards(player, this.services);
        }
      } }),
      () => login.unsubscribe(),
      () => reattach.unsubscribe(),
      () => logout.unsubscribe(),
    );
  }

  /** Provided by scope.tsx: builds the root element from the world and player trees. */
  setRenderer(render: (root: RunicRoot) => ReactNode): void {
    this.renderElement = render;
  }

  get world(): readonly ReactNode[] {
    return this.worldTrees;
  }
  get perPlayer(): readonly ReactNode[] {
    return this.playerTrees;
  }

  /** Mount a tree once, shared by every player (doors, shops, monsters). */
  mountWorld(element: ReactNode): () => void {
    element = keyed(element);
    this.worldTrees = [...this.worldTrees, element];
    this.render();
    return () => {
      this.worldTrees = this.worldTrees.filter((e) => e !== element);
      this.render();
    };
  }

  /** Mount a tree once per player scope (quests, diaries, per-player NPCs); see `PlayerTree` for when. */
  mountPlayer(element: ReactNode): () => void {
    element = keyed(element);
    const tree: PlayerTree = { element, rank: this.nextRank(), probes: [] };
    tree.probes.push(this.newProbe(tree, this.probePlayer));
    this.trees.set(element, tree);
    this.playerTrees = [...this.playerTrees, element];
    this.render();
    // Players already in had it mounted before the probe knew it: they keep it.
    for (const entry of this.scopes.values()) entry.on.add(tree);
    return () => {
      this.trees.delete(element);
      this.variants = this.variants.filter((probe) => probe.tree !== tree);
      this.playerTrees = this.playerTrees.filter((e) => e !== element);
      this.render();
    };
  }

  private probeSeq = 1;

  private newProbe(tree: PlayerTree, player: Player, template?: Player): Probe {
    return { tree, player, template, probed: false, eager: false, selects: [], keys: new Set(), users: 0 };
  }

  tree(element: ReactNode): PlayerTree {
    return this.trees.get(element)!;
  }

  nextRank(): number {
    return ++this.rankSeq;
  }

  private isLazy(tree: PlayerTree): boolean {
    const probe = tree.probes[0];
    return probe.probed && !probe.eager;
  }

  /** The player trees mounted in this player's scope, in mount order. */
  treesOf(player: Player): readonly ReactNode[] {
    const entry = this.scopes.get(player.id);
    if (!entry) return this.playerTrees;
    if (entry.treesOf !== this.playerTrees) {
      entry.trees = this.playerTrees.filter((e) => {
        const tree = this.trees.get(e);
        return !tree || !this.isLazy(tree) || entry.on.has(tree);
      });
      entry.treesOf = this.playerTrees;
    }
    return entry.trees!;
  }

  /** Mount these lazy trees in the player's scope. */
  activate(player: Player, trees: Iterable<PlayerTree>): void {
    const entry = this.scopes.get(player.id);
    if (!entry) return;
    let added = false;
    for (const tree of trees) {
      if (!this.isLazy(tree) || entry.on.has(tree) || this.trees.get(tree.element) !== tree) continue;
      entry.on.add(tree);
      this.assign(entry, tree, undefined);
      added = true;
    }
    if (!added) return;
    entry.release = true;
    entry.treesOf = undefined;
    this.publishPlayers();
  }

  /** Unmounted lazy trees that fired one of these probes' bindings: those the player renders as that probe. */
  private fired(entry: ScopeEntry, probes: Iterable<Probe>): PlayerTree[] {
    const trees: PlayerTree[] = [];
    for (const probe of probes) {
      const tree = probe.tree;
      if (!entry.on.has(tree) && (entry.at.get(tree) ?? tree.probes[0]) === probe) {
        trees.push(tree);
        // rematch may have selected an eager variant after the event changed
        // the player's state. The default probe's binding still fired, but it
        // cannot justify releasing the newly materialized tree without a read.
        if (this.releasable(probe) && this.fits(probe, entry.player)) entry.fit.set(tree, probe);
        else entry.fit.delete(tree);
      }
    }
    return trees;
  }

  /** The player reads as this probe did: every selector it read returns the same value, no key it read is set. */
  private fits(probe: Probe, player: Player): boolean {
    for (const [select, value, fallback] of probe.selects) {
      if (!Object.is(selected(select, player, this.services, fallback), value)) return false;
    }
    for (const key of probe.keys) if (player.state.has(key)) return false;
    return true;
  }

  private assign(entry: ScopeEntry, tree: PlayerTree, probe: Probe | undefined): void {
    const was = entry.at.get(tree);
    if (was === probe) return;
    if (was) was.users--;
    if (probe && probe !== tree.probes[0]) {
      probe.users++;
      entry.at.set(tree, probe);
    } else entry.at.delete(tree);
  }

  /**
   * Re-match the player's unmounted lazy trees to a probe and return those to mount: the ones
   * whose probe for this state does more than bind. A player in a state no probe has gets a new
   * variant rendered from their values, up to `VARIANTS` a tree (replacing one nobody renders as).
   */
  private rematch(entry: ScopeEntry): PlayerTree[] {
    const player = entry.player;
    const mount: PlayerTree[] = [];
    const made: Probe[] = [];
    for (const tree of this.trees.values()) {
      if (!this.isLazy(tree) || entry.on.has(tree)) continue;
      const current = entry.at.get(tree) ?? tree.probes[0];
      if (this.fits(current, player)) continue;
      const probe = tree.probes.find((p) => p !== current && this.fits(p, player));
      this.assign(entry, tree, probe && !probe.eager ? probe : undefined);
      if (probe) {
        if (probe.eager) mount.push(tree);
        continue;
      }
      if (tree.probes.length > VARIANTS) {
        const spare = tree.probes.findIndex((p, i) => i > 0 && p.users === 0);
        if (spare < 0) {
          mount.push(tree);
          continue;
        }
        const [gone] = tree.probes.splice(spare, 1);
        this.variants = this.variants.filter((p) => p !== gone);
      }
      const variant = this.newProbe(tree, { ...this.probePlayer, id: -1 - this.probeSeq++ } as Player, player);
      tree.probes.push(variant);
      made.push(variant);
    }
    if (made.length > 0) {
      // Render the new variants now: whether they only bind decides whether this player mounts.
      this.variants = [...this.variants, ...made];
      this.publishPlayers();
      for (const variant of made) {
        variant.template = undefined;
        variant.eager ||= !variant.probed;
        if (!variant.eager && this.fits(variant, player)) this.assign(entry, variant.tree, variant);
        else mount.push(variant.tree);
      }
    }
    return mount;
  }

  private modalOpen(player: Player): boolean {
    const interfaces = this.services.interfaces;
    return interfaces?.currentModal(player) != null || interfaces?.currentChatboxModal(player) != null;
  }

  /** These trees' handlers ran for the player: a modal open after them may be their dialogue. */
  ran(player: Player, trees: Set<PlayerTree>): void {
    const entry = this.scopes.get(player.id);
    if (entry) for (const tree of trees) entry.held.add(tree);
  }

  /**
   * Unmount the player's lazy trees that render as a probe again (KIT-19): one that only binds and
   * keeps no React state. Not under a running handler, nor while a script or a modal (a dialogue)
   * one of its handlers started may still be running.
   */
  private release(entry: ScopeEntry, reread: boolean): void {
    if (this.dispatching > 0) return;
    const player = entry.player;
    const idle: Array<[PlayerTree, Probe]> = [];
    let modal: boolean | undefined;
    let busy = false;
    for (const tree of entry.on) {
      if (!this.isLazy(tree)) continue;
      // Without a re-read the player still fits what they last did.
      if (reread) {
        const probe = tree.probes.find((p) => this.releasable(p) && this.fits(p, player));
        if (probe) entry.fit.set(tree, probe);
        else entry.fit.delete(tree);
      }
      const probe = entry.fit.get(tree);
      if (!probe) continue;
      if (entry.held.has(tree) && (modal ??= this.modalOpen(player))) busy = true;
      else if (entry.scripts.has(tree)) busy = true;
      else idle.push([tree, probe]);
    }
    if (modal === false) entry.held.clear();
    entry.release = busy;
    if (idle.length === 0) return;
    for (const [tree, probe] of idle) {
      entry.on.delete(tree);
      entry.fit.delete(tree);
      this.assign(entry, tree, probe);
    }
    entry.treesOf = undefined;
    this.publishPlayers();
  }

  private releasable(probe: Probe): boolean {
    return probe.probed && !probe.eager && probe.stateless === true;
  }

  /** `runScript`, counted against the tree whose handler returned it while it runs. */
  runScript(player: Player, script: Script, tree?: PlayerTree): void {
    const entry = this.scopes.get(player.id);
    if (!entry || !tree) return runScript(player, script);
    const { scripts } = entry;
    scripts.set(tree, (scripts.get(tree) ?? 0) + 1);
    let done = false;
    let task: ScriptTask | undefined;
    // As `scripts.run`: it ends when the generator finishes or the task is terminated.
    const end = () => {
      if (done) return;
      done = true;
      if (task) task.onTerminate = null;
      const left = scripts.get(tree)! - 1;
      if (left > 0) scripts.set(tree, left);
      else scripts.delete(tree);
    };
    task = player.queue.run((function* () {
      try {
        return yield* script;
      } finally {
        end();
      }
    })(), "standard");
    if (task && !done) task.onTerminate = end;
  }

  render(): void {
    if (!this.renderElement) return;
    this.rendered = true;
    reconciler.updateContainerSync(
      this.renderElement(this),
      this.fiberRoot as any,
      null,
      null,
    );
    this.flush();
  }

  flush(): void {
    reconciler.flushSyncWork();
    reconciler.flushPassiveEffects();
    drainMicrotasks();
  }

  unmount(): void {
    reconciler.updateContainerSync(null, this.fiberRoot as any, null, null);
    this.flush();
    this.worldTick?.unregister();
    for (const off of this.unsubscribe) off();
  }

  /** `useTick`: every mounted callback runs from one engine tick handler, in mount order, and
   *  the root flushes once after them (a handler per component cost a sandbox call and a flush
   *  each). A throwing callback is reported and the rest still run. */
  onTick(callback: { current: (tick: number) => void }): () => void {
    this.tickers.add(callback);
    this.tickRegistration ??= this.registry.registerTickHandler(({ tick }) => {
      for (const t of [...this.tickers]) {
        try {
          t.current(tick);
        } catch (error) {
          logger.error("[runic] tick handler", describeError(error));
        }
      }
      this.flush();
    });
    return () => {
      this.tickers.delete(callback);
      if (this.tickers.size === 0) {
        this.tickRegistration?.unregister();
        this.tickRegistration = undefined;
      }
    };
  }

  private readonly playerEvents = new Map<string, { off: () => void; scopes: Map<number, Set<{ current: AnyHandler }>> }>();

  /** `useEvent` in a player scope: one bus subscription per (event, priority) for every scope. An
   *  explicit `players` audience selects scopes once (empty means none); otherwise a singular
   *  subject (`player`, `playerId` or legacy `killerPlayerId`) selects one scope. */
  onPlayerEvent(event: string, priority: number | undefined, player: Player, handler: { current: AnyHandler }): () => void {
    const key = `${event}#${priority ?? ""}`;
    let entry = this.playerEvents.get(key);
    if (!entry) {
      const scopes = new Map<number, Set<{ current: AnyHandler }>>();
      const run = (set: Set<{ current: AnyHandler }> | undefined, payload: unknown) => {
        for (const h of [...(set ?? [])]) h.current(payload);
      };
      const subscription = this.services.events.on(event as any, (payload: any) => {
        if (Array.isArray(payload?.players)) {
          // Capture identities before any handler can detach/recreate another scope.
          const audience = new Map<number, string>(payload.players.map((p: Player) => [p.id,p.sessionIdentity]));
          for (const [id, session] of audience) {
            if (this.scopes.get(id)?.player.sessionIdentity === session) run(scopes.get(id),payload);
          }
          return;
        }
        const subject = payload?.player?.id ?? payload?.playerId ?? payload?.killerPlayerId;
        if (typeof subject === "number") run(scopes.get(subject), payload);
        else for (const set of [...scopes.values()]) run(set, payload);
      }, priority);
      entry = { off: () => subscription.unsubscribe(), scopes };
      this.playerEvents.set(key, entry);
    }
    const { scopes } = entry;
    const set = scopes.get(player.id) ?? new Set();
    scopes.set(player.id, set.add(handler));
    return () => {
      set.delete(handler);
      if (set.size === 0 && scopes.get(player.id) === set) scopes.delete(player.id);
      if (scopes.size === 0 && this.playerEvents.get(key) === entry) {
        entry!.off();
        this.playerEvents.delete(key);
      }
    };
  }

  // ── player scopes ─────────────────────────────────────────────────────

  subscribePlayers = (listener: () => void): (() => void) => {
    this.playerListeners.add(listener);
    return () => {
      this.playerListeners.delete(listener);
    };
  };

  getPlayers = (): readonly Player[] => this.playersSnapshot;
  getPlayersVersion = (): number => this.playersVersion;

  /** Per-player trees mounted for a while, such as an open interface. */
  transientFor(player: Player): readonly ReactNode[] {
    return this.transient.get(player.id) ?? NONE;
  }

  private readonly scopeElements = new Map<number, { player: Player; trees: readonly ReactNode[]; transient: readonly ReactNode[]; element: ReactNode }>();

  /** A player's scope element, reused while its player and trees are the same, so React skips the
   *  scopes a login or logout did not touch instead of re-rendering every player's. */
  scopeElement(player: Player, make: (trees: readonly ReactNode[]) => ReactNode): ReactNode {
    const trees = this.treesOf(player);
    const transient = this.transientFor(player);
    const cached = this.scopeElements.get(player.id);
    if (cached?.player === player && cached.trees === trees && cached.transient === transient) return cached.element;
    const element = make(trees);
    this.scopeElements.set(player.id, { player, trees, transient, element });
    return element;
  }

  /** Mount a tree inside one player's scope until the returned function is called. */
  openFor(player: Player, element: ReactNode): () => void {
    this.ensurePlayer(player);
    element = keyed(element);
    this.transient.set(player.id, [...this.transientFor(player), element]);
    this.publishPlayers();
    return () => {
      const remaining = this.transientFor(player).filter((e) => e !== element);
      if (remaining.length === 0) this.transient.delete(player.id);
      else this.transient.set(player.id, remaining);
      this.publishPlayers();
    };
  }

  store(player: Player): PlayerStore {
    return this.scopes.get(player.id)?.store ?? new PlayerStore(player);
  }

  hasPlayer(player: Player): boolean {
    return this.scopes.get(player.id)?.player === player;
  }

  /** Mount the player's scope if it is not mounted yet (login, or the first op from them). */
  ensurePlayer(player: Player): void {
    const existing = this.scopes.get(player.id);
    if (existing?.player === player) return;
    if (existing) this.detachPlayer(player.id);
    const entry: ScopeEntry = { player, store: new PlayerStore(player), on: new Set(), at: new Map(), fit: new Map(), scripts: new Map(), held: new Set() };
    sharedReads(() => {
      for (const tree of this.rematch(entry)) entry.on.add(tree);
    });
    this.scopes.set(player.id, entry);
    this.publishPlayers();
  }

  detachPlayer(playerId: number): void {
    const entry = this.scopes.get(playerId);
    if (!entry) return;
    for (const probe of entry.at.values()) probe.users--;
    this.scopes.delete(playerId);
    this.transient.delete(playerId);
    this.scopeElements.delete(playerId);
    this.publishPlayers();
  }

  private publishPlayers(): void {
    this.playersSnapshot = [...this.scopes.values()].map(
      (entry) => entry.player,
    );
    this.playersVersion++;
    for (const listener of [...this.playerListeners]) listener();
    // A root used only through openFor or ensurePlayer has nothing listening yet.
    if (this.rendered) this.flush();
    else this.render();
  }

  private readonly worldListeners = new Set<() => void>();
  private worldTick?: Registration;

  subscribeWorld = (listener: () => void): (() => void) => {
    this.worldListeners.add(listener);
    // The pack loads before an epoch's snapshot is restored: re-read world state hooks every tick.
    this.worldTick ??= this.registry.registerTickHandler(() => this.notifyWorld());
    return () => {
      this.worldListeners.delete(listener);
    };
  };

  /** Re-read `world.state` hooks and commit synchronously. */
  notifyWorld(): void {
    sharedReads(() => {
      for (const listener of [...this.worldListeners]) listener();
    });
    this.flush();
  }

  /** Re-read a player's state into their scope and commit synchronously. `ifChanged` skips the
   *  re-read when no engine entry or host write happened since the last one (a handler that only read).
   *  `mount` are lazy trees to mount for them first (a binding of theirs is about to run). */
  refresh(player: Player, ifChanged = false, mount?: Iterable<Probe>): void {
    const entry = this.scopes.get(player.id);
    const stamp = hostStamp(this.services);
    const skip = ifChanged && stamp !== undefined && entry?.stamp === stamp;
    if (skip && !mount && !entry?.release) {
      this.flush();
      return;
    }
    // The commit only writes through host calls, which end the shared reads.
    sharedReads(() => {
      if (entry) {
        // A dispatch from a player with no modal open: the dialogues of earlier handlers are over.
        if (mount && entry.held.size > 0 && !this.modalOpen(player)) entry.held.clear();
        const trees = skip ? [] : this.rematch(entry);
        this.activate(player, mount ? [...this.fired(entry, mount), ...trees] : trees);
        // Before a dispatch the tree it mounted must stay for its handler.
        if (!mount && (!skip || entry.release)) this.release(entry, !skip);
      }
      if (!skip) entry?.store.notify();
      this.flush();
    });
    if (entry && !skip) entry.stamp = hostStamp(this.services);
  }

  // ── bindings ──────────────────────────────────────────────────────────

  private binding(
    key: string,
    register: (dispatch: AnyHandler) => Registration,
    lookupPrior: () => AnyHandler | undefined,
    playerOf: (event: any) => Player | undefined,
    overwrites = false,
    stackAll = false,
    playerless?: { value: unknown },
  ): Binding {
    let binding = this.bindings.get(key);
    if (!binding) {
      binding = new Binding(this, key, register, lookupPrior, playerOf, overwrites, stackAll, playerless);
      this.bindings.set(key, binding);
    }
    return binding;
  }

  /** The handler a key resolved to before Runic bound it (for wrap-and-delegate). */
  prior(key: string): AnyHandler | undefined {
    return this.bindings.get(key)?.prior;
  }

  priorLocOp(locId: number, option?: string): AnyHandler | undefined {
    return this.prior(`loc:${locId}#${norm(option)}`);
  }

  /** Rendering/earlier handlers can replace geometry after native queue validation. */
  validLocationEvent(event: any): boolean {
    const target = event.target ?? event;
    if (target.sourceKey === undefined) return true;
    if (typeof target.locationIdentity !== "string" || !event.player) return false;
    const live = this.services.locs.livePlacement(event.player, target.tile, target.level, target.locId, target.sourceKey);
    return live?.identity === target.locationIdentity;
  }

  bindLocOp(
    player: Player | undefined,
    locId: number,
    option: string | undefined,
    handler: AnyHandler,
    selector?: (event: any) => boolean,
  ): () => void {
    const key = `loc:${locId}#${norm(option)}`;
    if (locId === ANY_LOC_ID) {
      return this.binding(
        key,
        (dispatch) => this.registry.registerLocAction(option ?? "", dispatch),
        () => undefined,
        (e) => e.player,
      ).set(player, handler, selector);
    }
    return this.binding(
      key,
      (dispatch) => this.registry.registerLocInteraction(locId, dispatch, option),
      () => this.registry.findLocInteraction?.(locId, option),
      (e) => e.player,
    ).set(player, handler, selector);
  }

  bindItemOnLoc(
    player: Player | undefined,
    itemId: number,
    locId: number,
    handler: AnyHandler,
    selector?: (event: any) => boolean,
  ): () => void {
    return this.binding(
      `itemOnLoc:${itemId}#${locId}`,
      (dispatch) => this.registry.registerItemOnLoc(itemId, locId, dispatch),
      () => this.registry.findItemOnLoc?.(itemId, locId),
      (e) => e.player,
    ).set(player, handler, selector);
  }

  bindNpcOp(
    player: Player | undefined,
    npcId: number,
    option: string | undefined,
    handler: AnyHandler,
  ): () => void {
    if (npcId === ANY_NPC_ID) {
      return this.binding(
        `npc:${npcId}#${norm(option)}`,
        (dispatch) => this.registry.registerNpcAction(option ?? "", dispatch),
        () => this.registry.findNpcAction?.(option),
        (e) => e.player,
      ).set(player, handler);
    }
    return this.binding(
      `npc:${npcId}#${norm(option)}`,
      (dispatch) => this.registry.registerNpcInteraction(npcId, dispatch, option),
      () => this.registry.findNpcInteractionDirect?.(npcId, option),
      (e) => e.player,
    ).set(player, handler);
  }

  bindItemOnNpc(
    player: Player | undefined,
    itemId: number,
    npcId: number,
    handler: AnyHandler,
  ): () => void {
    return this.binding(
      `itemOnNpc:${itemId}#${npcId}`,
      (dispatch) => this.registry.registerItemOnNpc(itemId, npcId, dispatch),
      () => this.registry.findItemOnNpc?.(itemId, npcId),
      (e) => e.player,
    ).set(player, handler);
  }

  bindNpcPreDeath(
    player: Player | undefined,
    npcId: number,
    handler: AnyHandler,
  ): () => void {
    return this.binding(
      `npcPreDeath:${npcId}`,
      (dispatch) => this.registry.registerNpcPreDeath(npcId, dispatch),
      () => this.registry.findNpcPreDeath?.(npcId),
      (e) => e.killer,
      false,
      false,
      { value: NpcPreDeathDecision.Allow },
    ).set(player, handler);
  }

  bindNpcAttack(
    player: Player | undefined,
    npcId: number,
    handler: AnyHandler,
  ): () => void {
    return this.binding(
      `npcAttack:${npcId}`,
      (dispatch) => this.registry.registerNpcAttack(npcId, dispatch),
      () => this.registry.findNpcAttack?.(npcId),
      (e) => e.target,
    ).set(player, handler);
  }

  bindNpcMagicHit(
    player: Player | undefined,
    npcId: number,
    handler: AnyHandler,
  ): () => void {
    return this.binding(
      `npcMagicHit:${npcId}`,
      (dispatch) => this.registry.registerNpcMagicHit(npcId, dispatch),
      () => this.registry.findNpcMagicHit?.(npcId),
      (e) => e.player,
    ).set(player, handler);
  }

  bindItemOp(
    player: Player | undefined,
    itemId: number,
    option: string | undefined,
    handler: AnyHandler,
  ): () => void {
    return this.binding(
      `item:${itemId}#${norm(option)}`,
      (dispatch) => this.registry.registerItemAction(itemId, dispatch, option),
      () => this.registry.findItemAction?.(itemId, option),
      (e) => e.player,
    ).set(player, handler);
  }

  bindWornOp(
    player: Player | undefined,
    itemId: number,
    option: string | undefined,
    handler: AnyHandler,
  ): () => void {
    if (itemId === ANY_ITEM_ID) {
      return this.binding(
        `worn:${itemId}#${norm(option)}`,
        (dispatch) => this.registry.registerEquipmentOption(option ?? "", dispatch),
        () => undefined,
        (e) => e.player,
      ).set(player, handler);
    }
    return this.binding(
      `worn:${itemId}#${norm(option)}`,
      (dispatch) =>
        this.registry.registerEquipmentAction(itemId, dispatch, option),
      () => this.registry.findEquipmentAction?.(itemId, option),
      (e) => e.player,
    ).set(player, handler);
  }

  bindItemOnPlayer(player: Player | undefined, itemId: number, option: string | undefined, handler: AnyHandler): () => void {
    return this.binding(
      `itemOnPlayer:${itemId}#${norm(option)}`,
      (dispatch) => this.registry.registerItemOnPlayer(itemId, dispatch, option),
      () => this.registry.findItemOnPlayer?.(itemId, option),
      (e) => e.player,
    ).set(player, handler);
  }

  bindItemOnGround(player: Player | undefined, itemId: number, targetId: number, handler: AnyHandler): () => void {
    return this.binding(
      `itemOnGround:${itemId}#${targetId}`,
      (dispatch) => this.registry.registerItemOnGround(itemId, targetId, dispatch),
      () => this.registry.findItemOnGround?.(itemId, targetId),
      (e) => e.player,
    ).set(player, handler);
  }

  bindGroundItemOp(player: Player | undefined, itemId: number, option: string | undefined, handler: AnyHandler): () => void {
    return this.binding(
      `obj:${itemId}#${norm(option)}`,
      (dispatch) => this.registry.registerGroundItemInteraction(itemId, dispatch, option),
      () => this.registry.findGroundItemInteraction?.(itemId, option),
      (e) => e.player,
    ).set(player, handler);
  }

  bindAction(player: Player | undefined, kind: string, handler: AnyHandler): () => void {
    return this.binding(
      `action:${kind}`,
      (dispatch) => this.registry.registerActionHandler(kind, dispatch),
      () => this.registry.findActionHandler?.(kind),
      (ctx) => ctx.player,
      true,
    ).set(player, handler);
  }

  bindWidgetAction(player: Player | undefined, widgetId: number | undefined, opId: number | undefined, option: string | undefined, handler: AnyHandler): () => void {
    return this.binding(
      `widget:${widgetId ?? "*"}#${opId ?? "*"}#${norm(option)}`,
      (dispatch) => this.registry.registerWidgetAction({ widgetId, opId, option, handler: dispatch }),
      () => undefined,
      (e) => e.player,
      false,
      true,
    ).set(player, handler);
  }

  bindRegion(player: Player | undefined, regionId: number, handlers: { enter?: AnyHandler; leave?: AnyHandler }): () => void {
    const run = (event: any) => (event.type === "enter" ? handlers.enter : handlers.leave)?.(event);
    return this.binding(
      `region:${regionId}#${player ? "p" : "w"}`,
      (dispatch) => this.registry.registerRegionHandler(regionId, dispatch),
      () => undefined,
      (e) => e.player,
    ).set(player, run);
  }

  bindDrag(player: Player | undefined, group: number, handler: AnyHandler): () => void {
    return this.binding(
      `drag:${group}`,
      (dispatch) => this.registry.registerDragHandler(group, dispatch),
      () => this.registry.findDragHandler?.(group),
      (e) => e.player,
      true,
    ).set(player, handler);
  }

  bindItemOnItem(
    player: Player | undefined,
    itemId: number,
    targetId: number,
    handler: AnyHandler,
  ): () => void {
    return this.binding(
      `itemOnItem:${itemId}#${targetId}`,
      (dispatch) =>
        this.registry.registerItemOnItem(itemId, targetId, dispatch),
      () => this.registry.findItemOnItem?.(itemId, targetId),
      (e) => e.player,
    ).set(player, handler);
  }

  bindZone(
    player: Player | undefined,
    zoneId: string,
    definition: Parameters<Registry["registerZone"]>[0],
    handlers: Record<"enter" | "exit" | "step", AnyHandler | undefined>,
  ): () => void {
    const offs: Array<() => void> = [];
    for (const type of ["enter", "exit", "step"] as const) {
      const handler = handlers[type];
      if (!handler) continue;
      offs.push(
        this.binding(
          `zone:${zoneId}#${type}`,
          (dispatch) =>
            this.registry.registerZone(definition, { [type]: dispatch }),
          () => this.registry.findZoneHandler?.(zoneId, type),
          (e) => e.player,
        ).set(player, handler),
      );
    }
    return () => {
      for (const off of offs) off();
    };
  }

  bindButton(player: Player | undefined, group: number, component: number, handler: AnyHandler): () => void {
    return this.binding(
      `button:${group}:${component}`,
      (dispatch) => this.registry.onButton(group, component, dispatch),
      () => this.registry.findButton?.(group, component),
      (e) => e.player,
      true,
    ).set(player, handler);
  }

  bindCommand(
    player: Player | undefined,
    name: string,
    handler: AnyHandler,
    rank?: Rank,
  ): () => void {
    return this.binding(
      `command:${norm(name)}`,
      (dispatch) => this.registry.registerCommand(name, dispatch, rank),
      () => this.registry.findCommand?.(name),
      (e) => e.player,
      true,
    ).set(player, handler);
  }

  // ── rune mount / unmount ──────────────────────────────────────────────

  /** A hydrated loc whose `id` prop changed swaps the loc in the world (or for the scope's player). */
  updateRune(instance: RuneInstance, prev: Record<string, any>, next: Record<string, any>): void {
    if (instance.kind !== "loc" || !next.hydrate || prev.id === next.id || !next.at) return;
    const scope = scopeOf(instance);
    if (scope?.props.probe) return;
    const player: Player | undefined = scope?.props.player;
    const at: Tile = next.at;
    const tile = { x: at.x, y: at.y };
    if (player) this.services.locs.sendChangeToPlayer(player, prev.id, next.id, tile, at.level);
    else this.services.locs.emitChange(prev.id, next.id, tile, at.level, { newRotation: next.rotation });
  }

  mountRune(instance: RuneInstance, fiber?: Fiber): void {
    if (instance.mounted) return;
    const host = instance.kind === "runic-tree" ? instance : nearest(instance, "runic-tree");
    const tree: PlayerTree | undefined = host?.props.tree;
    const scope = scopeOf(instance);
    const probe: Probe | undefined = tree && scope?.props.probe ? (scope.props.variant ?? tree.probes[0]) : undefined;
    // A rune mounting with its tree (the tree's rune commits after its children) ranks as the tree.
    this.mounting = { tree, probe, rank: tree && !host!.mounted ? tree.rank : this.nextRank() };
    try {
      this.mountRuneNow(instance, probe);
      if (probe && instance.kind === "runic-tree" && fiber) probe.stateless = stateless(fiber);
    } finally {
      this.mounting = undefined;
    }
  }

  private mountRuneNow(instance: RuneInstance, treeProbe: Probe | undefined): void {
    instance.mounted = true;
    const scope = scopeOf(instance);
    const player: Player | undefined = scope?.props.player;
    const probe = scope?.props.probe === true;
    const props = instance.props;
    if (treeProbe) {
      const k = instance.kind;
      if (k === "interface" || (k === "obj" && props.at) || ((k === "npc" || k === "loc") && props.at && !props.hydrate)) treeProbe.eager = true;
      if (k === "runic-tree") treeProbe.probed = true;
    }
    const add = (off: () => void) => instance.cleanups.push(off);
    // Bound handlers read the rune's current props at dispatch time, so a re-render that only
    // swaps closures leaves the binding (and its place in the handler chain) untouched.
    const live = (...path: string[]): AnyHandler => (event: any) => {
      let fn: any = instance.props;
      for (const key of path) fn = fn?.[key];
      return typeof fn === "function" ? fn(event) : undefined;
    };
    const spreadItemOn = (
      itemOn: ItemOn<any> | undefined,
      path: string[],
      bind: (itemId: number, handler: OpHandler<any>) => () => void,
    ) => {
      if (!itemOn) return;
      if (typeof itemOn === "function") add(bind(ANY_ITEM_ID, live(...path)));
      else for (const itemId of Object.keys(itemOn)) add(bind(Number(itemId), live(...path, itemId)));
    };
    switch (instance.kind) {
      case "runic-scope":
      case "runic-tree":
        return;
      case "loc": {
        if (props.sourceKey !== undefined && (props.hydrate || !props.at))
          throw new Error("Named shared locations require a spawned placement");
        const sourceWorld = props.worldView ?? player?.position.worldViewId ?? -1;
        const selector = props.sourceKey === undefined ? undefined : (event: any) => {
          const target = event.target ?? event;
          return target.sourceKey === props.sourceKey && target.level === props.at?.level &&
            (event.player?.position.worldViewId ?? -1) === sourceWorld;
        };
        for (const option of Object.keys(props.ops ?? {}))
          add(this.bindLocOp(player, props.id, option, live("ops", option), selector));
        spreadItemOn(props.itemOn, ["itemOn"], (itemId, handler) =>
          this.bindItemOnLoc(player, itemId, props.id, handler, selector),
        );
        if (!props.hydrate && !probe && props.at)
          add(this.spawnLoc(player, props));
        return;
      }
      case "npc": {
        for (const option of Object.keys(props.ops ?? {}))
          add(this.bindNpcOp(player, props.id, option, live("ops", option)));
        spreadItemOn(props.itemOn, ["itemOn"], (itemId, handler) =>
          this.bindItemOnNpc(player, itemId, props.id, handler),
        );
        if (props.onPreDeath)
          add(this.bindNpcPreDeath(player, props.id, live("onPreDeath")));
        if (props.onAttack)
          add(this.bindNpcAttack(player, props.id, live("onAttack")));
        if (props.onMagicHit)
          add(this.bindNpcMagicHit(player, props.id, live("onMagicHit")));
        if (!props.hydrate && !probe && props.at)
          add(this.spawnNpc(instance, player, props));
        return;
      }
      case "item": {
        const ids: number[] = Array.isArray(props.id) ? props.id : [props.id];
        for (const id of ids) {
          for (const option of Object.keys(props.ops ?? {}))
            add(this.bindItemOp(player, id, option, live("ops", option)));
          for (const option of Object.keys(props.worn ?? {}))
            add(this.bindWornOp(player, id, option, live("worn", option)));
          spreadItemOn(props.on?.item, ["on", "item"], (target, handler) =>
            this.bindItemOnItem(player, id, target, handler),
          );
          spreadItemOn(props.on?.loc, ["on", "loc"], (locId, handler) =>
            this.bindItemOnLoc(player, id, locId === ANY_ITEM_ID ? -1 : locId, handler),
          );
          spreadItemOn(props.on?.npc, ["on", "npc"], (npcId, handler) =>
            this.bindItemOnNpc(player, id, npcId === ANY_ITEM_ID ? -1 : npcId, handler),
          );
          spreadItemOn(props.on?.ground, ["on", "ground"], (target, handler) => this.bindItemOnGround(player, id, target, handler));
          const onPlayer = props.on?.player;
          if (typeof onPlayer === "function") add(this.bindItemOnPlayer(player, id, undefined, live("on", "player")));
          else for (const option of Object.keys(onPlayer ?? {})) add(this.bindItemOnPlayer(player, id, option, live("on", "player", option)));
        }
        return;
      }
      case "obj": {
        const ids: number[] = Array.isArray(props.id) ? props.id : [props.id];
        for (const id of ids) for (const option of Object.keys(props.ops ?? {})) add(this.bindGroundItemOp(player, id, option, live("ops", option)));
        if (props.at && !probe) {
          const at: Tile = props.at;
          const spawned = this.adoptGround(player, ids[0], props) ?? this.services.groundItems.spawn(ids[0], props.quantity ?? 1, at, {
            ownerId: player?.id, privateTicks: props.private, durationTicks: props.duration, worldViewId: player?.position.worldViewId,
          });
          if (spawned) add(() => { this.services.groundItems.remove(spawned.stackId, spawned.quantity); });
        }
        return;
      }
      case "action":
        add(this.bindAction(player, props.kind, live("run")));
        return;
      case "widget":
        add(this.bindWidgetAction(player, props.id, props.op, props.option, live("run")));
        return;
      case "ifbutton":
        add(this.bindButton(player, props.group, props.at, live("run")));
        return;
      case "region":
        add(this.bindRegion(player, props.id, { enter: props.onEnter && live("onEnter"), leave: props.onLeave && live("onLeave") }));
        return;
      case "drag":
        add(this.bindDrag(player, props.group, live("run")));
        return;
      case "zone": {
        const b = props.bounds;
        const id: string =
          props.id ?? `runic:${b.minX},${b.minY},${b.maxX},${b.maxY}`;
        add(
          this.bindZone(
            player,
            id,
            {
              id,
              minX: b.minX,
              maxX: b.maxX,
              minY: b.minY,
              maxY: b.maxY,
              levels: props.levels,
              worldViewIds: props.worldViews,
              trackTraversal: props.trackTraversal,
            },
            { enter: props.onEnter && live("onEnter"), exit: props.onExit && live("onExit"), step: props.onStep && live("onStep") },
          ),
        );
        return;
      }
      case "command":
        add(this.bindCommand(player, props.name, live("run"), props.rank));
        return;
      case "interface":
        if (player && !probe) add(this.openInterface(player, instance));
        return;
      case "component": {
        const iface = nearest(instance, "interface");
        if (!iface) throw new Error("<component> must be inside an <interface>");
        if (props.onButton) add(this.bindButton(player, iface.props.group, props.at, live("onButton")));
        if (player && iface.open?.live) this.emitComponent(player, iface.props.group, props);
        return;
      }
      case "clientscript": {
        const iface = nearest(instance, "interface");
        if (!iface) throw new Error("<clientscript> must be inside an <interface>");
        // Scripts present at open go inline with the open; later ones run when they mount.
        if (player && iface.open?.live) this.runClientScript(player, props);
        return;
      }
    }
  }

  /**
   * An interface rune changed: a new group, slot or type reopens it; anything else becomes
   * only the sends for what changed. Returns false when the rune has to remount instead.
   */
  updateInterfaceRune(instance: RuneInstance, prev: Record<string, any>, next: Record<string, any>): boolean {
    const player: Player | undefined = scopeOf(instance)?.props.player;
    const iface = instance.kind === "interface" ? instance : nearest(instance, "interface");
    const live = player !== undefined && iface?.open?.live === true;
    if (instance.kind === "interface") {
      if (prev.group !== next.group) {
        // React retains children when only their parent's group changes. Their
        // button registrations include that group, even when their props match.
        const components = descendants(instance, "component");
        for (const child of components) this.unmountRune(child);
        this.unmountRune(instance);
        instance.props = next;
        for (const child of components) this.mountRune(child);
        this.mountRune(instance);
        return true;
      }
      if (prev.slot !== next.slot || prev.type !== next.type) return false;
      instance.props = next;
      if (!live) return true;
      const vars = this.services.vars;
      for (const [id, value] of changed(prev.varps, next.varps)) vars.queueVarp(player.id, id, value);
      for (const [id, value] of changed(prev.varbits, next.varbits)) vars.queueVarbit(player.id, id, value);
      const was = new Set<number>(prev.hidden ?? []), now = new Set<number>(next.hidden ?? []);
      for (const uid of new Set([...was, ...now]))
        if (was.has(uid) !== now.has(uid)) this.queue(player, { action: "set_hidden", uid, hidden: now.has(uid) });
      return true;
    }
    if (instance.kind === "clientscript") {
      instance.props = next;
      const deps = (p: Record<string, any>) => p.deps ?? p.args;
      if (live && (prev.id !== next.id || !sameShape(deps(prev), deps(next)))) this.runClientScript(player, next);
      return true;
    }
    // A component: rebind its button only when the button itself moved.
    if (prev.at !== next.at || !prev.onButton !== !next.onButton) return false;
    instance.props = next;
    if (live) this.emitComponent(player, iface!.props.group, next, prev);
    return true;
  }

  private queue(player: Player, event: WidgetAction): void {
    this.services.interfaces.queueWidgetEvent(player.id, event);
  }

  private runClientScript(player: Player, props: Record<string, any>): void {
    this.queue(player, { action: "run_script", scriptId: props.id, args: [...(props.args ?? [])] });
  }

  /** The component's sends, or with `prev` only the ones whose prop changed. */
  private emitComponent(player: Player, group: number, props: Record<string, any>, prev?: Record<string, any>): void {
    const uid = (group << 16) | props.at;
    const differs = (key: string) => !prev || !sameShape(prev[key], props[key]);
    const queue = (event: WidgetAction) => this.queue(player, event);
    const flags = eventFlags(props), range = props.slots ?? [-1, -1];
    if (!prev) {
      if (flags !== 0) queue({ action: "set_flags_range", uid, fromSlot: range[0], toSlot: range[1], flags });
    } else {
      const was = eventFlags(prev), wasRange = prev.slots ?? [-1, -1];
      const moved = !sameShape(wasRange, range);
      // The engine keys declared inputs by range, so a moved range withdraws the old one.
      if (moved && was !== 0) queue({ action: "set_flags_range", uid, fromSlot: wasRange[0], toSlot: wasRange[1], flags: 0 });
      if (moved || flags !== was) queue({ action: "set_flags_range", uid, fromSlot: range[0], toSlot: range[1], flags });
    }
    if (props.text !== undefined && differs("text")) queue({ action: "set_text", uid, text: props.text });
    if (props.item && differs("item")) queue({ action: "set_item", uid, itemId: props.item.id, quantity: props.item.quantity ?? 1 });
    if (props.npcHead !== undefined && differs("npcHead")) queue({ action: "set_npc_head", uid, npcId: props.npcHead });
    if (props.playerHead && differs("playerHead")) queue({ action: "set_player_head", uid });
    if (props.animation !== undefined && differs("animation")) queue({ action: "set_animation", uid, animationId: props.animation });
    if (props.hidden !== undefined && differs("hidden")) queue({ action: "set_hidden", uid, hidden: props.hidden });
  }

  /**
   * Open the group in its slot with its scripts inline, then its components. The engine holds
   * the mount to the inputs its components declare and calls back on any close; a close the
   * tree did not ask for reaches the rune's onClose.
   */
  private openInterface(player: Player, instance: RuneInstance): () => void {
    const { dialog, interfaces } = this.services;
    const props = instance.props;
    const open = { live: true };
    instance.open = open;
    const scripts = (phase: "pre" | "post") =>
      descendants(instance, "clientscript")
        .filter((s) => (s.props.phase ?? "post") === phase)
        .map((s) => ({ scriptId: s.props.id, args: [...(s.props.args ?? [])] }));
    const opts = {
      varps: props.varps,
      varbits: props.varbits,
      preScripts: scripts("pre"),
      postScripts: scripts("post"),
      declared: true,
      onClose: () => {
        if (!open.live) return;
        open.live = false;
        instance.props.onClose?.();
        this.refresh(player);
      },
      onResume: (component: number, value: number) => {
        if (!open.live) return;
        const target = descendants(instance, "component").find((c) => c.props.at === component);
        const result = target?.props.onResume?.(value);
        if (isScript(result)) runScript(player, result);
        this.refresh(player);
      },
    };
    const slot = props.slot ?? "modal";
    let close: () => void;
    if (slot === "modal") {
      interfaces.openModal(player, props.group, undefined, opts);
      close = () => dialog.closeModal(player);
    } else if (slot === "chatbox") {
      interfaces.openChatboxModal(player, props.group, undefined, opts);
      close = () => interfaces.closeChatboxModal(player);
    } else if (slot === "sidemodal") {
      interfaces.openSidemodal(player, { interfaceId: props.group, ...opts });
      close = () => interfaces.closeSidemodal(player);
    } else if (slot === "toplevel") {
      player.widgets.open(props.group, opts);
      close = () => player.widgets.close(props.group);
    } else {
      dialog.openSubInterface(player, slot, props.group, props.type ?? 0, { ...opts, hiddenUids: props.hidden });
      close = () => dialog.closeSubInterface(player, slot, props.group);
    }
    // Children committed before this parent; send their state now that the group is open.
    for (const child of descendants(instance, "component")) this.emitComponent(player, props.group, child.props);
    return () => {
      if (!open.live) return;
      open.live = false;
      close();
    };
  }

  unmountRune(instance: RuneInstance): void {
    if (!instance.mounted) return;
    instance.mounted = false;
    for (const off of instance.cleanups.splice(0).reverse()) {
      try { off(); }
      catch (error) { logger.error("[runic] unmount cleanup", describeError(error)); }
    }
  }

  /** Only token/generation-checked removal may be retried after its tree is gone. */
  private ownedLocationCleanup(remove: () => boolean): () => void {
    return () => {
      let stop: (() => void) | undefined;
      const attempt = () => {
        try { remove(); stop?.(); return true; }
        catch (error) {
          logger.error("[runic] owned location cleanup", describeError(error));
          return false;
        }
      };
      if (!attempt()) stop = this.onTick({ current: attempt });
    };
  }

  private spawnLoc(
    player: Player | undefined,
    props: Record<string, any>,
  ): () => void {
    const at: Tile = props.at;
    const tile = { x: at.x, y: at.y };
    const locs = this.services.locs;
    if (props.sourceKey !== undefined) {
      if (props.replaces !== undefined)
        throw new Error("Named locations are independent additions and cannot use replaces");
      const worldView = props.worldView ?? player?.position.worldViewId ?? -1;
      const claim = JSON.stringify([worldView, at.level, props.sourceKey, player?.id ?? -1]);
      if (this.namedLocClaims.has(claim)) throw new Error(`Duplicate mounted location source: ${props.sourceKey}`);
      const remove = player || props.lifetime !== undefined
        ? temporaryLoc(this.services, {sourceKey:props.sourceKey,id:props.id,at,
          shape:props.shape,rotation:props.rotation,worldView,owner:player,lifetime:props.lifetime})
        : namedLoc(this.services, {sourceKey:props.sourceKey,id:props.id,at,
          shape:props.shape,rotation:props.rotation,worldView});
      this.namedLocClaims.add(claim);
      const cleanup = this.ownedLocationCleanup(remove);
      return () => { this.namedLocClaims.delete(claim); cleanup(); };
    }
    if (player) {
      const revert = temporaryLoc(this.services, {
        owner: player,
        id: props.id,
        at,
        replaces: props.replaces,
        shape: props.shape,
        rotation: props.rotation,
        oldShape: props.oldShape,
        oldRotation: props.oldRotation,
        lifetime: props.lifetime,
      });
      return this.ownedLocationCleanup(revert);
    }
    locs.emitChange(0, props.id, tile, at.level, {
      ...(props.worldView === undefined ? {} : {worldViewId:props.worldView}),
      newRotation: props.rotation,
      newShape: props.shape,
    });
    return () => {
      if (props.worldView === undefined) locs.emitChange(props.id, 0, tile, at.level);
      else locs.emitChange(props.id, 0, tile, at.level, {worldViewId:props.worldView});
    };
  }

  /** Reattach adopts only this player's matching stacks, accounting for merged quantities. */
  private adoptGround(player: Player | undefined, id: number, props: Record<string, any>) {
    const adopting = this.adopting;
    if (!player || adopting?.playerId !== player.id) return undefined;
    const quantity = props.quantity ?? 1;
    const stack = this.services.groundItems.query(props.at, { observer: player, worldViewId: player.position.worldViewId }).find(s =>
      s.itemId === id && s.ownerId === player.id && s.quantity - (adopting.ground.get(s.stackId) ?? 0) >= quantity);
    if (!stack) return undefined;
    adopting.ground.set(stack.stackId, (adopting.ground.get(stack.stackId) ?? 0) + quantity);
    return { ...stack, quantity };
  }

  /** The player's NPC of this type spawned at this tile, during a reattach, if one is not taken yet. */
  private adoptNpc(player: Player | undefined, props: Record<string, any>): Npc | undefined {
    const adopting = this.adopting;
    if (!player || adopting?.playerId !== player.id) return undefined;
    const at: Tile = props.at;
    // ponytail: an NPC led more than 64 tiles from its spawn is not found and spawns again.
    const npc = this.services.npcs.nearbyAt(at, player.position.worldViewId, 64).find((n) =>
      n.typeId === props.id && n.ownerPlayerId === player.id && !adopting.taken.has(n.id) &&
      n.spawn.x === at.x && n.spawn.y === at.y && n.spawn.level === at.level);
    if (npc) adopting.taken.add(npc.id);
    return npc;
  }

  private spawnNpc(
    instance: RuneInstance,
    player: Player | undefined,
    props: Record<string, any>,
  ): () => void {
    const at: Tile = props.at;
    const npc = this.adoptNpc(player, props) ?? this.services.npcs.spawn({
      id: props.id,
      name: props.name,
      x: at.x,
      y: at.y,
      level: at.level,
      wanderRadius: props.wander,
      lifetimeTicks: props.lifetime,
      respawn: props.respawn === false ? false : undefined,
      worldViewId: player?.position.worldViewId ?? -1,
      ownerPlayerId: player?.id,
    });
    const adopted = npc !== undefined && this.adopting?.taken.has(npc.id);
    instance.npc = npc;
    if (npc && !adopted) props.onSpawn?.(npc);
    return () => {
      // Only remove the NPC this rune spawned: after it dies its id may be reused.
      if (npc && (this.services.npcs.get(npc.id) ?? npc) === npc) this.services.npcs.remove(npc.id);
      instance.npc = undefined;
    };
  }
}

const NONE: readonly ReactNode[] = [];

const norm = (option?: string) => (option ?? "").trim().toLowerCase();

/** IF_SETEVENTS bits a component declares: bit 0 resume, bits 1-10 ops 1-10, plus raw `flags`. */
function eventFlags(props: Record<string, any>): number {
  let flags = props.flags ?? 0;
  if (props.onResume) flags |= 1;
  for (const op of props.ops ?? []) flags |= 1 << op;
  return flags;
}

/** Entries of `next` whose value differs from `prev`. */
function changed(prev: Record<number, number> | undefined, next: Record<number, number> | undefined): Array<[number, number]> {
  return Object.entries(next ?? {})
    .filter(([id, value]) => prev?.[Number(id)] !== value)
    .map(([id, value]) => [Number(id), value]);
}

/** Runes of `kind` under an interface in tree order, not descending into nested interfaces. */
function descendants(instance: RuneInstance, kind: RuneKind): RuneInstance[] {
  return instance.children.flatMap((child) =>
    child.kind === "interface" ? [] : [...(child.kind === kind ? [child] : []), ...descendants(child, kind)],
  );
}

let treeSequence = 0;

/**
 * Props equal apart from closures: plain objects and arrays compare by value, other objects
 * (engine state) by identity. A pair already being compared counts as equal, so cycles end.
 */
function sameShape(a: unknown, b: unknown, key?: string, seen = new Map<object, object>()): boolean {
  if (key === "children") return true;
  if (typeof a === "function" && typeof b === "function") return true;
  if (Object.is(a, b)) return true;
  if (!isPlain(a) || !isPlain(b) || Array.isArray(a) !== Array.isArray(b)) return false;
  if (seen.get(a) === b) return true;
  seen.set(a, b);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (!sameShape((a as any)[k], (b as any)[k], k, seen)) return false;
  return true;
}

function isPlain(value: unknown): value is object {
  if (value === null || typeof value !== "object") return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === Array.prototype || proto === null;
}

/** Mounted trees render inside lists, so give each a stable key once. */
function keyed(element: ReactNode): ReactNode {
  if (isValidElement(element) && element.key === null) return cloneElement(element, { key: `runic-${++treeSequence}` });
  return element;
}

/** The message and stack; some engines' stacks leave the message out. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const stack = error.stack ?? "";
  return stack.includes(error.message) ? stack : `${error.name}: ${error.message}\n${stack}`;
}

function reportError(error: unknown): void {
  logger.error("[runic] render error", describeError(error));
}

// React unlinks a finished root from its schedule in a "microtask" it asks the host to run.
// Queue those and run them from flush() so synchronous callers (tests mounting one root per
// fixture) release roots immediately instead of holding every one until the event loop turns.
const microtasks: Array<() => void> = [];
function drainMicrotasks(): void {
  while (microtasks.length > 0) microtasks.shift()!();
}

const hostConfig = {
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  scheduleMicrotask: (task: () => void) => {
    microtasks.push(task);
  },
  isPrimaryRenderer: true,
  noTimeout: -1,
  // React only times out suspended commits, and content never suspends: no wall-clock work.
  scheduleTimeout: (): never => {
    throw new Error("Runic does not schedule timeouts (Suspense is unsupported)");
  },
  cancelTimeout: () => {},
  getRootHostContext: () => ({}),
  getChildHostContext: (parent: unknown) => parent,
  shouldSetTextContent: () => false,
  createInstance(type: RuneKind, props: Record<string, any>): RuneInstance {
    return { kind: type, props, parent: null, mounted: false, cleanups: [], children: [] };
  },
  createTextInstance(text: string): never {
    throw new Error(`Runic runes cannot contain text: "${text}"`);
  },
  appendInitialChild(parent: RuneInstance, child: RuneInstance) {
    child.parent = parent;
    parent.children.push(child);
  },
  appendChild(parent: RuneInstance, child: RuneInstance) {
    child.parent = parent;
    const index = parent.children.indexOf(child);
    if (index >= 0) parent.children.splice(index, 1);
    parent.children.push(child);
  },
  appendChildToContainer(container: Container, child: RuneInstance) {
    child.parent = container;
  },
  insertBefore(parent: RuneInstance, child: RuneInstance, before: RuneInstance) {
    child.parent = parent;
    const index = parent.children.indexOf(child);
    if (index >= 0) parent.children.splice(index, 1);
    const at = parent.children.indexOf(before);
    parent.children.splice(at < 0 ? parent.children.length : at, 0, child);
  },
  insertInContainerBefore(container: Container, child: RuneInstance) {
    child.parent = container;
  },
  removeChild(parent: RuneInstance, child: RuneInstance) {
    const index = parent.children.indexOf(child);
    if (index >= 0) parent.children.splice(index, 1);
    unmountTree(child);
  },
  removeChildFromContainer(_container: Container, child: RuneInstance) {
    unmountTree(child);
  },
  finalizeInitialChildren: () => true,
  commitMount(instance: RuneInstance, _type: RuneKind, _props: unknown, fiber: Fiber) {
    rootOf(instance)?.mountRune(instance, fiber);
  },
  commitUpdate(
    instance: RuneInstance,
    _type: RuneKind,
    _prev: Record<string, any>,
    next: Record<string, any>,
  ) {
    const root = rootOf(instance);
    if (!root) return;
    if (sameShape(_prev, next)) {
      // Only closures changed: the live bindings pick them up without rebinding or respawning.
      instance.props = next;
      return;
    }
    if ((instance.kind === "interface" || instance.kind === "component" || instance.kind === "clientscript")
      && root.updateInterfaceRune(instance, _prev, next)) return;
    root.unmountRune(instance);
    root.updateRune(instance, _prev, next);
    instance.props = next;
    root.mountRune(instance);
  },
  commitTextUpdate() {},
  prepareForCommit: () => null,
  resetAfterCommit() {},
  clearContainer() {},
  getPublicInstance: (instance: RuneInstance) => instance,
  // React calls removeChild only for the top of a deleted subtree; nested runes arrive here.
  detachDeletedInstance(instance: RuneInstance) {
    rootOf(instance)?.unmountRune(instance);
  },
  preparePortalMount() {},
  prepareScopeUpdate() {},
  getInstanceFromScope: () => null,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur() {},
  afterActiveInstanceBlur() {},
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit() {},
  suspendInstance() {},
  waitForCommitToBeReady: () => null,
  NotPendingTransition: null,
  HostTransitionContext: {
    $$typeof: Symbol.for("react.context"),
    Consumer: null,
    Provider: null,
    _currentValue: null,
    _currentValue2: null,
    _threadCount: 0,
  },
  resetFormInstance() {},
  requestPostPaintCallback() {},
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent() {},
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  setCurrentUpdatePriority(priority: number) {
    currentUpdatePriority = priority;
  },
  getCurrentUpdatePriority: () => currentUpdatePriority,
  // Every update outside an explicit priority is a sync-lane update, so a setState made in an
  // op or tick handler is committed by the flush that follows the handler, never by the Scheduler.
  resolveUpdatePriority: () =>
    currentUpdatePriority !== NoEventPriority
      ? currentUpdatePriority
      : DiscreteEventPriority,
  rendererPackageName: "runic",
  rendererVersion: "0.1.0",
};

let currentUpdatePriority: number = NoEventPriority;

function rootOf(instance: RuneInstance): RunicRoot | undefined {
  let node: RuneInstance | Container | null = instance;
  while (node && node.kind !== "container") node = node.parent;
  return node?.root;
}

function unmountTree(instance: RuneInstance): void {
  // Parent links stay intact so nested runes can still find the root in detachDeletedInstance.
  rootOf(instance)?.unmountRune(instance);
}

const reconciler = Reconciler(hostConfig as any);
