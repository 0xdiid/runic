// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const file=new URL("../render/render/frame/render2.ts",import.meta.url);
const source=ts.createSourceFile(file.pathname,readFileSync(file,"utf8"),ts.ScriptTarget.Latest,true);
const fn=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==="renderGeometryPass")!;
const code=ts.transpileModule(fn.getText(source).replace("export function","function"),
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
const render=new Function("WebGLMapSquare",`${code};return renderGeometryPass;`)({IDENTITY_MAT4:new Float32Array(16)});
for(const entity of [false,true])for(const transparent of [false,true])for(const base of [0,1,3])for(const limit of [0,2,3]) {
    const cpu:number[]=[],gpu:number[]=[];
    const drawCall={uniform:(name:string,value:any)=>{if(name==="u_roofPlaneLimit")gpu.push(value);}};
    const batch={drawCall,drawRanges:[]};
    const map={id:1,getDrawCall:()=>batch,getDrawRangesPlanes:()=>[],
        getLocDrawCall:()=>batch,getLocDrawRangesPlanes:()=>[],
        getGroundItemDrawCall:()=>batch,getGroundItemDrawRangesPlanes:()=>[],
        getDoorDrawCall:()=>batch,getDoorDrawRangesPlanes:()=>[]};
    const host:any={getRoofPlaneLimit:()=>limit,getRenderCullTile:()=>({x:0,y:0}),
        getFrameRenderDistanceTiles:()=>25,getFrameLodThresholdTiles:()=>25,
        getMapTileDistanceFromPoint:()=>0,isMapWithinRenderDistance:()=>true,
        mapManager:{visibleMapCount:1,visibleMaps:[map],worldEntityMapIds:new Set(entity?[1]:[])},
        worldEntityOverlays:new Map([[3426,{basePlane:base}]]),
        getWorldEntityIndexForMapId:()=>3426,getWorldEntityTransform:()=>new Float32Array(16),
        osrsClient:{worldViewManager:{getWorldEntity:()=>({drawMode:0})}},
        updateAnimatedDrawRanges(){},drawWithRoofPlaneFilter:(_a:any,_b:any,_c:any,l:number)=>cpu.push(l)};
    render(host,transparent);
    const expected=entity?Math.min(3,limit+base):limit;
    assert.deepEqual(cpu,[expected,expected,expected,expected]);
    assert.deepEqual(gpu,cpu,"shader and CPU range filters must use the same source-plane limit");
}
console.log("Boat source-plane offsets apply to every geometry batch without changing primary-map roof limits");
