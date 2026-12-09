// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';
const valid = [{ source: 0, itemIds: [995, 996], quantity: 2 }];
for (const value of [undefined, [], valid, null, true, {}, Promise.resolve(valid),
    [{ source: 0, itemIds: [], quantity: 1 }], [{ source: 0, itemIds: Array(2), quantity: 1 }],
    [{ source: 0, itemIds: Array(4097).fill(995), quantity: 1 }], [{ source: 0, itemIds: [0], quantity: 1 }],
    [{ source: 0, itemIds: [NaN], quantity: 1 }], [{ source: 0, itemIds: [1.5], quantity: 1 }],
    [{ source: 0, itemIds: [2147483648], quantity: 1 }], [{ source: 0, itemIds: [995], quantity: 4 }],
    [{ source: -1, itemIds: [995], quantity: 1 }], [{ source: 1, itemIds: [995], quantity: 1 }],
    [{ source: 0, itemIds: [995], quantity: 0 }], [{ source: 0, itemIds: [995], quantity: NaN }],
    [{ source: 0, itemIds: [995], quantity: 1, owner: 99 }], [...valid, ...valid]]) {
    test(`batch plan validates before JSON: ${String(value)}`, () => {
        let wire: any;
        const kit = createKit({ call(method, args) { if (method === 'hooks.gamemode') wire = args[0]; return null; } });
        kit.hooks.setGamemode({ planNpcDrops: () => value as never });
        const invoke = () => kit.entry.callback(wire.planNpcDrops.$fn, [123, [{ itemId: 995, quantity: 3 }], { $player: 7 }]);
        if (value === undefined || value === valid || Array.isArray(value) && value.length === 0) assert.deepEqual(invoke(), value ?? null);
        else assert.throws(invoke, /Invalid NPC drop plan/);
    });
}
test('sources stay in order; local input mutation cannot increase the native quantity bound', () => {
    let wire: any;
    const kit = createKit({ call(method, args) { if (method === 'hooks.gamemode') wire = args[0]; return null; } });
    kit.hooks.setGamemode({ planNpcDrops: (_type, drops, player) => {
        assert.equal(player?.id, 7); (drops[0] as any).quantity = 100;
        return [{ source: 0, itemIds: [995], quantity: 100 }];
    } });
    assert.throws(() => kit.entry.callback(wire.planNpcDrops.$fn, [123, [{ itemId: 995, quantity: 3 }], { $player: 7 }]), /Invalid NPC drop plan/);
    kit.hooks.setGamemode({ planNpcDrops: () => [{ source: 1, itemIds: [995], quantity: 1 }, { source: 0, itemIds: [995], quantity: 1 }] });
    assert.throws(() => kit.entry.callback(wire.planNpcDrops.$fn, [123, [{ itemId: 995, quantity: 3 }, { itemId: 995, quantity: 3 }], null]), /Invalid NPC drop plan/);
});
test('invalid planner registration leaves installed hooks intact', () => {
    let calls = 0; const kit = createKit({ call(method) { if (method === 'hooks.gamemode') calls++; return null; } });
    kit.hooks.setGamemode({ planNpcDrops: () => [] });
    assert.throws(() => kit.hooks.setGamemode({ planNpcDrops: 1 } as never), /must be a function/); assert.equal(calls, 1);
});
