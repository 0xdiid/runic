import { createKit } from '../src/index';
// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { planXpIncrements, prepareXpIncrements, prepareXpGrants, PENDING_XP_GRANTS } from '../src/xpGrants';
import { createFakeWorld } from '../src/testing';

test('native XP plan preserves existing grants and coalesces totals without writing live state', () => {
    const player = createFakeWorld().player(1);
    const pending = [{ key: 'quest:one', skill: 4, amount: 20, source: 'quest' }];
    player.state.set(PENDING_XP_GRANTS, pending);
    player.state.set('runic.xpIssued:spell.teleport', { 'skill:6': 350 });
    const edits = planXpIncrements(player, 'spell.teleport', [{ skill: 6, amount: 10, source: 'skill' }]);
    assert.deepEqual(player.state.get(PENDING_XP_GRANTS), pending);
    assert.deepEqual(player.state.get('runic.xpIssued:spell.teleport'), { 'skill:6': 350 });
    assert.deepEqual(edits.find(edit => edit.key === 'runic.xpIssued:spell.teleport'), {
        key: 'runic.xpIssued:spell.teleport', expected: { kind: 'value', value: { 'skill:6': 350 } }, next: { kind: 'value', value: { 'skill:6': 450 } },
    });
    assert.deepEqual(edits.find(edit => edit.key === PENDING_XP_GRANTS)?.next, { kind: 'value', value: [
        ...pending, { key: 'spell.teleport:skill:6', skill: 6, amount: 45, source: 'skill', cumulative: true },
    ] });
});

test('new native XP intent binds absent keys and refuses invalid increments without live writes', () => {
    const player = createFakeWorld().player(1);
    const edits = planXpIncrements(player, 'spell.teleport', [{ skill: 6, amount: 35, source: 'skill' }]);
    assert.ok(edits.every(edit => edit.expected.kind === 'missing'));
    assert.equal(player.state.has(PENDING_XP_GRANTS), false);
    assert.throws(() => planXpIncrements(player, 'spell.teleport', [{ skill: 6, amount: -1, source: 'skill' }]), /Invalid XP/);
    assert.equal(player.state.has('runic.xpIssued:spell.teleport'), false);
});

for (const key of ['runic.xpIssued:scaled', 'runic.xpAdjustedIssued:scaled', PENDING_XP_GRANTS])
for (const after of [false, true])
test(`adjusted XP transaction restores both totals and journal on ${key} after=${after}`, () => {
    const player = createFakeWorld().player(1);
    const kit = createKit({call: () => null, readPolicy: fn => fn()});
    kit.hooks.setGamemode({getSkillXpAward: (_p,_skill,base) => base * 2});
    const pending = [{key:'other',skill:4,amount:7,source:'quest'}];
    player.state.set(PENDING_XP_GRANTS,pending);
    player.state.set('runic.xpIssued:scaled',{'skill:6':100});
    player.state.set('runic.xpAdjustedIssued:scaled',{'skill:6':200});
    const keys=[PENDING_XP_GRANTS,'runic.xpIssued:scaled','runic.xpAdjustedIssued:scaled'];
    const before=keys.map(key=>structuredClone(player.state.get(key)));
    const tx=prepareXpIncrements(player,'scaled',[{skill:6,amount:3,source:'skill'}]);
    const set=player.state.set;
    let failed=false;
    player.state.set=(target,value)=>{
        if(target===key&&!failed){failed=true;if(after)set(target,value);throw Error('write rejected');}
        set(target,value);
    };
    assert.throws(()=>tx.commit(),/rejected/);
    tx.rollback();
    assert.deepEqual(keys.map(key=>player.state.get(key)),before);
});

test('duplicate once-only inputs freeze once and pending retries retain their original decision', () => {
    const player=createFakeWorld().player(1);
    const kit=createKit({call:()=>null,readPolicy:fn=>fn()});
    let calls=0, multiplier=2;
    kit.hooks.setGamemode({getSkillXpAward:(_p,_skill,base)=>{calls++;return base*multiplier;}});
    const reward={key:'quest:reward',skill:6,amount:10,source:'quest' as const};
    prepareXpGrants(player,[reward,reward]).commit();
    assert.equal(calls,1);
    multiplier=9;
    prepareXpGrants(player,[reward]).commit();
    assert.equal(calls,1,'pending retry never recalculates');
    assert.deepEqual(player.state.get(PENDING_XP_GRANTS),[{...reward,amount:20,baseAmount:10}]);
    assert.throws(()=>prepareXpGrants(player,[reward,{...reward,amount:11}]),/Conflicting/);
});
