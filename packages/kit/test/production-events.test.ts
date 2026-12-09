// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {ProductionCommitEvent} from '../src/index';
import {production, playerInventory, type Unit} from '../src/production';
import {PENDING_XP_GRANTS, deliverXpGrants} from '../src/xpGrants';
import {createFakeWorld} from '../src/testing';

function fixture() {
    const w = createFakeWorld(), p = w.player(1), events: ProductionCommitEvent[] = [];
    p.inv[0] = {slot: 0, itemId: 101, quantity: 1, state: {version: 1, charges: 8}};
    p.inv[1] = {slot: 1, itemId: 303, quantity: 1};
    w.events.on('production:commit', e => events.push(e));
    const run = (unit: Unit = {writes: [[0, 202, 1]], xp: 2}, facade?: ReturnType<typeof playerInventory>) =>
        production<true, {count: number}>({kind: 'workshop.lantern', skill: 4, delay: 0,
            recipe: () => true, more: () => false, unit: () => unit, facade,
        }).run({player: p, services: w.host, tick: 123, data: {count: 1}});
    return {w, p, events, run};
}

test('a committed unit exposes its actor, action, skill and both inventory snapshots without requiring crafted', () => {
    const f = fixture();
    assert.equal(f.run().ok, true);
    assert.equal(f.events.length, 1);
    const e = f.events[0];
    assert.equal(e.player, f.p); assert.equal(e.sessionIdentity, f.p.sessionIdentity);
    assert.equal(e.kind, 'workshop.lantern'); assert.equal(e.skillId, 4); assert.equal(e.actionTick, 123);
    assert.deepEqual(e.before[0], {slot: 0, itemId: 101, quantity: 1, state: {version: 1, charges: 8}});
    assert.deepEqual(e.after[0], {slot: 0, itemId: 202, quantity: 1});
    assert.deepEqual(e.before[1], e.after[1], 'unchanged held items remain observable');
    f.p.inv[1].quantity = 5;
    assert.equal(e.after[1].quantity, 1, 'later inventory edits cannot alter evidence');
    Object.assign(f.p, {sessionIdentity: '1:new'});
    assert.equal(e.sessionIdentity, '1:0', 'session is captured rather than read from a later connection');
});

test('inventory and nested item state snapshots are detached from live containers', () => {
    const f = fixture();
    assert.equal(f.run({writes: [[0, 202, 1, {version: 1, charges: 7}]]}).ok, true);
    const e = f.events[0];
    (e.before[0].state as any).charges = 99;
    (e.after[0].state as any).charges = 99;
    assert.equal(f.p.inv[0].state?.charges, 7);
    assert.notEqual(e.before[0], e.after[0]);
});

for (const failure of ['inventory', 'state', 'vars', 'transaction', 'xp-journal']) test(`a rejected ${failure} commit emits nothing, a successful retry emits once`, () => {
    const f = fixture(); let fail = true;
    const write = f.w.host.inventory.setSlot, set = f.p.state.set, varbit = f.p.vars.setVarbit;
    f.w.host.inventory.setSlot = (...args) => {if (failure === 'inventory' && fail && args[2] === 202) return; write(...args);};
    f.p.state.set = (k, v) => {if (fail && (failure === 'state' && k === 'made' || failure === 'xp-journal' && k === PENDING_XP_GRANTS)) return; set(k, v);};
    f.p.vars.setVarbit = (k, v) => {if (failure === 'vars' && fail && v === 2) return; varbit(k, v);};
    const unit: Unit = {writes: [[0, 202, 1]], xp: 2, state: {made: 1}, vars: [{kind: 'varbit', id: 7, value: 2}],
        transaction: {commit() {if (failure === 'transaction' && fail) throw Error('refused');}, rollback() {}}};
    assert.equal(f.run(unit).ok, false); assert.equal(f.events.length, 0);
    assert.equal(f.p.inv[0].itemId, 101); assert.equal(f.p.inv[0].state?.charges, 8);
    fail = false; assert.equal(f.run(unit).ok, true); assert.equal(f.events.length, 1);
});

test('notification precedes postcommit callbacks, legacy craft and presentation', () => {
    const f = fixture(), order: string[] = [];
    f.w.events.on('production:commit', () => order.push('commit'));
    f.w.events.on('item:craft', () => order.push('craft'));
    f.w.host.animation.playerSeq = () => {order.push('animation');};
    assert.equal(f.run({writes: [[0, 202, 1]], crafted: {itemId: 202, count: 1}, animation: 7,
        transaction: {commit() {}, rollback() {}, afterCommit() {
            order.push('callback'); f.p.inv[0].itemId = 404;
        }}}).ok, true);
    assert.deepEqual(order, ['commit', 'callback', 'animation', 'craft']);
    assert.equal(f.events[0].after[0].itemId, 202, 'callback mutations are later operations');
});

test('listener failure cannot roll back a committed unit or suppress its legacy notification', () => {
    const f = fixture(); let crafted = 0;
    f.w.events.on('production:commit', () => {throw Error('broken observer');});
    f.w.events.on('item:craft', () => crafted++);
    assert.equal(f.run({writes: [[0, 202, 1]], crafted: {itemId: 202, count: 1}}).ok, true);
    assert.equal(f.p.inv[0].itemId, 202); assert.equal(crafted, 1);
    assert(f.w.logs.some(log => String(log).includes('broken observer')));
});

test('deferred XP delivery does not replay a production commit', () => {
    const f = fixture(); const deliver = f.w.host.skills.grantXpTotal;
    f.w.host.skills.grantXpTotal = () => {throw Error('lost response');};
    assert.equal(f.run().ok, true); assert.equal(f.events.length, 1);
    assert(f.p.state.has(PENDING_XP_GRANTS));
    f.w.host.skills.grantXpTotal = deliver; deliverXpGrants(f.p, f.w.host);
    assert(!f.p.state.has(PENDING_XP_GRANTS)); assert.equal(f.events.length, 1);
});

test('the declared inventory facade supplies the snapshots', () => {
    const f = fixture();
    f.p.inventory.entries = () => f.p.inv;
    f.p.inventory.setSlot = (slot, itemId, quantity, state) => {f.p.inv[slot] = {slot, itemId, quantity, ...(state ? {state} : {})};};
    assert.equal(f.run({writes: [[0, 202, 1]]}, playerInventory('syncNow')).ok, true);
    assert.equal(f.events[0].before[0].itemId, 101); assert.equal(f.events[0].after[0].itemId, 202);
});

test('primary skill evidence is captured before unit preparation and XP callbacks', () => {
    const f = fixture();
    f.p.levels.set(4, {baseLevel: 58, boost: 1});
    const result = production<true, {count: number}>({kind: 'workshop.levelled', skill: 4, delay: 0,
        recipe: () => true, more: () => false, unit: () => {
            // A mutation during preparation must not overwrite the captured view.
            f.p.levels.get(4)!.boost = 0;
            return {writes: [], transaction: {commit() {}, rollback() {}, afterCommit() {
                f.p.levels.set(4, {baseLevel: 59, boost: 0});
            }}};
        },
    }).run({player: f.p, services: f.w.host, tick: 0, data: {count: 1}});
    assert.equal(result.ok, true);
    assert.deepEqual(f.events[0].skillBefore, {baseLevel: 58, boost: 1});
    assert.deepEqual(f.p.levels.get(4), {baseLevel: 59, boost: 0});
});
