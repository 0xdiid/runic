// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {type Npc} from '../src/index';
import {prepareStationaryNpcRelocation} from '../src/worldTransactions';
import {commitStates,prepareState} from '../src/stateTransactions';
import {createFakeWorld} from '../src/testing';
function fixture(){
    const w=createFakeWorld();
    const n={id:4,typeId:10,createdTick:1,sourceKey:undefined,ownerPlayerId:undefined,interactionGeneration:1,
        position:{x:10,y:20,level:0,worldViewId:-1},spawn:{x:10,y:20,level:0},combat:{isDying:false}};
    w.host.npcs.get=id=>id===4?n as unknown as Npc:undefined;
    const move=(_n:Npc,t:{x:number;y:number;level?:number})=>{Object.assign(n.position,t);Object.assign(n.spawn,t);n.interactionGeneration++;};
    w.host.npcs.relocate=move;
    return {w,n,npc:n as unknown as Npc,move};
}
const to={x:30,y:40,level:0};
for(const lost of [false,true])test(`stationary NPC relocation verifies ${lost?'lost':'normal'} replies and compensates the home`,()=>{
    const f=fixture();if(lost)f.w.host.npcs.relocate=(...args)=>{f.move(...args);throw Error('lost reply');};
    const tx=prepareStationaryNpcRelocation(f.npc,f.w.host,to);tx.commit();assert.deepEqual(f.n.spawn,to);assert.equal(f.n.interactionGeneration,2);
    tx.rollback();assert.deepEqual(f.n.spawn,{x:10,y:20,level:0});assert.equal(f.n.interactionGeneration,3);tx.rollback();assert.equal(f.n.interactionGeneration,3);
});
for(const mode of ['silent','before','wrong','partial-home'])test(`stationary relocation compensates ${mode} failures`,()=>{
    const f=fixture();let once=true;f.w.host.npcs.relocate=(n,t)=>{if(!once)return f.move(n,t);once=false;
        if(mode==='before')throw Error('refused');if(mode==='silent')return;
        f.move(n,mode==='wrong'?{x:99,y:99,level:0}:t);if(mode==='partial-home')Object.assign(f.n.spawn,{x:10,y:20});};
    const tx=prepareStationaryNpcRelocation(f.npc,f.w.host,to);assert.throws(()=>tx.commit());tx.rollback();assert.deepEqual(f.n.spawn,{x:10,y:20,level:0});assert.equal(f.n.position.x,10);
});
for(const change of ['walk','home','generation','owner','scope','type','life','death'])test(`stationary relocation refuses a changed ${change}`,()=>{
    const f=fixture(),tx=prepareStationaryNpcRelocation(f.npc,f.w.host,to);
    if(change==='walk')f.n.position.x++;if(change==='home')f.n.spawn.x++;if(change==='generation')f.n.interactionGeneration++;
    if(change==='owner')Object.assign(f.n,{ownerPlayerId:2});if(change==='scope')f.n.position.worldViewId=2;
    if(change==='type')f.n.typeId++;if(change==='life')f.n.createdTick++;if(change==='death')f.n.combat.isDying=true;
    assert.throws(()=>tx.commit());tx.rollback();assert.notEqual(f.n.position.x,30);
});
for(const change of ['walk','move','home','owner','life','death'])test(`stationary compensation preserves an independent ${change}`,()=>{
    const f=fixture(),tx=prepareStationaryNpcRelocation(f.npc,f.w.host,to);tx.commit();
    if(change==='walk')f.n.position.x++;if(change==='move')f.move(f.npc,{x:88,y:89,level:0});if(change==='home')f.n.spawn.x++;
    if(change==='owner')Object.assign(f.n,{ownerPlayerId:2});if(change==='life')f.n.createdTick++;if(change==='death')f.n.combat.isDying=true;
    const before=structuredClone(f.n);tx.rollback();assert.deepEqual(f.n,before);
});
test('a later stored-state failure compensates the NPC as well',()=>{
    const f=fixture(),set=f.w.host.world.state.set;let once=true;
    f.w.host.world.state.set=(key,value)=>{set(key,value);if(once){once=false;throw Error('lost timer write');}};
    assert.equal(commitStates([prepareStationaryNpcRelocation(f.npc,f.w.host,to),prepareState(f.w.host.world.state,{due:50})]),false);
    assert.equal(f.w.host.world.state.get('due'),undefined);assert.deepEqual(f.n.spawn,{x:10,y:20,level:0});
});
test('non-stationary origins and invalid destinations fail before mutation',()=>{
    const f=fixture();f.n.position.x++;assert.throws(()=>prepareStationaryNpcRelocation(f.npc,f.w.host,to));
    f.n.position.x--;assert.throws(()=>prepareStationaryNpcRelocation(f.npc,f.w.host,{...to,x:NaN}));assert.equal(f.n.interactionGeneration,1);
});
