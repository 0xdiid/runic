// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';

test('periodic status plans preserve opaque native snapshots through commit and compensation',()=>{
    const calls:unknown[]=[];
    // Deadlines and counters beyond JavaScript's exact integer range must remain strings.
    const plan={version:1,world:'world',epoch:'18446744073709551615',player:8,
        generation:'18446744073709551614',view:'-1',tick:'9007199254740993',
        before:'{"poison":{"next_tick":9223372036854775806}}',after:'{"poison":null}'};
    const kit=createKit({call:(method,args)=>{
        calls.push([method,args]);
        return method==='player.combat.planPeriodicEffects'?plan:true;
    }});
    const player=kit.player(8);
    const change={venomToPoison:{useLastPulse:true}};
    const received=player.combat.planPeriodicEffects(change);
    assert.deepEqual(received,plan);
    assert.equal(player.combat.commitPeriodicEffects(received!),true);
    assert.equal(player.combat.commitPeriodicEffects(received!,true),true);
    assert.deepEqual(calls,[
        ['player.combat.planPeriodicEffects',[8,change]],
        ['player.combat.commitPeriodicEffects',[8,plan]],
        ['player.combat.commitPeriodicEffects',[8,plan,true]],
    ]);
});

test('periodic status planning and commit preserve native no-change and refusal results',()=>{
    const kit=createKit({call:method=>method==='player.combat.planPeriodicEffects'?null:false});
    const player=kit.player(8);
    assert.equal(player.combat.planPeriodicEffects({clear:['poison']}),undefined);
    assert.equal(player.combat.commitPeriodicEffects({}),false);
});

test('periodic plans carry pure protection grants and explicit no-op validation',()=>{
 const calls:unknown[]=[];const kit=createKit({call:(method,args)=>{calls.push([method,args]);return {};}});
 const change={clear:['poison','venom'] as const,protection:{poisonTicks:1200,venomTicks:60},allowNoop:true};
 kit.player(8).combat.planPeriodicEffects(change);assert.deepEqual(calls,[['player.combat.planPeriodicEffects',[8,change]]]);
});
