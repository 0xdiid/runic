// The live world: an in-world edit lands in room.json and queues the console's loc records for everyone in
// the room, overlays are keyed by what the boot cache showed, and a publish rebuilds, upgrades and ships
// the cache diff (or says the world needs a restart).
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { loadLibrary } from "../src/library.ts";
import { FIRST_LOC_ID } from "../../../../packages/world-authoring/src/bundle.ts";
import { Library, resolvePlacements } from "../../../../packages/world-authoring/src/room.ts";
import { locSlot } from "../../../../packages/world-authoring/src/room-model.ts";
import {
  actionsFor,
  LiveWorld,
  placementAt,
  roomLocs,
  type LiveState,
  type LocAction,
} from "../src/live.ts";
import type { SceneLoc } from "../../../../packages/world-authoring/src/scene.ts";
import { RoomStore, type Editor } from "../src/rooms.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");
const officeFixture = path.join(
  repoRoot,
  "apps/studio/service/test/fixtures/office/room.json",
);
const A: Editor = {
  address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  label: "ann",
};
const lib = new Library();
const ORIGIN = { x: 3216, y: 3216 };

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "live-test-"));
  const roomsDir = path.join(root, "rooms");
  mkdirSync(path.join(roomsDir, "office"), { recursive: true });
  cpSync(officeFixture, path.join(roomsDir, "office/room.json"));
  mkdirSync(path.join(roomsDir, "schema"));
  cpSync(
    path.join(repoRoot, "packages/world-authoring/schema/room.schema.json"),
    path.join(roomsDir, "schema/room.schema.json"),
  );
  const office = JSON.parse(readFileSync(officeFixture, "utf8")) as {
    size: { w: number; h: number };
  };
  // the game dir: a catalog, an empty cache (no maps: a world with nothing placed at boot) and a game.json
  const gameDir = path.join(root, "game");
  mkdirSync(path.join(gameDir, "cache/maps"), { recursive: true });
  writeFileSync(
    path.join(gameDir, "rooms.json"),
    JSON.stringify([
      {
        slug: "office",
        name: "The Office",
        origin: ORIGIN,
        size: office.size,
        spawn: { x: 3220, y: 3218, level: 0 },
      },
    ]),
  );
  writeFileSync(
    path.join(gameDir, "game.json"),
    JSON.stringify({
      cache: { source: "cache" },
      client: { environments: [] },
    }),
  );
  // one map square with nothing placed: what the world booted with
  writeFileSync(
    path.join(gameDir, "cache/maps/50_50.json"),
    JSON.stringify({ x: 50, y: 50, height: 0, locs: [] }),
  );
  writeFileSync(
    path.join(gameDir, "objects.json"),
    JSON.stringify(
      lib.objects.map((o, i) => ({ id: FIRST_LOC_ID + i, key: o.key })),
    ),
  );
  return {
    root,
    roomsDir,
    gameDir,
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

async function world(
  f: ReturnType<typeof fixture>,
  extra: {
    bootMs?: () => number | null;
    run?: LiveWorld["o"]["run"];
    operatorMs?: number;
  } = {},
) {
  const store = new RoomStore({
    roomsDir: f.roomsDir,
    loadLibrary,
    commitIdleMs: 60_000,
    log: () => {},
  });
  await store.init();
  const calls: string[][] = [];
  writeFileSync(path.join(f.root, "game.sqlite"), "");
  const live = new LiveWorld({
    root: f.root,
    gameDir: f.gameDir,
    assets: path.join(f.gameDir, "scripts/assets.ts"),
    pack: path.join(f.gameDir, "dist/pack.js"),
    roomsDir: f.roomsDir,
    world: "life",
    db: path.join(f.root, "game.sqlite"),
    stateFile: path.join(f.root, "live/life.json"),
    operator: async (args) => {
      calls.push(args);
      await new Promise((r) => setTimeout(r, extra.operatorMs ?? 0));
      return "queued";
    },
    store,
    log: () => {},
    bootMs: extra.bootMs ?? (() => 1000),
    run: extra.run,
    library: () => lib,
  });
  return { store, live, calls };
}

/** The loc actions one operator call carried. */
const locs = (call: string[]): LocAction[] => {
  assert.equal(call[call.indexOf("--gamemode") + 1], "life");
  assert.equal(call.at(-2), "actions");
  return JSON.parse(call.at(-1)!) as LocAction[];
};

test("a place lands in room.json and queues one loc record at the world tile for everyone", async () => {
  const f = fixture();
  const { store, live, calls } = await world(f);
  try {
    const n0 = store.get("office").room.placements.length;
    const r = await live.edit(
      "office",
      {
        op: "place",
        object: "plant",
        x: ORIGIN.x + 8,
        y: ORIGIN.y + 6,
        rot: 1,
      },
      A,
    );
    assert.equal(r.seq, 1);
    const room = store.get("office").room;
    assert.equal(room.placements.length, n0 + 1);
    assert.deepEqual(room.placements.at(-1), {
      object: "plant",
      x: 8,
      y: 6,
      rot: 1,
    });
    const plant = FIRST_LOC_ID + lib.indexOf("plant");
    assert.deepEqual(r.actions, [
      {
        kind: "loc",
        x: ORIGIN.x + 8,
        y: ORIGIN.y + 6,
        level: 0,
        old_id: 0,
        old_shape: 10,
        old_rotation: 1,
        new_id: plant,
        new_shape: 10,
        new_rotation: 1,
      },
    ]);
    assert.equal(calls.length, 1);
    assert.deepEqual(locs(calls[0]), r.actions);
    assert.equal(calls[0][calls[0].indexOf("--as") + 1], "ann");
    // the file: written through the store's batching
    await store.flush("office");
    const saved = JSON.parse(
      readFileSync(path.join(f.roomsDir, "office/room.json"), "utf8"),
    ) as { placements: unknown[] };
    assert.equal(saved.placements.length, n0 + 1);
    // the state remembers the overlay so a later removal clears it
    const state = JSON.parse(
      readFileSync(path.join(f.root, "live/life.json"), "utf8"),
    ) as LiveState;
    assert.equal(state.bootMs, 1000);
    assert.equal(Object.keys(state.overlays).length, 1);

    // rotate: the same key, a new rotation
    const r2 = await live.edit(
      "office",
      { op: "rotate", x: ORIGIN.x + 8, y: ORIGIN.y + 6, rot: 3 },
      A,
    );
    assert.deepEqual(r2.actions, [
      {
        kind: "loc",
        x: ORIGIN.x + 8,
        y: ORIGIN.y + 6,
        level: 0,
        old_id: 0,
        old_shape: 10,
        old_rotation: 3,
        new_id: plant,
        new_shape: 10,
        new_rotation: 3,
      },
    ]);
    assert.equal(store.get("office").room.placements.at(-1)!.rot, 3);

    // remove: nothing was there at boot, so the overlay is cleared
    const r3 = await live.edit(
      "office",
      { op: "remove", x: ORIGIN.x + 8, y: ORIGIN.y + 6 },
      A,
    );
    assert.deepEqual(r3.actions, [
      {
        kind: "loc_clear",
        x: ORIGIN.x + 8,
        y: ORIGIN.y + 6,
        level: 0,
        old_id: 0,
        old_shape: 10,
      },
    ]);
    assert.equal(store.get("office").room.placements.length, n0);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(f.root, "live/life.json"), "utf8"))
        .overlays,
      {},
    );
  } finally {
    f.done();
  }
});

test("edits are refused outside the room, for unknown objects, on empty tiles and when the store rejects them", async () => {
  const f = fixture();
  const { live, calls } = await world(f);
  try {
    await assert.rejects(
      live.edit("office", { op: "place", object: "plant", x: 1, y: 1 }, A),
      /outside office/,
    );
    await assert.rejects(
      live.edit(
        "office",
        {
          op: "place",
          object: "noSuchThing",
          x: ORIGIN.x + 8,
          y: ORIGIN.y + 6,
        },
        A,
      ),
      /unknown object/,
    );
    await assert.rejects(
      live.edit(
        "office",
        { op: "remove", x: ORIGIN.x + 8, y: ORIGIN.y + 6 },
        A,
      ),
      /nothing placed/,
    );
    await assert.rejects(
      live.edit("lobby", { op: "remove", x: ORIGIN.x + 8, y: ORIGIN.y + 6 }, A),
      /no room/,
    );
    // a placement outside the room's size fails the schema and is refused before anything is queued
    await assert.rejects(
      live
        .edit(
          "office",
          {
            op: "place",
            object: "plant",
            x: ORIGIN.x + 8,
            y: ORIGIN.y + 6,
            rot: 9,
          },
          A,
        )
        .then(() =>
          live.edit(
            "office",
            { op: "place", object: "plant", x: ORIGIN.x - 1, y: ORIGIN.y },
            A,
          ),
        ),
      /outside office/,
    );
    assert.equal(
      calls.length,
      1,
      "only the one accepted edit reached the world",
    );
  } finally {
    f.done();
  }
});

test("a removal of what the boot cache placed hides that loc, and putting it back clears the overlay", () => {
  const base: SceneLoc = {
    id: 61005,
    x: 10,
    y: 10,
    level: 0,
    shape: 10,
    rotation: 2,
  };
  const slot = locSlot(10, 10, 0, 10);
  const state: LiveState = {
    bootMs: 1,
    base: { assets: "", terrain: "", environment: "", locs: [base] },
    objects: [],
    overlays: {},
  };
  const at = { x: 10, y: 10, level: 0 };
  assert.deepEqual(actionsFor(state, slot, base, null, at), [
    {
      kind: "loc",
      ...at,
      old_id: 61005,
      old_shape: 10,
      old_rotation: 2,
      new_id: 0,
      new_shape: 10,
      new_rotation: 2,
    },
  ]);
  assert.equal(state.overlays[slot].new_id, 0);
  // the same thing again: nothing to send
  assert.deepEqual(actionsFor(state, slot, base, null, at), []);
  // something else in its place: the same key, a new loc
  const other = { ...base, id: 61007, rotation: 0 };
  assert.deepEqual(actionsFor(state, slot, base, other, at), [
    {
      kind: "loc",
      ...at,
      old_id: 61005,
      old_shape: 10,
      old_rotation: 2,
      new_id: 61007,
      new_shape: 10,
      new_rotation: 0,
    },
  ]);
  // back to what the cache has: the overlay goes, the cache shows
  assert.deepEqual(actionsFor(state, slot, base, base, at), [
    { kind: "loc_clear", ...at, old_id: 61005, old_shape: 10 },
  ]);
  assert.deepEqual(state.overlays, {});
  // empty ground: a shape change on the same layer clears the old key first
  const empty = locSlot(3, 3, 0, 10);
  const tall = { id: 61001, x: 3, y: 3, level: 0, shape: 10, rotation: 0 };
  assert.equal(
    actionsFor(state, empty, null, tall, { x: 3, y: 3, level: 0 }).length,
    1,
  );
  const diagonal = { ...tall, shape: 11 };
  assert.deepEqual(
    actionsFor(state, empty, null, diagonal, { x: 3, y: 3, level: 0 }).map(
      (a) => a.kind,
    ),
    ["loc_clear", "loc"],
  );
});

test("roomLocs and placementAt agree with the asset build's tiles and footprints", () => {
  const office = JSON.parse(readFileSync(officeFixture, "utf8"));
  const all = roomLocs(
    office,
    ORIGIN,
    lib,
    (key) => FIRST_LOC_ID + lib.indexOf(key),
  );
  assert.ok(all.length >= office.placements.length, "the shell is included");
  const p = office.placements[0];
  const loc = all.find((l) => l.x === ORIGIN.x + p.x && l.y === ORIGIN.y + p.y);
  assert.ok(loc && loc.id === FIRST_LOC_ID + lib.indexOf(p.object));
  assert.equal(
    roomLocs(office, ORIGIN, lib, () => null).length,
    0,
    "an object the world cannot show is left out",
  );
  const i = placementAt(office, lib, { x: p.x, y: p.y });
  assert.ok(
    i >= 0 && office.placements[i].x === p.x && office.placements[i].y === p.y,
    `placement ${i} covers the tile`,
  );
  assert.equal(placementAt(office, lib, { x: -5, y: -5 }), -1);
});

test("publish rebuilds, upgrades the pack, ships the cache diff live, and names a restart for terrain", async () => {
  const f = fixture();
  const ran: string[] = [];
  // the fake asset build: writes one map square with a plant where the boot cache had nothing
  const plant = FIRST_LOC_ID + lib.indexOf("plant");
  let maps: unknown = {
    x: 50,
    y: 50,
    height: 0,
    locs: [{ id: plant, x: 5, y: 5, level: 0, shape: 10, rotation: 2 }],
  };
  const run: LiveWorld["o"]["run"] = async (_cmd, args, _opts, onLine) => {
    ran.push(args.find((a) => a.endsWith(".ts")) ?? args.join(" "));
    if (args.some((a) => a.endsWith("assets.ts")))
      writeFileSync(
        path.join(f.gameDir, "cache/maps/50_50.json"),
        JSON.stringify(maps),
      );
    onLine({ stream: "stdout", text: `ran ${args.at(-1)}` });
  };
  const { live, calls } = await world(f, { run });
  try {
    const lines: string[] = [];
    const r = await live.publish("office", "ann", (l) => lines.push(l.text));
    assert.deepEqual(
      ran.map((p) => path.basename(p)),
      ["assets.ts", "pack.ts"],
    );
    assert.equal(r.pack, "queued");
    assert.equal(r.changes, 1);
    assert.equal(r.restart, null);
    assert.equal(calls.length, 2, "the upgrade, then the loc edits");
    assert.deepEqual(calls[0].slice(-2), [
      "upgrade",
      path.join(f.gameDir, "dist/pack.js"),
    ]);
    assert.deepEqual(locs(calls[1]), [
      {
        kind: "loc",
        x: 50 * 64 + 5,
        y: 50 * 64 + 5,
        level: 0,
        old_id: 0,
        old_shape: 10,
        old_rotation: 2,
        new_id: plant,
        new_shape: 10,
        new_rotation: 2,
      },
    ]);
    assert.ok(lines.some((l) => l.includes("Queueing 1 loc edit")));
    // publishing again with nothing new sends no edits
    const again = await live.publish(undefined, "ann", () => {});
    assert.equal(again.changes, 0);
    assert.equal(calls.length, 3);
    // a terrain change (a new height) cannot be shown live
    maps = { ...(maps as object), height: 1 };
    const terrain = await live.publish(undefined, "ann", () => {});
    assert.deepEqual(terrain.restart, ["terrain"]);
    assert.equal(calls.length, 4, "the upgrade still went out");
    assert.ok(existsSync(path.join(f.root, "live/life.json")));
  } finally {
    f.done();
  }
});

test("a new boot starts from the cache on disk again", async () => {
  const f = fixture();
  let boot = 1;
  const { live, calls } = await world(f, { bootMs: () => boot });
  try {
    await live.edit(
      "office",
      { op: "place", object: "plant", x: ORIGIN.x + 8, y: ORIGIN.y + 6 },
      A,
    );
    assert.equal(Object.keys(live.state().overlays).length, 1);
    boot = 2;
    assert.deepEqual(
      live.state().overlays,
      {},
      "the server rebooted: its cache carries what it shows",
    );
    // the cache on disk still has nothing there, so the same edit is sent again as a fresh add
    await live.edit(
      "office",
      { op: "remove", x: ORIGIN.x + 8, y: ORIGIN.y + 6 },
      A,
    );
    assert.equal(
      calls.length,
      1,
      "removing what neither the cache nor an overlay shows sends nothing",
    );
  } finally {
    f.done();
  }
});

test("overlapping edits each keep their overlay", async () => {
  const f = fixture();
  // the operator call takes a while, as `cargo run` does in dev: the second edit starts during the first's
  const { live, calls } = await world(f, { operatorMs: 20 });
  try {
    await Promise.all([
      live.edit(
        "office",
        { op: "place", object: "plant", x: ORIGIN.x + 8, y: ORIGIN.y + 6 },
        A,
      ),
      live.edit(
        "office",
        { op: "place", object: "plant", x: ORIGIN.x + 10, y: ORIGIN.y + 6 },
        A,
      ),
    ]);
    assert.equal(calls.length, 2);
    const saved = JSON.parse(
      readFileSync(path.join(f.root, "live/life.json"), "utf8"),
    ) as LiveState;
    assert.equal(
      Object.keys(saved.overlays).length,
      2,
      "the second save kept the first edit's overlay",
    );
    // so removing the first one clears its overlay
    const r = await live.edit(
      "office",
      { op: "remove", x: ORIGIN.x + 8, y: ORIGIN.y + 6 },
      A,
    );
    assert.deepEqual(
      r.actions.map((a) => a.kind),
      ["loc_clear"],
    );
  } finally {
    f.done();
  }
});

test("a place is refused for an object the boot cache lacks", async () => {
  const f = fixture();
  // the cache the world booted predates "plant" (accepted since, not yet published and restarted)
  writeFileSync(
    path.join(f.gameDir, "objects.json"),
    JSON.stringify(
      lib.objects.flatMap((o, i) =>
        o.key === "plant" ? [] : [{ id: FIRST_LOC_ID + i, key: o.key }],
      ),
    ),
  );
  const { live, calls } = await world(f);
  try {
    await assert.rejects(
      live.edit(
        "office",
        { op: "place", object: "plant", x: ORIGIN.x + 8, y: ORIGIN.y + 6 },
        A,
      ),
      /booted without "plant"/,
    );
    assert.equal(calls.length, 0);
  } finally {
    f.done();
  }
});

test("rotating a placement keeps the loc the boot cache gave it (its own walkability variant)", async () => {
  const f = fixture();
  const office = JSON.parse(readFileSync(officeFixture, "utf8"));
  // a one-tile placement that is the last one covering its tile
  const own = resolvePlacements(office, lib).filter((q) => !q.fromShell);
  const p = own.find(
    (q, i) =>
      q.lib &&
      q.shape === 10 &&
      !q.lib.sizeX &&
      !q.lib.sizeY &&
      placementAt(office, lib, q) === i,
  )!;
  const VARIANT = 63000;
  // the game's build gave this placement its own loc (a walkable or solid override)
  const at = { x: (ORIGIN.x % 64) + p.x, y: (ORIGIN.y % 64) + p.y };
  writeFileSync(
    path.join(f.gameDir, "cache/maps/50_50.json"),
    JSON.stringify({
      x: 50,
      y: 50,
      height: 0,
      locs: [{ id: VARIANT, ...at, level: 0, shape: 10, rotation: p.rot }],
    }),
  );
  writeFileSync(
    path.join(f.gameDir, "objects.json"),
    JSON.stringify([
      ...lib.objects.map((o, i) => ({ id: FIRST_LOC_ID + i, key: o.key })),
      { id: VARIANT, key: p.object },
    ]),
  );
  const { live } = await world(f);
  try {
    const rot = (p.rot + 1) & 3;
    const r = await live.edit(
      "office",
      { op: "rotate", x: ORIGIN.x + p.x, y: ORIGIN.y + p.y, rot },
      A,
    );
    assert.deepEqual(
      r.actions.map(
        (a) => a.kind === "loc" && [a.old_id, a.new_id, a.new_rotation],
      ),
      [[VARIANT, VARIANT, rot]],
    );
  } finally {
    f.done();
  }
});
