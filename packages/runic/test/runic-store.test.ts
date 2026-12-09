// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { PENDING_XP_GRANTS } from "@runic/kit/xpGrants";
import { dispatch, getRunicRoot } from "../src/index";
import { createFakeWorld, type FakePlayer } from "@runic/kit/testing";

const give = (player: FakePlayer, ...ids: number[]) =>
  ids.forEach((itemId, slot) => {
    player.inv[slot] =
      itemId === -1
        ? { slot, itemId: -1, quantity: 0 }
        : { slot, itemId, quantity: 1 };
  });
const ids = (player: FakePlayer, n = 3) =>
  player.inv.slice(0, n).map((e) => e.itemId);

/** A world whose inventory writes can fail on the nth call, before or after applying. */
function setup() {
  const fault = {
    at: undefined as number | undefined,
    after: false,
    writes: 0,
    drop: false,
  };
  const world = createFakeWorld({
    inventory: {
      setSlot: (
        p: FakePlayer,
        slot: number,
        itemId: number,
        quantity: number,
        state?: FakePlayer['inv'][number]['state'],
      ) => {
        fault.writes++;
        if (fault.at === fault.writes && !fault.after)
          throw new Error("before write");
        if (!fault.drop) p.inv[slot] = { slot, itemId, quantity, ...(state ? { state } : {}) };
        if (fault.at === fault.writes && fault.after)
          throw new Error("after write");
      },
    },
  });
  const events: Array<[string, unknown]> = [];
  world.events.on(
    "varp:changed",
    (e) => void events.push(["varp:changed", [e.varpId, e.value, e.previous]]),
  );
  world.events.on(
    "item:obtain",
    (e) => void events.push(["item:obtain", [e.itemId, e.quantity]]),
  );
  return { world, fault, events, player: world.player(7) };
}

test("a committed batch: items leave, varp moves, one sync, events after commit", () => {
  const { world, events, player } = setup();
  give(player, 1927, 1944, 1933);
  const ok = dispatch(player, world.host, [
    { type: "inv/take", itemId: 1927, quantity: 1 },
    { type: "inv/take", itemId: 1944, quantity: 1 },
    { type: "inv/take", itemId: 1933, quantity: 1 },
    { type: "varp/set", id: 29, value: 2 },
  ]);
  assert.equal(ok.ok, true);
  assert.deepEqual(ids(player), [-1, -1, -1]);
  assert.equal(player.vars.getVarp(29), 2);
  assert.deepEqual(
    world.callsTo("vars.sendVarp").map(([, id, v]) => [id, v]),
    [[29, 2]],
    "varp write synced",
  );
  assert.equal(
    world.callsTo("inventory.sync").length,
    1,
    "one inventory sync after three writes",
  );
  assert.deepEqual(events, [["varp:changed", [29, 2, 0]]]);
});

test("a missing requirement rolls back the slots already taken", () => {
  const { world, events, player } = setup();
  give(player, 1927, -1, 1933);
  const missing = dispatch(player, world.host, [
    { type: "inv/take", itemId: 1927, quantity: 1 },
    { type: "inv/take", itemId: 1944, quantity: 1 },
  ]);
  assert.equal(missing.ok, false);
  assert.match(missing.reason!, /missing 1 x 1944/);
  assert.equal(player.inv[0].itemId, 1927, "milk restored");
  assert.deepEqual(events, []);
});

for (const after of [false, true]) {
  test(`a write that throws ${after ? "after" : "before"} applying is restored, with the batch's varp`, () => {
    const { world, fault, events, player } = setup();
    give(player, 1927, 1944, 1933);
    player.vars.setVarp(29, 1);
    Object.assign(fault, { at: 2, after });
    const result = dispatch(player, world.host, [
      { type: "varp/set", id: 29, value: 9 },
      { type: "inv/take", itemId: 1927, quantity: 1 },
      { type: "inv/take", itemId: 1944, quantity: 1 },
    ]);
    assert.equal(result.ok, false);
    assert.deepEqual(ids(player), [1927, 1944, 1933]);
    assert.equal(player.vars.getVarp(29), 1, "varp restored");
    assert.deepEqual(
      world.callsTo("vars.sendVarp").at(-1)!.slice(1),
      [29, 1],
      "the client gets the restored value",
    );
    assert.deepEqual(events, [], "no events from rolled-back batches");
  });
}

test("a write the engine silently drops rolls the batch back", () => {
  const { world, fault, player } = setup();
  give(player, 1927);
  fault.drop = true;
  const result = dispatch(player, world.host, {
    type: "inv/take",
    itemId: 1927,
    quantity: 1,
  });
  assert.equal(result.ok, false);
  assert.match(result.reason!, /did not apply/);
});

test("inv/add emits item:obtain after the commit; a full inventory rolls back", () => {
  const { world, events, player } = setup();
  assert.equal(
    dispatch(player, world.host, {
      type: "inv/add",
      itemId: 995,
      quantity: 180,
    }).ok,
    true,
  );
  assert.deepEqual(events, [["item:obtain", [995, 180]]]);
  events.length = 0;
  give(player, ...Array.from({ length: 27 }, () => 1511));
  player.inv[27] = { slot: 27, itemId: -1, quantity: 0 };
  const full = dispatch(player, world.host, [
    { type: "inv/add", itemId: 1, quantity: 1 },
    { type: "inv/add", itemId: 2, quantity: 1 },
  ]);
  assert.equal(full.ok, false);
  assert.match(full.reason!, /could not add 1 x 2/);
  assert.equal(player.inv[27].itemId, -1, "the first add is undone");
  assert.deepEqual(events, []);
});

test('XP and success messages wait until later inventory requirements have committed', () => {
  const { world, player } = setup();
  const batch = [
    { type: 'skill/addXp', skillId: 7, xp: 50 },
    { type: 'message', text: 'Success' },
    { type: 'inv/take', itemId: 100, quantity: 1 },
  ] as const;
  assert.equal(dispatch(player, world.host, batch).ok, false);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
  assert.equal(world.callsTo('messages.game').length, 0);
  give(player, 100);
  assert.equal(dispatch(player, world.host, batch).ok, true);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 1);
  assert.equal(world.callsTo('messages.game').length, 1);
});

for (const throws of [false, true]) test(`partial stack additions roll back even when add ${throws ? 'throws' : 'returns short'}`, () => {
  const world = createFakeWorld({ inventory: {
    add: (player: FakePlayer, _item: number, quantity: number) => {
      player.inv[0].quantity += quantity - 1;
      if (throws) throw new Error('after partial stack update');
      return { added: quantity - 1, slot: 0 };
    },
  } });
  const player = world.player(1);
  player.inv[0] = { slot: 0, itemId: 995, quantity: 10 };
  assert.equal(dispatch(player, world.host, { type: 'inv/add', itemId: 995, quantity: 5 }).ok, false);
  assert.equal(player.inv[0].quantity, 10);
});

test('invalid quantities and XP fail before delivering any rewards', () => {
  const { world, player } = setup();
  give(player, 100);
  for (const quantity of [-1, 0, 0.5, Number.NaN]) {
    assert.equal(dispatch(player, world.host, { type: 'inv/take', itemId: 100, quantity }).ok, false);
    assert.equal(player.inv[0].itemId, 100);
  }
  assert.equal(dispatch(player, world.host, [
    { type: 'inv/take', itemId: 100, quantity: 1 },
    { type: 'skill/addXp', skillId: 7, xp: Number.NaN },
  ]).ok, false);
  assert.equal(player.inv[0].itemId, 100);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
});

test('post-commit host failures are not reported as successful rollbacks', () => {
  const world = createFakeWorld({ skills: { grantXpTotal: () => { throw new Error('host unavailable'); } } });
  const player = world.player(1);
  give(player, 100);
  assert.deepEqual(dispatch(player, world.host, [
    { type: 'inv/take', itemId: 100, quantity: 1 },
    { type: 'skill/addXp', skillId: 7, xp: 50 },
  ]), { ok: true, pendingRewards: true });
  assert.ok(player.state.has(PENDING_XP_GRANTS));
  assert.equal(player.inv[0].itemId, -1);
});


for (const failAfterApply of [false, true]) test(`dispatch coalesces pending XP and recovers after ${failAfterApply ? 'lost response' : 'host rejection'}`, () => {
  let fail = true, total = 0, earned = 0;
  const world = createFakeWorld({ skills: { grantXpTotal: (_p: FakePlayer, _skill: number, requested: number) => {
    if (fail && !failAfterApply) throw Error('offline');
    earned += Math.max(0, requested - total);
    total = Math.max(total, requested);
    if (fail) throw Error('response unavailable');
  } } });
  const player = world.player(1);
  give(player, 100);
  const result = dispatch(player, world.host, [
    { type: 'inv/take', itemId: 100, quantity: 1 },
    { type: 'skill/addXp', skillId: 7, xp: 50 },
  ]);
  assert.deepEqual(result, { ok: true, pendingRewards: true });
  assert.equal(player.inv[0].itemId, -1);
  dispatch(player, world.host, { type: 'skill/addXp', skillId: 7, xp: 25 });
  const pending = player.state.get(PENDING_XP_GRANTS) as Array<{ amount: number }>;
  assert.equal(pending.length, 1, 'one pending counter per skill, not per action');
  assert.equal(pending[0].amount, 75);
  fail = false;
  const root = getRunicRoot(world.registry, world.host);
  try {
    world.events.emit('player:login', { player });
    assert.equal(earned, 75);
    assert.equal(player.state.has(PENDING_XP_GRANTS), false);
    world.advance(10);
    assert.equal(earned, 75);
    dispatch(player, world.host, { type: 'skill/addXp', skillId: 7, xp: 0.15 });
    assert.equal(earned, 75.2, 'each increment rounds to native tenth-XP precision');
    assert.equal(Object.keys(player.state.get('runic.xpIssued:runic.dispatch') as object).length, 1);
  } finally { root.unmount(); }
});

test('a rejected XP journal restores dispatch counters, charged inputs and variables', () => {
  const { world, player } = setup();
  give(player, 100);
  player.inv[0].state = { version: 1, charges: 9 };
  const set = player.state.set;
  player.state.set = (key, value) => { if (key !== PENDING_XP_GRANTS) set(key, value); };
  assert.equal(dispatch(player, world.host, [
    { type: 'varp/set', id: 10, value: 5 },
    { type: 'inv/take', itemId: 100, quantity: 1 },
    { type: 'skill/addXp', skillId: 7, xp: 50 },
  ]).ok, false);
  assert.equal(player.vars.getVarp(10), 0);
  assert.equal(player.inv[0].state?.charges, 9);
  assert.equal(player.state.get('runic.xpIssued:runic.dispatch'), undefined);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
});
