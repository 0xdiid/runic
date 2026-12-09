// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { MapManager, type MapSquare } from "../game/MapManager";
import { ClientState } from "../game/ClientState";
import { WorldViewManager } from "../game/worldview/WorldViewManager";
import { getMapSquareId } from "../rs/map/MapFileIndex";
const path="../render/render/worldEntity.ts";
const src=ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),"utf8"),ts.ScriptTarget.Latest,true);
const names=["clearWorldEntityLocAnimations","loadWorldEntityScene","ensureWorldEntityOverlaysLoaded","clearWorldEntity"];
const code=ts.transpileModule(src.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??""))
    .map(n=>n.getText(src).replace(/export (async )?function/,"$1function")).join("\n"),
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const api=new Function("getMapSquareId","Scene","console",`${code};return {${names.join(",")}};`)(getMapSquareId,{MAX_LEVELS:4},{log(){},warn(){}});
async function main() {
const oldInstance=ClientState.inInstance;ClientState.inInstance=false;
try {
    const jobs:Array<(data:any)=>void>=[];
    const inputs:any[]=[];
    const failures:Array<(error:Error)=>void>=[];
    const manager=new MapManager<MapSquare>(100,()=>{});
    const host:any={mapManager:manager,nextWorldEntityLoadToken:1,worldEntityLoadTokens:new Map(),
        worldEntityOverlays:new Map(),worldEntityReloadAfterMs:new Map(),pendingWorldEntityLocRebuilds:new Set(),
        worldEntityLocRebuildTimer:null,addedLocs:new Map(),mapsToLoad:[],maxLevel:3,loadedTextureIds:[],
        ensureWorldEntityAnimator(){},osrsClient:{loadedCache:{},worldViewManager:new WorldViewManager(),
            workerPool:{queueLoad:(_loader:unknown,input:unknown)=>new Promise((resolve,reject)=>{inputs.push(input);jobs.push(resolve);failures.push(reject);})}}};
    host.loadWorldEntityScene=(...args:any[])=>api.loadWorldEntityScene(host,...args);
    const camera:any={getPosX:()=>4000,getPosZ:()=>4500,frustum:{intersectsBox:()=>true}};
    const id=3426,mapId=getMapSquareId(200+id,200+id);
    const pending=host.loadWorldEntityScene(id,[[[0]]],480,800,3054,3193,8,8,[],2,[],1);
    const staleOrdinary=getMapSquareId(1,1);manager.loadingMapIds.add(staleOrdinary);
    for(const [tick,x,y] of [[1,3054,3193],[2,4000,4500],[3,4200,4700]]) {
        manager.update(x,y,camera,tick,1,3002,3141,0,true);
        api.ensureWorldEntityOverlaysLoaded(host,tick*1000);
        assert.equal(jobs.length,1,"primary map transitions cannot restart a pending boat worker");
        assert.ok(manager.loadingMapIds.has(mapId));
    }
    assert.equal(manager.loadingMapIds.has(staleOrdinary),false,"ordinary stale loads still prune");
    jobs[0]({vertices:[]});await pending;
    assert.equal(host.mapsToLoad.length,1,"original worker result reaches GPU upload queue");
    api.ensureWorldEntityOverlaysLoaded(host,5000);
    assert.equal(jobs.length,1,"queued upload retains its loading marker");
    api.clearWorldEntity(host,id);
    assert.equal(manager.loadingMapIds.has(mapId),false);
    assert.equal(manager.worldEntityMapIds.has(mapId),false,"despawn releases reservation");
    const removed=host.loadWorldEntityScene(id,[[[0]]],480,800,3054,3193,8,8,[],2,[],1);
    api.clearWorldEntity(host,id);jobs[1]({vertices:[]});await removed;
    assert.equal(host.mapsToLoad.length,1,"late worker result cannot revive a despawned boat");
    const templateChanges=[{oldId:1,newId:0,x:3054,y:3193,level:0,matchType:10}];
    const failed=host.loadWorldEntityScene(id,[[[0]]],480,800,3054,3193,8,8,[],2,[],1,false,templateChanges);
    failures[2](new Error("worker unavailable"));await failed;
    assert.equal(manager.loadingMapIds.has(mapId),false,"worker failure allows recovery");
    api.ensureWorldEntityOverlaysLoaded(host,6000);
    assert.equal(jobs.length,4,"recovery starts a replacement load");
    assert.deepEqual(inputs[3].locOverrides,inputs[2].locOverrides,"worker recovery preserves the template edit snapshot");
    jobs[3](undefined);await Promise.resolve();await Promise.resolve();
    api.ensureWorldEntityOverlaysLoaded(host,6001);
    assert.equal(jobs.length,4,"empty result must not erase the retry cooldown");
    api.ensureWorldEntityOverlaysLoaded(host,6250);
    assert.equal(jobs.length,5,"recovery retries after the cooldown");
    const replacement=host.loadWorldEntityScene(id,[[[0]]],480,800,3054,3193,8,8,[],2,[],1);
    failures[4](new Error("stale failure"));await Promise.resolve();await Promise.resolve();
    assert.ok(manager.loadingMapIds.has(mapId),"stale failure cannot cancel replacement load");
    jobs[5]({vertices:[]});await replacement;
    assert.equal(inputs[5].locOverrides,undefined,"a replacement snapshot without edits restores the original template");
    assert.equal(host.mapsToLoad.length,2,"replacement worker completes after stale rejection");

} finally {ClientState.inInstance=oldInstance;}
console.log("Pending boat worker survives primary grid transitions without redundant recovery loads");

}
main().catch(error=>{console.error(error);process.exitCode=1;});
