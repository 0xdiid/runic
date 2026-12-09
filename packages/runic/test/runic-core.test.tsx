// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { useState } from "react";
import { until, wait, type Player } from "@runic/kit";
import {
  getRunicRoot,
  temporaryLoc,
  useEvent,
  usePlayer,
  useVarp,
} from "../src/index";
import { createFakeWorld, type FakeWorld } from "@runic/kit/testing";

const setup = () => {
  const world = createFakeWorld();
  return { world, root: getRunicRoot(world.registry, world.host) };
};
/** Invoke a found handler with an engine-shaped event. */
const fire = (world: FakeWorld, handler: ((e: any) => unknown) | undefined, player: Player | undefined, event: object = {}) => {
  assert.ok(handler, "handler is bound");
  return handler({ player, services: world.host, tick: world.tick, ...event });
};

test("per-player scopes, probe bindings, shadowing and event.next", () => {
  const { world, root } = setup();
  const { registry } = world;
  let genericCooks = 0;
  registry.registerLocScript({ locId: 114, action: "cook", handler: () => void genericCooks++ });
  const generic = registry.findLocInteraction(114, "cook");
  const seen: Array<[number, number]> = [];
  function Doorway() {
    const player = usePlayer();
    const [stage, setStage] = useVarp(29);
    return (
      <>
        <npc id={4626} hydrate ops={{ "talk-to": () => { seen.push([player.id, stage]); setStage(stage + 1); } }} />
        {stage >= 2 && <loc id={114} hydrate ops={{ cook: (e) => (stage >= 3 ? e.next?.(e) : undefined) }} />}
      </>
    );
  }
  root.mountPlayer(<Doorway />);

  const talk = registry.findNpcInteractionDirect(4626, "talk-to");
  assert.ok(talk, "the probe scope registers the npc op before any player");
  assert.equal(registry.findLocInteraction(114, "cook"), generic, "stage-gated loc not bound yet");

  const alice = world.player(1);
  const bob = world.player(2);
  fire(world, talk, alice, { option: "talk-to" });
  fire(world, talk, bob, { option: "talk-to" });
  fire(world, talk, alice, { option: "talk-to" });
  assert.deepEqual(seen, [[1, 0], [2, 0], [1, 1]], "each player gets their own scope and state");
  assert.equal(alice.vars.getVarp(29), 2);
  assert.equal(bob.vars.getVarp(29), 1);
  assert.deepEqual(world.callsTo("vars.sendVarp").map(([p, id, v]) => [p.id, id, v]), [[1, 29, 1], [2, 29, 1], [1, 29, 2]], "varp writes sync to the client");

  const cook = registry.findLocInteraction(114, "cook");
  fire(world, cook, alice);
  assert.equal(genericCooks, 0, "gated for alice at stage 2");
  fire(world, cook, bob);
  assert.equal(genericCooks, 1, "bob (no binding) falls through to the prior handler");
  fire(world, talk, alice);
  fire(world, cook, alice);
  assert.equal(genericCooks, 2, "at stage 3 alice delegates to e.next");

  alice.vars.setVarp(29, 0);
  fire(world, talk, alice);
  assert.deepEqual(seen.at(-1), [1, 0], "the scope re-read the varp before dispatch");

  root.detachPlayer(1);
  root.detachPlayer(2);
  assert.ok(registry.findNpcInteractionDirect(4626, "talk-to"), "the probe keeps the binding alive for the next login");
  root.unmount();
  assert.equal(registry.findNpcInteractionDirect(4626, "talk-to"), undefined, "unmount releases every binding");
  assert.equal(registry.findLocInteraction(114, "cook"), generic, "the prior loc handler is back on top");
});

test("scripts are data; a returned script runs on the player's queue", () => {
  assert.deepEqual(wait(2), { kind: "wait", ticks: 2 });
  const predicate = () => true;
  assert.deepEqual(until(predicate), { kind: "until", predicate });
  assert.throws(() => wait(0), /at least one tick/);

  const { world, root } = setup();
  root.mountWorld(<loc id={300} hydrate ops={{ open: () => (function* () { yield wait(3); })() }} />);
  const p = world.player(1);
  assert.equal(fire(world, world.registry.findLocInteraction(300, "open"), p), undefined, "the script is consumed, not returned");
  assert.equal(p.scripts.length, 1);
  assert.equal(p.scripts[0].priority, "standard");
  assert.deepEqual(p.scripts[0].script.next().value, { kind: "wait", ticks: 3 });
  root.unmount();
});

test("generic options, actions, widgets, ground items, regions and client messages", () => {
  const { world, root } = setup();
  const { registry } = world;
  const log: string[] = [];
  registry.registerActionHandler("skill.woodcut", () => ({ ok: true, reason: "generic" }) as any);
  const unmount = root.mountWorld(
    <>
      <loc id={-1} ops={{ open: () => void log.push("open:any") }} />
      <npc id={-1} ops={{ "talk-to": () => void log.push("talk:any") }} />
      <item id={-1} worn={{ operate: () => void log.push("operate:any") }} />
      <item id={995} on={{ player: () => void log.push("coins-on-player"), ground: { [526]: () => void log.push("coins-on-bones") } }} />
      <obj id={526} ops={{ take: () => void log.push("take-bones") }} />
      <action kind="skill.woodcut" run={(ctx) => { log.push("woodcut"); return ctx.next!(ctx); }} />
      <widget id={593} op={1} run={() => void log.push("widget")} />
      <ifbutton group={161} at={3} run={() => void log.push("button")} />
      <region id={12850} onEnter={() => void log.push("enter-region")} onLeave={() => void log.push("leave-region")} />
      <drag group={12} run={() => void log.push("drag")} />
    </>,
  );
  const p = world.player(9);
  fire(world, registry.findLocInteraction(12345, "open"), p);
  fire(world, registry.findNpcInteraction(777, "talk-to"), p);
  fire(world, registry.findEquipmentAction(4151, "operate"), p);
  fire(world, registry.findItemOnPlayer(995), p);
  fire(world, registry.findItemOnGround(995, 526), p);
  fire(world, registry.findGroundItemInteraction(526, "take"), p);
  const result = fire(world, registry.findActionHandler("skill.woodcut"), p, { data: {} });
  assert.equal((result as any).reason, "generic", "action handlers delegate to the prior kind handler");
  fire(world, registry.findWidgetAction(593, 1), p, { widgetId: 593, opId: 1 });
  fire(world, registry.findButton(161, 3), p);
  const region = registry.all("region:12850");
  assert.equal(region.length, 1, "one engine registration for both region handlers");
  fire(world, region[0], p, { type: "enter" });
  fire(world, region[0], p, { type: "leave" });
  fire(world, registry.findDragHandler(12), p, { sourceWidgetId: 12 << 16 });
  assert.deepEqual(log, ["open:any", "talk:any", "operate:any", "coins-on-player", "coins-on-bones", "take-bones", "woodcut", "widget", "button", "enter-region", "leave-region", "drag"]);
  unmount();
  assert.equal(registry.findLocInteraction(12345, "open"), undefined, "generic loc option released");
  assert.equal((fire(world, registry.findActionHandler("skill.woodcut"), p) as any).reason, "generic", "prior action handler is restored after unmount");
  root.unmount();
});

test("widget actions stack: every bound handler for a key runs", () => {
  const { world, root } = setup();
  const ran: string[] = [];
  const offA = root.mountWorld(<widget run={() => void ran.push("a")} />);
  root.mountWorld(<widget run={() => void ran.push("b")} />);
  const p = world.player(3);
  fire(world, world.registry.findWidgetAction(1, 1), p);
  assert.deepEqual(ran, ["a", "b"]);
  offA();
  fire(world, world.registry.findWidgetAction(1, 1), p);
  assert.deepEqual(ran, ["a", "b", "b"], "unmounting one leaves the other");
  root.unmount();
});

test("same key bound twice: newer delegates to older through next, then to the prior", () => {
  const { world, root } = setup();
  const { registry } = world;
  const order: string[] = [];
  registry.registerNpcScript({ npcId: 9636, option: "talk-to", handler: () => void order.push("legacy") });
  root.mountPlayer(<npc id={9636} hydrate ops={{ "talk-to": (e) => { order.push("priest"); return e.next?.(e); } }} />);
  const offNature = root.mountPlayer(<npc id={9636} hydrate ops={{ "talk-to": (e) => { order.push("nature"); return e.next?.(e); } }} />);
  const p = world.player(11);
  const talk = () => fire(world, registry.findNpcInteractionDirect(9636, "talk-to"), p);
  talk();
  assert.deepEqual(order, ["nature", "priest", "legacy"], "later mount wins, next walks the Runic stack then the prior handler");
  offNature();
  order.length = 0;
  talk();
  assert.deepEqual(order, ["priest", "legacy"], "unmounting the newer handler restores the older chain");
  root.unmount();
});

test("event.next is undefined at the end of the chain", () => {
  const { world, root } = setup();
  const seen: unknown[] = [];
  root.mountWorld(<loc id={601} hydrate ops={{ open: (e) => void seen.push(e.next) }} />);
  root.mountWorld(<loc id={601} hydrate ops={{ open: (e) => { seen.push(typeof e.next); return e.next?.(e); } }} />);
  fire(world, world.registry.findLocInteraction(601, "open"), world.player(13));
  assert.deepEqual(seen, ["function", undefined]);
  root.unmount();
});

test("a throwing world tree releases only its own bindings", () => {
  const { world, root } = setup();
  root.mountWorld(<loc id={501} hydrate ops={{ open: () => "good" }} />);
  const Bad = () => { throw new Error("boom"); };
  root.mountWorld(<Bad />);
  assert.equal(fire(world, world.registry.findLocInteraction(501, "open"), world.player(12)), "good");
  assert.ok(world.logs.some(([level, message]) => level === "error" && String(message).includes("world tree failed")), "the failure is logged");
  root.unmount();
});

test("a re-render that only swaps closures keeps the binding and does not respawn", () => {
  const { world, root } = setup();
  let bump!: () => void;
  const order: string[] = [];
  const cyclic: any = { name: "engine state" };
  cyclic.self = cyclic;
  function Rerendering() {
    const [n, setN] = useState(0);
    bump = () => setN((v) => v + 1);
    // A fresh cyclic object per render: the prop compare must not recurse forever.
    const fresh: any = { n: 0 };
    fresh.self = fresh;
    return (
      <>
        <npc id={701} hydrate ops={{ "talk-to": () => void order.push(`first:${n}`) }} />
        <npc id={702} at={{ x: 1, y: 1, level: 0 }} {...({ state: cyclic, fresh } as any)} />
      </>
    );
  }
  root.mountWorld(<Rerendering />);
  root.mountWorld(<npc id={701} hydrate ops={{ "talk-to": (e) => { order.push("second"); return e.next?.(e); } }} />);
  const p = world.player(14);
  const talk = () => fire(world, world.registry.findNpcInteractionDirect(701, "talk-to"), p);
  talk();
  bump();
  root.flush();
  talk();
  assert.deepEqual(order, ["second", "first:0", "second", "first:1"], "chain order kept, new closure seen");
  assert.deepEqual(world.callsTo("npcs.spawn").map(([c]) => c.id), [702], "re-render did not respawn the npc");
  root.unmount();
});

test("a changed prop rebinds: a new op key replaces the old one", () => {
  const { world, root } = setup();
  let setOption!: (o: string) => void;
  function Door() {
    const [option, set] = useState("open");
    setOption = set;
    return <loc id={800} hydrate ops={{ [option]: () => option }} />;
  }
  root.mountWorld(<Door />);
  assert.ok(world.registry.findLocInteraction(800, "open"));
  setOption("close");
  root.flush();
  assert.equal(world.registry.findLocInteraction(800, "open"), undefined, "the old key is released");
  assert.equal(fire(world, world.registry.findLocInteraction(800, "close"), world.player(1)), "close");
  root.unmount();
});

test("pre-death with no killer: a player-scope binding allows the death", () => {
  const { world, root } = setup();
  world.registry.registerNpcPreDeath(801, () => "prevent_all_damage");
  root.mountPlayer(<npc id={801} hydrate onPreDeath={(e) => (e.killer ? "prevent" : undefined)} />);
  const p = world.player(15);
  root.ensurePlayer(p);
  const preDeath = world.registry.findNpcPreDeath(801);
  const hit = { proposedDamage: 5, style: 0, hitpointsBefore: 5, hitpointsAfter: 0, cause: "combat" };
  assert.equal(fire(world, preDeath, undefined, { npc: {}, hit }), "allow", "no killer: Allow, not the prior handler");
  assert.equal(fire(world, preDeath, undefined, { npc: {}, killer: p, killerPlayerId: p.id, hit }), "prevent", "the killer's scope decides");
  root.unmount();
});

test("useEvent subscribes once per mount and calls the latest handler", () => {
  const { world, root } = setup();
  const got: string[] = [];
  let bump!: () => void;
  function Listener() {
    const [n, setN] = useState(0);
    bump = () => setN((v) => v + 1);
    useEvent("npc:death", () => void got.push(`n${n}`));
    return null;
  }
  root.mountPlayer(<Listener />);
  assert.equal(world.events.count("npc:death"), 0, "the probe scope subscribes to nothing");
  world.events.emit("player:login", { player: world.player(1) });
  assert.equal(world.events.count("npc:death"), 1);
  bump();
  root.flush();
  assert.equal(world.events.count("npc:death"), 1, "a re-render does not resubscribe");
  world.events.emit("npc:death", { npcTypeId: 1 });
  assert.deepEqual(got, ["n1"], "the handler from the latest render ran");
  world.events.emit("player:logout", { playerId: 1, username: "p1" });
  assert.equal(world.events.count("npc:death"), 0, "logout unsubscribes");
  root.unmount();
});

test("explicit player audiences route shared events once and override legacy numeric subjects", () => {
  const { world, root } = setup();
  const heard: number[] = [];
  let worldEvents = 0;
  function Listener() {
    const player = usePlayer();
    useEvent("npc:death", () => void heard.push(player.id));
    return null;
  }
  function WorldListener() {
    useEvent("npc:death", () => void worldEvents++);
    return null;
  }
  root.mountWorld(<WorldListener />);
  root.mountPlayer(<Listener />);
  const replacement = world.player(1), primary = world.player(3), final = world.player(2);
  for (const player of [replacement, primary, final]) root.ensurePlayer(player);
  world.events.emit("npc:death", {players:[primary,final,primary],killerPlayerId:replacement.id,player:replacement});
  assert.deepEqual(heard,[primary.id,final.id],"explicit subjects replace the obsolete source ID and deduplicate views");
  world.events.emit("npc:death", {players:[],killerPlayerId:replacement.id});
  assert.deepEqual(heard,[primary.id,final.id],"an empty audience never falls back or broadcasts");
  assert.equal(worldEvents,2,"world listeners still observe each event once");
  root.unmount();
});

test("shared event delivery cannot enter a replacement session created by an earlier listener", () => {
  const { world, root } = setup();
  const heard: number[] = [];
  function Listener() {
    const player = usePlayer();
    useEvent("item:obtain", () => {
      heard.push(player.id);
      if (player.id === 1) {
        root.detachPlayer(2);
        const replacement = world.player(2);
        Object.assign(replacement,{sessionIdentity:"2:replacement"});
        root.ensurePlayer(replacement);
      }
    });
    return null;
  }
  root.mountPlayer(<Listener />);
  const first=world.player(1), second=world.player(2);
  root.ensurePlayer(first);root.ensurePlayer(second);
  world.host.events.emit("item:obtain",{player:first,itemId:1,quantity:1,players:[first,second]});
  assert.deepEqual(heard,[1]);
  root.unmount();
});

test("<zone> in player scopes: one engine zone per id, each player's own handler", () => {
  const { world, root } = setup();
  const got: string[] = [];
  function Gate() {
    const me = usePlayer();
    return <zone id="gate" bounds={{ minX: 0, minY: 0, maxX: 3, maxY: 3 }} onEnter={() => void got.push(`p${me.id}`)} />;
  }
  function Bell() {
    return <zone id="gate" bounds={{ minX: 0, minY: 0, maxX: 3, maxY: 3 }} onEnter={() => void got.push("world")} />;
  }
  root.mountPlayer(<Gate />);
  root.mountWorld(<Bell />);
  world.events.emit("player:login", { player: world.player(1) });
  world.events.emit("player:login", { player: world.player(2) });
  assert.equal(world.registry.all("zone:gate#enter").length, 1, "one registration, not one per player");
  const enter = world.registry.findZoneHandler("gate", "enter");
  fire(world, enter, world.player(2));
  assert.deepEqual(got, ["p2"], "the entering player's own handler, which shadows the world's");
  root.unmount();
});

test("player:reattach mounts player trees like a login (a new content epoch)", () => {
  const { world, root } = setup();
  function Listener() {
    useEvent("npc:death", () => {});
    return null;
  }
  root.mountPlayer(<Listener />);
  world.events.emit("player:reattach", { player: world.player(1) });
  assert.equal(world.events.count("npc:death"), 1, "the reattached player's tree is mounted");
  root.unmount();
});

test("<loc at replaces>: owner-scoped temporary loc, reverted on unmount; temporaryLoc one-shots", () => {
  const { world, root } = setup();
  function Chest() {
    const [open] = useVarp(32);
    return open ? <loc id={1001} at={{ x: 10, y: 20, level: 1 }} replaces={1000} oldShape={10} rotation={2} lifetime={5} /> : null;
  }
  root.mountPlayer(<Chest />);
  const locCalls = () => world.calls.filter((c) => c.method.startsWith("locs.")).map((c) => [c.method, ...c.args]);
  assert.equal(locCalls().length, 0, "the probe scope spawns nothing");
  const p = world.player(17, { worldViewId: 4 });
  p.vars.setVarp(32, 1);
  root.ensurePlayer(p);
  assert.deepEqual(locCalls(), [["locs.replaceTemporary", { worldViewId: 4, ownerPlayerId: 17 }, 1000, 1001, { x: 10, y: 20 }, 1, { oldShape: 10, newRotation: 2, lifetimeTicks: 5 }]]);
  p.vars.setVarp(32, 0);
  root.refresh(p);
  assert.deepEqual(locCalls()[1], ["locs.clearTemporary", { worldViewId: 4, ownerPlayerId: 17 }, 1000, { x: 10, y: 20 }, 1, 10, "1"]);
  world.calls.length = 0;
  const revert = temporaryLoc(world.host, { worldView: 7, replaces: 5, id: 0, at: { x: 1, y: 2, level: 0 } });
  revert();
  assert.deepEqual(locCalls(), [
    ["locs.removeTemporary", { worldViewId: 7 }, 5, { x: 1, y: 2 }, 0, undefined],
    ["locs.clearTemporary", { worldViewId: 7 }, 5, { x: 1, y: 2 }, 0, 10, "2"],
  ]);
  root.unmount();
});

test("world npcs and ground items spawn on mount and go on unmount", () => {
  const { world, root } = setup();
  const off = root.mountWorld(
    <>
      <npc id={3000} at={{ x: 5, y: 6, level: 0 }} wander={2} respawn={false} />
      <obj id={995} at={{ x: 5, y: 6, level: 0 }} quantity={10} />
    </>,
  );
  const [spawn] = world.callsTo("npcs.spawn")[0];
  assert.deepEqual({ id: spawn.id, x: spawn.x, wanderRadius: spawn.wanderRadius, respawn: spawn.respawn, worldViewId: spawn.worldViewId, ownerPlayerId: spawn.ownerPlayerId }, { id: 3000, x: 5, wanderRadius: 2, respawn: false, worldViewId: -1, ownerPlayerId: undefined });
  assert.equal(world.callsTo("groundItems.spawn")[0][1], 10);
  off();
  assert.deepEqual(world.callsTo("npcs.remove"), [[100]]);
  assert.deepEqual(world.callsTo("groundItems.remove"), [[1, 10]]);
  root.unmount();
});

test("openFor on a root with nothing mounted still opens the tree", () => {
  const { world, root } = setup();
  const p = world.player(20);
  const close = root.openFor(
    p,
    <interface group={300} slot="chatbox">
      <component at={2} text="Hi" onButton={() => "pressed"} />
    </interface>,
  );
  assert.deepEqual(world.callsTo("interfaces.openChatboxModal").map(([pl, group]) => [pl.id, group]), [[20, 300]]);
  assert.deepEqual(world.callsTo("interfaces.queueWidgetEvent").map(([id, e]) => [id, e.action, e.text]), [[20, "set_text", "Hi"]]);
  assert.equal(fire(world, world.registry.findButton(300, 2), p), "pressed");
  close();
  assert.deepEqual(world.callsTo("interfaces.closeChatboxModal").map(([pl]) => pl.id), [20]);
  assert.equal(world.registry.findButton(300, 2), undefined);
  root.unmount();
});

test("useEvent in player scopes: one bus subscription, and an event about a player reaches only their scope", () => {
  const { world, root } = setup();
  const got: string[] = [];
  function Listener() {
    const me = usePlayer();
    useEvent("equipment:equip", ({ player }) => void got.push(`p${me.id} saw p${player.id}`));
    useEvent("npc:death", () => void got.push(`p${me.id} death`));
    return null;
  }
  root.mountPlayer(<Listener />);
  for (const id of [1, 2, 3]) world.events.emit("player:login", { player: world.player(id) });
  assert.equal(world.events.count("equipment:equip"), 1, "one subscription for every scope");
  world.events.emit("equipment:equip", { player: world.player(2), itemId: 1, previousItemId: -1, slot: 3 });
  assert.deepEqual(got, ["p2 saw p2"]);
  got.length = 0;
  world.events.emit("npc:death", { npcTypeId: 1, killerPlayerId: 3 } as never);
  assert.deepEqual(got, ["p3 death"], "routed by the killer");
  got.length = 0;
  world.events.emit("npc:death", { npcTypeId: 1 } as never);
  assert.deepEqual(got, ["p1 death", "p2 death", "p3 death"], "an event about no player reaches every scope");
  for (const id of [1, 2, 3]) world.events.emit("player:logout", { playerId: id, username: `p${id}` });
  assert.equal(world.events.count("equipment:equip"), 0, "the last logout unsubscribes");
  root.unmount();
});

test("a login renders only the new player's scope", () => {
  const { world, root } = setup();
  const renders: number[] = [];
  function Tree() {
    renders.push(usePlayer().id);
    useEvent("npc:death", () => {}); // listens, so every player mounts it
    return null;
  }
  root.mountPlayer(<Tree />);
  world.events.emit("player:login", { player: world.player(1) });
  renders.length = 0;
  world.events.emit("player:login", { player: world.player(2) });
  world.events.emit("player:logout", { playerId: 2, username: "p2" });
  assert.deepEqual(renders, [2], "player 1's scope is left alone");
  root.unmount();
});

test("KIT-17: a player tree that only binds mounts on its first binding or off its defaults, in login order", () => {
  const { world, root } = setup();
  const { registry } = world;
  const renders: string[] = [];
  function A() {
    renders.push(`A${usePlayer().id}`);
    return <npc id={10} hydrate ops={{ "talk-to": () => "A" }} />;
  }
  function B() {
    renders.push(`B${usePlayer().id}`);
    return (
      <>
        <npc id={10} hydrate ops={{ "talk-to": (e) => `B>${e.next?.(e)}` }} />
        <npc id={20} hydrate ops={{ "talk-to": () => "B" }} />
      </>
    );
  }
  function Listens() {
    renders.push(`L${usePlayer().id}`);
    useEvent("npc:death", () => {});
    return null;
  }
  function Staged() {
    const [stage] = useVarp(30);
    renders.push(`S${usePlayer().id}:${stage}`);
    return null;
  }
  for (const tree of [<A />, <B />, <Listens />, <Staged />]) root.mountPlayer(tree);
  const alice = world.player(1);
  renders.length = 0;
  world.events.emit("player:login", { player: alice });
  assert.deepEqual(renders, ["L1"], "only the tree that listens mounts at login");

  renders.length = 0;
  assert.equal(fire(world, registry.findNpcInteractionDirect(20, "talk-to"), alice), "B");
  assert.deepEqual(renders, ["B1"], "B mounts for its own binding");
  renders.length = 0;
  assert.equal(fire(world, registry.findNpcInteractionDirect(10, "talk-to"), alice), "B>A", "A mounted later still sits before B");
  assert.deepEqual(renders, ["A1", "B1"], "B was released once idle (KIT-19) and remounts with A");

  renders.length = 0;
  alice.vars.setVarp(30, 2);
  root.refresh(alice);
  assert.deepEqual(renders, ["S-2:2"], "a selector off its fallback renders a variant, which only binds, so alice does not mount");
  root.unmount();
});

test("KIT-18: players in one state share a variant; its bindings mount the tree, and one that does more than bind mounts it", () => {
  const { world, root } = setup();
  const { registry } = world;
  const renders: string[] = [];
  function Ticking() {
    useEvent("npc:death", () => {});
    return null;
  }
  function Quest() {
    const [stage] = useVarp(30);
    renders.push(`Q${usePlayer().id}:${stage}`);
    if (stage === 3) return <Ticking />;
    return <npc id={10} hydrate ops={{ "talk-to": () => (stage === 5 ? "done" : "start") }} />;
  }
  root.mountPlayer(<Quest />);
  const login = (id: number, stage: number) => {
    const player = world.player(id);
    player.vars.setVarp(30, stage);
    world.events.emit("player:login", { player });
    return player;
  };
  renders.length = 0;
  const alice = login(1, 5);
  login(2, 5);
  assert.deepEqual(renders, ["Q-2:5"], "alice's state renders one variant, bob shares it, nobody mounts");
  renders.length = 0;
  assert.equal(fire(world, registry.findNpcInteractionDirect(10, "talk-to"), alice), "done");
  assert.deepEqual(renders, ["Q1:5"], "the variant's binding mounts alice's tree");
  renders.length = 0;
  login(3, 3);
  login(4, 3);
  assert.deepEqual(renders, ["Q-3:3", "Q3:3", "Q4:3"], "a variant that listens mounts its players, and is rendered once");
  renders.length = 0;
  const erin = login(5, 0);
  assert.equal(fire(world, registry.findNpcInteractionDirect(10, "talk-to"), erin), "start");
  assert.deepEqual(renders, ["Q5:0"], "the default probe still answers for players at the defaults");
  root.unmount();
});

test("KIT-19: a tree a binding mounted unmounts once the player is idle as its probe, not while it holds state, a script or a modal", () => {
  let modal: number | undefined;
  const world = createFakeWorld({ interfaces: { currentChatboxModal: () => modal } });
  const root = getRunicRoot(world.registry, world.host);
  const { registry } = world;
  function Talk() {
    return <npc id={10} hydrate ops={{ "talk-to": () => "hi" }} />;
  }
  function Slow() {
    return <npc id={20} hydrate ops={{ "talk-to": () => (function* () { yield wait(2); })() }} />;
  }
  function Chat() {
    return <npc id={40} hydrate ops={{ "talk-to": () => void (modal = 40) }} />;
  }
  function Chat2() {
    return <npc id={41} hydrate ops={{ "talk-to": () => void (modal = 41) }} />;
  }
  function Keeps() {
    const [n, setN] = useState(0);
    return <npc id={30} hydrate ops={{ "talk-to": () => setN(n + 1) }} />;
  }
  for (const tree of [<Talk />, <Slow />, <Chat />, <Chat2 />, <Keeps />]) root.mountPlayer(tree);
  const alice = world.player(1);
  world.events.emit("player:login", { player: alice });
  const mounted = () => root.treesOf(alice).map((e) => ((e as { type: { name: string } }).type.name));
  const talk = (npc: number) => fire(world, registry.findNpcInteractionDirect(npc, "talk-to"), alice);
  assert.deepEqual(mounted(), []);

  assert.equal(talk(10), "hi");
  assert.deepEqual(mounted(), [], "an idle tree is released after its dispatch");

  modal = 1;
  talk(10);
  assert.deepEqual(mounted(), ["Talk"], "an open modal keeps a tree whose handler ran under it");
  modal = undefined;
  root.refresh(alice, true);
  assert.deepEqual(mounted(), [], "and the next refresh once it closed releases it");

  talk(40);
  assert.deepEqual(mounted(), ["Chat"], "a dialogue it opened keeps it");
  modal = undefined;
  talk(41);
  assert.deepEqual(mounted(), ["Chat2"], "another tree's dialogue does not");
  modal = undefined;

  talk(20);
  assert.deepEqual(mounted(), ["Slow"], "a running script keeps its tree");
  const script = alice.scripts.at(-1)!.script;
  script.next();
  root.refresh(alice);
  assert.deepEqual(mounted(), ["Slow"]);
  assert.equal(script.next().done, true);
  root.refresh(alice);
  assert.deepEqual(mounted(), [], "released once the script ends");

  talk(30);
  talk(30);
  assert.deepEqual(mounted(), ["Keeps"], "a tree with React state stays mounted");
  root.unmount();
});


test("reattach adopts owned merged ground stacks once and removes only its quantities", () => {
  const tile = { x: 5, y: 6, level: 0 };
  const stacks = [
    { stackId: 70, itemId: 995, quantity: 100, tile, ownerId: undefined },
    { stackId: 71, itemId: 995, quantity: 100, tile, ownerId: 2 },
    { stackId: 72, itemId: 995, quantity: 7, tile, ownerId: 1 },
  ];
  const world = createFakeWorld({ groundItems: { query: () => stacks } });
  const root = getRunicRoot(world.registry, world.host);
  root.mountPlayer(<>
    <obj id={995} at={tile} quantity={3} />
    <obj id={995} at={tile} quantity={3} />
    <obj id={995} at={tile} quantity={3} />
  </>);
  world.events.emit("player:reattach", { player: world.player(1) });
  assert.equal(world.callsTo("groundItems.spawn").length, 1, "only the missing quantity spawns");
  assert.equal(world.callsTo("groundItems.query").length, 3);
  root.unmount();
  assert.deepEqual(world.callsTo("groundItems.remove"), [[72, 3], [72, 3], [1, 3]]);
});

test("ordinary login spawns ground items without adopting another tree's stacks", () => {
  const world = createFakeWorld({ groundItems: { query: () => { throw Error("must not adopt on login"); } } });
  const root = getRunicRoot(world.registry, world.host);
  root.mountPlayer(<obj id={995} at={{ x: 5, y: 6, level: 0 }} quantity={2} />);
  world.events.emit("player:login", { player: world.player(1) });
  assert.equal(world.callsTo("groundItems.spawn").length, 1);
  root.unmount();
});


test("world loc declarations retain explicit spawn shape", () => {
  const { world, root } = setup();
  const off = root.mountWorld(<loc id={801} at={{x: 10, y: 20, level: 0}} shape={22} rotation={2} />);
  assert.deepEqual(world.callsTo("locs.emitChange"), [[0, 801, {x: 10, y: 20}, 0, {newRotation: 2, newShape: 22}]]);
  off();
  assert.deepEqual(world.callsTo("locs.emitChange")[1], [801, 0, {x: 10, y: 20}, 0]);
  root.unmount();
});

test('temporary cleanup owns its write rather than the reusable native slot',()=>{
  const {world,root}=setup();
  try {
    const change={owner:world.player(17),replaces:1000,id:1001,at:{x:10,y:20,level:0}};
    const first=temporaryLoc(world.host,change);
    const second=temporaryLoc(world.host,change);
    assert.equal(first(),false);
    assert.equal(second(),true);
    const third=temporaryLoc(world.host,change);
    assert.equal(second(),false);
    assert.equal(third(),true);
  } finally {root.unmount();}
});

for (const replace of [false,true]) test(`owner-scoped JSX cleanup retries safely after root removal (replacement=${replace})`,()=>{
  let rejected=true, serial=0, current:string|undefined;
  const world=createFakeWorld({locs:{
    replaceTemporary:(scope:any,oldId:number,newId:number,tile:any,level:number,options:any={})=>{
      current=String(++serial);
      return {scope,oldId,newId,tile,level,oldShape:options.oldShape??10,token:current};
    },
    clearTemporary:(_scope:any,_oldId:number,_tile:any,_level:number,_shape:number,token:string)=>{
      if(rejected)throw Error('native clear refused');
      if(token!==current)return false;
      current=undefined;return true;
    },
  }});
  const root=getRunicRoot(world.registry,world.host), player=world.player(1);
  root.mountPlayer(<loc id={1001} replaces={1000} at={{x:10,y:20,level:0}} />);
  root.ensurePlayer(player);root.unmount();
  assert.equal(current,'1');rejected=false;
  const replacement=replace?temporaryLoc(world.host,{owner:player,id:1002,replaces:1000,at:{x:10,y:20,level:0}}):undefined;
  world.advance();assert.equal(current,replace?'2':undefined);
  const calls=world.callsTo('locs.clearTemporary').length;
  world.advance();assert.equal(world.callsTo('locs.clearTemporary').length,calls);
  replacement?.();assert.equal(current,undefined);
});

test('ANY_ITEM_ID inventory options are fallbacks behind concrete item actions, with lifecycle cleanup', () => {
  const {world,root}=setup();const player=world.player(1);const calls:string[]=[];
  const fallback=root.mountWorld(<item id={-1} ops={{drop:()=>{calls.push('fallback');}}} />);
  try {
    fire(world,world.registry.findItemAction(123,'drop'),player);
    assert.equal(world.registry.findItemAction(123,'eat'),undefined);
    const concrete=root.mountWorld(<item id={123} ops={{drop:()=>{calls.push('specific');}}} />);
    fire(world,world.registry.findItemAction(123,'drop'),player);
    fire(world,world.registry.findItemAction(124,'drop'),player);
    concrete();
    fire(world,world.registry.findItemAction(123,'drop'),player);
    assert.deepEqual(calls,['fallback','specific','fallback','fallback']);
    fallback();assert.equal(world.registry.findItemAction(123,'drop'),undefined);
  } finally {root.unmount();}
});
