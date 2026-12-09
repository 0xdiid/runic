// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createWorldEntityPose, transformWorldEntityBounds } from "../game/worldview/WorldEntityTransform";
function extract(path: string, names: string[]) {
    const source = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
    const code = source.statements.filter(n => ts.isFunctionDeclaration(n) && names.includes(n.name?.text ?? "")).map(n => n.getText(source).replace("export function", "function")).join("\n");
    return ts.transpileModule(code, {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
}
const names = ["getMovingMapBounds","getMapTileDistanceFromPoint","getMapZoneDistanceFromPoint","isMapWithinRenderDistance"];
const api = new Function("createWorldEntityPose", "transformWorldEntityBounds", `${extract("../render/render/draw2.ts",names)};return {${names.join(",")}};`)(createWorldEntityPose, transformWorldEntityBounds);
const getCull = new Function(`${extract("../render/render/camera/roof.ts",["getRenderCullTile"])};return getRenderCullTile;`)();
const entity = {hasReceivedPosition:true,position:{x:4000*128,y:0,z:4500*128,orientation:512}};
const map = {id:1,mapX:47,mapY:49,baseWorldX:3050,baseWorldY:3189,
    getRenderBaseTileX:()=>3050,getRenderBaseTileY:()=>3189,getLocalTileSpan:()=>8};
const host = {mapManager:{worldEntityMapIds:new Set([1])},getWorldEntityIndexForMapId:()=>3426,
    osrsClient:{worldViewManager:{getWorldEntity:()=>entity,getWorldView:()=>({worldX:3054,worldY:3193})}},
    getMapZoneDistanceFromPoint:(m:any,x:number,y:number)=>api.getMapZoneDistanceFromPoint(host,m,x,y),
    getCameraTileXY:()=>({x:4000,y:4500}),getControlledPlayerWorldViewId:()=>3426,
    clampCullTileToGridBounds:()=>({x:3100,y:3250})};
assert.equal(api.getMapTileDistanceFromPoint(host,map,4000,4500),0);
assert.equal(api.isMapWithinRenderDistance(host,map,4000,4500,25,0),true,"moved boat stays visible to passenger");
assert.equal(api.isMapWithinRenderDistance(host,map,3054,3193,25,0),false,"departed boat no longer draws at old dock distance");
assert.deepEqual(getCull(host),{x:4000,y:4500},"passenger cull center escapes original grid");
// A non-square footprint proves rotation changes the bounds, including every corner.
const bounds = transformWorldEntityBounds(3054,3193,3056,3201,createWorldEntityPose(3054,3193,entity.position));
assert.deepEqual(bounds,{minX:4000,minZ:4498,maxX:4008,maxZ:4500});
entity.position.orientation = 256;
const diagonal = transformWorldEntityBounds(3054,3193,3056,3201,createWorldEntityPose(3054,3193,entity.position));
assert.ok(diagonal.maxX > 4007 && diagonal.minZ < 4499 && diagonal.maxZ > 4505,"oblique rotation keeps all corners");
entity.hasReceivedPosition = false;
assert.equal(api.getMapTileDistanceFromPoint(host,map,3054,3193),0,"missing network pose uses static bounds");
assert.equal(api.isMapWithinRenderDistance(host,map,4000,4500,25,0),false);
entity.hasReceivedPosition = true;
host.mapManager.worldEntityMapIds.clear();
assert.equal(api.getMapTileDistanceFromPoint(host,map,3054,3193),0,"ordinary map ignores unrelated entity pose");
host.getControlledPlayerWorldViewId = () => -1;
assert.deepEqual(getCull(host),{x:3100,y:3250},"primary world preserves grid clamp");
console.log("World-entity culling uses moved/rotated bounds and a passenger camera beyond the original grid");
