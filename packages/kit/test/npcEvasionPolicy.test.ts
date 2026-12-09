// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';
import type { Json } from '../src/wire';
for(const value of [undefined,true,false,null,0,1,NaN,Infinity,-Infinity,'evade',{},[],Promise.resolve(true)])
test(`NPC evasion validates ${String(value)} before serialization`,()=>{
    let wire:Json=null;const kit=createKit({call(method,args){if(method==='hooks.gamemode')wire=args[0];return null;}});
    kit.hooks.setGamemode({shouldNpcEvadeAttack:()=>value as never});
    const fn=(wire as unknown as {shouldNpcEvadeAttack:{$fn:number}}).shouldNpcEvadeAttack.$fn;
    const invoke=()=>kit.entry.callback(fn,[{$player:1},{$npc:2},'melee',2,-1]);
    if(value===undefined||typeof value==='boolean')assert.equal(invoke(),value??false);else assert.throws(invoke,/boolean or undefined/);
});
test('NPC evasion receives the captured launch weapon, including unarmed sentinel',()=>{
    let wire:Json=null;const kit=createKit({call(method,args){if(method==='hooks.gamemode')wire=args[0];return null;}});
    kit.hooks.setGamemode({shouldNpcEvadeAttack:(p,n,type,distance,weapon)=>{assert.equal(p.id,1);assert.equal(n.id,2);assert.equal(type,'melee');assert.equal(distance,2);assert.equal(weapon,-1);}});
    const fn=(wire as unknown as {shouldNpcEvadeAttack:{$fn:number}}).shouldNpcEvadeAttack.$fn;assert.equal(kit.entry.callback(fn,[{$player:1},{$npc:2},'melee',2,-1]),false);
});
test('invalid evasion hook registration preserves existing hooks',()=>{
    let calls=0;const kit=createKit({call(method){if(method==='hooks.gamemode')calls++;return null;}});kit.hooks.setGamemode({shouldNpcEvadeAttack:()=>false});
    assert.throws(()=>kit.hooks.setGamemode({shouldNpcEvadeAttack:true} as never),/must be a function/);assert.equal(calls,1);
});
