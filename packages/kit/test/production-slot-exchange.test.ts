// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { production, composeProductionTransactions, type Unit } from '../src/production';
import { createFakeWorld, type FakePlayer } from '../src/testing';
function fixture(failure?: 'silent' | 'after') {
  let reject = !!failure;
  const world = createFakeWorld({ inventory: { setSlot: (p: FakePlayer, slot: number, itemId: number, quantity: number, state?: FakePlayer['inv'][number]['state']) => {
    if (reject && slot === 1) { reject = false; if (failure === 'after') { p.inv[slot] = { slot, itemId, quantity }; throw Error('Lost response'); } return; }
    p.inv[slot] = { slot, itemId, quantity, ...(state ? { state } : {}) };
  } } });
  const player = world.player(1);
  for (let slot = 0; slot < 28; slot++) player.inv[slot] = { slot, itemId: 100, quantity: 1 };
  player.inv[0] = { slot: 0, itemId: 200, quantity: 1, state: { version: 1, charges: 8 } };
  player.inv[1] = { slot: 1, itemId: 300, quantity: 1, state: { version: 1, charges: 4 } };
  const run = (unit: Unit) => production<true, { count: number }>({ kind: 'test.exchange', skill: 1, delay: 1,
    recipe: () => true, more: () => false, unit: () => unit }).run({ player, services: world.host, tick: 1, data: { count: 1 } });
  return { world, player, run };
}
const unit: Unit = { beforeExchange: [[0, -1, 0], [1, 301, 1, { version: 1, charges: 3 }]],
  exchange: { give: [{ item: 400, quantity: 1 }] }, xp: 10 };
for (const failure of [undefined, 'silent', 'after'] as const) test(`identity-only draft metadata matches native readback with ${failure ?? 'no'} failure`, () => {
  let reject = !!failure;
  const world = createFakeWorld({inventory: {setSlot: (p: FakePlayer, slot: number, itemId: number, quantity: number, state?: FakePlayer['inv'][number]['state']) => {
    if (reject && slot === 1) {
      reject = false;
      if (failure === 'silent') return;
      p.inv[slot] = {slot, itemId, quantity}; throw Error('Lost response');
    }
    p.inv[slot] = {slot, itemId, quantity, ...(state ? {state: {...state, charges: state.charges ?? 0}} : {})};
  }}});
  const player = world.player(1), identity = 'abababababababababababababababab';
  player.inv[0] = {slot: 0, itemId: 200, quantity: 1, state: {version: 1, charges: 1, instanceId: identity}};
  const before = structuredClone(player.inv);
  const loop = production<true, {count: number}>({kind: 'test.identity', skill: 1, delay: 0,
    recipe: () => true, more: () => false, unit: () => ({
      beforeExchange: [[0, 201, 1, {version: 1, instanceId: identity}]],
      exchange: {give: [{item: 400, quantity: 1}]}, xp: 10,
    })});
  const ctx = {player, services: world.host, tick: 1, data: {count: 1}};
  assert.equal(loop.run(ctx).ok, !failure);
  if (failure) {
    assert.deepEqual(player.inv, before);
    assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
    assert.equal(loop.run(ctx).ok, true);
  }
  assert.equal(player.inv[0].itemId, 201);
  assert.deepEqual(player.inv[0].state, {version: 1, instanceId: identity, charges: 0});
  assert.equal(player.inv[1].itemId, 400);
  assert.equal(world.callsTo('skills.grantXpTotal').at(-1)![2], 10);
});
for (const failure of ['silent', 'after'] as const) test(`slot edits and exchange compensate ${failure} writes as one unit`, () => {
  const { world, player, run } = fixture(failure); const before = JSON.stringify(player.inv);
  assert.equal(run(unit).ok, false); assert.equal(JSON.stringify(player.inv), before);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
  assert.equal(run(unit).ok, true); assert.equal(player.inv[0].itemId, 400); assert.equal(player.inv[1].state?.charges, 3);
  assert.equal(world.callsTo('skills.grantXpTotal')[0][2], 10);
});
test('exchange uses the edited draft for consumption and capacity, without publishing failed drafts', () => {
  const { player, run } = fixture(); const before = JSON.stringify(player.inv);
  assert.equal(run({ beforeExchange: [[0, -1, 0]], exchange: { give: [{ item: 400, quantity: 2 }] } }).ok, false);
  assert.equal(JSON.stringify(player.inv), before);
  assert.equal(run({ beforeExchange: [[0, 500, 1]], exchange: { take: [{ item: 500, quantity: 1 }], give: [{ item: 400, quantity: 1 }] } }).ok, true);
  assert.equal(player.inv[0].itemId, 400);
});
test('ambiguous, duplicate and invalid draft edits reject before any writes', () => {
  const { world, player, run } = fixture(); const before = JSON.stringify(player.inv);
  for (const bad of [
    { writes: [], beforeExchange: [[0, -1, 0]] },
    { exchange: {}, beforeExchange: [[0, -1, 0], [0, 500, 1]] },
    { exchange: {}, beforeExchange: [[50, 500, 1]] },
    { exchange: {}, beforeExchange: [[0, 500, 0]] },
    { exchange: {}, beforeExchange: [[0, -1, 1]] },
    { exchange: {}, beforeExchange: [[0, 500, 1.5]] },
  ] as Unit[]) assert.equal(run(bad).ok, false);
  assert.equal(JSON.stringify(player.inv), before); assert.equal(world.callsTo('inventory.setSlot').length, 0);
});

test('composed transactions compensate every attempted participant in reverse order', () => {
  const events: string[] = [];
  const participant = (id: string, fail = false) => ({
    commit() { events.push(`commit ${id}`); if (fail) throw Error('commit'); },
    rollback() { events.push(`rollback ${id}`); if (fail) throw Error('rollback'); },
    afterCommit() { events.push(`present ${id}`); if (fail) throw Error('presentation'); },
  });
  const plan = composeProductionTransactions(participant('a'), undefined, participant('b', true), participant('c'));
  assert.throws(() => plan.commit()); assert.throws(() => plan.rollback());
  assert.deepEqual(events, ['commit a', 'commit b', 'rollback b', 'rollback a']);
  events.length = 0;
  const presentation = composeProductionTransactions(participant('a', true), participant('b'));
  assert.throws(() => presentation.afterCommit?.());
  assert.deepEqual(events, ['present a', 'present b']);
});

for (const failure of [undefined, 'silent', 'after'] as const) test(`fixed-slot outputs follow payment and compensate ${failure ?? 'no'} failure`, () => {
  const {player, run} = fixture(failure), before = structuredClone(player.inv);
  const conversion: Unit = {beforeExchange: [[0, -1, 0]], exchange: {take: [{item: 300, quantity: 1}]},
    afterExchange: [[0, 400, 1]], xp: 10};
  assert.equal(run(conversion).ok, !failure);
  if (failure) { assert.deepEqual(player.inv, before); assert.equal(run(conversion).ok, true); }
  assert.equal(player.inv[0].itemId, 400);
  assert.equal(player.inv[1].itemId, -1);
});

test('fixed-slot outputs cannot fund costs or overwrite exchange rewards', () => {
  const {world, player, run} = fixture(), before = structuredClone(player.inv);
  for (const invalid of [
    {beforeExchange: [[0, -1, 0]], exchange: {take: [{item: 400, quantity: 1}]}, afterExchange: [[0, 400, 1]]},
    {beforeExchange: [[0, -1, 0]], exchange: {give: [{item: 500, quantity: 1}]}, afterExchange: [[0, 400, 1]]},
    {exchange: {}, afterExchange: [[0, 400, 1]]},
    {beforeExchange: [[0, -1, 0]], exchange: {}, afterExchange: [[0, 400, 1], [0, 400, 1]]},
    {beforeExchange: [[0, -1, 0]], exchange: {}, afterExchange: [[0, 400, 2]]},
    {writes: [], afterExchange: [[0, 400, 1]]},
  ] as Unit[]) assert.equal(run(invalid).ok, false);
  assert.deepEqual(player.inv, before);
  assert.equal(world.callsTo('inventory.setSlot').length, 0);
});
