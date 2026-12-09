// The operator console's catalog reads (src/catalog.ts) over the fixture game in fixtures/game, and the same
// readers over a directory with nothing in it.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { GameCatalog, roomAt } from "../src/catalog.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const game = new GameCatalog(path.join(here, "fixtures/game"), repoRoot, () => ({ glade: [{ kind: "bell", x: 3202, y: 3201 }] }));

test("rooms fold rooms.json, the game's room features, game.json and each room.json into one card", () => {
  const [glade, hollow] = game.roomCards();
  assert.equal(glade.name, "The Glade");
  assert.deepEqual(glade.features, [{ kind: "bell", x: 2, y: 1 }]);
  assert.deepEqual(glade.env, {
    sky: "#a8bdb0",
    tint: "#d9dde2",
    look: "lush",
  });
  assert.deepEqual(glade.floor, {
    default: "loam",
    tiles: { "3,0": "puddle", "3,1": "puddle" },
  });
  assert.equal(glade.placements.length, 3);
  assert.deepEqual(
    glade.exits.map((e) => e.to),
    ["hollow"],
  );
  assert.equal(hollow.env, null);
  assert.deepEqual(hollow.features, []);
  assert.equal(roomAt(game.rooms(), 3203, 3202), "glade");
  assert.equal(roomAt(game.rooms(), 3301, 3201), "hollow");
  assert.equal(roomAt(game.rooms(), 3204, 3200), null);
});

test("object usage counts placements across every room.json", () => {
  const { objects, usage } = game.objects();
  assert.equal(objects.length, 3);
  assert.deepEqual(usage.logSeat, { count: 3, rooms: ["glade", "hollow"] });
  assert.deepEqual(usage.bell, { count: 1, rooms: ["glade"] });
  assert.equal(usage.fern, undefined);
});

test("the item cache lists every obj, and the item rules come from game.json engine.items", () => {
  assert.deepEqual(
    game.items().objs.map((o) => o.id),
    [100, 101],
  );
  assert.deepEqual(Object.keys(game.items().items), ["100"]);
});

test("effects come from the client's vfx tables and world-authoring's looks", async () => {
  const fx = await game.effects();
  assert.ok("fireflies" in fx.particles);
  assert.equal(fx.effects.sway, 1);
  assert.ok(fx.periods.length > 0 && fx.palette.length > 0);
  assert.ok("lush" in fx.looks);
});

test("deployments list every chain file", () => {
  const deps = game.deployments();
  const base = deps.find((d) => d.chainId === 84532);
  assert.ok(base, "deployments/84532.json");
  assert.equal(base.explorer, "https://sepolia.basescan.org");
  assert.ok(
    base.contracts.some(
      (c) =>
        c.name === "characterToken" && /^0x[0-9a-fA-F]{40}$/.test(c.address),
    ),
  );
  assert.equal(typeof base.extra.block, "number");
});

test("an empty game directory reads as empty catalogs, not errors", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "empty-game-"));
  try {
    const empty = new GameCatalog(dir, dir);
    assert.deepEqual(empty.roomCards(), []);
    assert.deepEqual(empty.objects(), { objects: [], usage: {} });
    assert.deepEqual(empty.items(), { objs: [], items: {} });
    assert.deepEqual(empty.deployments(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
