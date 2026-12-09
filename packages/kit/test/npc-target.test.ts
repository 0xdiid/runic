// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Npc } from '../src/index';
import { captureNpcTarget, isNpcTarget, resolveNpcTarget } from '../src/npcTarget';
import { createFakeWorld } from '../src/testing';

function fixture() {
  let visible = true, reachable = true;
  const npc = { id: 4, typeId: 70, interactionGeneration: 9, position: { x: 10, y: 11, level: 2, worldViewId: 8 }, combat: { isDying: false } } as Npc;
  let live: Npc | undefined = npc;
  const world = createFakeWorld({ npcs: { get: () => live, isVisibleTo: () => visible }, locs: { isAdjacentToNpc: () => reachable, isWithinNpcRange: () => reachable } });
  const player = world.player(1, { x: 10, y: 10, level: 2, worldViewId: 8 });
  const target = JSON.parse(JSON.stringify(captureNpcTarget(npc)));
  return { npc, world, player, target, resolve: (range = 1) => resolveNpcTarget(target, player, world.host, range),
    hide: () => { visible = false; }, moveAway: () => { reachable = false; }, remove: () => { live = undefined; } };
}
test('moving NPC target keeps identity while relying on current native reach', () => {
  const f = fixture(); assert.equal(f.resolve(), f.npc);
  Object.assign(f.npc.position, { x: f.npc.position.x + 1 }); assert.equal(f.resolve(), f.npc);
  f.moveAway(); assert.equal(f.resolve(), undefined);
});
for (const mutation of ['removed', 'hidden', 'dying', 'id', 'type', 'generation', 'npcPlane', 'npcWorld', 'playerPlane', 'playerWorld', 'bothWorlds'])
test(`NPC target rejects ${mutation}`, () => {
  const f = fixture();
  switch (mutation) {
    case 'removed': f.remove(); break;
    case 'hidden': f.hide(); break;
    case 'dying': Object.assign(f.npc.combat, { isDying: true }); break;
    case 'id': Object.assign(f.npc, { id: 5 }); break;
    case 'type': Object.assign(f.npc, { typeId: 71 }); break;
    case 'generation': Object.assign(f.npc, { interactionGeneration: 10 }); break;
    case 'npcPlane': Object.assign(f.npc.position, { level: f.npc.position.level + 1 }); break;
    case 'npcWorld': Object.assign(f.npc.position, { worldViewId: f.npc.position.worldViewId + 1 }); break;
    case 'playerPlane': Object.assign(f.player.position, { level: f.player.position.level + 1 }); break;
    case 'playerWorld': Object.assign(f.player.position, { worldViewId: f.player.position.worldViewId + 1 }); break;
    case 'bothWorlds': Object.assign(f.player.position, { worldViewId: f.player.position.worldViewId + 1 }); Object.assign(f.npc.position, { worldViewId: f.npc.position.worldViewId + 1 }); break;
  }
  assert.equal(f.resolve(), undefined);
  assert.equal(f.resolve(3), undefined);
});
test('NPC target rejects malformed or missing scope and identity', () => {
  const f = fixture();
  for (const value of [null, [], {}, { ...f.target, npcGeneration: undefined }, { ...f.target, npcId: 0 }, { ...f.target, worldViewId: NaN }, { ...f.target, level: -1 }, { ...f.target, npcTypeId: 2 ** 32 }]) {
    assert.equal(isNpcTarget(value), false); assert.equal(resolveNpcTarget(value, f.player, f.world.host), undefined);
  }
});

test('explicit ranged NPC targets use native reach and reject invalid ranges', () => {
  const f = fixture();
  f.world.host.locs.isAdjacentToNpc = () => false;
  let checked = 0;
  f.world.host.locs.isWithinNpcRange = (player, npc, range) => {
    assert.equal(player, f.player); assert.equal(npc, f.npc); assert.equal(range, 3); checked++; return true;
  };
  assert.equal(f.resolve(), undefined);
  assert.equal(f.resolve(3), f.npc); assert.equal(checked, 1);
  for (const range of [0, -1, 33, 1.5, NaN, Infinity]) assert.equal(f.resolve(range), undefined);
  assert.equal(checked, 1, 'invalid ranges never reach the host');
  f.world.host.locs.isWithinNpcRange = () => false;
  assert.equal(f.resolve(3), undefined);
});
