import { MAX_KEY_UNITS, snapshotJson } from "./jsonSnapshot";
import { normalizeDeathRecoveryPlan } from "./deathRecovery";
import { normalizeGroundStoragePlan } from "./groundStorage";
import { PENDING_XP_GRANTS } from "./xpGrants";
// The thin runtime: handle tables, Json marshalling, view binding and the SandboxEntry the engine
// calls. It holds no game state; every value it returns came from the host this call.

import {
  type ContentServices,
  GAMEMODE_HOOKS,
  type GamemodeHooks,
  type GroundPickupPlan,
  type Hooks,
  type ProviderKind,
  type ProviderObject,
  type ProviderRegistry,
} from "./content";
import type { DbRow, ParamsMap } from "./data";
import {
  ENGINE_PROVIDERS,
  type EngineProviderSection,
  type EngineProviders,
} from "./engineProviders";
import {
  HostShape,
  type Host,
  type InterfaceHook,
  type Log,
  type ResourceTracker,
} from "./host";
import { NpcShape, type Npc } from "./npc";
import { PlayerShape, type Player } from "./player";
import {
  REGISTER_KINDS,
  FIND_KINDS,
  type Registration,
  type Registry,
} from "./registry";
import {
  isScript,
  type Script,
  type ScriptFn,
  type ScriptOptions,
  type ScriptTask,
} from "./script";
import { hostMethods, type Leaf, type Shape, type ShapeNode } from "./shape";
import type { GroundItem } from "./types";
import { HOST_API_VERSION, type HostTransport, type Json, type SandboxEntry } from "./wire";
import type { CustomIntent } from "./intents";
import type { CustomMessage } from "./messages";
import type { Preference } from "./content";
import type { WidgetSchemaGroup } from "./widgets";

function normalizeGroundPickupPlan(
  value: unknown,
): GroundPickupPlan | undefined {
  if (value === undefined) return;
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (k) =>
        !["limit", "discardExcess", "discardMessage", "storage"].includes(k),
    )
  )
    throw new TypeError("Invalid ground pickup plan");
  const raw = value as GroundPickupPlan;
  const limit = raw.limit,
    discardExcess = raw.discardExcess,
    discardMessage = raw.discardMessage;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 0 ||
    limit > 2147483647 ||
    (discardExcess !== undefined && typeof discardExcess !== "boolean") ||
    (discardMessage !== undefined &&
      (discardExcess !== true ||
        typeof discardMessage !== "string" ||
        discardMessage.length < 1 ||
        discardMessage.length > 1000 ||
        discardMessage.includes("\0")))
  )
    throw new TypeError("Invalid ground pickup plan");
  const proposed = raw.storage;
  const storage =
    proposed === undefined ? undefined : normalizeGroundStoragePlan(proposed);
  if (storage && storage.quantity > limit)
    throw new TypeError("Invalid ground pickup plan");
  return {
    limit,
    ...(storage ? { storage } : {}),
    ...(discardExcess !== undefined ? { discardExcess } : {}),
    ...(discardMessage !== undefined ? { discardMessage } : {}),
  };
}

const REF = Symbol("kit.ref");
type Ref = { readonly $player: number } | { readonly $npc: number };
interface Viewed {
  readonly [REF]: Ref;
}
type AnyFn = (...args: never[]) => unknown;
type Override = (self: Json | undefined, args: unknown[]) => unknown;

/** What a pack's entry exports. The sandbox calls `createKit` and `register`; build-pack writes
 *  each declaration into the pack data (an absent one as empty). */
export interface PackEntry {
  createKit(transport: HostTransport): Kit;
  register(kit: Kit): void;
  /** custom-items.json: the engine serves them as items. */
  customItems?(): unknown[];
  /** custom-widgets.json: kit-server sends them on entry as custom_widgets. */
  customWidgets?(): WidgetSchemaGroup[];
  /** custom-intents.json: the engine checks `custom` intents against them. */
  customIntents?(): CustomIntent[];
  /** custom-messages.json: the engine checks every send against them. */
  customMessages?(): CustomMessage[];
  /** client-data.json: datasets by gamemode; kit-server sends the gamemode's as client_data. */
  clientData?(): Record<string, unknown>;
  /** client-layout.json: the gameframe kit-server sends on entry as client_layout. */
  clientLayout?(): unknown;
  /** preferences.json: the engine accepts pref intents for these only. */
  preferences?(): Preference[];
}

export interface Kit {
  readonly host: Host;
  readonly registry: Registry;
  readonly hooks: Hooks;
  /** Deterministic: draws from the engine's per-tick stream. */
  random(): number;
  /** Integer in [0, limit). */
  randomInt(limit: number): number;
  /** The tick's canonical time in ms; never the wall clock. */
  now(): number;
  tick(): number;
  player(id: number): Player;
  npc(id: number): Npc;
  provide<K extends keyof ContentServices>(
    name: K,
    service: ContentServices[K],
  ): void;
  use<K extends keyof ContentServices>(name: K): ContentServices[K] | undefined;
  /** Runs `fn` with repeated host reads (getters, `get*`, `has*`, `is*`, `find*`, `items`) answered
   *  once; any other host call clears them. For read-only passes such as re-running selectors. */
  sharedReads<T>(fn: () => T): T;
  /** Synchronous fact reads only; effects, randomness and asynchronous results refuse. */
  readPolicy(fn: () => Json): Json;
  adjustSkillXp(
    player: Player,
    skill: number,
    base: number,
    source: "combat" | "skill" | "quest" | "other",
    extra?: Readonly<Record<number, number>>,
  ): number;
  /** Changes with every engine entry and every host call that may write; while it holds, host state has not changed. */
  hostStamp(): number;
  /** What the engine calls into. */
  readonly entry: SandboxEntry;
}

/** Extra view and service groups a game kit binds. Merged into the core shapes. */
export interface KitExtension {
  readonly player?: ShapeNode;
  readonly host?: ShapeNode;
  /** Groups the extension implements in the sandbox over the core views, merged onto each player view. */
  readonly playerGroups?: (player: Player) => object;
  /** The same for the host. */
  readonly hostGroups?: (host: Host) => object;
}

const mergeShape = (
  base: ShapeNode,
  extra: ShapeNode | undefined,
): ShapeNode => {
  if (!extra) return base;
  const out: { [key: string]: ShapeNode[string] } = { ...base };
  for (const [key, leaf] of Object.entries(extra)) {
    const have = out[key];
    out[key] =
      typeof have === "object" && typeof leaf === "object"
        ? mergeShape(have, leaf)
        : leaf;
  }
  return out;
};

type HostMethod = { method: string; kind: Leaf };

const shapeMethods = (extension?: KitExtension): HostMethod[] => [
  ...hostMethods("player", mergeShape(PlayerShape as ShapeNode, extension?.player)),
  ...hostMethods("npc", NpcShape),
  ...hostMethods("", mergeShape(HostShape as ShapeNode, extension?.host)),
  ...RUNTIME_METHODS,
];

/** The engine's contract with the kit, written to host-methods.json (scripts/host-methods.ts). */
export function hostContract() {
  return {
    hostApiVersion: HOST_API_VERSION,
    sandbox: SANDBOX_METHODS,
    registerKinds: REGISTER_KINDS,
    findKinds: FIND_KINDS,
    gamemodeHooks: GAMEMODE_HOOKS,
    /** player.state keys the engine reads. */
    engineStateKeys: { pendingXpGrants: PENDING_XP_GRANTS },
    /** Bounds the kit and the engine both check. */
    limits: { keyUnits: MAX_KEY_UNITS },
    methods: shapeMethods(),
  };
}

/** The host methods `extension` adds to the core contract; a game writes them to its own host-methods.json. */
export function extensionHostMethods(extension: KitExtension): HostMethod[] {
  const core = new Set(shapeMethods().map((m) => `${m.method} ${m.kind}`));
  return shapeMethods(extension).filter(
    (m) => !core.has(`${m.method} ${m.kind}`),
  );
}

export function createKit(
  transport: HostTransport,
  extensions: readonly KitExtension[] = [],
): Kit {
  const playerShape = extensions.reduce(
    (s, e) => mergeShape(s, e.player),
    PlayerShape as ShapeNode,
  );
  const hostShape = extensions.reduce(
    (s, e) => mergeShape(s, e.host),
    HostShape as ShapeNode,
  );
  const fns = new Map<number, AnyFn>();
  const fnIds = new WeakMap<AnyFn, number>();
  const scripts = new Map<number, { gen: Script; task: TaskState }>();
  const players = new Map<number, Player>();
  const npcs = new Map<number, Npc>();
  const contentServices = {} as ContentServices;
  const providers: { [kind: ProviderKind]: ProviderObject | undefined } = {};
  let gamemode: GamemodeHooks | undefined;
  let xpProjection:
    { player: number; extra: Readonly<Record<number, number>> } | undefined;
  let nextFn = 1;
  let nextScript = 1;

  const fnHandle = (fn: AnyFn): number => {
    let id = fnIds.get(fn);
    if (id === undefined) {
      id = nextFn++;
      fns.set(id, fn);
      fnIds.set(fn, id);
    }
    return id;
  };

  const toWire = (value: unknown): Json => {
    if (
      value === null ||
      typeof value === "number" ||
      typeof value === "string" ||
      typeof value === "boolean"
    )
      return value;
    if (value === undefined) return null;
    if (typeof value === "function") return { $fn: fnHandle(value as AnyFn) };
    if (typeof value !== "object")
      throw new TypeError(`cannot send ${typeof value} to the host`);
    if (REF in value) return (value as Viewed)[REF];
    if (isScript(value)) return { $script: adoptScript(value) };
    if (typeof (value as { then?: unknown }).then === "function")
      throw new TypeError(
        "Promises do not cross the host boundary; return a synchronous value",
      );
    if (value instanceof Map || value instanceof Set)
      throw new TypeError(
        "Maps and Sets do not cross the host boundary; use objects and arrays",
      );
    if (Array.isArray(value)) return value.map(toWire);
    const out: { [key: string]: Json } = {};
    for (const [k, v] of Object.entries(value))
      if (v !== undefined) out[k] = toWire(v);
    return out;
  };

  // Inside sharedReads: identical reads share one host call; any other call may write, so it clears them.
  let reads: Map<string, Json> | undefined;
  // Bumped by every engine entry and every call that may write: equal stamps mean host state is unchanged.
  let stamp = 0;
  const send = (
    method: string,
    args: readonly unknown[],
    read: boolean,
  ): Json => {
    if (transport.authorize && !transport.authorize(method))
      throw new Error(`Policy cannot call ${method}`);
    const wire = args.map(toWire);
    if (
      xpProjection &&
      (method === "player.skills.get" || method === "skills.get")
    ) {
      const owner =
        typeof wire[0] === "number"
          ? wire[0]
          : (wire[0] as { $player?: number }).$player;
      const extra =
        owner === xpProjection.player
          ? (xpProjection.extra[Number(wire[1])] ?? 0)
          : 0;
      return transport.call("skills.projected", [wire[0], wire[1], extra]);
    }
    if (!read) stamp++;
    if (!reads) return transport.call(method, wire);
    if (!read) {
      reads.clear();
      return transport.call(method, wire);
    }
    const key = method + JSON.stringify(wire);
    const hit = reads.get(key);
    if (hit !== undefined) return hit;
    const value = transport.call(method, wire);
    reads.set(key, value);
    return value;
  };
  const call = (method: string, args: readonly unknown[]): Json =>
    send(method, args, READ.test(method.slice(method.lastIndexOf(".") + 1)));

  // Hydrates entity refs into views, fn handles back into the original functions, engine handler
  // refs into proxies, and `$event` objects into handler events with `services` and `next`.
  const fromWire = (json: Json): unknown => {
    if (json === null || typeof json !== "object") return json;
    if (Array.isArray(json)) return json.map(fromWire);
    const o = json as { readonly [key: string]: Json | undefined };
    if (typeof o.$player === "number") return player(o.$player);
    if (typeof o.$npc === "number") return npc(o.$npc);
    if (typeof o.$fn === "number") return fns.get(o.$fn);
    if (typeof o.$engine === "number") {
      const id = o.$engine;
      return (event: unknown) =>
        fromWire(call("registry.invokeEngine", [id, event]));
    }
    const out: { [key: string]: unknown } = {};
    for (const [k, v] of Object.entries(o))
      if (k !== "$event" && k !== "$next" && v !== undefined)
        out[k] = fromWire(v);
    if (o.$event !== undefined) {
      out.services = host;
      const next = o.$next === undefined ? undefined : fromWire(o.$next);
      if (typeof next === "function")
        out.next = (event?: unknown) =>
          (next as (e: unknown) => unknown)(event ?? out);
    }
    return out;
  };

  // A call's top-level null is "none": views and services type it `T | undefined`.
  const result = (json: Json): unknown =>
    json === null ? undefined : fromWire(json);

  const bind = (
    prefix: string,
    shape: ShapeNode,
    self: Json | undefined,
    overrides: Readonly<Record<string, Override>>,
  ): object => {
    const target: Record<string, unknown> = {};
    for (const [key, leaf] of Object.entries(shape)) {
      const name = prefix ? `${prefix}.${key}` : key;
      const withSelf = (args: readonly unknown[]): unknown[] =>
        self === undefined ? [...args] : [self, ...args];
      const override = overrides[name];
      if (typeof leaf === "object") {
        target[key] = bind(name, leaf, self, overrides);
      } else if (isCall(leaf)) {
        target[key] = override
          ? (...args: unknown[]) => override(self, args)
          : (...args: unknown[]) => result(call(name, withSelf(args)));
      } else if (leaf !== "local") {
        Object.defineProperty(target, key, {
          enumerable: true,
          get: () =>
            override
              ? override(self, [])
              : result(send(name, withSelf([]), true)),
          set: isWritable(leaf)
            ? (value: unknown) => void call(`${name}=`, withSelf([value]))
            : undefined,
        });
      }
    }
    return target;
  };

  interface TaskState extends ScriptTask {
    promptValue: Json;
    pendingPrompt: boolean;
  }
  const adoptScript = (
    gen: Script,
    existing?: { id: number; task: TaskState },
  ): number => {
    const id = existing?.id ?? nextScript++;
    const task = existing?.task ?? makeTask(id);
    scripts.set(id, { gen, task });
    return id;
  };
  const makeTask = (id: number): TaskState => {
    let onTerminate: (() => void) | null = null;
    return {
      promptValue: null,
      pendingPrompt: false,
      terminate: () => void call("script.terminate", [id]),
      get onTerminate() {
        return onTerminate;
      },
      set onTerminate(fn: (() => void) | null) {
        onTerminate = fn;
        call("script.onTerminate", [id, fn]);
      },
    };
  };
  // Queue a ScriptFn: the task exists before the generator runs, so the body can close over it.
  const queueScript = (
    method: string,
    self: unknown,
    fn: ScriptFn,
    extra: unknown[] = [],
  ): ScriptTask => {
    const id = nextScript++;
    const task = makeTask(id);
    adoptScript(fn(task), { id, task });
    call(
      method,
      self === undefined
        ? [{ $script: id }, ...extra]
        : [self, { $script: id }, ...extra],
    );
    return task;
  };

  // A JSON null is a stored value, while the host also uses null for a missing
  // key. Consult presence only for that ambiguous wire value.
  const jsonStateGet = (
    prefix: string,
    self: Json | undefined,
    args: unknown[],
  ) => {
    const request = self === undefined ? args : [self, ...args];
    const value = call(`${prefix}.get`, request);
    return value === null && call(`${prefix}.has`, request) !== true
      ? undefined
      : fromWire(value);
  };
  const viewOverrides: Record<string, Override> = {
    "player.state.get": (self, args) =>
      jsonStateGet("player.state", self, args),
    "player.queue.weak": (self, [fn]) =>
      queueScript("player.queue.weak", self, fn as ScriptFn),
    "player.queue.standard": (self, [fn]) =>
      queueScript("player.queue.standard", self, fn as ScriptFn),
    "player.queue.strong": (self, [fn]) =>
      queueScript("player.queue.strong", self, fn as ScriptFn),
    "player.queue.run": (self, [script, priority]) => {
      const id = adoptScript(script as Script);
      call("player.queue.run", [self, { $script: id }, priority ?? "standard"]);
      return scripts.get(id)!.task;
    },
    "player.gamemodeId": (self) => call("player.gamemodeId", [self]),
  };

  const player = (id: number): Player => {
    let view = players.get(id);
    if (!view) {
      view = Object.assign(bind("player", playerShape, id, viewOverrides), {
        id,
        [REF]: { $player: id },
      }) as unknown as Player;
      for (const e of extensions)
        if (e.playerGroups) Object.assign(view, e.playerGroups(view));
      players.set(id, view);
    }
    return view;
  };
  const npc = (id: number): Npc => {
    let view = npcs.get(id);
    if (!view) {
      view = Object.assign(bind("npc", NpcShape, id, viewOverrides), {
        id,
        [REF]: { $npc: id },
      }) as unknown as Npc;
      npcs.set(id, view);
    }
    return view;
  };

  const paramsMap = (record: Json | undefined): ParamsMap | undefined => {
    if (!record || typeof record !== "object" || Array.isArray(record))
      return undefined;
    const entries = Object.entries(
      record as Record<string, number | string>,
    ).map(([k, v]) => [Number(k), v] as [number, number | string]);
    const map = new Map(entries);
    return { get: (key) => map.get(key), entries: () => map.entries() };
  };
  const withParams = (json: Json): unknown => {
    const value = result(json) as { params?: Json } | undefined;
    return value && typeof value === "object"
      ? { ...value, params: paramsMap(value.params) }
      : value;
  };
  const dbRow = (json: Json): DbRow => {
    const row = json as {
      id: number;
      table: number;
      columns: Record<
        string,
        { columnId: number; types: number[]; values: (number | string)[] }
      >;
    };
    return {
      id: row.id,
      table: row.table,
      getColumn: (column) => row.columns[column],
    };
  };
  const tracker = (name: string): object =>
    bind("gathering.tracker", TRACKER_SHAPE, name, {});

  const interfaceHook = (hook: unknown) => (p: Player, ctx: { data: Json }) =>
    void (hook as InterfaceHook)(p, { ...ctx, service: host.interfaces });
  // Content-called casts read the rune pouch and tomes: the sources are resolved here, in the
  // sandbox, before the host call, and the pack pays the bill between the check and the cast.
  let engineProviders: EngineProviders = {};
  const runeData = () => engineProviders.runes;
  const castSources = (cast: Json): Json | undefined => {
    const rd = runeData();
    const id = (cast as { playerId?: number } | null)?.playerId;
    if (!rd || typeof id !== "number" || (!rd.supplies && !rd.negated))
      return undefined;
    const p = player(id);
    const worn = p.equipment.ids.filter((i) => i > 0);
    const kept = rd.filterWorn?.(p, worn) ?? worn;
    return {
      supplies: rd.supplies?.(p) ?? null,
      negated: rd.negated ? [...rd.negated(kept)] : null,
    };
  };
  const quoteCost = (
    costs: unknown,
    inventory: unknown,
    equippedItems: unknown,
    spellId: unknown,
  ) => {
    const checked = fromWire(
      call("magic.checkCost", [
        costs,
        inventory,
        equippedItems,
        { costSelection: true, spellId },
      ]),
    ) as import("./types").SpellCostCheck & {
      costRequest?: import("./engineProviders").SpellCostRequest;
    };
    const { costRequest, ...outcome } = checked;
    const select = runeData()?.costs;
    if (!costRequest || !select) return { outcome, request: costRequest };
    let selected: Json;
    try {
      selected = readPolicy(
        () => select(JSON.parse(JSON.stringify(costRequest))) as Json,
      );
    } catch (error) {
      refused("Rune cost policy", error);
      selected = false;
    }
    return {
      request: costRequest,
      outcome:
        selected === null
          ? outcome
          : (fromWire(
              call("magic.checkCost", [
                costs,
                inventory,
                equippedItems,
                { selectedCosts: selected },
              ]),
            ) as import("./types").SpellCostCheck),
    };
  };
  const hostOverrides: Record<string, Override> = {
    "inventory.commit": (_self, [player, plan]) =>
      call("inventory.commit", [
        player,
        snapshotJson(plan, () => {
          throw new TypeError("Invalid inventory commit");
        }),
      ]),
    "world.state.get": (_self, args) =>
      jsonStateGet("world.state", undefined, args),
    "skills.addXp": (_s, [p, skill, xp, context]) => {
      if (transport.authorize && !transport.authorize("skills.addXp"))
        throw new Error("Policy cannot award XP");
      const options = context as
        | { source?: "combat" | "skill" | "quest" | "other"; grantKey?: string }
        | undefined;
      // A receipted journal already froze its earning-time decision. Ordinary
      // immediate awards decide once here, before crossing into the native host.
      const amount =
        options?.grantKey === undefined
          ? adjustSkillXp(
              p as Player,
              Number(skill),
              Number(xp),
              options?.source ?? "skill",
            )
          : xp;
      return result(call("skills.addXp", [p, skill, amount, context]));
    },
    "magic.checkCost": (_s, [costs, inventory, equippedItems, spellId = 0]) =>
      runeData()?.costs
        ? quoteCost(costs, inventory, equippedItems, spellId).outcome
        : fromWire(call("magic.checkCost", [costs, inventory, equippedItems])),
    "magic.maxCasts": (
      _s,
      [costs, inventory, equippedItems, limit, spellId = 0],
    ) => {
      if (!runeData()?.costs)
        return fromWire(
          call("magic.maxCasts", [costs, inventory, equippedItems, limit]),
        );
      if (
        typeof limit !== "number" ||
        !Number.isSafeInteger(limit) ||
        limit <= 0
      )
        return 0;
      const left = (inventory as import("./types").ItemStack[]).map((item) => ({
        ...item,
      }));
      let casts = 0;
      while (casts < limit) {
        const { outcome, request } = quoteCost(
          costs,
          left,
          equippedItems,
          spellId,
        );
        if (!outcome.canCast) break;
        const bill = outcome.runesConsumed ?? [];
        if (bill.length === 0) return limit;
        let repeats = 1;
        const batch = runeData()?.costBatchSize;
        if (batch && request) {
          try {
            repeats = readPolicy(() =>
              batch(
                JSON.parse(JSON.stringify(request)),
                bill.map((item) => ({ ...item })),
              ),
            ) as number;
          } catch (error) {
            refused("Rune cost batch policy", error);
            return 0;
          }
          if (!Number.isSafeInteger(repeats) || repeats < 1) return 0;
        }
        const totals = new Map<number, number>();
        for (const item of bill)
          totals.set(
            item.runeId,
            (totals.get(item.runeId) ?? 0) + item.quantity,
          );
        repeats = Math.min(repeats, limit - casts);
        for (const [id, quantity] of totals) {
          if (!Number.isSafeInteger(quantity) || quantity <= 0) return 0;
          const available = left.reduce(
            (sum, item) => sum + (item.itemId === id ? item.quantity : 0),
            0,
          );
          repeats = Math.min(repeats, Math.floor(available / quantity));
        }
        if (repeats <= 0) break;
        for (const [id, quantity] of totals) {
          let remaining = repeats * quantity;
          for (const item of left) {
            if (item.itemId !== id) continue;
            const paid = Math.min(item.quantity, remaining);
            item.quantity -= paid;
            remaining -= paid;
          }
        }
        casts += repeats;
      }
      return casts;
    },
    "magic.validateCast": (_s, [cast]) => {
      const sources = castSources(cast as Json);
      const select = runeData()?.costs;
      if (!select)
        return fromWire(
          call("magic.validateCast", sources ? [cast, sources] : [cast]),
        );
      const checked = fromWire(
        call("magic.validateCast", [
          cast,
          { ...((sources as object) ?? {}), costSelection: true },
        ]),
      ) as import("./types").SpellCastOutcome & {
        costRequest?: import("./engineProviders").SpellCostRequest;
      };
      const { costRequest, ...outcome } = checked;
      if (
        !costRequest ||
        (!checked.success && checked.reason !== "out_of_runes")
      )
        return outcome;
      let selected: Json;
      try {
        selected = readPolicy(() => select(costRequest) as Json);
      } catch (error) {
        refused("Rune cost policy", error);
        selected = false;
      }
      if (selected === null) return outcome;
      return fromWire(
        call("magic.validateCast", [
          cast,
          { ...((sources as object) ?? {}), costs: selected },
        ]),
      );
    },
    "client.send": (_s, [p, message, fields]) =>
      void call("client.send", [p, (message as { name: string }).name, fields]),
    "data.obj": (_s, [id]) => withParams(call("data.obj", [id])),
    "data.objs.load": (_s, [id]) => withParams(call("data.obj", [id])),
    "data.structs.load": (_s, [id]) =>
      withParams(call("data.structs.load", [id])),
    "data.db.getRows": (_s, [table]) =>
      (call("data.db.getRows", [table]) as Json[]).map(dbRow),
    "events.on": (_s, [event, handler, priority]) => {
      // Bus handlers return nothing; `=> map.set(...)` must not try to send the Map back.
      const listener = (payload: unknown) =>
        void (handler as (p: unknown) => unknown)(payload);
      const id = call("events.on", [event, listener, priority]);
      return { unsubscribe: () => void call("events.off", [id]) };
    },
    // The engine passes `{ data }`; hooks also get the service.
    "interfaces.onOpen": (_s, [group, hook]) =>
      void call("interfaces.onOpen", [group, interfaceHook(hook)]),
    "interfaces.onClose": (_s, [group, hook]) =>
      void call("interfaces.onClose", [group, interfaceHook(hook)]),
    // The lock and `onCleanup` end with the script, whether it finishes or is terminated.
    "scripts.run": (_s, [p, fn, options]) => {
      const o = (options ?? {}) as ScriptOptions;
      let done = false;
      let disconnectListener: Json | undefined;
      let onTerminate: (() => void) | null = null;
      const cleanup = () => {
        if (done) return;
        done = true;
        task.onTerminate = null;
        if (disconnectListener !== undefined)
          call("events.off", [disconnectListener]);
        if (o.lock !== undefined) call("player.locks.state=", [p, "none"]);
        try {
          o.onCleanup?.();
        } finally {
          if (o.resetCamera === true) call("camera.reset", [p]);
        }
      };
      const body = function* (): Script {
        try {
          yield* (fn as ScriptFn)(managedTask);
        } finally {
          cleanup();
        }
      };
      const task = queueScript("scripts.run", p, body, [{ lock: o.lock }]);
      // User termination hooks supplement the service-owned cleanup hook.
      const managedTask: ScriptTask = {
        get promptValue() {
          return task.promptValue;
        },
        terminate: () => task.terminate(),
        get onTerminate() {
          return onTerminate;
        },
        set onTerminate(fn) {
          onTerminate = fn;
        },
      };
      task.onTerminate = () => {
        if (done) return;
        try {
          onTerminate?.();
        } finally {
          cleanup();
        }
      };
      if (o.cancelOnDisconnect === true)
        disconnectListener = call("events.on", [
          "player:disconnect",
          (event: { playerId: number }) => {
            if (event.playerId === (p as Player).id) task.terminate();
          },
          0,
        ]);
      return managedTask;
    },
    "gathering.tracker": (_s, [name]) =>
      call("gathering.tracker", [name]) ? tracker(name as string) : undefined,
    "gathering.registerTracker": (_s, [name, onExpire]) => {
      call("gathering.registerTracker", [name, onExpire]);
      return tracker(name as string);
    },
    "movement.walkStep": (_s, args) => {
      const id = call("movement.walkStep", args);
      return {
        completed: () => call("movement.walkStep.completed", [id]) === true,
        cancel: () => void call("movement.walkStep.cancel", [id]),
      };
    },
  };
  const refused = (name: string, error: unknown) =>
    host.log.error?.(`${name} refused: ${String(error)}`);
  const readPolicy = (fn: () => Json): Json => {
    if (!transport.readPolicy)
      throw new Error("Host does not support read-only policies");
    stamp++;
    reads?.clear();
    try {
      return transport.readPolicy(fn);
    } finally {
      stamp++;
      reads?.clear();
    }
  };
  const adjustSkillXp = (
    player: Player,
    skill: number,
    base: number,
    source: "combat" | "skill" | "quest" | "other",
    extra: Readonly<Record<number, number>> = {},
  ): number => {
    const policy = gamemode?.getSkillXpAward;
    if (!policy) return base;
    try {
      const value = readPolicy(() => {
        xpProjection = { player: player.id, extra };
        try {
          return policy(player, skill, base, { source });
        } finally {
          xpProjection = undefined;
        }
      });
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < 0 ||
        !Number.isSafeInteger(Math.round(value * 10))
      )
        throw new Error("Invalid XP policy result");
      return value;
    } catch (error) {
      refused("XP policy", error);
      return 0;
    }
  };
  const host = Object.assign(bind("", hostShape, undefined, hostOverrides), {
    content: contentServices,
  }) as Host;
  for (const e of extensions)
    if (e.hostGroups) Object.assign(host, e.hostGroups(host));

  const registry = {} as Record<string, unknown>;
  for (const kind of REGISTER_KINDS) {
    registry[kind] = (...args: unknown[]): Registration => {
      const id = call("register", [kind, ...args]);
      return { unregister: () => void call("unregister", [id]) };
    };
  }
  for (const kind of FIND_KINDS)
    registry[kind] = (...args: unknown[]) =>
      result(call("find", [kind, ...args]));

  // Open keys: reading returns the content object, assigning registers it with the engine.
  const providerRegistry = new Proxy({} as ProviderRegistry, {
    get: (_t, kind) => (typeof kind === "string" ? providers[kind] : undefined),
    set: (_t, kind, provider) => {
      if (typeof kind !== "string") return false;
      hooks.setProvider(kind, provider as ProviderObject | undefined);
      return true;
    },
  });
  const hooks: Hooks = {
    providers: providerRegistry,
    resetProviders: () => {
      for (const kind of Object.keys(providers))
        hooks.setProvider(kind, undefined);
    },
    setProvider: (kind, provider) => {
      providers[kind] = provider;
      call("hooks.provider", [kind, provider]);
    },
    onWidgetClose: (groupId, handler) =>
      void call("hooks.widgetClose", [groupId, handler]),
    setEngineProviders: (sections) => {
      const previous = engineProviders;
      engineProviders = sections;
      for (const section of Object.keys(
        ENGINE_PROVIDERS,
      ) as EngineProviderSection[])
        if (sections[section] || previous[section])
          call("hooks.provider", [section, sections[section]]);
    },
    get engineProviders() {
      return engineProviders;
    },
    setGamemode: (next) => {
      const targetPolicy = next.canNpcTargetPlayer;
      const attackFailure = next.getNpcAttackFailure;
      const runPolicy = next.canPlayerRun;
      const energyPolicy = next.getPlayerMovementEnergyDelta;
      const dropPolicy = next.transformDropItemId;
      const dropPlanner = next.planNpcDrops;
      const dropFeedback = next.getNpcDropFeedback;
      const groundPlan = next.getGroundItemPickupPlan;
      const deathPlan = next.getPlayerDeathRecoveryPlan;
      const evasionPolicy = next.shouldNpcEvadeAttack;
      if (evasionPolicy !== undefined && typeof evasionPolicy !== "function")
        throw new TypeError("shouldNpcEvadeAttack must be a function");
      if (dropPolicy !== undefined && typeof dropPolicy !== "function")
        throw new TypeError("transformDropItemId must be a function");
      if (energyPolicy !== undefined && typeof energyPolicy !== "function")
        throw new TypeError("getPlayerMovementEnergyDelta must be a function");
      if (runPolicy !== undefined && typeof runPolicy !== "function")
        throw new TypeError("canPlayerRun must be a function");
      if (targetPolicy !== undefined && typeof targetPolicy !== "function")
        throw new TypeError("canNpcTargetPlayer must be a function");
      if (attackFailure !== undefined && typeof attackFailure !== "function")
        throw new TypeError("getNpcAttackFailure must be a function");
      // Validate before Json marshalling: NaN/Infinity otherwise collapse to null,
      // which cannot be distinguished from an optional callback's absent answer.
      if (dropPlanner !== undefined && typeof dropPlanner !== "function")
        throw new TypeError("planNpcDrops must be a function");
      if (dropFeedback !== undefined && typeof dropFeedback !== "function")
        throw new TypeError("getNpcDropFeedback must be a function");
      if (groundPlan !== undefined && typeof groundPlan !== "function")
        throw new TypeError("getGroundItemPickupPlan must be a function");
      if (deathPlan !== undefined && typeof deathPlan !== "function")
        throw new TypeError("getPlayerDeathRecoveryPlan must be a function");
      const bound: GamemodeHooks = { ...next };
      if (deathPlan !== undefined)
        bound.getPlayerDeathRecoveryPlan = (player, context, losses) =>
          normalizeDeathRecoveryPlan(deathPlan(player, context, losses));
      if (evasionPolicy !== undefined)
        bound.shouldNpcEvadeAttack = (
          player,
          npc,
          type,
          distance,
          weaponId,
        ) => {
          const value = evasionPolicy(player, npc, type, distance, weaponId);
          if (value === undefined) return false;
          if (typeof value !== "boolean")
            throw new TypeError(
              "shouldNpcEvadeAttack must return a boolean or undefined",
            );
          return value;
        };
      if (groundPlan !== undefined)
        bound.getGroundItemPickupPlan = (player, stack) => {
          return normalizeGroundPickupPlan(groundPlan(player, stack));
        };
      if (dropFeedback !== undefined)
        bound.getNpcDropFeedback = (npcTypeId, drops, selected, player) => {
          const value = dropFeedback(
            npcTypeId,
            drops,
            selected,
            player ?? undefined,
          );
          if (value === undefined) return;
          if (
            typeof value !== "string" ||
            value.length < 1 ||
            value.length > 1000 ||
            value.includes("\0")
          )
            throw new TypeError(
              "getNpcDropFeedback must return nonempty text up to 1000 UTF-16 units or undefined",
            );
          return value;
        };
      if (dropPlanner !== undefined)
        bound.planNpcDrops = (npcTypeId, drops, player) => {
          const quantities = drops.map((drop) => drop.quantity);
          const value = dropPlanner(npcTypeId, drops, player ?? undefined);
          if (value === undefined) return;
          if (!Array.isArray(value) || value.length > quantities.length)
            throw new TypeError("Invalid NPC drop plan");
          let previous = -1;
          for (const choice of value) {
            if (
              !choice ||
              Object.keys(choice).some(
                (k) => !["source", "itemIds", "quantity"].includes(k),
              ) ||
              !Number.isSafeInteger(choice.source) ||
              choice.source <= previous ||
              choice.source >= quantities.length ||
              !Number.isSafeInteger(choice.quantity) ||
              choice.quantity < 1 ||
              choice.quantity > quantities[choice.source] ||
              !Array.isArray(choice.itemIds) ||
              choice.itemIds.length < 1 ||
              choice.itemIds.length > 4096 ||
              Array.from(choice.itemIds).some(
                (id: unknown) =>
                  typeof id !== "number" ||
                  !Number.isSafeInteger(id) ||
                  id < 1 ||
                  id > 2147483647,
              )
            )
              throw new TypeError("Invalid NPC drop plan");
            previous = choice.source;
          }
          return value;
        };
      if (dropPolicy !== undefined)
        bound.transformDropItemId = (npcTypeId, itemId, player) => {
          const value = dropPolicy(npcTypeId, itemId, player ?? undefined);
          if (value === undefined) return itemId;
          if (!Number.isSafeInteger(value) || value < 0 || value > 2147483647)
            throw new TypeError(
              "transformDropItemId must return an item ID, zero or undefined",
            );
          return value;
        };
      if (energyPolicy !== undefined)
        bound.getPlayerMovementEnergyDelta = (player, facts) => {
          const value = energyPolicy(player, facts);
          if (value === undefined) return undefined;
          if (!Number.isSafeInteger(value) || value < -10000 || value > 10000)
            throw new TypeError(
              "getPlayerMovementEnergyDelta must return a bounded integer or undefined",
            );
          return value;
        };
      if (runPolicy !== undefined)
        bound.canPlayerRun = (player) => {
          const value = runPolicy(player);
          if (value === undefined) return true;
          if (typeof value !== "boolean")
            throw new TypeError(
              "canPlayerRun must return a boolean or undefined",
            );
          return value;
        };
      if (targetPolicy !== undefined)
        bound.canNpcTargetPlayer = (npc, player, reason) => {
          const value = targetPolicy(npc, player, reason);
          if (value === undefined) return true;
          if (typeof value !== "boolean")
            throw new TypeError(
              "canNpcTargetPlayer must return a boolean or undefined",
            );
          return value;
        };
      if (attackFailure !== undefined)
        bound.getNpcAttackFailure = (player, npc, type, spellId) => {
          const value = attackFailure(player, npc, type, spellId);
          if (value !== undefined && typeof value !== "string")
            throw new TypeError(
              "getNpcAttackFailure must return a string or undefined",
            );
          return value;
        };
      call("hooks.gamemode", [bound]);
      gamemode = next;
    },
  };

  // Names the content function whose result cannot cross.
  const resultOf = (fn: AnyFn | undefined, value: unknown): Json => {
    try {
      return isScript(value) ? { $script: adoptScript(value) } : toWire(value);
    } catch (error) {
      if (error instanceof TypeError)
        error.message = `${fn?.name || String(fn).slice(0, 80)} returned: ${error.message}`;
      throw error;
    }
  };

  const entry: SandboxEntry = {
    invoke: (binding, event) => {
      stamp++;
      const fn = fns.get(binding);
      return resultOf(fn, fn?.(...([fromWire(event)] as never[])));
    },
    callback: (id, args) => {
      stamp++;
      const fn = fns.get(id);
      return resultOf(fn, fn?.(...(args.map(fromWire) as never[])));
    },
    poll: (fn) => {
      stamp++;
      return (fns.get(fn) as (() => boolean) | undefined)?.() === true;
    },
    resume: (id, input) => {
      stamp++;
      const script = scripts.get(id);
      if (!script) throw new Error(`no script ${id}`);
      if (script.task.pendingPrompt) {
        script.task.promptValue = input;
        script.task.pendingPrompt = false;
      }
      const step = script.gen.next(input);
      if (step.done) {
        scripts.delete(id);
        return { done: true };
      }
      if (step.value.kind === "prompt") script.task.pendingPrompt = true;
      return toWire(step.value);
    },
    dropScript: (id) => void scripts.delete(id),
    dropFn: (id) => {
      const fn = fns.get(id);
      if (fn) fnIds.delete(fn);
      fns.delete(id);
    },
    digest: () => [nextFn, nextScript, fns.size, [...scripts.keys()]],
    continueCounters: (fn, script) => {
      nextFn = Math.max(nextFn, fn);
      nextScript = Math.max(nextScript, script);
    },
  };

  current = {
    host,
    registry: registry as unknown as Registry,
    hooks,
    random: () => call("runtime.random", []) as number,
    randomInt: (limit) => call("runtime.randomInt", [limit]) as number,
    now: () => call("runtime.now", []) as number,
    tick: () => call("world.tick", []) as number,
    player,
    npc,
    provide: (name, service) => {
      contentServices[name] = service;
    },
    use: (name) => contentServices[name],
    hostStamp: () => stamp,
    readPolicy,
    adjustSkillXp,
    sharedReads: (fn) => {
      if (reads) return fn();
      reads = new Map();
      try {
        return fn();
      } finally {
        reads = undefined;
      }
    },
    entry,
  };
  return current;
}

const TRACKER_SHAPE = {
  add: "call",
  addWithRandomDuration: "call",
  get: "call",
  getByTile: "call",
  has: "call",
  hasTile: "call",
  remove: "call",
  setExpiry: "call",
} as const satisfies Shape<ResourceTracker>;

/** Calls the sandbox answers itself (engine/kit-content); they never reach the engine's host. */
export const SANDBOX_METHODS = [
  "register",
  "unregister",
  "find",
  "runtime.random",
  "runtime.randomInt",
  "runtime.now",
] as const;

/** Host methods the runtime calls that no view or service shape declares. */
const RUNTIME_METHODS: readonly HostMethod[] = [
  ...hostMethods("gathering.tracker", TRACKER_SHAPE),
  ...[
    "registry.invokeEngine",
    "events.off",
    "script.terminate",
    "script.onTerminate",
    "movement.walkStep.completed",
    "movement.walkStep.cancel",
    "hooks.provider",
    "hooks.widgetClose",
    "hooks.gamemode",
  ].map((method) => ({ method, kind: "call" as const })),
];

const isCall = (leaf: Leaf): boolean =>
  leaf === "call" || leaf === "hot" || leaf === "script";
const isWritable = (leaf: Leaf): boolean =>
  leaf === "set" || leaf === "hot-set";

// Module-level runtime for content that imported the engine's free functions
// (gameRandom, gameNow, logger). They use the kit the bundle was started with.
let current: Kit | undefined;
const kit = (): Kit => {
  if (!current) throw new Error("@runic/kit used before createKit()");
  return current;
};
export const random = (): number => kit().random();
export const randomInt = (limit: number): number => kit().randomInt(limit);
export const now = (): number => kit().now();
export const tick = (): number => kit().tick();
/** `Kit.sharedReads`; runs `fn` as is before a kit exists (unit tests on a fake host). */
export const sharedReads = <T>(fn: () => T): T =>
  current ? current.sharedReads(fn) : fn();
/** `Kit.hostStamp` when `host` is the kit's own; undefined for any other host (a fake one in tests). */
export const hostStamp = (host: Host): number | undefined =>
  current?.host === host ? current.hostStamp() : undefined;

const READ = /^(get|has|is|find|count)(?![a-z])|^(items|ids)$/;
export const logger: Log = {
  debug: (...args) => kit().host.log.debug(...args),
  info: (...args) => kit().host.log.info(...args),
  warn: (...args) => kit().host.log.warn(...args),
  error: (...args) => kit().host.log.error(...args),
  notify: (...args) => kit().host.log.notify(...args),
};

/** Structural equality over Json-like values (the sandbox has no node:util). */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  )
    return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (
    a instanceof Map ||
    b instanceof Map ||
    a instanceof Set ||
    b instanceof Set
  ) {
    if (
      !(a instanceof Map && b instanceof Map) &&
      !(a instanceof Set && b instanceof Set)
    )
      return false;
    return deepEqual(
      [...a.entries()],
      [...(b as Map<unknown, unknown> | Set<unknown>).entries()],
    );
  }
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      deepEqual(
        (a as Record<string, unknown>)[k],
        (b as Record<string, unknown>)[k],
      ),
  );
}

/** Freeze a per-action policy decision; pending committed awards participate in skill reads. */
export const planSkillXp = (
  player: Player,
  skill: number,
  base: number,
  source: "combat" | "skill" | "quest" | "other",
  extra?: Readonly<Record<number, number>>,
): number =>
  current ? current.adjustSkillXp(player, skill, base, source, extra) : base;

/** Scripted collectors use the same read-only boundary and schema as native Take. */
export function planGroundPickup(
  player: Player,
  stack: GroundItem,
  policy?: GamemodeHooks["getGroundItemPickupPlan"],
): GroundPickupPlan | undefined {
  if (!policy) return;
  const result = kit().readPolicy(() => {
    const value = normalizeGroundPickupPlan(
      policy(player, JSON.parse(JSON.stringify(stack))),
    );
    return value === undefined ? null : (value as unknown as Json);
  });
  return normalizeGroundPickupPlan(result === null ? undefined : result);
}
