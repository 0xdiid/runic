// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';
test('conditional resource commit binds the player and snapshots JSON once',()=>{
    let args:any,reads=0;const kit=createKit({call:(m,a)=>{assert.equal(m,'inventory.commit');args=a;return true;}});
    const plan={get state(){reads++;return [{key:'storage',expected:{kind:'value' as const,value:null},next:{kind:'missing' as const}}];}};
    assert.equal(kit.host.inventory.commit(kit.player(7),plan),true);assert.equal(reads,1);
    assert.deepEqual(args,[{$player:7},{state:[{key:'storage',expected:{kind:'value',value:null},next:{kind:'missing'}}]}]);
});
for(const value of [NaN,Infinity,()=>1,Promise.resolve(1),Array(1)])test(`refuses non-JSON resource state ${String(value)}`,()=>{
    let calls=0;const kit=createKit({call:()=>{calls++;return false;}});
    assert.throws(()=>kit.host.inventory.commit(kit.player(1),{state:[{key:'bad',expected:{kind:'missing'},next:{kind:'value',value:value as never}}]}),/Invalid inventory commit/);assert.equal(calls,0);
});
test('cycles cannot become stored JSON or host capabilities',()=>{
    const cycle:any={};cycle.self=cycle;const kit=createKit({call:()=>{throw Error('must not call host');}});
    assert.throws(()=>kit.host.inventory.commit(kit.player(1),cycle),/Invalid inventory commit/);
});
