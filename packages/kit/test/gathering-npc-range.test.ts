// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {Npc} from '../src/index';
import {captureGatheringNpc,resolveGatheringNpc} from '../src/gathering';
import {createFakeWorld} from '../src/testing';
function fixture(){
    let visible=true,los=true;
    const npc={id:4,typeId:70,size:1,interactionGeneration:9,position:{x:10,y:12,level:0,worldViewId:8}} as Npc;
    const w=createFakeWorld({npcs:{get:()=>npc,isVisibleTo:()=>visible},locs:{isAdjacentToNpc:()=>false,isWithinNpcRange:()=>los}});
    const p=w.player(1,{x:10,y:10,level:0,worldViewId:8}),source=captureGatheringNpc(npc);
    return {w,p,npc,source,hide:()=>visible=false,block:()=>los=false,resolve:(r=1)=>resolveGatheringNpc(source,p,w.host,r)};
}
test('stationary gathering can opt into bounded native LOS while adjacency remains the default',()=>{
    const f=fixture();assert.equal(f.resolve(),undefined);assert.equal(f.resolve(2),f.npc);assert.equal(f.w.callsTo('locs.isWithinNpcRange')[0][2],2);f.block();assert.equal(f.resolve(2),undefined);
});
for(const reason of ['generation','position','size','type','visibility','player-world','npc-world'])test(`ranged gathering still refuses ${reason}`,()=>{
    const f=fixture();if(reason==='generation')Object.assign(f.npc,{interactionGeneration:10});if(reason==='position')Object.assign(f.npc.position,{x:11});if(reason==='size')Object.assign(f.npc,{size:2});if(reason==='type')Object.assign(f.npc,{typeId:71});
    if(reason==='visibility')f.hide();if(reason==='player-world')Object.assign(f.p.position,{worldViewId:9});if(reason==='npc-world')Object.assign(f.npc.position,{worldViewId:9});assert.equal(f.resolve(2),undefined);
});
test('invalid gathering ranges never reach the native query',()=>{const f=fixture();for(const r of [0,-1,33,1.5,NaN,Infinity])assert.equal(f.resolve(r),undefined);assert.equal(f.w.callsTo('locs.isWithinNpcRange').length,0);});
