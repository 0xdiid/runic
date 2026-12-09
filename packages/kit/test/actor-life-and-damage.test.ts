// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';
test('actor life identity remains an opaque native-width string',()=>{
 const calls:unknown[]=[];const kit=createKit({call:(method,args)=>{calls.push([method,args]);return '9007199254740993';}});
 assert.equal(kit.player(8).combat.lifeIdentity,'9007199254740993');assert.deepEqual(calls,[['player.combat.lifeIdentity',[8]]]);
});
test('direct player damage forwards conditional cursor edits with the hit',()=>{
 let received:unknown[]=[];const kit=createKit({call:(method,args)=>{received=[method,args.slice(1)];return {amount:3,style:4,hpCurrent:7,hpMax:10};}});
 const state=[{key:'pulse',expected:{kind:'missing' as const},next:{kind:'value' as const,value:{at:10}}}];
 assert.equal(kit.host.combat.applyPlayerHitsplat(kit.player(8),4,3,10,state).hpCurrent,7);
 assert.deepEqual(received,['combat.applyPlayerHitsplat',[4,3,10,state]]);
});
