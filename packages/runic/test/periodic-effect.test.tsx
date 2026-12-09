// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getRunicRoot, usePeriodicEffect, type PeriodicEffectControls } from '../src/index';
import { createFakeWorld } from '@runic/kit/testing';

function fixture(interval=3) {
    const world=createFakeWorld(), player=world.player(1), peer=world.player(2);
    const eligible=new Set([1,2]), pulses:number[][]=[];
    let controls!:PeriodicEffectControls, fails=false;
    function Effect(){controls=usePeriodicEffect({key:'test.pulse.v1',interval,eligible:p=>eligible.has(p.id),
        onPulse(p,tick,count){pulses.push([p.id,tick,count]);if(fails&&p.id===1)throw Error('handler failed');}});return null;}
    let root=getRunicRoot(world.registry,world.host);root.mountWorld(<Effect/>);
    return {world,player,peer,eligible,pulses,get controls(){return controls;},fail:(value:boolean)=>{fails=value;},
        remount:()=>{root.unmount();root=getRunicRoot(world.registry,world.host);root.mountWorld(<Effect/>);},close:()=>root.unmount()};
}
test('periodic effects persist phase, catch up skipped ticks and ignore repeated advances',()=>{
    const f=fixture();try{
        f.world.advance();assert.equal(f.controls.remaining(f.player),3);
        f.world.advance(2);assert.deepEqual(f.pulses,[]);
        f.world.advance();assert.deepEqual(f.pulses,[[1,4,1],[2,4,1]]);
        f.controls.advance(f.player,4);assert.equal(f.pulses.length,2);
        f.controls.advance(f.player,11);assert.deepEqual(f.pulses[2],[1,11,2]);assert.equal(f.controls.remaining(f.player),2);
    }finally{f.close();}
});
test('leaving eligibility clears the clock and a later entry receives a full interval',()=>{
    const f=fixture();try{
        f.world.advance(2);f.eligible.delete(1);f.world.advance(5);
        assert.equal(f.controls.remaining(f.player),undefined);
        f.eligible.add(1);f.world.advance();assert.equal(f.controls.remaining(f.player),3);
        const before=f.pulses.filter(p=>p[0]===1).length;f.world.advance(2);
        assert.equal(f.pulses.filter(p=>p[0]===1).length,before);f.world.advance();
        assert.equal(f.pulses.filter(p=>p[0]===1).length,before+1);
    }finally{f.close();}
});
test('content reattachment preserves elapsed world ticks; login pauses offline time',()=>{
    const f=fixture(10);try{
        f.world.advance(5);assert.equal(f.controls.remaining(f.player),6);
        f.remount();f.world.events.emit('player:reattach',{player:f.player});f.world.advance();
        assert.equal(f.controls.remaining(f.player),5);
        f.world.players.delete(1);f.world.advance(100);assert.equal(f.controls.remaining(f.player),5);
        Object.defineProperty(f.player,'sessionIdentity',{value:'1:1'});f.world.players.set(1,f.player);f.world.events.emit('player:login',{player:f.player});
        f.world.advance(4);assert.equal(f.pulses.filter(p=>p[0]===1).length,0);f.world.advance();
        assert.equal(f.pulses.filter(p=>p[0]===1).length,1);
    }finally{f.close();}
});
test('clocks are player-owned: a reused id cannot inherit the previous account phase',()=>{
    const f=fixture();try{
        f.world.advance(3);const replacement=f.world.player(1,{name:'replacement'});
        f.world.events.emit('player:login',{player:replacement});f.world.advance();
        assert.equal(f.controls.remaining(replacement),3);assert.equal(f.pulses.filter(p=>p[0]===1).length,0);
        f.world.advance(3);assert.equal(f.pulses.filter(p=>p[0]===1).length,1);
    }finally{f.close();}
});
for(const mode of ['rejected','lost'] as const) test(`clock publication ${mode} is observed before callback delivery`,()=>{
    const f=fixture();try{
        f.world.advance();const set=f.player.state.set;
        f.player.state.set=(key,value)=>{if(mode==='lost'){set(key,value);throw Error('lost reply');}};
        f.world.advance(3);assert.equal(f.pulses.filter(p=>p[0]===1).length,mode==='lost'?1:0);
        f.player.state.set=set;f.world.advance();assert.equal(f.pulses.filter(p=>p[0]===1).length,1);
    }finally{f.close();}
});
test('a failing handler does not replay a committed pulse or starve other players',()=>{
    const f=fixture();try{
        f.fail(true);f.world.advance(4);assert.deepEqual(f.pulses,[[1,4,1],[2,4,1]]);
        f.world.advance();assert.equal(f.pulses.length,2);f.fail(false);f.world.advance(2);assert.equal(f.pulses.length,4);
    }finally{f.close();}
});
test('future, malformed or differently configured clocks reanchor without an invented pulse',()=>{
    for(const clock of [{interval:3,remaining:2,updatedAt:100},{interval:3,remaining:0,updatedAt:0},{interval:9,remaining:2,updatedAt:0}]){
        const f=fixture();try{f.player.state.set('test.pulse.v1',{...clock,session:'1:0'});f.world.advance();assert.equal(f.pulses.length,0);
            assert.equal(f.controls.remaining(f.player),clock.updatedAt===100?2:3);
        }finally{f.close();}
    }
});


test('a reconnect to a retained session preserves the due tick',()=>{
    const f=fixture();try{
        f.world.advance(3);assert.equal(f.controls.remaining(f.player),1);
        f.world.tick=4;f.world.events.emit('player:login',{player:f.player});
        f.controls.advance(f.player,4);assert.deepEqual(f.pulses,[[1,4,1]]);
        assert.deepEqual(f.world.callsTo('world.players')[0],[{includeDisconnected:true}]);
    }finally{f.close();}
});

test('a fresh world/runtime cannot mistake a reused session string for a retained avatar',()=>{
    const f=fixture(10);try{
        f.world.advance(5);assert.equal(f.controls.remaining(f.player),6);
        f.world.players.delete(1);f.world.advance(100);f.remount();f.world.players.set(1,f.player);
        // World-scoped session text can be identical after a new world starts.
        f.world.events.emit('player:login',{player:f.player});f.world.advance(5);
        assert.equal(f.pulses.filter(p=>p[0]===1).length,0);f.world.advance();
        assert.equal(f.pulses.filter(p=>p[0]===1).length,1);
    }finally{f.close();}
});
