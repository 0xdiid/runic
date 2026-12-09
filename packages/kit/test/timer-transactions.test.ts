// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareTimerChanges } from '../src/timerTransactions';
import { production } from '../src/production';
import { PENDING_XP_GRANTS } from '../src/xpGrants';
import { createFakeWorld, type FakePlayer } from '../src/testing';

function timers(player: FakePlayer) {
    const values = new Map<string, number>();
    const api = {
        remaining: (key: string) => values.get(key), has: (key: string) => values.has(key),
        set: (key: string, ticks: number) => { values.set(key, ticks); },
        remove: (key: string) => { values.delete(key); }, wake() {},
    };
    Object.defineProperty(player, 'timers', { value: api });
    return { values, api };
}
for (const mode of ['silent', 'after'] as const) test(`production compensates ${mode} timer failure with inventory, state and XP intent`, () => {
    const world = createFakeWorld(), player = world.player(1);
    const { values, api } = timers(player);
    values.set('existing', 0); values.set('unrelated', 90);
    player.inv[0] = { slot: 0, itemId: 101, quantity: 2 };
    let fail = true;
    const set = api.set;
    api.set = (key, value) => {
        if (key === 'new' && fail) {
            fail = false;
            if (mode === 'after') { set(key, value); throw Error('Lost timer response'); }
            return;
        }
        set(key, value);
    };
    const action = production({ kind: 'test.timed', skill: 4, delay: 0, recipe: () => true, more: () => false,
        unit: () => ({ exchange: { take: [{ item: 101, quantity: 1 }] }, state: { paid: true }, xp: 2,
            timers: [{ timer: 'existing', ticks: 10 }, { timer: 'new', ticks: 20 }] }) });
    const run = () => action.run({ player, services: world.host, tick: 5, data: { count: 1 } });
    assert.equal(run().ok, false);
    assert.equal(player.inv[0].quantity, 2);
    assert.deepEqual([...values], [['existing', 0], ['unrelated', 90]]);
    assert.equal(player.state.has('paid'), false);
    assert.equal(player.state.has(PENDING_XP_GRANTS), false);
    assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
    assert.equal(run().ok, true);
    assert.equal(player.inv[0].quantity, 1);
    assert.equal(values.get('existing'), 10); assert.equal(values.get('new'), 20);
    assert.equal(values.get('unrelated'), 90);
});

test('timer declarations preserve absence versus zero and compensate multiple recipients', () => {
    const world = createFakeWorld(), a = world.player(1), b = world.player(2);
    const ta = timers(a), tb = timers(b); ta.values.set('zero', 0);
    const transaction = prepareTimerChanges(a, [{ timer: 'zero' }, { player: b, timer: 'buff', ticks: 12 }]);
    const set = tb.api.set;
    tb.api.set = (key, value) => { set(key, value); throw Error('Lost recipient response'); };
    assert.throws(() => transaction.commit(), /Lost recipient/);
    transaction.rollback();
    assert.equal(ta.values.has('zero'), true); assert.equal(ta.values.get('zero'), 0);
    assert.equal(tb.values.has('buff'), false);
});

test('stale timer plans refuse without overwriting newer timers; invalid declarations do not write', () => {
    const world = createFakeWorld(), player = world.player(1), { values } = timers(player);
    const transaction = prepareTimerChanges(player, [{ timer: 'buff', ticks: 10 }]);
    values.set('buff', 30);
    assert.throws(() => transaction.commit(), /Stale/); transaction.rollback();
    assert.equal(values.get('buff'), 30);
    for (const ticks of [-1, 0.5, Infinity]) assert.throws(() => prepareTimerChanges(player, [{ timer: 'bad', ticks }]), /Invalid/);
    assert.throws(() => prepareTimerChanges(player, [{ timer: 'buff', ticks: 1 }, { timer: 'buff', ticks: 2 }]), /Duplicate/);
});

test('timer rollback attempts independent recipients even when one restoration fails', () => {
    const world = createFakeWorld(), a = world.player(1), b = world.player(2);
    const ta = timers(a), tb = timers(b);
    const transaction = prepareTimerChanges(a, [{ timer: 'a', ticks: 10 }, { player: b, timer: 'b', ticks: 20 }]);
    transaction.commit();
    const remove = tb.api.remove;
    tb.api.remove = () => { throw Error('Unavailable recipient'); };
    assert.throws(() => transaction.rollback(), /Timer rollback failed/);
    assert.equal(ta.values.has('a'), false, 'one failed restoration cannot skip the other recipient');
    assert.equal(tb.values.get('b'), 20);
    tb.api.remove = remove;
    transaction.rollback();
    assert.equal(tb.values.has('b'), false);
});
