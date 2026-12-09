// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';

test('NPC body views distinguish zero from absence and serialize explicit clearing', () => {
    let body: number | null = null;
    const calls: { method: string; args: readonly unknown[] }[] = [];
    const kit = createKit({ call(method, args) {
        calls.push({ method, args });
        if (method === 'player.appearance.npcTypeId') return body;
        if (method === 'player.appearance.setNpcType') { body = args[1] as number | null; return true; }
        return null;
    } });
    const p = kit.player(7);
    assert.equal(p.appearance.npcTypeId, undefined);
    assert.equal(p.appearance.setNpcType(0), true);
    assert.equal(p.appearance.npcTypeId, 0);
    assert.equal(p.appearance.setNpcType(null), true);
    assert.equal(p.appearance.npcTypeId, undefined);
    assert.deepEqual(calls.filter(c => c.method === 'player.appearance.setNpcType').map(c => c.args), [[7, 0], [7, null]]);
});
