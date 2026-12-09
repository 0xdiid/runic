// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { createKit, type Json } from "@runic/kit";
import { getRunicRoot, useSelect, useVarp } from "../src/index";

// KIT-15: a Runic root over a real kit (host calls through a transport), so host reads and writes are counted.
test("a player dispatch re-reads the scope only when host state may have changed", () => {
  const varps = new Map<number, number>();
  const counts = new Map<string, number>();
  let handler = 0;
  const kit = createKit({
    call: (method: string, args: Json[]): Json => {
      counts.set(method, (counts.get(method) ?? 0) + 1);
      const fn = args.find((a) => typeof a === "object" && a !== null && "$fn" in a) as { $fn: number } | undefined;
      if (method === "register" && fn) handler = fn.$fn;
      if (method === "player.vars.getVarp") return varps.get(args[1] as number) ?? 0;
      if (method === "player.vars.setVarp") varps.set(args[1] as number, args[2] as number);
      if (method === "register" || method === "events.on") return 1;
      return null;
    },
  });
  const root = getRunicRoot(kit.registry, kit.host);
  let write = false;
  function Quest() {
    useVarp(5);
    useVarp(5);
    const talk = ({ player }: { player: { vars: { setVarp(id: number, v: number): void; getVarp(id: number): number } } }) => {
      if (write) player.vars.setVarp(5, player.vars.getVarp(5) + 1);
    };
    return <npc id={7} hydrate ops={{ "talk-to": talk }} />;
  }
  root.mountPlayer(<Quest />);
  root.ensurePlayer(kit.player(1));
  assert.ok(handler > 0, "talk-to is registered");
  const reads = () => counts.get("player.vars.getVarp") ?? 0;
  const talk = () => {
    const before = reads();
    kit.entry.invoke(handler, { $event: 1, player: { $player: 1 }, npcId: 7, option: "talk-to" } as Json);
    return reads() - before;
  };
  assert.equal(talk(), 1, "a handler that only reads: one re-read for both selectors (shared reads), none after it");
  write = true;
  assert.equal(talk(), 3, "a handler that writes: re-read before, its own read, and re-read after");
  root.unmount();
});

test("entering an eager area retains its owned actor after a read-only zone handler", () => {
  let x = 0, registration = 0, nextNpc = 0, enter = 0, exit = 0;
  const live = new Set<number>();
  const owners: Json[] = [];
  const kit = createKit({ call: (method, args): Json => {
    if (method === "register") {
      if (args[0] === "registerZone") {
        const handlers = args[2] as { enter?: { $fn: number }; exit?: { $fn: number } };
        if (handlers.enter) enter = handlers.enter.$fn;
        if (handlers.exit) exit = handlers.exit.$fn;
      }
      return ++registration;
    }
    if (method === "player.position.x") return x;
    if (method === "player.position.y" || method === "player.position.level") return 0;
    if (method === "player.position.worldViewId") return -1;
    if (method === "world.players") return [];
    if (method === "npcs.spawn") {
      const request = args[0] as { ownerPlayerId: number };
      owners.push(request.ownerPlayerId);
      live.add(++nextNpc);
      return { $npc: nextNpc };
    }
    if (method === "npcs.get") return live.has(args[0] as number) ? { $npc: args[0] } : null;
    if (method === "npcs.remove") live.delete(args[0] as number);
    if (method === "npc.typeId") return 7;
    return null;
  } });
  const root = getRunicRoot(kit.registry, kit.host);
  function Area() {
    const inside = useSelect(p => p.position.x >= 10, false);
    return <><zone id="actor-area" bounds={{ minX: 10, minY: 0, maxX: 20, maxY: 20 }}
      onEnter={() => {}} onExit={() => {}} />{inside && <npc id={7} at={{ x: 15, y: 5, level: 0 }} />}</>;
  }
  const dispatch = (binding: number) => kit.entry.invoke(binding, { $event: 1, player: { $player: 1 } });
  root.mountPlayer(<Area />);
  root.ensurePlayer(kit.player(1));
  assert.equal(live.size, 0);
  x = 11; dispatch(enter);
  assert.equal(live.size, 1, "the actor must remain after the entry callback returns");
  dispatch(enter);
  assert.equal(nextNpc, 1, "another dispatch retains the same actor");
  x = 0; dispatch(exit);
  assert.equal(live.size, 0, "leaving retires the actor");
  x = 11; dispatch(enter);
  assert.equal(live.size, 1);
  assert.deepEqual(owners, [1, 1]);
  root.unmount();
  assert.equal(live.size, 0);
});
