// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';
import type { Json } from '../src/wire';

for(const value of [undefined,0,1,2147483647,null,true,false,-1,1.5,2147483648,NaN,Infinity,-Infinity,'995',{},[],Promise.resolve(995)])
test(`NPC item policy validates ${String(value)} before JSON serialization`,()=>{
    let wire:Json=null;
    const kit=createKit({call(method,args){if(method==='hooks.gamemode')wire=args[0];return null;}});
    kit.hooks.setGamemode({transformDropItemId:()=>value as never});
    const fn=(wire as unknown as {transformDropItemId:{$fn:number}}).transformDropItemId.$fn;
    const invoke=()=>kit.entry.callback(fn,[123,995,{$player:1}]);
    if(value===undefined||typeof value==='number'&&Number.isInteger(value)&&value>=0&&value<=2147483647)assert.equal(invoke(),value??995);
    else assert.throws(invoke,/item ID, zero or undefined/);
});
test('drop policy receives a bound player view or undefined attribution',()=>{
    let wire:Json=null,recipient:number|undefined=99;
    const kit=createKit({call(method,args){if(method==='hooks.gamemode')wire=args[0];return null;}});
    kit.hooks.setGamemode({transformDropItemId:(npc,item,p)=>{assert.equal(npc,123);assert.equal(item,995);recipient=p?.id;}});
    const fn=(wire as unknown as {transformDropItemId:{$fn:number}}).transformDropItemId.$fn;
    kit.entry.callback(fn,[123,995,{$player:7}]);assert.equal(recipient,7);
    kit.entry.callback(fn,[123,995,null]);assert.equal(recipient,undefined);
});
test('invalid drop hook registration leaves the installed hooks intact',()=>{
    let calls=0;const kit=createKit({call(method){if(method==='hooks.gamemode')calls++;return null;}});
    kit.hooks.setGamemode({transformDropItemId:()=>1});
    assert.throws(()=>kit.hooks.setGamemode({transformDropItemId:1} as never),/must be a function/);assert.equal(calls,1);
});
