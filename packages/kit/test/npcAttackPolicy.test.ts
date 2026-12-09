// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';
import type { Json } from '../src/wire';

for (const value of [undefined, '', 'Not yet.', null, false, true, 0, NaN, Infinity, {}, [], Promise.resolve(undefined)]) {
  test(`NPC attack policy validates ${String(value)} before serialization`, () => {
    let wire: Json = null;
    const kit = createKit({ call(method, args) { if (method === 'hooks.gamemode') wire = args[0]; return null; } });
    kit.hooks.setGamemode({ getNpcAttackFailure: () => value as never });
    const fn = (wire as unknown as { getNpcAttackFailure: { $fn: number } }).getNpcAttackFailure.$fn;
    const invoke = () => kit.entry.callback(fn, [{ $player: 1 }, { $npc: 2 }, 'melee', null]);
    if (value === undefined || typeof value === 'string') assert.equal(invoke(), value ?? null);
    else assert.throws(invoke, /string or undefined/);
  });
}
test('an invalid attack hook preserves the previous registration', () => {
  let calls = 0;
  const kit = createKit({ call(method) { if (method === 'hooks.gamemode') calls++; return null; } });
  kit.hooks.setGamemode({ getNpcAttackFailure: () => undefined });
  assert.throws(() => kit.hooks.setGamemode({ getNpcAttackFailure: true } as never), /must be a function/);
  assert.equal(calls, 1);
});
