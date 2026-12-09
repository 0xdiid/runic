// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';

test('travel generations preserve exact tokens and expose a detached fact view', () => {
    const history = { teleport: '9007199254740993', transport: '2', traversal: '3', scripted: '4' };
    const calls: { method: string; args: readonly unknown[] }[] = [];
    const kit = createKit({ call(method, args) {
        calls.push({ method, args });
        if (method === 'player.movement.travelGenerations') return history;
        return null;
    } });
    const p = kit.player(7);
    assert.equal(p.movement.travelGenerations.teleport, '9007199254740993');
    const detached = p.movement.travelGenerations as { teleport: string };
    detached.teleport = '0';
    assert.equal(p.movement.travelGenerations.teleport, '9007199254740993');
    p.movement.teleport(10, 20, 0, 'traversal');
    kit.host.movement.teleport(p, 30, 40, 0, false, 'transport');
    kit.host.movement.requestTeleport(p, { x: 50, y: 60, level: 0, travelKind: 'teleport' });
    assert.deepEqual(calls.slice(-3), [
        { method: 'player.movement.teleport', args: [7, 10, 20, 0, 'traversal'] },
        { method: 'movement.teleport', args: [{ $player: 7 }, 30, 40, 0, false, 'transport'] },
        { method: 'movement.requestTeleport', args: [{ $player: 7 }, { x: 50, y: 60, level: 0, travelKind: 'teleport' }] },
    ]);
});


test('instance and owned-scene classifications preserve typed arguments across the SDK boundary', () => {
    const calls: { method: string; args: readonly unknown[] }[] = [];
    const kit = createKit({ call(method, args) { calls.push({method,args}); return null; } });
    const p = kit.player(7), owner = kit.player(8);
    const spec = { templateChunks: [], destination: { x: 10, y: 20, level: 0 }, travelKind: 'teleport' as const };
    kit.host.instances.create(p, spec);
    kit.host.instances.createShared(p, 'test.group', 2, spec);
    kit.host.instances.dispose(p, undefined, 'transport');
    kit.host.scenes.enter(p, owner, 'hall', 'traversal');
    assert.deepEqual(calls, [
        {method:'instances.create',args:[{$player:7},spec]},
        {method:'instances.createShared',args:[{$player:7},'test.group',2,spec]},
        {method:'instances.dispose',args:[{$player:7},null,'transport']},
        {method:'scenes.enter',args:[{$player:7},{$player:8},'hall','traversal']},
    ]);
});
