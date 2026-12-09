// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';
import type { Json } from '../src/wire';

for (const value of [undefined,true,false,null,0,1,NaN,Infinity,-Infinity,'allow',{},[],Promise.resolve(true)]) {
    test(`Player run policy validates its ${String(value)} result before Json serialization`,()=>{
        let wire: Json = null;
        const kit=createKit({call(method,args){if(method==='hooks.gamemode')wire=args[0];return null;}});
        kit.hooks.setGamemode({canPlayerRun:()=>value as never});
        const fn=(wire as unknown as {canPlayerRun:{$fn:number}}).canPlayerRun.$fn;
        const invoke=()=>kit.entry.callback(fn,[{$player:1}]);
        if(value===undefined||typeof value==='boolean')assert.equal(invoke(),value===undefined?true:value);
        else assert.throws(invoke,/boolean or undefined/);
    });
}
test('invalid run-hook registration preserves the previous hook',()=>{
    let calls=0;
    const kit=createKit({call(method){if(method==='hooks.gamemode')calls++;return null;}});
    kit.hooks.setGamemode({canPlayerRun:()=>true});
    assert.throws(()=>kit.hooks.setGamemode({canPlayerRun:true}as never),/must be a function/);
    assert.equal(calls,1);
});
