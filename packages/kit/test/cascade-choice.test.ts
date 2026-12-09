// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cascadeChoice} from '../src/weighted';

test('independent checks yield a half, quarter, eighth and miss, with short-circuiting',()=>{
    const counts=new Map<string,number>();
    for(let mask=0;mask<8;mask++){
        let draws=0;
        const value=cascadeChoice(['first','second','third'],()=>.5,()=>((mask>>draws++)&1)? .75:.25)??'miss';
        counts.set(value,(counts.get(value)??0)+1);
        assert.equal(draws,value==='first'?1:value==='second'?2:3);
    }
    assert.deepEqual(Object.fromEntries(counts),{first:4,second:2,third:1,miss:1});
});
test('empty cascades draw nothing, and endpoint probabilities behave exactly',()=>{
    assert.equal(cascadeChoice([],()=>0,()=>{throw Error('unexpected draw');}),undefined);
    let draws=0;
    assert.equal(cascadeChoice([0,1],n=>n,()=>{draws++;return .999;}),1);
    assert.equal(draws,2);
});
for(const probability of [-.1,1.1,NaN,Infinity])test(`invalid cascade probability ${probability} refuses before RNG`,()=>{
    assert.throws(()=>cascadeChoice([.5,probability],n=>n,()=>{throw Error('unexpected RNG');}),/Invalid cascade probability/);
});
for(const draw of [-.1,1,NaN,Infinity])test(`invalid cascade draw ${draw} refuses`,()=>{
    assert.throws(()=>cascadeChoice([.5],n=>n,()=>draw),/Invalid cascade draw/);
});
