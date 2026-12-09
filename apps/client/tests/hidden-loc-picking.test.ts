// @test-environment: unit
import assert from "node:assert/strict";
import { buildLocAabb } from "../game/math/Aabb";
import fs from "node:fs";
import ts from "typescript";
// Execute the real resolver without constructing browser/WebGL services.
const file=new URL("../game/scene/SceneRaycaster.ts",import.meta.url);
const source=ts.createSourceFile(file.pathname,fs.readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true);
let resolver:ts.MethodDeclaration|undefined;
function visit(node:ts.Node):void {
    if(ts.isMethodDeclaration(node)&&node.name.getText(source)==="getResolvedLocType")resolver=node;
    ts.forEachChild(node,visit);
}
visit(source);assert(resolver);
const resolve=eval(ts.transpileModule(`class Harness { ${resolver.getText(source)} }; Harness.prototype.getResolvedLocType;`,
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText);
import { buildLocModelHighlightTriangles } from "../render/render/interact/highlight2";
let visible=true;
const child={id:2,sizeX:2,sizeY:2,actions:["Open"],resizeX:128,resizeY:128,resizeZ:128};
const parent={id:1,sizeX:1,sizeY:1,actions:["Parent"],isInteractive:1,transforms:[2,-1],transform:()=>visible?child:undefined};
const loader={load:(id:number)=>id===1?parent:child};
const params={locId:1,tileX:10,tileY:10,level:0,mapManager:{getMap:()=>undefined},locTypeLoader:loader,varManager:{},
    locSizeCache:new Map(),locInteractiveCache:new Map()};
const caster:any={getResolvedLocType:resolve};
caster.osrsClient={locTypeLoader:loader,varManager:{}};caster.resolvedLocTypeCache=new Map();
assert.equal(caster.getResolvedLocType(1),child);
assert(buildLocAabb(params));
visible=false;caster.resolvedLocTypeCache.clear();
assert.equal(caster.getResolvedLocType(1),undefined,"raycaster must not resurrect parent");
assert.equal(buildLocAabb(params),undefined,"cached interactive parent must not remain pickable");
let modelCalls=0;
const host:any={osrsClient:caster.osrsClient,getInteractLocModelLoader:()=>({getModel(){modelCalls++;}})};
assert.equal(buildLocModelHighlightTriangles(host,{locId:1,locModelType:10,locRotation:0} as any),undefined);
assert.equal(modelCalls,0,"hidden form cannot request a highlight model");
visible=true;
const box=buildLocAabb(params)!;
assert(box,"reappearing form becomes pickable");
assert.equal(box.maxX-box.minX,2,"picking footprint uses visible form dimensions");
assert.equal(box.maxZ-box.minZ,2);
console.log("Hidden scenery has no raycast, AABB or model highlight; visible forms use their own footprint");
