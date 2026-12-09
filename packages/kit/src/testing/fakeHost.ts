// An in-memory stand-in for the engine side of the kit: Host namespaces, the Registry (same keys
// and fallbacks as engine/kit-content/src/registry.rs) and Player views, enough for Runic and
// content primitives to run in Node. Host methods nobody implemented are recorded no-ops.
import {
  ANY_ITEM_ID,
  createKit,
  type Host,
  type InventoryEntry,
  type Json,
  type Npc,
  type Player,
  type Registration,
  type Registry,
  type Script,
  type TemporaryLocScope,
  type TemporaryLocOptions,
  type TemporaryLocChange,
  type Tile,
  type ZoneDefinition,
  type ZoneHandlers,
} from '../index';

type Fn = (event: any) => any;
export interface Call {
  method: string;
  args: any[];
}

const norm = (option?: string) => (option ?? "").trim().toLowerCase();

export class FakeRegistry implements Registry {
  /** Per key, registrations in order; the newest wins. */
  private readonly stacks = new Map<string, Array<{ fn: Fn }>>();
  readonly zones = new Map<string, ZoneDefinition>();

  private bind(keys: string[], fn: Fn, overwrite = false): Registration {
    const entry = { fn };
    for (const key of keys) {
      const stack = this.stacks.get(key) ?? [];
      if (overwrite) stack.length = 0;
      stack.push(entry);
      this.stacks.set(key, stack);
    }
    return {
      unregister: () => {
        for (const key of keys) {
          const stack = this.stacks.get(key);
          const i = stack?.indexOf(entry) ?? -1;
          if (i >= 0) stack!.splice(i, 1);
          if (stack?.length === 0) this.stacks.delete(key);
        }
      },
    };
  }
  all(key: string): Fn[] {
    return (this.stacks.get(key) ?? []).map((e) => e.fn);
  }
  private top(...keys: string[]): Fn | undefined {
    for (const key of keys) {
      const fn = this.all(key).at(-1);
      if (fn) return fn;
    }
    return undefined;
  }
  /** Live registrations, counted once per key. */
  get size(): number {
    return this.stacks.size;
  }

  registerNpcInteraction(npcId: number, handler: Fn, option?: string) {
    return this.bind([`npc:${npcId}#${norm(option)}`], handler);
  }
  registerNpcScript(p: { npcId: number; option?: string; handler: Fn }) {
    return this.registerNpcInteraction(p.npcId, p.handler, p.option);
  }
  registerNpcAction(option: string, handler: Fn) {
    return this.bind([`npcAction:${norm(option)}`], handler);
  }
  registerLocInteraction(locId: number, handler: Fn, action?: string) {
    return this.bind([`loc:${locId}#${norm(action)}`], handler);
  }
  registerLocScript(p: { locId: number; action?: string; handler: Fn }) {
    return this.registerLocInteraction(p.locId, p.handler, p.action);
  }
  registerLocAction(action: string, handler: Fn) {
    return this.bind([`locAction:${norm(action)}`], handler);
  }
  registerItemOnItem(s: number, t: number, handler: Fn, o?: string) {
    const keys = [`ioi:${s}#${t}#${norm(o)}`];
    if (s !== t) keys.push(`ioi:${t}#${s}#${norm(o)}`);
    return this.bind(keys, handler);
  }
  registerItemOnLoc(s: number, loc: number, handler: Fn, o?: string) {
    return this.bind([`iol:${s}#${loc}#${norm(o)}`], handler);
  }
  registerItemOnNpc(s: number, npc: number, handler: Fn, o?: string) {
    return this.bind([`ion:${s}#${npc}#${norm(o)}`], handler);
  }
  registerItemOnPlayer(s: number, handler: Fn, o?: string) {
    return this.bind([`iop:${s}#${norm(o)}`], handler);
  }
  registerGroundItemInteraction(item: number, handler: Fn, o?: string) {
    return this.bind([`gi:${item}#${norm(o)}`], handler);
  }
  registerItemOnGround(s: number, t: number, handler: Fn, o?: string) {
    return this.bind([`iog:${s}#${t}#${norm(o)}`], handler);
  }
  registerItemAction(item: number, handler: Fn, o?: string) {
    return this.bind([`ia:${item}#${norm(o)}`], handler);
  }
  registerEquipmentAction(item: number, handler: Fn, o?: string) {
    return this.bind([`eq:${item}#${norm(o)}`], handler);
  }
  registerEquipmentOption(option: string, handler: Fn) {
    return this.bind([`eqo:${norm(option)}`], handler);
  }
  registerWidgetAction(p: {
    widgetId?: number;
    opId?: number;
    option?: string;
    handler: Fn;
  }) {
    return this.bind(
      [`w:${p.widgetId ?? "*"}#${p.opId ?? "*"}#${norm(p.option)}`],
      p.handler,
    );
  }
  onButton(group: number, component: number, handler: Fn) {
    return this.bind(
      [`button:${(group << 16) | (component & 0xffff)}`],
      handler,
      true,
    );
  }
  registerNpcPreDeath(npcId: number, handler: Fn) {
    return this.bind([`preDeath:${npcId}`], handler);
  }
  registerNpcMagicHit(npcId: number, handler: Fn) {
    return this.bind([`magicHit:${npcId}`], handler);
  }
  registerNpcAttack(npcId: number, handler: Fn) {
    return this.bind([`attack:${npcId}`], handler);
  }
  registerZone(def: ZoneDefinition, handlers: ZoneHandlers) {
    this.zones.set(def.id, def);
    const regs = [this.bind([`zone:${def.id}`], () => undefined)];
    for (const type of ["enter", "exit", "step"] as const) {
      const fn = handlers[type];
      if (fn) regs.push(this.bind([`zone:${def.id.trim()}#${type}`], fn));
    }
    return { unregister: () => regs.forEach((r) => r.unregister()) };
  }
  registerRegionHandler(regionId: number, handler: Fn) {
    return this.bind([`region:${regionId}`], handler);
  }
  registerTickHandler(handler: Fn) {
    return this.bind(["tick"], handler);
  }
  registerCommand(name: string, handler: Fn) {
    return this.bind([`command:${norm(name)}`], handler, true);
  }
  registerCustomIntent(intent: { name: string }, handler: Fn) {
    return this.bind([`intent:${intent.name}`], handler, true);
  }
  registerDragHandler(group: number, handler: Fn) {
    return this.bind([`drag:${group}`], handler, true);
  }
  registerActionHandler(kind: string, handler: Fn) {
    return this.bind([`action:${kind}`], handler, true);
  }

  findNpcInteraction(npcId: number, option?: string) {
    return (
      this.findNpcInteractionDirect(npcId, option) ?? this.findNpcAction(option)
    );
  }
  findNpcInteractionDirect(npcId: number, option?: string) {
    return this.top(`npc:${npcId}#${norm(option)}`);
  }
  findNpcAction(option?: string) {
    return this.top(`npcAction:${norm(option)}`);
  }
  findLocInteraction(locId: number, action?: string) {
    const option = norm(action);
    return this.top(
      `loc:${locId}#${option}`,
      ...(option ? [`loc:${locId}#`] : []),
      `locAction:${option}`,
    );
  }
  findItemAction(item: number, option?: string) {
    return this.top(
      `ia:${item}#${norm(option)}`,
      ...(option !== undefined ? [`ia:${item}#`] : []),
      `ia:${ANY_ITEM_ID}#${norm(option)}`,
      ...(option !== undefined ? [`ia:${ANY_ITEM_ID}#`] : []),
    );
  }
  findItemOnItem(s: number, t: number, o?: string) {
    const A = ANY_ITEM_ID;
    return (
      this.top(
        ...[
          [s, t],
          [A, t],
          [s, A],
          [A, A],
        ].map(([a, b]) => `ioi:${a}#${b}#${norm(o)}`),
      ) ?? this.findItemAction(s, o)
    );
  }
  findItemOnLoc(s: number, loc: number, o?: string) {
    const A = ANY_ITEM_ID;
    return this.top(
      ...[
        [s, loc],
        [A, loc],
        [s, A],
      ].map(([a, b]) => `iol:${a}#${b}#${norm(o)}`),
    );
  }
  findItemOnNpc(s: number, npc: number, o?: string) {
    const A = ANY_ITEM_ID;
    return this.top(
      ...[
        [s, npc],
        [A, npc],
        [s, A],
        [A, A],
      ].map(([a, b]) => `ion:${a}#${b}#${norm(o)}`),
    );
  }
  findItemOnPlayer(s: number, o?: string) {
    return this.top(`iop:${s}#${norm(o)}`, `iop:${ANY_ITEM_ID}#${norm(o)}`);
  }
  findGroundItemInteraction(item: number, o?: string) {
    return this.top(`gi:${item}#${norm(o)}`, `gi:${ANY_ITEM_ID}#${norm(o)}`);
  }
  findItemOnGround(s: number, t: number, o?: string) {
    const A = ANY_ITEM_ID;
    return this.top(
      ...[
        [s, t],
        [A, t],
        [s, A],
        [A, A],
      ].map(([a, b]) => `iog:${a}#${b}#${norm(o)}`),
    );
  }
  findEquipmentAction(item: number, option?: string) {
    return this.top(`eq:${item}#${norm(option)}`, `eqo:${norm(option)}`);
  }
  findButton(group: number, component: number) {
    return this.top(`button:${(group << 16) | (component & 0xffff)}`);
  }
  /** `widgetId` is the full uid; every matching handler runs, a button on the uid shadows them all. */
  findWidgetAction(widgetId: number, opId?: number, option?: string) {
    const button = this.top(`button:${widgetId}`);
    if (button) return button;
    const o = norm(option);
    const handlers: Fn[] = [];
    for (const w of new Set([String(widgetId), "*"]))
      for (const op of new Set([String(opId ?? "*"), "*"])) {
        const specific = o ? this.all(`w:${w}#${op}#${o}`) : [];
        handlers.push(
          ...(specific.length ? specific : this.all(`w:${w}#${op}#`)),
        );
      }
    return handlers.length
      ? (event: any) => handlers.forEach((fn) => fn(event))
      : undefined;
  }
  findNpcPreDeath(npcId: number) {
    return this.top(`preDeath:${npcId}`);
  }
  findNpcMagicHit(npcId: number) {
    return this.top(`magicHit:${npcId}`);
  }
  findNpcAttack(npcId: number) {
    return this.top(`attack:${npcId}`);
  }
  findZoneHandler(zoneId: string, type: "enter" | "exit" | "step") {
    return this.top(`zone:${zoneId.trim()}#${type}`);
  }
  findCommand(name: string) {
    return this.top(`command:${norm(name)}`);
  }
  findDragHandler(group: number) {
    return this.top(`drag:${group}`);
  }
  findActionHandler(kind: string) {
    return this.top(`action:${kind}`);
  }
}

/** The bus: priority-ordered listeners, `handled` and the base fields on every payload. */
export class FakeEvents {
  private readonly listeners = new Map<
    string,
    Array<{ fn: Fn; priority: number }>
  >();
  constructor(private readonly now: () => number) {}
  on = (event: string, fn: Fn, priority = 0) => {
    const list = this.listeners.get(event) ?? [];
    const entry = { fn, priority };
    list.push(entry);
    list.sort((a, b) => b.priority - a.priority);
    this.listeners.set(event, list);
    return {
      unsubscribe: () => {
        const i = list.indexOf(entry);
        if (i >= 0) list.splice(i, 1);
      },
    };
  };
  emit = (event: string, payload: object) => {
    const full = { ...payload, name: event, tick: this.now(), handled: false };
    for (const { fn } of [...(this.listeners.get(event) ?? [])]) fn(full);
  };
  count(event: string): number {
    return this.listeners.get(event)?.length ?? 0;
  }
}

export interface FakePlayerOptions {
  name?: string;
  accountKey?: string;
  x?: number;
  y?: number;
  level?: number;
  worldViewId?: number;
  hitpoints?: number;
}

export type FakePlayer = Player & {
  /** Skill id to levels, read by `skills.get`. */
  levels: Map<number, { baseLevel: number; boost: number }>;
  inv: InventoryEntry[];
  worn: number[];
  /** Scripts handed to the queue, in order. */
  scripts: Array<{ script: Script; priority: string }>;
  hp: number;
  combat: { generation: number };
  movement: { teleportGeneration: number; travelGenerations: import("@runic/kit").TravelGenerations };
};

function fakePlayer(id: number, o: FakePlayerOptions): FakePlayer {
  const varps = new Map<number, number>();
  const varbits = new Map<number, number>();
  const state = new Map<string, Json>();
  const scripts: FakePlayer["scripts"] = [];
  let npcBody: number | undefined;
  const inv: InventoryEntry[] = Array.from({ length: 28 }, (_, slot) => ({
    slot,
    itemId: -1,
    quantity: 0,
  }));
  const player = {
    id,
    name: o.name ?? `p${id}`,
    accountKey: o.accountKey ?? `#${id}`,
    sessionIdentity: `${id}:0`,
    position: {
      x: o.x ?? 0,
      y: o.y ?? 0,
      level: o.level ?? 0,
      worldViewId: o.worldViewId ?? -1,
    },
    vars: {
      getVarp: (v: number) => varps.get(v) ?? 0,
      getVarbit: (v: number) => varbits.get(v) ?? 0,
      setVarp: (v: number, value: number) => void varps.set(v, value),
      setVarbit: (v: number, value: number) => void varbits.set(v, value),
      hasVarp: (v: number) => varps.has(v),
      hasVarbit: (v: number) => varbits.has(v),
    },
    state: {
      get: (k: string) => state.get(k),
      set: (k: string, v: Json) => void state.set(k, v),
      has: (k: string) => state.has(k),
      delete: (k: string) => state.delete(k),
    },
    queue: {
      run: (script: Script, priority = "standard") =>
        void scripts.push({ script, priority }),
    },
    skills: { hitpoints: () => player.hp },
    combat: { generation: 0 },
    movement: { teleportGeneration: 0, travelGenerations: { teleport: "0", transport: "0", traversal: "0", scripted: "0" } },
    equipment: {
      get ids(): number[] { return player.worn; },
      hasEquipped: (slot: number, item: number) => player.worn[slot] === item,
    },
    appearance: {
      get npcTypeId(): number | undefined { return npcBody; },
      // The fake has no definition cache; native tests validate actual templates.
      setNpcType: (id: number | null) => {
        if (id !== null && (!Number.isInteger(id) || id < 0 || id >= 65535)) return false;
        npcBody = id === null ? undefined : id;
        return true;
      },
      markDirty: () => {},
    },
    levels: new Map(),
    inventory: { count: (item: number): number => player.inv.filter(e => e.itemId === item && e.quantity > 0).reduce((n, e) => n + e.quantity, 0) },
    inv,
    worn: [] as number[],
    scripts,
    hp: o.hitpoints ?? 10,
  };
  return player as unknown as FakePlayer;
}

/**
 * Host namespaces: `impl` methods run, anything else is a recorded no-op (`calls` has both).
 * Namespace objects are cached, so identities stay stable across renders.
 */
function recordingHost(
  impl: Record<string, Record<string, unknown>>,
  calls: Call[],
): Host {
  const spaces = new Map<string, object>();
  return new Proxy({} as Host, {
    get(_, ns) {
      if (typeof ns !== "string" || ns === "then") return undefined;
      let space = spaces.get(ns);
      if (!space) {
        const own = impl[ns] ?? {};
        const fns = new Map<string, Fn>();
        space = new Proxy(own, {
          set(target, method, value) {
            if (typeof method === "string") fns.delete(method);
            return Reflect.set(target, method, value);
          },
          deleteProperty(target, method) {
            if (typeof method === "string") fns.delete(method);
            return Reflect.deleteProperty(target, method);
          },
          get(target, method) {
            if (typeof method !== "string") return undefined;
            const value = (target as Record<string, unknown>)[method];
            if (value !== undefined && typeof value !== "function")
              return value;
            let fn = fns.get(method);
            if (!fn) {
              fn = (...args: any[]) => {
                calls.push({ method: `${ns}.${method}`, args });
                return (value as Fn | undefined)?.(...(args as [any]));
              };
              fns.set(method, fn);
            }
            return fn;
          },
        });
        spaces.set(ns, space);
      }
      return space;
    },
  });
}

export interface FakeWorld {
  host: Host;
  registry: FakeRegistry;
  events: FakeEvents;
  calls: Call[];
  /** log.* from the host and the kit logger, as [level, ...args]. */
  logs: unknown[][];
  players: Map<number, FakePlayer>;
  npcs: Map<number, Npc>;
  tick: number;
  player(id: number, options?: FakePlayerOptions): FakePlayer;
  /** Run the tick handlers for each tick from now through `ticks` later. */
  advance(ticks?: number): void;
  /** Recorded calls to one host method, args only. */
  callsTo(method: string): any[][];
}

export function createFakeWorld(
  overrides: Record<string, Record<string, unknown>> = {},
): FakeWorld {
  const calls: Call[] = [];
  const logs: unknown[][] = [];
  const registry = new FakeRegistry();
  const players = new Map<number, FakePlayer>();
  const npcs = new Map<number, Npc>();
  let nextNpc = 100;
  let nextStack = 1;
  let nextTemporary = 1;
  const temporary = new Map<string, TemporaryLocChange>();
  const temporaryKey = (scope:TemporaryLocScope, oldId:number, tile:Tile, level:number, shape=10, sourceKey?:string) =>
    JSON.stringify(sourceKey === undefined ? [scope.worldViewId,scope.ownerPlayerId ?? -1,level,tile.x,tile.y,oldId,shape] : [scope.worldViewId,scope.ownerPlayerId ?? -1,level,sourceKey]);
  const replaceTemporary = (scope:TemporaryLocScope,oldId:number,newId:number,tile:Tile,level:number,options:TemporaryLocOptions={}) => {
    const oldShape=options.oldShape ?? 10, oldRotation=options.oldRotation ?? 0;
    const receipt:TemporaryLocChange={scope:{...scope},oldId,newId,tile:{...tile},level,
      oldShape,oldRotation,newShape:options.newShape ?? oldShape,newRotation:options.newRotation ?? oldRotation,
      token:String(nextTemporary++), ...(options.sourceKey === undefined ? {} : {sourceKey:options.sourceKey})};
    temporary.set(temporaryKey(scope,oldId,tile,level,oldShape,options.sourceKey),structuredClone(receipt));
    return receipt;
  };
  const world = { tick: 0 } as FakeWorld;
  const worldState = new Map<string, Json>();
  const events = new FakeEvents(() => world.tick);
  const log =
    (level: string) =>
    (...args: unknown[]) =>
      void logs.push([level, ...args]);
  const base: Record<string, Record<string, unknown>> = {
    world: {
      tick: () => world.tick,
      player: (id: number) => players.get(id),
      players: () => [...players.values()],
      state: {
        get: (k: string) => worldState.get(k),
        set: (k: string, v: Json) => void worldState.set(k, v),
        has: (k: string) => worldState.has(k),
        delete: (k: string) => worldState.delete(k),
      },
    },
    log: {
      debug: log("debug"),
      info: log("info"),
      warn: log("warn"),
      error: log("error"),
      notify: log("notify"),
    },
    events: { on: events.on, emit: events.emit },
    locs: {
      replaceTemporary,
      removeTemporary: (scope:TemporaryLocScope,oldId:number,tile:Tile,level:number,options?:TemporaryLocOptions) => replaceTemporary(scope,oldId,0,tile,level,options),
      clearTemporary: (scope:TemporaryLocScope,oldId:number,tile:Tile,level:number,shape=10,token?:string,sourceKey?:string) => {
        const key=temporaryKey(scope,oldId,tile,level,shape,sourceKey);
        if(token !== undefined && temporary.get(key)?.token !== token)return false;
        return temporary.delete(key);
      },
    },
    vars: {
      sendVarp: (p: Player, id: number, v: number) => p.vars.setVarp(id, v),
      sendVarbit: (p: Player, id: number, v: number) => p.vars.setVarbit(id, v),
    },
    skills: {
      get: (p: FakePlayer, skill: number) =>
        p.levels.get(skill) ?? { baseLevel: 1, boost: 0 },
    },
    equipment: { ids: (p: FakePlayer) => [...p.worn] },
    inventory: {
      items: (p: FakePlayer) => p.inv.map((e) => ({ ...e })),
      setSlot: (
        p: FakePlayer,
        slot: number,
        itemId: number,
        quantity: number,
        state?: InventoryEntry["state"],
      ) => {
        p.inv[slot] = { slot, itemId, quantity, ...(state ? { state } : {}) };
      },
      add: (p: FakePlayer, itemId: number, quantity: number) => {
        const free = p.inv.find((e) => e.itemId === -1);
        if (!free) return { slot: -1, added: 0 };
        p.inv[free.slot] = { slot: free.slot, itemId, quantity };
        return { slot: free.slot, added: quantity };
      },
      has: (p: FakePlayer, itemId: number) =>
        p.inv.some((e) => e.itemId === itemId),
    },
    npcs: {
      spawn: (config: { id: number; name?: string }) => {
        const npc = { id: nextNpc++, typeId: config.id } as unknown as Npc;
        npcs.set(npc.id, npc);
        return npc;
      },
      get: (id: number) => npcs.get(id),
      remove: (id: number) => npcs.delete(id),
    },
    groundItems: {
      spawn: (itemId: number, quantity: number) => ({
        stackId: nextStack++,
        itemId,
        quantity,
      }),
    },
  };
  for (const [ns, methods] of Object.entries(overrides))
    base[ns] = { ...base[ns], ...methods };
  const host = recordingHost(base, calls);
  // The kit's module-level logger and tick() read through a kit; give it one over this world.
  createKit({
    readPolicy: fn => fn(),
    call: (method, args) => {
      if (method.startsWith("log.")) logs.push([method.slice(4), ...args]);
      if (method === "world.tick") return world.tick;
      if (method === "runtime.random") return 0;
      if (method === "runtime.randomInt" || method === "runtime.now") return 0;
      return null;
    },
  });
  return Object.assign(world, {
    host,
    registry,
    events,
    calls,
    logs,
    players,
    npcs,
    player(id: number, options: FakePlayerOptions = {}) {
      const player = fakePlayer(id, options);
      players.set(id, player);
      return player;
    },
    advance(ticks = 1) {
      for (let i = 0; i < ticks; i++) {
        world.tick++;
        for (const fn of registry.all("tick"))
          fn({ tick: world.tick, services: host });
      }
    },
    callsTo: (method: string) =>
      calls.filter((c) => c.method === method).map((c) => c.args),
  });
}
