// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';
import type { Json } from '../src/wire';

for (const value of [undefined,true,false,null,0,1,NaN,Infinity,-Infinity,'allow',{},[],Promise.resolve(true)]) {
    test(`NPC target policy validates its ${String(value)} result before Json serialization`,()=>{
        let wire: Json = null;
        const kit=createKit({call(method,args){if(method==='hooks.gamemode')wire=args[0];return null;}});
        kit.hooks.setGamemode({canNpcTargetPlayer:()=>value as never});
        const fn=(wire as unknown as {canNpcTargetPlayer:{$fn:number}}).canNpcTargetPlayer.$fn;
        const invoke=()=>kit.entry.callback(fn,[{$npc:2},{$player:1},'aggression']);
        if(value===undefined||typeof value==='boolean')assert.equal(invoke(),value===undefined?true:value);
        else assert.throws(invoke,/boolean or undefined/);
    });
}
test('invalid target-hook registration preserves the previous hook',()=>{
    let calls=0;
    const kit=createKit({call(method){if(method==='hooks.gamemode')calls++;return null;}});
    kit.hooks.setGamemode({canNpcTargetPlayer:()=>true});
    assert.throws(()=>kit.hooks.setGamemode({canNpcTargetPlayer:true}as never),/must be a function/);
    assert.equal(calls,1);
});
