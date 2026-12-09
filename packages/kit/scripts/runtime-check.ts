// Smallest check of the thin runtime against a fake transport: views, handles, scripts, events.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createKit, customMessage, defineMessage, engineProviderErrors, messageSchemaErrors, wait, until, askCount, type Json, type Player, type ItemOnItemEvent } from "../src/index";
import { engineProvidersJson } from "./engine-providers";

const calls: { method: string; args: readonly Json[] }[] = [];
const replies: Record<string, Json> = {
    "player.position.x": 3222,
    "player.vars.getVarbit": 7,
    "register": 41,
    "world.tick": 100,
};
const kit = createKit({ call: (method, args) => (calls.push({ method, args }), replies[method] ?? null) });
const last = () => calls[calls.length - 1];

// Views: one host call per member, the player id first; identity is stable per id.
const p = kit.player(5);
assert.equal(p.position.x, 3222);
assert.deepEqual(last(), { method: "player.position.x", args: [5] });
assert.equal(p.vars.getVarbit(4070), 7);
assert.deepEqual(last().args, [5, 4070]);
p.locks.state = "full";
assert.deepEqual(last(), { method: "player.locks.state=", args: [5, "full"] });
assert.equal(p.locks.acquire("full"), undefined);
assert.deepEqual(last(), { method: "player.locks.acquire", args: [5, "full"] });
replies["player.locks.acquire"] = 12;
assert.equal(p.locks.acquire("full"), 12);
assert.equal(p.locks.acquire("full", "test.sequence"), 12);
assert.deepEqual(last(), { method: "player.locks.acquire", args: [5, "full", "test.sequence"] });
replies["player.locks.owned"] = 12;
assert.equal(p.locks.owned("test.sequence"), 12);
assert.deepEqual(last(), { method: "player.locks.owned", args: [5, "test.sequence"] });
replies["actions.cancelSequence"] = 2;
assert.equal(kit.host.actions.cancelSequence(p, "test.sequence", 12), 2);
assert.deepEqual(last(), { method: "actions.cancelSequence", args: [{ $player: 5 }, "test.sequence", 12] });
replies["player.locks.owns"] = true;
assert.equal(p.locks.owns(12), true);
assert.deepEqual(last(), { method: "player.locks.owns", args: [5, 12] });
replies["player.locks.release"] = false;
assert.equal(p.locks.release(11), false);
assert.deepEqual(last(), { method: "player.locks.release", args: [5, 11] });
replies["actions.schedule"] = { ok: true, actionId: "9007199254740993", executeTick: 108 };
assert.deepEqual(kit.host.actions.schedule(5, { kind: "test.step", data: {}, delayTicks: 1 }, 100), replies["actions.schedule"]);
assert.deepEqual(last(), { method: "actions.schedule", args: [5, { kind: "test.step", data: {}, delayTicks: 1 }, 100] });
replies["actions.pending"] = true;
assert.equal(kit.host.actions.pending(p, "9007199254740993"), true);
assert.deepEqual(last(), { method: "actions.pending", args: [{ $player: 5 }, "9007199254740993"] });
replies["actions.cancel"] = false;
assert.equal(kit.host.actions.cancel(p, "9007199254740993"), false);
assert.deepEqual(last(), { method: "actions.cancel", args: [{ $player: 5 }, "9007199254740993"] });
assert.equal(kit.player(5), p);
// The host's null is "none": calls and getters answer undefined, as the view types say.
assert.equal(kit.host.interfaces.currentChatboxModal(p), undefined);
assert.equal(p.combat.target(), undefined);

// Services: views cross as refs, functions as fn handles.
kit.host.messages.game(p, "hi");
assert.deepEqual(last(), { method: "messages.game", args: [{ $player: 5 }, "hi"] });
assert.throws(() => kit.host.messages.notify(1, new Map() as unknown as Json), /Maps and Sets/);

// Reverse param lookup is a typed, read-only cache query.
replies["data.objsWithParam"] = [2, 9];
assert.deepEqual(kit.host.data.objsWithParam(987), [2, 9]);
assert.deepEqual(last(), { method: "data.objsWithParam", args: [987] });
kit.host.data.objsWithParam(987, "kind");
assert.deepEqual(last(), { method: "data.objsWithParam", args: [987, "kind"] });
kit.host.data.objsWithParam(987, 0);
assert.deepEqual(last(), { method: "data.objsWithParam", args: [987, 0] });

// Database row helpers hydrate sparse column records locally; table metadata
// preserves its null slots, tuple types and cache defaults across the transport.
replies["data.db.getRows"] = [{ id: 7, table: 300, columns: {
    "2": { columnId: 2, types: [0, 36], values: [5, "first", -1, "second"] },
} }];
const databaseRows = kit.host.data.db.getRows(300);
assert.deepEqual(last(), { method: "data.db.getRows", args: [300] });
const callCountBeforeColumns = calls.length;
assert.deepEqual(databaseRows[0].getColumn(2)?.values, [5, "first", -1, "second"]);
assert.deepEqual(databaseRows[0].getColumn(2)?.types, [0, 36]);
assert.equal(databaseRows[0].getColumn(0), undefined);
assert.equal(calls.length, callCountBeforeColumns);
replies["data.db.getTables"] = [{ id: 300, columns: [null, null, {
    columnId: 2, types: [0, 36], defaultValues: [9, "fallback"],
}] }];
assert.deepEqual(kit.host.data.db.getTables(), replies["data.db.getTables"]);
assert.deepEqual(last(), { method: "data.db.getTables", args: [] });

// Registration keeps the handler in the sandbox; the engine invokes it with a hydrated event.
let seen: ItemOnItemEvent | undefined;
kit.registry.registerItemOnItem(1, 2, (e) => void (seen = e));
const handler = last().args[3] as { $fn: number };
assert.equal(last().method, "register");
kit.entry.invoke(handler.$fn, { $event: 1, player: { $player: 5 }, source: { slot: 0, itemId: 1 }, target: { slot: 1, itemId: 2 }, tick: 100 });
assert.equal(seen?.player, p);
assert.equal(seen?.services, kit.host);

// Scripts: suspend conditions cross as data; prompts resume with the reply.
let ready = false;
const task = p.queue.weak(function* (t) {
    yield wait(2);
    yield until(() => ready);
    const n = yield* askCount();
    kit.host.messages.game(p, `got ${n} (${String(t.promptValue)})`);
});
const queued = last();
assert.equal(queued.method, "player.queue.weak");
const sid = (queued.args[1] as { $script: number }).$script;
assert.deepEqual(kit.entry.resume(sid, null), { kind: "wait", ticks: 2 });
const pending = kit.entry.resume(sid, null) as { kind: string; predicate: { $fn: number } };
assert.equal(pending.kind, "until");
assert.equal(kit.entry.poll(pending.predicate.$fn), false);
ready = true;
assert.equal(kit.entry.poll(pending.predicate.$fn), true);
assert.deepEqual(kit.entry.resume(sid, null), { kind: "prompt", prompt: "count" });
assert.deepEqual(kit.entry.resume(sid, 12), { done: true });
assert.deepEqual(last().args, [{ $player: 5 }, "got 12 (12)"]);
task.onTerminate = () => {};
assert.equal(last().method, "script.onTerminate");

// Engine providers: one registration per section, functions as handles; the checklist is current.
const all = () => [];
kit.hooks.setEngineProviders({ specials: { all } });
assert.equal(last().method, "hooks.provider");
assert.equal(last().args[0], "specials");
assert.ok((last().args[1] as { all: { $fn: number } }).all.$fn > 0);
assert.equal(kit.hooks.engineProviders.specials?.all, all);
assert.deepEqual(engineProviderErrors({ specials: { all } }, ["specials"]), []);
assert.deepEqual(engineProviderErrors({ runes: { pay: all, spendCharge: all } as never }), [
  "runes.pay: the engine does not read it",
  "runes.spendCharge: the engine does not read it",
]);
assert.deepEqual(
  engineProviderErrors({ specials: {} as never, spells: { all, bogus: all } as never }, ["prayers"]),
  ["prayers: expected by the game but not registered", "specials.all: required", "spells.bogus: the engine does not read it"],
);
assert.equal(
  fs.readFileSync(new URL("../engine-providers.json", import.meta.url), "utf8"),
  engineProvidersJson(),
  "engine-providers.json is stale: node --import tsx packages/kit/scripts/engine-providers.ts",
);

// Custom messages: the send crosses as its name; schemas are checked at build.
const ping = defineMessage("ping", { n: "int", tags: { optional: { list: "string" } } });
kit.host.client.send(p, ping, { n: 1 });
assert.deepEqual(last(), { method: "client.send", args: [{ $player: 5 }, "ping", { n: 1 }] });
assert.deepEqual(customMessage(ping, { n: 2 }), { type: "custom", payload: { name: "ping", fields: { n: 2 } } });
assert.deepEqual(messageSchemaErrors([ping]), []);
assert.deepEqual(
  messageSchemaErrors([ping, defineMessage("Bad", { x: "float" as never, y: { list: { optional: "int" } } as never })]),
  ['message "Bad": not a snake_case name', 'message "Bad".x: unknown type "float"', 'message "Bad".y[]: optional only on a record field'],
);

console.log("runtime-check: ok");

// Module-scope state a function mutates is flagged; load-time tables and constants are not.
{
  const { moduleState, checkModuleState } = await import("./module-state");
  const src = `
let count = 0;
const seen = new Map<number, number>();
const table = new Map<number, number>([[1, 2]]);
// module-state: load (filled by register)
const registry = new Map<string, number>();
// module-state: load
const unexplained = new Map<string, number>();
const ids = new Set([1, 2]);
table.set(3, 4);
export function hit(id: number) { count++; seen.set(id, 1); return ids.has(id) && table.get(id); }
export function register(k: string) { registry.set(k, 1); unexplained.set(k, 1); }`;
  assert.deepEqual(moduleState("m.ts", src, "m.ts"), ["m.ts:count", "m.ts:seen", "m.ts:unexplained"]);

  // Factory closures: a returned closure or object whose locals a retained nested function mutates.
  const factory = `
export function createCooldowns() {
  const ready = new Map<number, number>();
  let casts = 0;
  // module-state: sandbox (one dialog's guard)
  let consumed = false;
  const total = [1, 2].reduce((sum, n) => { let acc = sum; acc += n; return acc; }, 0);
  const mapped: number[] = [];
  [1, 2].forEach((n) => mapped.push(n));
  const bump = (effects: number[]) => { effects.push(total); };
  return {
    cast(id: number, tick: number) { casts++; consumed = true; ready.set(id, tick + 3); bump(mapped); },
  };
}
export function plain() { let n = 0; const f = () => { n++; }; f(); return n; }
export const counter = () => { let n = 0; return () => n++; };`;
  assert.deepEqual(moduleState("f.ts", factory, "f.ts"),
    ["f.ts:counter.n", "f.ts:createCooldowns.casts", "f.ts:createCooldowns.ready"]);

  // Component state a handler writes; render-time writes and marked state are not.
  const component = `
export function Shop() {
  const latest = useRef(0);
  latest.current = 1;
  const npc = useRef<number | undefined>(undefined);
  const seen = useRef(new Set<number>()).current;
  const [open, setOpen] = useState(false);
  const [fixed] = useState(() => new Map<number, number>());
  // module-state: sandbox (guards a running script)
  const busy = useRef(false);
  const onOp = (id: number) => { npc.current = id; seen.add(id); setOpen(true); busy.current = true; return fixed.get(id); };
  return onOp;
}`;
  assert.deepEqual(moduleState("c.tsx", component, "c.tsx"), ["c.tsx:Shop.npc", "c.tsx:Shop.seen", "c.tsx:Shop.setOpen"]);

  // Class fields mutated after construction; constructor writes, host calls and marked classes are not.
  const classes = `
export class Store {
  private readonly stock = new Map<number, number>();
  private readonly table = new Map<number, number>();
  private count = 0;
  private host = { inventory: { add(_: number) {} } };
  constructor() { this.table.set(1, 1); }
  buy(id: number) { this.stock.set(id, 1); this.count++; this.host.inventory.add(id); return this.table.get(id); }
}
// module-state: sandbox (a model owned by one open screen)
export class Model { value = 0; step() { this.value++; } }`;
  assert.deepEqual(moduleState("k.ts", classes, "k.ts"), ["k.ts:Store#count", "k.ts:Store#stock"]);

  // An exported container mutated through an import is the exporter's state.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "module-state-"));
  fs.writeFileSync(path.join(dir, "state.ts"), "export const bosses = new Map<number, number>();\nexport const TABLE = { a: 1 };\n");
  fs.writeFileSync(path.join(dir, "use.ts"), 'import { bosses, TABLE } from "./state";\nexport function spawn(id: number) { bosses.set(id, 1); return TABLE.a; }\n');
  const errors = checkModuleState(["state.ts", "use.ts"].map((f) => ({ abs: path.join(dir, f), rel: `c/${f}` })));
  assert.deepEqual(errors.map((e) => e.split(": ")[0]), ["c/state.ts:bosses"]);
  fs.rmSync(dir, { recursive: true });
}
