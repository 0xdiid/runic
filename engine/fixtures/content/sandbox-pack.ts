// kit-content's sandbox tests (engine/kit-content/tests/sandbox.rs), written against @runic/kit.
import { createKit, wait, type Kit } from "@runic/kit";

export { createKit };

export function register(kit: Kit) {
  const { registry, host } = kit;
  const reg = registry as unknown as Record<
    string,
    (...args: unknown[]) => unknown
  >;
  registry.registerLocInteraction(
    1530,
    (e) => {
      const opens = e.player.vars.getVarp(10) + 1;
      e.player.vars.setVarp(10, opens);
      e.player.inventory.setSlot(0, 995, opens * 10);
      host.messages.game(e.player, `You open the door (${opens}).`);
      return { opens } as never;
    },
    "Open",
  );
  registry.registerTickHandler((e) => {
    for (const p of host.world.players())
      p.vars.setVarp(11, p.vars.getVarp(11) + e.tick);
  });
  registry.registerLocInteraction(1531, (e) =>
    (function* () {
      host.messages.game(e.player, "start");
      const got = yield wait(2);
      host.messages.game(e.player, `resumed with ${String(got)}`);
    })(),
  );
  const command = (
    name: string,
    fn: (e: { player: ReturnType<Kit["player"]>; n: number }) => unknown,
  ) => reg.registerCommand(name, fn);
  command("readonly", (e) => {
    if (e.n === 9) void Promise.resolve().then(() => e.player.vars.setVarp(30,9));
    let outcome: unknown;
    try {
      outcome = kit.readPolicy(() => {
        if (e.n === 1) { try { e.player.vars.setVarp(30,99); } catch {} }
        if (e.n === 2) Math.random();
        if (e.n === 3) { try { command("forbidden-registration", () => null); } catch {} }
        if (e.n === 4 || e.n === 5 || e.n === 6) {
          void Promise.resolve().then(() => e.player.vars.setVarp(30,99));
          if (e.n === 5) throw Error("after queued job");
          if (e.n === 6) { for (;;) {} }
        }
        if (e.n === 7) return Promise.resolve(7) as never;
        if (e.n === 8) { try { kit.readPolicy(() => 7); } catch {} }
        return {value:e.player.vars.getVarp(30),time:Date.now()};
      });
    } catch { outcome = "refused"; }
    return outcome;
  });
  command("roll", () => ({
    r: [Math.random(), Math.random(), kit.random(), kit.randomInt(10)],
    now: Date.now(),
    date: new Date().getTime(),
    kitNow: kit.now(),
  }));
  command("spin", () => {
    for (;;) {}
  });
  command("hog", () => {
    const a: string[] = [];
    for (;;) a.push("x".repeat(4096) + a.length);
  });
  command("bad", () => kit.player(999).vars.getVarp(1));
  command("timers", (e) => {
    const order: string[] = [];
    setTimeout(() => {
      order.push("t10");
      e.player.vars.setVarp(20, order.join(",").length);
      console.log(order.join(","));
    }, 10);
    setTimeout(() => order.push("t0"), 0);
    const cancelled = setTimeout(() => order.push("never"), 0);
    clearTimeout(cancelled);
    queueMicrotask(() => order.push("micro"));
    Promise.resolve().then(() => order.push("promise"));
    order.push("sync");
  });
  command("globals", () =>
    [
      "fetch",
      "performance",
      "setInterval",
      "setImmediate",
      "WeakRef",
      "FinalizationRegistry",
      "process",
      "require",
      "__kit_call",
    ].filter(
      (n) => typeof (globalThis as Record<string, unknown>)[n] !== "undefined",
    ),
  );
  command("find", () => [
    registry.findLocInteraction(1530, "open") !== undefined,
    registry.findLocInteraction(1530, "close") !== undefined,
  ]);
  command("bench", (e) => {
    const p = kit.player(1);
    for (let i = 0; i < e.n; i++) p.vars.getVarp(1);
  });
  command("noop", () => {});
  // Dialog-style callback: the engine calls `onSelect` later through its fn handle.
  command("callback", (e) => ({
    $fn: 0,
    cb: (choice: number) => e.player.vars.setVarp(30, choice + 1),
  }));
  registry.registerItemOnItem(1755, 1623, () => "chisel" as never);
  registry.registerWidgetAction({ widgetId: 100, handler: () => "a" as never });
  registry.registerWidgetAction({ handler: () => "any" as never });
  const zone = registry.registerZone(
    { id: " pen ", minX: 10, maxX: 0, minY: 0, maxY: 5 },
    { enter: () => {} },
  );
  command("unzone", () => zone.unregister());
}
