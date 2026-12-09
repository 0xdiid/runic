// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { RunicRoot, usePlayerRef, usePlayerState, useWorldRef, useWorldState } from "../src/index";
import { renderRoot } from "../src/scope";
import { createFakeWorld, type FakeWorld } from "@runic/kit/testing";

/** A fresh root over the same host: what a content epoch's new sandbox does. */
const rootOf = (world: FakeWorld) => {
  const root = new RunicRoot({ registry: world.registry, services: world.host });
  root.setRenderer(renderRoot);
  return root;
};

test("host-state hooks re-render on set and survive a fresh root", () => {
  const world = createFakeWorld();
  const seen: Array<[string, unknown]> = [];
  const bump: Array<() => void> = [];
  function Counter() {
    const [count, setCount] = useWorldState("test.count", 0);
    const spawned = useWorldRef<number | undefined>("test.npc", undefined);
    seen.push(["world", count]);
    bump[0] = () => {
      setCount(count + 1);
      spawned.current = 7;
    };
    return null;
  }
  function Mine() {
    const [stage, setStage] = usePlayerState("test.stage", "start");
    const visits = usePlayerRef("test.visits", 0);
    seen.push(["player", stage]);
    bump[1] = () => {
      setStage("middle");
      visits.current += 1;
    };
    return null;
  }

  const first = rootOf(world);
  first.mountWorld(<Counter />);
  first.mountPlayer(<Mine />);
  const alice = world.player(1);
  // Mine only reads state, so it mounts for a player once their state leaves its defaults.
  alice.state.set("test.visits", 0);
  first.ensurePlayer(alice);
  bump[0]();
  bump[1]();
  assert.deepEqual(seen.slice(-2), [["world", 1], ["player", "middle"]], "setters re-render");
  first.unmount();

  seen.length = 0;
  const second = rootOf(world);
  second.mountWorld(<Counter />);
  second.mountPlayer(<Mine />);
  second.ensurePlayer(alice);
  assert.ok(seen.some(([k, v]) => k === "world" && v === 1), "world state reads back");
  assert.ok(seen.some(([k, v]) => k === "player" && v === "middle"), "player state reads back");
  assert.equal(world.host.world.state.get("test.npc"), 7);
  assert.equal(alice.state.get("test.visits"), 1);

  // An epoch restores world state after the pack mounted its trees: the next tick re-reads it.
  world.host.world.state.set("test.count", 5);
  world.advance();
  assert.deepEqual(seen.at(-1), ["world", 5]);
});
