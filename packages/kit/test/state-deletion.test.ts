// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitStates, prepareState } from '../src/stateTransactions';
import { createFakeWorld } from '../src/testing';
test('explicit state deletion commits, rolls back with later failure, and rejects stale plans', () => {
  const world = createFakeWorld(); const player = world.player(1); const store = player.state;
  store.set('clock', { checkedAt: 7 });
  const stale = prepareState(store, { clock: undefined }); store.set('clock', { checkedAt: 8 });
  assert.equal(commitStates([stale]), false); assert.deepEqual(store.get('clock'), { checkedAt: 8 });
  const remove = prepareState(store, { clock: undefined });
  const failure = prepareState(store, { other: 2 }); store.set('other', 3);
  assert.equal(commitStates([remove, failure]), false); assert.deepEqual(store.get('clock'), { checkedAt: 8 });
  assert.equal(store.get('other'), 3);
  assert.equal(commitStates([prepareState(store, { clock: undefined })]), true); assert.equal(store.has('clock'), false);
  assert.equal(commitStates([prepareState(store, { clock: undefined })]), true); assert.equal(store.has('clock'), false);
});
