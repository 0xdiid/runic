// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureLocTarget, observeLocTarget, resolveLocInScene, resolveLocTarget } from '../src/locTarget';
import { createFakeWorld } from '../src/testing';

function fixture() {
  let live = true, adjacent = true;
  const placement = { id: 101, resolvedId: 102, shape: 10, rotation: 0, level: 0, worldViewId: 7, identity: 'a'.repeat(64) };
  const world = createFakeWorld({ locs: { livePlacement: () => live ? placement : undefined,
    isAdjacentToLoc: () => adjacent } });
  const player = world.player(1, { x: 1, y: 1, level: 0, worldViewId: 7 });
  const tile = { x: 1, y: 2 };
  return { world, player, placement, tile, capture: () => captureLocTarget(player, world.host, 102, tile, 0),
    remove: () => { live = false; }, leave: () => { adjacent = false; } };
}
test('location capture retains the root identity and original tile, not mutable event data', () => {
  const f = fixture(), target = f.capture()!;
  assert.equal(target.locId, 101); f.tile.x = 99;
  assert.deepEqual(target.tile, { x: 1, y: 2 });
  assert.equal(resolveLocTarget(target, f.player, f.world.host), f.placement);
  assert.equal(f.world.callsTo('locs.livePlacement').at(-1)![3], 101);
});
test('remote observation binds a source without granting adjacency or effect permission',()=>{
  const f=fixture();f.leave();
  const target=observeLocTarget(f.player,f.world.host,102,f.tile,0)!;
  assert.equal(target.locId,101);assert.equal(f.capture(),undefined);
  assert.equal(resolveLocInScene(target,f.player,f.world.host),f.placement);
  assert.equal(resolveLocTarget(target,f.player,f.world.host),undefined);
  f.remove();assert.equal(resolveLocInScene(target,f.player,f.world.host),undefined);
});
for (const change of ['world', 'plane', 'identity', 'root', 'missing', 'reach', 'sourceWorld', 'sourcePlane'] as const)
test(`location target rejects ${change} changes`, () => {
  const f = fixture(), target = f.capture()!;
  if (change === 'world') f.player.position.worldViewId++;
  if (change === 'plane') Object.assign(f.player.position, { level: 1 });
  if (change === 'identity') f.placement.identity = 'b'.repeat(64);
  if (change === 'root') f.placement.id++;
  if (change === 'missing') f.remove();
  if (change === 'reach') f.leave();
  if (change === 'sourceWorld') f.placement.worldViewId++;
  if (change === 'sourcePlane') f.placement.level++;
  assert.equal(resolveLocTarget(target, f.player, f.world.host), undefined);
});
test('malformed location targets cannot query or interact with a source', () => {
  const f = fixture(), target = f.capture()!;
  for (const invalid of [null, {}, { ...target, identity: '' }, { ...target, identity: 'z'.repeat(64) },
    { ...target, locId: 0 }, { ...target, level: NaN }, { ...target, tile: { x: 1.5, y: 2 } }]) {
    const before = f.world.callsTo('locs.livePlacement').length;
    assert.equal(resolveLocTarget(invalid, f.player, f.world.host), undefined);
    assert.equal(f.world.callsTo('locs.livePlacement').length, before);
  }
});

test('named target selectors survive capture and reject mismatched source provenance', () => {
  const f = fixture();
  Object.assign(f.placement, {sourceKey: 'garden:🍄'});
  const target = captureLocTarget(f.player, f.world.host, 102, f.tile, 0, 'garden:🍄')!;
  assert.equal(target.sourceKey, 'garden:🍄');
  assert.equal(resolveLocTarget(target, f.player, f.world.host), f.placement);
  assert.equal(f.world.callsTo('locs.livePlacement').at(-1)![4], 'garden:🍄');
  Object.assign(f.placement, {sourceKey: 'other'});
  assert.equal(resolveLocTarget(target, f.player, f.world.host), undefined);
  assert.equal(captureLocTarget(f.player, f.world.host, 102, f.tile, 0, 'garden:🍄'), undefined);
  for (const sourceKey of ['', 2, null, 'x'.repeat(257)]) {
    const before = f.world.callsTo('locs.livePlacement').length;
    assert.equal(resolveLocTarget({...target, sourceKey}, f.player, f.world.host), undefined);
    assert.equal(f.world.callsTo('locs.livePlacement').length, before);
  }
});
