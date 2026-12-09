// @test-environment: unit
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {decodeWith} from '@runic/protocol/wireRuntime';
import {decodeDownstream} from '@runic/protocol/wire';
import {processServerMessage} from '../network/serverConnection/handlers/dispatch';
import {setClientSink,type ClientSink} from '../network/serverConnection/clientSink';
import {SceneBuilder,LocLoadType} from '../rs/scene/SceneBuilder';
import {Scene} from '../rs/scene/Scene';
import {getSceneLocs} from '../render/loc/SceneLocs';

const source=ts.createSourceFile('locs2.ts',readFileSync(new URL('../render/render/locs2.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
const fn=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='onLocAnim')!;
const timers=new Map<number,()=>void>();const durations=new Map<number,number>();let next=1;let clientCycle=50;
const quiet={log(){},warn(error:unknown){throw error;}};
const animate=new Function('setTimeout','clearTimeout','console','getClientCycle',ts.transpileModule(fn.getText(source).replace('export function','function')+';return onLocAnim;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(
    (callback:()=>void,ms:number)=>{const id=next++;timers.set(id,callback);durations.set(id,ms);return id;},(id:number)=>timers.delete(id),quiet,()=>clientCycle);
const host={locOverrides:new Map(),locAnimTimers:new Map(),persistentLocAnimationKeys:new Map(),worldEntityOverlays:new Map(),
    getControlledPlayerWorldViewId:()=>-1,reloadLocAnimationTile(){},getLocAnimationDurationMs:()=>600};
const at={x:3224,y:3220};
const play=(key:string,sequence:number,persistent=true)=>animate(host,100,at,0,10,1,sequence,-1,persistent,key);
const one='garden,樹:one',two='garden:two';
play(one,123);play(two,456);
assert.equal(host.locOverrides.size,2,'named requests have no shared wildcard or ID slot');
assert.equal(host.persistentLocAnimationKeys.size,2);
const builder:SceneBuilder=Object.assign(Object.create(SceneBuilder.prototype),{
    locOverrides:new Map(),locSpawns:new Map(),
    locTypeLoader:{load:()=>({sizeX:1,sizeY:1,seqId:999,seqRandomStart:false,isInteractive:1,clipType:0,contourGroundType:0})},
});
// Execute actual worker conversion, including encoded names and world-to-scene coordinates.
const loader=readFileSync(new URL('../render/loader/SdMapDataLoader.ts',import.meta.url),'utf8');
const start=loader.indexOf('        // Apply loc overrides to scene builder');
const end=loader.indexOf('        // Apply loc spawns',start);
assert(start>=0 && end>start);
const convert=new Function('state','locOverrides','baseX','baseY','mapX','mapY','console',ts.transpileModule(loader.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText);
const sequences=()=>{
    convert({sceneBuilder:builder},structuredClone(host.locOverrides),3200,3200,50,50,quiet);
    const scene=new Scene(4,64,64);
    for(const key of [one,two,'untouched',undefined]) builder.addLoc(scene,0,24,20,100,10,1,undefined,LocLoadType.NO_MODELS,undefined,undefined,key);
    builder.addLoc(scene,0,24,20,100,22,1,undefined,LocLoadType.NO_MODELS,undefined,undefined,'wrong-shape');
    builder.addLoc(scene,0,24,20,101,10,1,undefined,LocLoadType.NO_MODELS,undefined,undefined,'wrong-id');
    builder.addLoc(scene,0,24,20,100,10,0,undefined,LocLoadType.NO_MODELS,undefined,undefined,'wrong-rotation');
    return new Map(getSceneLocs(builder.locTypeLoader,scene,0,0,64).locEntities.map(loc=>[loc.sceneLoc.sourceKey,loc.entity.seqId]));
};
assert.deepEqual([...sequences().entries()].sort(),[[one,123],[two,456],['untouched',999],[undefined,999],['wrong-shape',999],['wrong-id',999],['wrong-rotation',999]].sort());
play('wrong-shape',777);play('wrong-id',777);play('wrong-rotation',777);
assert.equal(sequences().get('wrong-shape'),999,'matching source key must still match shape');
assert.equal(sequences().get('wrong-id'),999,'matching source key must still match effective ID');
assert.equal(sequences().get('wrong-rotation'),999,'matching source key must still match rotation');
play(one,123,false);
const oldTimer=[...timers.values()][0];
play(one,123,false);
oldTimer();
assert.equal(sequences().get(one),123,'stale callback cannot expire a same-sequence replacement');
assert.equal(sequences().get(two),456);
for(const callback of [...timers.values()]) callback();
assert.equal(sequences().get(one),999);
assert.equal(sequences().get(two),456,'transient expiry leaves persistent sibling intact');
assert(!host.locOverrides.has('3224,3220,0,100'));
assert(!host.locOverrides.has('3224,3220,0,-1'));
animate(host,100,at,0,10,1,789,-1,true);
assert.equal(sequences().get(two),456,'explicit named sequence takes precedence over legacy fallback');
assert.equal(sequences().get('untouched'),789,'legacy unkeyed behavior remains available');
assert.equal(host.locOverrides.size,5,'one legacy shape slot coexists with four retained named slots');
console.log('Named client animations isolate source keys, match geometry and survive independent expiry/rebuild');

// Consume Rust-pinned binary messages through the actual inbound dispatcher.
const fixtures=JSON.parse(readFileSync(new URL('../../../engine/fixtures/wire.json',import.meta.url),'utf8'));
const sample=fixtures.find((sample:{json:{type:string;payload?:{world?:Array<{type:string}>}}})=>
    sample.json.type==='frame' && sample.json.payload?.world?.some(message=>message.type==='loc_anim'));
assert(sample);
const decoded=decodeWith(decodeDownstream,Uint8Array.from(sample.hex.match(/../g).map((byte:string)=>parseInt(byte,16))));
assert.equal(decoded.type,'frame');
if(decoded.type==='frame') {
    const received:unknown[][]=[];
    setClientSink({onLocAnim(...args:unknown[]){received.push(args);animate(host,...args);}} as unknown as ClientSink);
    try {
        for(const message of decoded.payload.world) if(message.type==='loc_anim') processServerMessage(message);
    } finally { setClientSink(undefined); }
    assert.deepEqual(received.map(args=>args[8]),[undefined,one]);
    assert.deepEqual(received[1][9],{requestId:'play:18446744073709551615',startedTick:42,elapsedMs:1800},'wire timing and exact request identity reach the renderer');
    assert.equal(sequences().get(one),456,'Rust wire source reaches the selected client animation');
    assert.equal(sequences().get(two),456,'wire delivery preserves the named sibling');
}

// Legacy animation slots must preserve independent shapes and authored geometry.
const shapedHost={...host,locOverrides:new Map(),locAnimTimers:new Map(),persistentLocAnimationKeys:new Map()};
const geometry={newId:101,matchType:10,newRotation:1};
shapedHost.locOverrides.set('3224,3220,0,100',geometry);
const shapePlay=(id:number,shape:number,seq:number,persistent:boolean)=>animate(shapedHost,id,at,0,shape,1,seq,-1,persistent);
shapePlay(101,10,810,false);
shapePlay(100,22,822,true);
assert.equal(shapedHost.locOverrides.get('3224,3220,0,100'),geometry,'playback cannot overwrite an exact geometry edit');
const shapedSequences=()=>{
    convert({sceneBuilder:builder},structuredClone(shapedHost.locOverrides),3200,3200,50,50,quiet);
    const scene=new Scene(4,64,64);
    builder['addAuthoredLoc'](scene,0,24,20,100,10,1,LocLoadType.NO_MODELS);
    builder['addAuthoredLoc'](scene,0,24,20,100,22,1,LocLoadType.NO_MODELS);
    builder.addLoc(scene,0,24,20,101,10,0,undefined,LocLoadType.NO_MODELS,undefined,undefined,'other-orientation');
    builder.addLoc(scene,0,24,20,102,10,1,undefined,LocLoadType.NO_MODELS,undefined,undefined,'other-id');
    const built=getSceneLocs(builder.locTypeLoader,scene,0,0,64).locEntities;
    for(const loc of built) if([810,822].includes(loc.entity.seqId)) assert.equal(loc.entity.seqStartCycle,50);
    return built.map(loc=>
        [loc.entity.id,loc.entity.type,loc.entity.rotation,loc.entity.seqId]);
};
let shaped=shapedSequences();
assert(shaped.some(([id,type,rotation,seq])=>id===101&&type===10&&rotation===1&&seq===810));
assert(shaped.some(([id,type,,seq])=>id===100&&type===22&&seq===822),'same-tile shapes animate independently');
assert(shaped.some(([id,,rotation,seq])=>id===101&&rotation===0&&seq===999),'animation does not rotate another source');
assert(shaped.some(([id,,,seq])=>id===102&&seq===999),'shape matching cannot animate another ID');
const expiry=timers.get(shapedHost.locAnimTimers.get('3224,3220,0,-110'))!;
expiry();
assert.equal(shapedHost.locOverrides.get('3224,3220,0,100'),geometry,'expiry preserves the geometry edit');
shaped=shapedSequences();
assert(shaped.some(([id,type,rotation,seq])=>id===101&&type===10&&rotation===1&&seq===999));
assert(shaped.some(([id,type,,seq])=>id===100&&type===22&&seq===822),'expiry preserves the other shape animation');

// Server replay identity survives zone resets; a fresh client resumes elapsed time.
const clockHost={...host,locOverrides:new Map(),locAnimTimers:new Map(),persistentLocAnimationKeys:new Map(),locAnimationClocks:new Map()};
const timed=(requestId:string,elapsedMs:number,persistent=true)=>animate(clockHost,100,at,0,10,1,900,-1,persistent,undefined,{requestId,startedTick:1,elapsedMs});
timed('world:1',200);
assert.equal(clockHost.locOverrides.get('3224,3220,0,-110').seqStartCycle,40);
clockHost.locOverrides.clear(); // A zone reset clears geometry before the replay.
clientCycle=60;
timed('world:1',200);
assert.equal(clockHost.locOverrides.get('3224,3220,0,-110').seqStartCycle,40,'replay cannot restart a known request');
timed('world:2',0);
assert.equal(clockHost.locOverrides.get('3224,3220,0,-110').seqStartCycle,60,'a new same-sequence request restarts');
clockHost.locAnimationClocks.clear();
clockHost.locOverrides.clear();
clientCycle=100;
timed('world:2',300,false);
assert.equal(clockHost.locOverrides.get('3224,3220,0,-110').seqStartCycle,85,'fresh session catches up elapsed simulation time');
assert.equal(durations.get(clockHost.locAnimTimers.get('3224,3220,0,-110')),300,'transient expiry uses remaining duration');
