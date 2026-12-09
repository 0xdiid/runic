// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { mat4, vec3 } from "gl-matrix";
import { Ray, rayIntersectsBox } from "../game/math/Raycast";
import { createWorldEntityPose, composeWorldEntityTransform } from "../game/worldview/WorldEntityTransform";
import { InteractType } from "../render/InteractType";
import { getMapIndexFromTile, getMapSquareId } from "../rs/map/MapFileIndex";
const source = ts.createSourceFile("SceneRaycaster.ts", readFileSync(new URL("../game/scene/SceneRaycaster.ts",import.meta.url),"utf8"),ts.ScriptTarget.Latest,true);
const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === "SceneRaycaster")! as ts.ClassDeclaration;
const methods = ["raycast","collectPlayerHits","getWorldEntityAdjustedRay","getInteractionWorldPoint"];
const code = cls.members.filter(n => ts.isMethodDeclaration(n) && methods.includes(n.name.getText(source))).map(n=>n.getText(source)).join("\n");
const Harness = new Function("mat4","vec3","Ray","rayIntersectsBox","createWorldEntityPose","InteractType","getMapIndexFromTile","getMapSquareId","WebGLMapSquare","Scene",`const FOG_CORNER_ROUNDING=0, PLAYER_INTERACT_BASE=0x8000; ${ts.transpileModule(`class Harness {${code}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText};return Harness;`)(mat4,vec3,Ray,rayIntersectsBox,createWorldEntityPose,InteractType,getMapIndexFromTile,getMapSquareId,{IDENTITY_MAT4:mat4.create()},{MAX_LEVELS:4});
const anchorX=3054,anchorZ=3193;
const entity={hasReceivedPosition:true,position:{x:4000*128,y:0,z:4500*128,orientation:512}};
const view={id:3426,worldX:anchorX,worldY:anchorZ,overlayMapId:1};
const map={id:1,getRenderBaseWorldX:()=>3050,getRenderBaseWorldY:()=>3189,getLocalTileSpan:()=>8};
const cameraView=mat4.lookAt(mat4.create(),[4000,-10,4490],[4000,0,4500],[0,-1,0]);
const caster=new Harness();
caster.resolvedLocTypeCache=new Map();
caster.mapManager={visibleMapCount:1,visibleMaps:[map],worldEntityMapIds:new Set([1])};
caster.osrsClient={renderDistance:25,controlledPlayerServerId:10,camera:{viewMatrix:cameraView},
    playerEcs:{size:()=>1,getLevel:()=>0,getWorldViewId:()=>3426,getIndexForServerId:()=>0,getX:()=>(anchorX+2)*128,getY:()=>anchorZ*128},
    worldViewManager:{getWorldView:()=>view,getWorldEntity:()=>entity,getWorldViewByOverlayMapId:(id:number)=>id===1?view:undefined}};
caster.worldEntityTransformProvider=()=>composeWorldEntityTransform(anchorX,anchorZ,entity.position,cameraView,mat4.create());
caster.sampleHeightAt=()=>0;
caster.traverseMapTiles=()=>{};
caster.collectNpcHitsForMap=()=>{};
for(const direction of [[0,1,0],[0,1,0.03]]) {
    const ray=new Ray([4000,-10,4498],direction);
    const hits=caster.raycast(ray,{maxDistance:30,basePlane:0});
    assert.equal(hits.length,1,"rendered passenger is pickable, including straight overhead ray");
    assert.equal(hits[0].playerEcsIndex,0);
    assert.equal(hits[0].tileX,anchorX+2,"server receives original rebuild coordinates");
    assert.equal(hits[0].tileY,anchorZ);
}
const oldHits=caster.raycast(new Ray([anchorX+2,-10,anchorZ],[0,1,0]),{maxDistance:30,basePlane:0});
assert.equal(oldHits.length,0,"player no longer pickable at departed dock");
// Inject surrounding scenery hits to exercise the common fog filter: only the
// location near the passenger's new rendered position should survive.
caster.collectPlayerHits=(_ray:unknown,_max:number,hits:any[])=>hits.push(
    {t:1,mapId:2,tileX:4000,tileY:4498}, {t:2,mapId:2,tileX:anchorX,tileY:anchorZ});
const fogHits=caster.raycast(new Ray([4000,-10,4498],[0,1,0]),{maxDistance:30});
assert.equal(fogHits.length,1);
assert.equal(fogHits[0].tileX,4000);
console.log("Moving passenger picking follows rendered geometry and fog while preserving server tile coordinates");
