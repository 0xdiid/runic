// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { SceneBuilder, LocLoadType } from "../rs/scene/SceneBuilder";
import { Scene } from "../rs/scene/Scene";
import { getMapSquareId } from "../rs/map/MapFileIndex";
function extract(path:string,names:string[]) {
    const src=ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),"utf8"),ts.ScriptTarget.Latest,true);
    return ts.transpileModule(src.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??""))
        .map(n=>n.getText(src).replace(/export (async )?function/,"$1function")).join("\n"),
        {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
}
const timers=new Map<number,Function>();let next=1;
const names=["clearWorldEntityLocAnimations","onLocAnim","clearWorldEntity","loadWorldEntityScene"];
const api=new Function("setTimeout","clearTimeout","getMapSquareId","Scene","console","getClientCycle",
    `${extract("../render/render/locs2.ts",names)}${extract("../render/render/worldEntity.ts",names)};return {${names.join(",")}};`)(
    (fn:Function)=>{const id=next++;timers.set(id,fn);return id;},(id:number)=>timers.delete(id),getMapSquareId,{MAX_LEVELS:4},
    {log(){},warn(...args:any[]){throw new Error(JSON.stringify(args));}},()=>50);
async function main() {
const overlays=new Map([1,2].map(id=>[id,{entityIndex:id,configId:2,worldX:3054,worldY:3193,
    regionX:480,regionY:800,basePlane:1,templateChunks:[Array.from({length:13},()=>Array(13).fill(-1))]}]));
const reloads:number[]=[];let ordinary=0,workerInput:any;
const host:any={persistentLocAnimationKeys:new Map(),worldEntityOverlays:overlays,worldEntityLocAnimations:new Map(),locOverrides:new Map(),locAnimTimers:new Map(),
    scheduleWorldEntityLocRebuild:(id:number)=>reloads.push(id),reloadLocAnimationTile:()=>ordinary++,
    getLocAnimationDurationMs:()=>600,getControlledPlayerWorldViewId:()=>1,
    pendingWorldEntityLocRebuilds:new Set(),worldEntityLoadTokens:new Map(),worldEntityReloadAfterMs:new Map(),
    mapManager:{worldEntityMapIds:new Set(),loadingMapIds:new Set(),removeMap(){}},
    osrsClient:{loadedCache:{},worldViewManager:{getWorldEntity:()=>({configId:2}),createWorldView(){},removeWorldView(){}},
        workerPool:{queueLoad:async (_:unknown,input:any)=>{workerInput=input;return undefined;}}},
    nextWorldEntityLoadToken:1,addedLocs:new Map(),maxLevel:3};
const animate=(world:number,seq:number)=>api.onLocAnim(host,59553,{x:3054,y:3193},0,10,0,seq,world);
animate(1,123);animate(2,456);animate(-1,789);
assert.deepEqual(reloads,[1,2]);assert.equal(ordinary,1);
assert.equal(host.worldEntityLocAnimations.get(1).get("3844,6404,1,-110").seqId,123);
assert.equal(host.worldEntityLocAnimations.get(2).get("3844,6404,1,-110").seqId,456);
assert.equal(host.locOverrides.get("3054,3193,0,-110").seqId,789);
animate(99,1);assert.equal(ordinary,1,"unknown non-current world cannot affect ordinary geometry");
const overlay=overlays.get(1)!;
host.addedLocs.set("unrelated",{locId:999,x:3845,y:6405,level:1,shape:10,rotation:0});
await api.loadWorldEntityScene(host,1,overlay.templateChunks,480,800,3054,3193,8,8,
    [{sourceKey:'deck:🍄,one',id:100,x:3055,y:3194,level:0,shape:10,rotation:2},{id:101,x:3054,y:3193,level:-1,shape:10,rotation:0}],2,[],1);
assert.deepEqual(workerInput.extraLocs,[{sourceKey:'deck:🍄,one',id:100,x:3845,y:6405,level:1,shape:10,rotation:2},{id:101,x:3844,y:6404,level:0,shape:10,rotation:0}],
    "deck geometry translates once and does not inherit unrelated overworld additions");
const loader = readFileSync(new URL("../render/loader/SdMapDataLoader.ts",import.meta.url),"utf8");
const injectStart = loader.indexOf("        // Inject extra locs");
const injectEnd = loader.indexOf("        console.timeEnd",injectStart);
assert(injectStart >= 0 && injectEnd > injectStart);
const inject = new Function("state","extraLocsInput","baseX","baseY","scene","locLoadType",
    ts.transpileModule(loader.slice(injectStart,injectEnd),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText);
const builder:SceneBuilder=Object.assign(Object.create(SceneBuilder.prototype),{
    locOverrides:new Map(),locSpawns:new Map(),
    locTypeLoader:{load:()=>({sizeX:1,sizeY:1,seqId:999,seqRandomStart:false,isInteractive:1,clipType:0,contourGroundType:0})},
});
const built = new Scene(4,104,104);
inject({sceneBuilder:builder},structuredClone(workerInput.extraLocs),3792,6352,built,LocLoadType.NO_MODELS);
assert.equal(built.tiles[1][53][53]?.locs.length,1,"actual worker injection builds the authored loc on the translated deck plane");
assert.equal(built.tiles[0][53][53]?.locs.length ?? 0,0);
assert.equal(built.tiles[1][53][53]?.locs[0].sourceKey,"deck:🍄,one","entity translation retains the authored key through worker injection");
assert.equal(built.tiles[0][52][52]?.locs.length,1,"below-deck hull maps to template plane zero");
assert.deepEqual(workerInput.overrideRenderPos,{x:3054-52,y:3193-52},
    "native entity mapping uses this same anchor-minus-half-template render origin");
assert.equal(workerInput.locOverrides,host.worldEntityLocAnimations.get(1),"worker receives only this boat's translated overrides");
assert.equal(workerInput.locOverrides.get("3844,6404,1,-110").seqId,123,"scene rebuild retains active animation");
const staleCallback=timers.get(host.locAnimTimers.get("world:1:3844,6404,1,-110"))!;
animate(1,123); // Same sequence, new ownership.
staleCallback();
assert.equal(host.worldEntityLocAnimations.get(1).get("3844,6404,1,-110").seqId,123,
    "stale callback must not expire a same-sequence replacement");
api.onLocAnim(host,59550,{x:3054,y:3193},0,10,0,321,1);
assert.equal(host.worldEntityLocAnimations.get(1).get("3844,6404,1,-110").newId,59550,
    "shape slot replacement binds to the new object identity");
assert.equal(host.worldEntityLocAnimations.get(1).get("3844,6404,1,-110").seqId,321);
assert.equal(timers.size,3,"replacement cancels the previous timer for this boat only");
api.clearWorldEntity(host,2);
assert.equal(host.worldEntityLocAnimations.has(2),false);assert.equal(timers.size,2);
const before=reloads.length;
for(const fn of [...timers.values()])fn();timers.clear();
assert.deepEqual(reloads.slice(before),[1],"expiry rebuilds only the surviving boat");
assert.equal(host.worldEntityLocAnimations.get(1).size,0);
assert.equal(host.locOverrides.size,0);assert.equal(host.locAnimTimers.size,0);
api.onLocAnim(host,59553,{x:3054,y:3193},0,10,0,13382,1,true);
assert.equal(timers.size,0,"persistent idle creates no expiry timer");
assert.equal(host.worldEntityLocAnimations.get(1).get("3844,6404,1,-110").seqId,13382);
api.onLocAnim(host,59550,{x:3054,y:3193},0,10,0,13379,1,true);
assert.equal(host.worldEntityLocAnimations.get(1).get("3844,6404,1,-110").newId,59550);
assert.equal(host.persistentLocAnimationKeys.size,1,"persistent replacement drops prior ownership");
animate(1,123);
assert.equal(host.worldEntityLocAnimations.get(1).has("3844,6404,1,59550"),false);
assert.equal(host.persistentLocAnimationKeys.size,0,"transient replacement releases persistent state");
api.onLocAnim(host,59553,{x:3054,y:3193},0,10,0,13382,1,true);
assert.equal(timers.size,0,"persistent replacement cancels transient expiry");
const entityNames = ['deck:🍄,one', 'deck:🍄,two'];
for (const [index, sourceKey] of entityNames.entries()) api.onLocAnim(host,100,{x:3055,y:3194},0,10,2,
    900 + index,1,true,sourceKey,{requestId:String(index + 1),elapsedMs:200});
await api.loadWorldEntityScene(host,1,overlay.templateChunks,480,800,3054,3193,8,8,
    entityNames.map(sourceKey=>({sourceKey,id:100,x:3055,y:3194,level:0,shape:10,rotation:2})),2,[],1);
const overrideStart = loader.indexOf('        // Apply loc overrides to scene builder');
const overrideEnd = loader.indexOf('        // Apply loc spawns',overrideStart);
assert(overrideStart >= 0 && overrideEnd > overrideStart);
const applyOverrides = new Function('state','locOverrides','baseX','baseY','mapX','mapY',
    ts.transpileModule(loader.slice(overrideStart,overrideEnd),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText);
applyOverrides({sceneBuilder:builder},workerInput.locOverrides,3792,6352,59,99);
const namedScene = new Scene(4,104,104);
inject({sceneBuilder:builder},structuredClone(workerInput.extraLocs),3792,6352,namedScene,LocLoadType.NO_MODELS);
const namedLocs = namedScene.tiles[1][53][53]!.locs;
assert.deepEqual(namedLocs.map(loc=>loc.sourceKey),entityNames);
assert.deepEqual(namedLocs.map(loc=>(loc.entity as import('../rs/scene/entity/LocEntity').LocEntity).seqId),[900,901],
    'named entity animation overrides bind independently through actual worker projection');
assert.deepEqual(namedLocs.map(loc=>(loc.entity as import('../rs/scene/entity/LocEntity').LocEntity).seqStartCycle),[40,40],
    'replayed clocks survive coordinate conversion and scene construction');
// A server snapshot clears retired requests even when geometry returns unchanged.
// Replay only the surviving sibling, then let the internal rebuild preserve it.
await api.loadWorldEntityScene(host,1,overlay.templateChunks,480,800,3054,3193,8,8,
    entityNames.map(sourceKey=>({sourceKey,id:100,x:3055,y:3194,level:0,shape:10,rotation:2})),2,[],1,true);
assert.equal(host.worldEntityLocAnimations.has(1),false);
assert.equal([...host.persistentLocAnimationKeys.keys()].some(key=>key.startsWith('world:1:')),false);
assert.equal([...host.locAnimationClocks.keys()].some(key=>key.startsWith('world:1:')),false);
api.onLocAnim(host,100,{x:3055,y:3194},0,10,2,901,1,true,entityNames[1],{requestId:'2',elapsedMs:400});
await api.loadWorldEntityScene(host,1,overlay.templateChunks,480,800,3054,3193,8,8,
    entityNames.map(sourceKey=>({sourceKey,id:100,x:3055,y:3194,level:0,shape:10,rotation:2})),2,[],1);
builder.clearLocOverrides();
applyOverrides({sceneBuilder:builder},workerInput.locOverrides,3792,6352,59,99);
const restoredScene = new Scene(4,104,104);
inject({sceneBuilder:builder},structuredClone(workerInput.extraLocs),3792,6352,restoredScene,LocLoadType.NO_MODELS);
const restored = restoredScene.tiles[1][53][53]!.locs;
assert.deepEqual(restored.map(loc=>(loc.entity as import('../rs/scene/entity/LocEntity').LocEntity).seqId),[999,901],
    'restoring one source cannot revive its retired sequence; sibling replay still animates');
assert.equal((restored[1].entity as import('../rs/scene/entity/LocEntity').LocEntity).seqStartCycle,30);
api.clearWorldEntity(host,1);
assert.equal(host.persistentLocAnimationKeys.size,0,"despawn clears persistent ownership");
console.log("Boat loc animations isolate worlds, translate template coordinates, rebuild and clean up on expiry/despawn");
}
main().catch(error=>{console.error(error);process.exitCode=1;});

// Instance decoding and injected objects both call the real addLoc path directly.
const builder:any=Object.create(SceneBuilder.prototype);
builder.locTypeLoader={load:()=>({sizeX:1,sizeY:1,seqId:13376,seqRandomStart:true,clipType:0})};
builder.locOverrides=new Map();
let built:any;
const scene:any={sizeX:104,sizeY:104,levels:4,
    tileHeights:Array.from({length:4},()=>Array.from({length:105},()=>new Int32Array(105))),
    newLoc(...args:any[]){built=args[6];return false;}};
for(const [key,matchType,rotation,expected] of [
    ["52,52,1,59553",10,0,123],["52,52,1,-1",10,0,123],
    ["52,52,1,-1",22,0,13376],["52,52,1,-1",10,1,13376],
] as const) {
    builder.clearLocOverrides();builder.locOverrides.set(key,{newId:-1,seqId:123,seqRandomStart:false,matchType,matchRotation:rotation});
    builder.addLoc(scene,1,52,52,59553,10,0,undefined,LocLoadType.NO_MODELS);
    assert.equal(built.seqId,expected);
    assert.equal(built.seqRandomStart,expected===13376);
}
builder.addLoc(scene,1,52,52,59553,10,0,undefined,LocLoadType.NO_MODELS,999,false);
assert.equal(built.seqId,999,"explicit decoder animation remains authoritative");
