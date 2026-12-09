// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';

test('resource plans preserve opaque native snapshots through commit and compensation',()=>{
    const calls:unknown[]=[];
    // Deadlines and counters beyond JavaScript's exact integer range must remain strings.
    const plan={version:1,scope:{world:'world',epoch:'18446744073709551615',player:8,
        session:'18446744073709551614',life:'9007199254740993',travel:'1',view:'-1',
        position:[10,20,0],tick:'9007199254740993'},
        before:'{"hp":50,"hp_max":99,"run":3000,"resource":100}',
        after:'{"hp":40,"hp_max":99,"run":10000,"resource":0}'};
    const kit=createKit({call:(method,args)=>{
        calls.push([method,args]);
        return method==='player.combat.planResources'?plan:true;
    }});
    const player=kit.player(8);
    const change={hitpoints:40,resourcePercent:0,runEnergyUnits:10000};
    const received=player.combat.planResources(change);
    assert.deepEqual(received,plan);
    assert.equal(player.combat.commitResources(received!),true);
    assert.equal(player.combat.commitResources(received!,true),true);
    assert.deepEqual(calls,[
        ['player.combat.planResources',[8,change]],
        ['player.combat.commitResources',[8,plan]],
        ['player.combat.commitResources',[8,plan,true]],
    ]);
});

test('resource planning and commit preserve native unavailable-actor and refusal results',()=>{
    const kit=createKit({call:method=>method==='player.combat.planResources'?null:false});
    const player=kit.player(8);
    assert.equal(player.combat.planResources({}),undefined);
    assert.equal(player.combat.commitResources({}),false);
});

test('run energy exposes exact native units through a read-only getter',()=>{
 const calls:unknown[]=[];
 const kit=createKit({call:(method,args)=>{calls.push([method,args]);return 1234;}});
 assert.equal(kit.player(8).runEnergy.units,1234);
 assert.deepEqual(calls,[['player.runEnergy.units',[8]]]);
});
