// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';
import type {Json} from '../src/wire';
for(const value of [undefined,-10000,0,10000,1.5,10001,-10001,null,NaN,Infinity,'delta',{},[],Promise.resolve(7)])test(`movement-energy policy validates ${String(value)} before marshalling`,()=>{
 let wire:Json=null;const kit=createKit({call(method,args){if(method==='hooks.gamemode')wire=args[0];return null;}});
 kit.hooks.setGamemode({getPlayerMovementEnergyDelta:()=>value as never});const fn=(wire as unknown as {getPlayerMovementEnergyDelta:{$fn:number}}).getPlayerMovementEnergyDelta.$fn;
 const invoke=()=>kit.entry.callback(fn,[{$player:1},{energyUnits:1234,runningSteps:2,weightGrams:64000,drainEnabled:true,tick:3}]);
 if(value===undefined||typeof value==='number'&&Number.isSafeInteger(value)&&Math.abs(value)<=10000)assert.equal(invoke(),value??null);
 else assert.throws(invoke,/bounded integer or undefined/);
});
test('invalid registration leaves the previous movement policy registered',()=>{
 let calls=0;const kit=createKit({call(method){if(method==='hooks.gamemode')calls++;return null;}});kit.hooks.setGamemode({getPlayerMovementEnergyDelta:()=>7});
 assert.throws(()=>kit.hooks.setGamemode({getPlayerMovementEnergyDelta:true}as never),/must be a function/);assert.equal(calls,1);
});
