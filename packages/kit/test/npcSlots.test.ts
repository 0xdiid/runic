// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Json } from "../src/wire";
import { createKit } from "../src/runtime";

test("named actors retain exact scope/configuration across the SDK wire boundary", () => {
    const calls: { method: string; args: readonly unknown[] }[] = [];
    const kit = createKit({ call(method, args) {
        calls.push({ method, args });
        if (["npcs.spawn", "npcs.findBySource", "npcs.replace"].includes(method)) return { $npc: 7 };
        if (method === "npc.sourceKey") return "phase.slot";
        if (method === "npc.createdTick") return 42;
        return null;
    } });
    const config = { id: 123, sourceKey: "phase.slot", x: 20, y: 30, level: 0, spawnOrigin: { x: 10, y: 12, level: 0 }, worldViewId: 9, ownerPlayerId: 3, wanderRadius: 20 };
    const npc = kit.host.npcs.spawn(config)!;
    assert.equal(npc.sourceKey, "phase.slot"); assert.equal(npc.createdTick, 42);
    assert.equal(kit.host.npcs.findBySource("phase.slot", 9, 3)!.id, 7);
    kit.host.npcs.replace(npc, 124, 100);
    assert.deepEqual(calls.filter(c => c.method.startsWith("npcs.")), [
        { method: "npcs.spawn", args: [config] },
        { method: "npcs.findBySource", args: ["phase.slot", 9, 3] },
        { method: "npcs.replace", args: [{ $npc: 7 }, 124, 100] },
    ]);
});

test("slot source and creation tick are fresh facts when an NPC index is reused", () => {
    let key = "old", tick = 4, lifetime = "7:0";
    const kit = createKit({ call(method) {
        if (method === "npcs.get") return { $npc: 7 };
        if (method === "npc.sourceKey") return key;
        if (method === "npc.createdTick") return tick;
        if (method === "npc.lifetimeToken") return lifetime;
        return null;
    } });
    const npc = kit.host.npcs.get(7)!;
    assert.equal(npc.sourceKey, "old"); assert.equal(npc.createdTick, 4);
    assert.equal(npc.lifetimeToken, "7:0");
    key = "new"; tick = 123; lifetime = "7:1";
    assert.equal(npc.sourceKey, "new"); assert.equal(npc.createdTick, 123);
    assert.equal(npc.lifetimeToken, "7:1");
});

test("missing named slots remain undefined and unowned lookups do not invent an owner", () => {
    let args: unknown;
    const kit = createKit({ call(_method, values) { args = values; return null; } });
    assert.equal(kit.host.npcs.findBySource("absent", -1), undefined);
    assert.deepEqual(args, ["absent", -1]);
});

test("movement policy and roaming facts stay fresh after host mutations", () => {
    let radius = 0, policy: Json = { ignoreFlags: 0, bounds: null };
    const kit = createKit({ call(method, args) {
        if (method === "npcs.get") return { $npc: 7 };
        if (method === "npc.spawn.wanderRadius") return radius;
        if (method === "npc.movement.policy") return policy;
        if (method === "npcs.setRoaming") { assert.deepEqual(args[0], { $npc: 7 }); radius = Number(args[1]); return true; }
        if (method === "npcs.setMovementPolicy") { assert.deepEqual(args[0], { $npc: 7 }); policy = args[1]; return true; }
        if (method === "npcs.claimSource") { assert.deepEqual(args, [{ $npc: 7 }, "adopted"]); return true; }
        return null;
    } });
    const npc = kit.host.npcs.get(7)!;
    assert.equal(npc.spawn.wanderRadius, 0); assert.deepEqual(npc.movement.policy, policy);
    assert.equal(kit.host.npcs.setRoaming(npc, 100), true);
    const next = { ignoreFlags: 256, bounds: { minX: 0, minY: 0, maxX: 100, maxY: 100 } };
    assert.equal(kit.host.npcs.setMovementPolicy(npc, next), true);
    assert.equal(npc.spawn.wanderRadius, 100); assert.deepEqual(npc.movement.policy, next);
    assert.equal(kit.host.npcs.claimSource(npc, "adopted"), true);
});
