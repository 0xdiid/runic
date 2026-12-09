// Runs once per sandbox before any content. Installs the deterministic shims and the kit
// transport, and evaluates to the SandboxEntry wrappers the Rust side calls (Json text in and out).
(() => {
  const g = globalThis;
  const { __kit_call: hostCall, __kit_random: hostRandom, __kit_now: hostNow, __kit_log: hostLog, __kit_authorize: hostAuthorize, __kit_read_policy: hostReadPolicy } = g;
  for (const k of ["__kit_call", "__kit_random", "__kit_now", "__kit_log", "__kit_authorize", "__kit_read_policy"]) delete g[k];

  Math.random = () => hostRandom();

  // Date reads the tick's canonical time; explicit dates still work.
  const RealDate = Date;
  function KitDate(...args) {
    if (!new.target) return new RealDate(hostNow()).toString();
    return args.length ? new RealDate(...args) : new RealDate(hostNow());
  }
  KitDate.prototype = RealDate.prototype;
  RealDate.prototype.constructor = KitDate;
  KitDate.now = () => hostNow();
  KitDate.UTC = RealDate.UTC;
  KitDate.parse = RealDate.parse;
  g.Date = KitDate;

  const fmt = (args) =>
    args
      .map((v) => {
        if (typeof v === "string") return v;
        if (v instanceof Error) return v.stack ? `${v}\n${v.stack}` : String(v);
        try {
          return JSON.stringify(v) ?? String(v);
        } catch {
          return String(v);
        }
      })
      .join(" ");
  g.console = {};
  for (const level of ["log", "info", "warn", "error", "debug"]) g.console[level] = (...args) => hostLog(level, fmt(args));

  // Timers never fire on their own: the host drains them, shortest delay first, inside the same call.
  const timers = new Map();
  let timerSeq = 0;
  const authorize = (method) => {
    if (!hostAuthorize(method)) throw new Error(`Policy cannot call ${method}`);
  };
  g.setTimeout = (fn, delay = 0, ...args) => {
    authorize("runtime.setTimeout");
    const id = ++timerSeq;
    timers.set(id, { fn, args, delay: Number(delay) || 0 });
    return id;
  };
  g.clearTimeout = (id) => { authorize("runtime.clearTimeout"); timers.delete(id); };
  g.queueMicrotask = (fn) => {
    authorize("runtime.queueMicrotask");
    void Promise.resolve().then(() => {
      try {
        fn();
      } catch (e) {
        console.error("queueMicrotask callback threw", e);
      }
    });
  };
  const runTimer = () => {
    let best;
    for (const entry of timers) if (!best || entry[1].delay < best[1].delay) best = entry;
    if (!best) return false;
    timers.delete(best[0]);
    best[1].fn(...best[1].args);
    return true;
  };

  // HostTransport (packages/kit/src/wire.ts): a host error is rethrown in the sandbox.
  const transport = {
    authorize: hostAuthorize,
    readPolicy(fn) {
      const result = JSON.parse(hostReadPolicy(() => {
        const value = fn();
        if (value && (typeof value.then === "function" || typeof value.next === "function"))
          throw new Error("Policies must return synchronous values");
        return JSON.stringify(value === undefined ? null : value);
      }));
      if ("err" in result) throw new Error(result.err);
      return JSON.parse(result.ok);
    },
    call(method, args) {
      const r = JSON.parse(hostCall(method, JSON.stringify(args)));
      if ("err" in r) throw new Error(r.err);
      return r.ok ?? null;
    },
  };
  const json = (v) => JSON.stringify(v === undefined ? null : v);
  let entry;

  return {
    // The pack (an IIFE with global name `pack`) exports `createKit` from @runic/kit and a
    // `register(kit)` entry point.
    load() {
      const pack = g.pack;
      g.pack = undefined;
      if (typeof pack?.createKit !== "function" || typeof pack.register !== "function")
        throw new Error("content pack must export createKit and register(kit)");
      const kit = pack.createKit(transport);
      entry = kit.entry;
      pack.register(kit);
    },
    invoke: (fn, event) => json(entry.invoke(fn, JSON.parse(event))),
    callback: (fn, args) => json(entry.callback(fn, JSON.parse(args))),
    poll: (fn) => json(entry.poll(fn)),
    resume: (id, input) => json(entry.resume(id, JSON.parse(input))),
    dropScript: (id) => entry.dropScript(id),
    dropFn: (id) => entry.dropFn(id),
    digest: () => json(entry.digest ? entry.digest() : null),
    continueCounters: (fn, script) => entry.continueCounters?.(fn, script),
    runTimer,
  };
})()
