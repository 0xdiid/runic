// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
function extract(path:string,names:string[]) {
    const src=ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),"utf8"),ts.ScriptTarget.Latest,true);
    return ts.transpileModule(src.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??"")).map(n=>n.getText(src).replace("export function","function")).join("\n"),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
}
const timers=new Map<number,Function>();let next=1;
const names=["clearWorldEntityLocAnimations","scheduleWorldEntityLocRebuild","clearWorldEntity","clearAllWorldEntities"];
const api=new Function("setTimeout","clearTimeout","getMapSquareId",`${extract("../render/render/worldEntity.ts",names)}${extract("../render/render/worldEntity2.ts",names)};return {${names.join(",")}};`)(
    (fn:Function)=>{const id=next++;timers.set(id,fn);return id;},(id:number)=>timers.delete(id),(x:number,y:number)=>x*65536+y);
const loads:number[][]=[];
const host:any={worldEntityLocRebuildTimer:null,pendingWorldEntityLocRebuilds:new Set(),worldEntityOverlays:new Map(),
    worldEntityLoadTokens:new Map(),worldEntityReloadAfterMs:new Map(),
    mapManager:{worldEntityMapIds:new Set(),loadingMapIds:new Set(),removeMap:()=>{}},
    osrsClient:{worldViewManager:{removeWorldView:()=>{},clear:()=>{}}},
    loadWorldEntityScene:(...args:any[])=>loads.push(args)};
const add=(id:number)=>host.worldEntityOverlays.set(id,{entityIndex:id,templateChunks:[],regionX:480,regionY:800,worldX:3000+id,worldY:3200,sizeX:8,sizeZ:8,extraLocs:[],configId:2,extraNpcs:[],basePlane:1});
const flush=()=>{const jobs=[...timers.values()];timers.clear();for(const job of jobs)job();};
add(1);add(2);add(3);
api.scheduleWorldEntityLocRebuild(host,1);api.scheduleWorldEntityLocRebuild(host,2);api.scheduleWorldEntityLocRebuild(host,1);
assert.equal(timers.size,1,"shared timer coalesces requests without dropping a second entity");
flush();assert.deepEqual(loads.map(x=>x[0]),[1,2]);assert.equal(loads[1][4],3002);assert.equal(loads[1][11],1);
assert.equal(host.pendingWorldEntityLocRebuilds.size,0);
api.scheduleWorldEntityLocRebuild(host,1);api.scheduleWorldEntityLocRebuild(host,2);
api.clearWorldEntity(host,1);add(1); // Reusing an ID must not revive its old request.
flush();assert.deepEqual(loads.map(x=>x[0]),[1,2,2]);
api.scheduleWorldEntityLocRebuild(host,2);api.scheduleWorldEntityLocRebuild(host,3);
api.clearAllWorldEntities(host);assert.equal(timers.size,0);assert.equal(host.pendingWorldEntityLocRebuilds.size,0);
flush();assert.equal(loads.length,3);
add(3);api.scheduleWorldEntityLocRebuild(host,3);flush();assert.equal(loads.length,4,"a new scene can schedule after clear");
console.log("World-entity refresh batches all affected boats once and cancels stale work on removal/session clear");
