// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { periodicCountdown } from '../src/periodicCountdown';
test('countdown preserves phase across sparse observations and exact boundaries', () => {
    assert.deepEqual(periodicCountdown(7, 0, 11), { pulses: 0, remaining: 7 });
    assert.deepEqual(periodicCountdown(7, 6, 11), { pulses: 0, remaining: 1 });
    assert.deepEqual(periodicCountdown(7, 7, 11), { pulses: 1, remaining: 11 });
    assert.deepEqual(periodicCountdown(7, 31, 11), { pulses: 3, remaining: 9 });
    const first = periodicCountdown(7, 13, 11), second = periodicCountdown(first.remaining, 18, 11);
    assert.deepEqual({ pulses: first.pulses + second.pulses, remaining: second.remaining }, periodicCountdown(7, 31, 11));
});
test('large safe elapsed values retain precision without timestamp addition', () => {
    assert.deepEqual(periodicCountdown(1, Number.MAX_SAFE_INTEGER, 1), { pulses: Number.MAX_SAFE_INTEGER, remaining: 1 });
    assert.deepEqual(periodicCountdown(10, 8_000_000_000_000_001, 10), { pulses: 800_000_000_000_000, remaining: 9 });
});
for (const args of [[0, 1, 5], [6, 1, 5], [2, -1, 5], [2, 1.2, 5], [1, 1, 0], [NaN, 0, 3], [1, Infinity, 3]]) test(`invalid countdown ${args}`, () => assert.throws(() => periodicCountdown(...args as [number, number, number])));
