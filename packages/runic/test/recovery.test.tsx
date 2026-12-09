// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getRunicRoot, usePlayerRecovery } from '../src/index';
import { createFakeWorld } from '@runic/kit/testing';

test('declared player recovery handles login reattachment periodic retry failures and unmount', () => {
  const world = createFakeWorld(), a = world.player(1), b = world.player(2), calls: number[] = [];
  const root = getRunicRoot(world.registry, world.host);
  function Recovery() { usePlayerRecovery(player => { calls.push(player.id); if (player.id === 1) throw Error('Still pending'); }, 3); return null; }
  root.mountWorld(<Recovery />);
  world.events.emit('player:login', { player: a }); world.events.emit('player:reattach', { player: b });
  assert.deepEqual(calls, [1, 2]); world.advance(2); assert.deepEqual(calls, [1, 2]); world.advance(1); assert.deepEqual(calls, [1, 2, 1, 2]);
  root.unmount(); world.events.emit('player:login', { player: a }); world.advance(3); assert.deepEqual(calls, [1, 2, 1, 2]);
});
