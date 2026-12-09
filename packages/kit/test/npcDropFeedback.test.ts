// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';
for (const value of [undefined, 'Reward limit reached.', 'a'.repeat(1000), '😀'.repeat(500), '', 'a'.repeat(1001), '😀'.repeat(501), 'bad\0text', null, false, 1, NaN, {}, [], Promise.resolve('reward')]) {
    test(`feedback validates text before marshalling: ${typeof value}/${typeof value === 'string' ? value.length : String(value)}`, () => {
        let wire: any;
        const kit = createKit({ call(method, args) { if (method === 'hooks.gamemode') wire = args[0]; return null; } });
        kit.hooks.setGamemode({ getNpcDropFeedback: () => value as never });
        const invoke = () => kit.entry.callback(wire.getNpcDropFeedback.$fn, [123, [{ itemId: 995, quantity: 3 }], [{ itemId: 995, quantity: 1 }], { $player: 7 }]);
        if (value === undefined || typeof value === 'string' && value.length > 0 && value.length <= 1000 && !value.includes('\0')) assert.equal(invoke(), value ?? null);
        else assert.throws(invoke, /must return nonempty text/);
    });
}
test('feedback receives source, selected stacks and a bound player or absent attribution', () => {
    let wire: any, seen: unknown;
    const kit = createKit({ call(method, args) { if (method === 'hooks.gamemode') wire = args[0]; return null; } });
    kit.hooks.setGamemode({ getNpcDropFeedback: (type, source, selected, player) => { seen = [type, source, selected, player?.id]; } });
    kit.entry.callback(wire.getNpcDropFeedback.$fn, [123, [{ itemId: 995, quantity: 3 }], [], { $player: 7 }]);
    assert.deepEqual(seen, [123, [{ itemId: 995, quantity: 3 }], [], 7]);
    kit.entry.callback(wire.getNpcDropFeedback.$fn, [123, [], [], null]); assert.deepEqual(seen, [123, [], [], undefined]);
});
test('invalid feedback registration preserves installed hooks', () => {
    let calls = 0; const kit = createKit({ call(method) { if (method === 'hooks.gamemode') calls++; return null; } });
    kit.hooks.setGamemode({ getNpcDropFeedback: () => undefined });
    assert.throws(() => kit.hooks.setGamemode({ getNpcDropFeedback: 1 } as never), /must be a function/); assert.equal(calls, 1);
});
