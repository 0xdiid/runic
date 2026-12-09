// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { mat4, vec3 } from "gl-matrix";
import { Ray, rayIntersectsBox } from "../game/math/Raycast";
import { composeWorldEntityTransform } from "../game/worldview/WorldEntityTransform";
function extract(path:string,names:string[]) {
    const source=ts.createSourceFile(path,readFileSync(new URL(path,import.meta.url),"utf8"),ts.ScriptTarget.Latest,true);
    const code=source.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text??"")).map(n=>n.getText(source).replace("export function","function")).join("\n");
    return ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
}
const names=["computeTerrainTileAt","intersectTerrainPickTriangle","getWorldEntityAdjustedTerrainRay","updateHoveredTile"];
const code=extract("../render/render/terrain/pick.ts",names)+extract("../render/render/worldEntity2.ts",names)+extract("../render/render/frame/setup.ts",names);
const identity=mat4.create();
const api=new Function("mat4","vec3","Ray","rayIntersectsBox","WebGLMapSquare","VARBIT_HELM_DESTINATION",`${code};return {${names.join(",")}};`)(mat4,vec3,Ray,rayIntersectsBox,{IDENTITY_MAT4:identity},19105);
const view=mat4.lookAt(mat4.create(),[4000,-10,4490],[4000,0,4500],[0,-1,0]);
const transform=composeWorldEntityTransform(3054,3193,{x:4000*128,y:0,z:4500*128,orientation:512},view,identity);
const map={terrainPickTileOffsets:new Int32Array([0,2]),
    terrainPickVertices:new Float32Array([0,0,0,1,0,0,0,0,1, 1,0,0,1,0,1,0,0,1]),
    terrainPickPlanes:new Uint8Array([0,0]),interactionPlane:0,
    getRenderBaseWorldX:()=>3054,getRenderBaseWorldY:()=>3193,
    getRenderBaseTileX:()=>3054,getRenderBaseTileY:()=>3193,getLocalTileSpan:()=>1};
let ray=new Ray([4000.25,-10,4499.75],[0,1,0]);
let projected:number[]=[];
const host:any={osrsClient:{camera:{viewMatrix:view,containsScreenPoint:()=>true},hoverOverlayEnabled:true,inputManager:{isPointerLock:()=>false,mouseX:10,mouseY:10}},
    mapManager:{visibleMapCount:1,visibleMaps:[map]},tmpTerrainEntryPoint:vec3.create(),
    screenToRay:()=>ray,getPlayerRawPlane:()=>0,getRoofPlaneLimit:()=>0,
    getWorldEntityTransformForMap:()=>transform,getPreferredMapForWorldTile:()=>map,sampleHeightAtExactPlane:()=>0,
    worldToScreen:(...p:number[])=>{projected=p;return [100,200];}};
host.getWorldEntityAdjustedTerrainRay=(r:Ray,m:any)=>api.getWorldEntityAdjustedTerrainRay(host,r,m);
host.intersectTerrainPickTriangle=(...args:any[])=>api.intersectTerrainPickTriangle(host,...args);
host.computeTileAt=()=>api.computeTerrainTileAt(host,10,10);
assert.deepEqual(host.computeTileAt(),{tileX:3054,tileY:3193,plane:0},"moved/turned deck returns server-space tile");
api.updateHoveredTile(host);
assert.deepEqual(host.osrsClient.hoveredTile,{tileX:3054,tileY:3193,plane:0});
for(const [axis,expected] of [4000.5,-0.1,4499.5].entries()) assert.ok(Math.abs(projected[axis]-expected)<0.002,`label axis ${axis}`);
assert.deepEqual(host.osrsClient.hoveredTileScreen,{x:100,y:200});
host.osrsClient.varManager={getVarbit:()=>1};
host.getControlledPlayerWorldViewId=()=>3426;
assert.deepEqual(host.computeTileAt(),{tileX:4000,tileY:4499,plane:0},"helm input uses rendered sea coordinates, not deck coordinates or walk-distance clamping");
host.osrsClient.varManager={getVarbit:()=>0};
ray=new Ray([3054.25,-10,3193.25],[0,1,0]);
assert.equal(host.computeTileAt(),undefined,"departed dock no longer selects the boat deck");
api.updateHoveredTile(host);
assert.equal(host.osrsClient.hoveredTile,undefined);
host.getWorldEntityTransformForMap=()=>identity;
assert.deepEqual(host.computeTileAt(),{tileX:3054,tileY:3193,plane:0},"ordinary terrain uses unadjusted ray");
api.updateHoveredTile(host);
assert.ok(Math.abs(projected[0]-3054.5)<0.002);
assert.ok(Math.abs(projected[2]-3193.5)<0.002);
console.log("Deck triangle picking preserves server tiles and projects hover labels at moved rendered positions");
