// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
const source=ts.createSourceFile("draw.ts",readFileSync(new URL("../render/render/draw.ts",import.meta.url),"utf8"),ts.ScriptTarget.Latest,true);
const compile=(name:string)=>{
    const fn=source.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name)!;
    const js=ts.transpileModule(fn.getText(source).replace("export function","function"),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
    return new Function("clamp","resolveHeightSamplePlaneForLocal","getClientCycle",`${js};return ${name};`)(
        (x:number,a:number,b:number)=>Math.max(a,Math.min(b,x)),(_:unknown,p:number)=>p,()=>0);
};
const batched=compile("addNpcRenderData"),unbatched=compile("addUnbatchedNpcRenderData");
for(const [baseX,baseY] of [[3792,6352],[3840,6400]])for(const batch of [true,false]){
    const worldX=3844*128+64,worldY=6403*128+64;
    const map:any={id:1,mapX:60,mapY:100,drawCallNpc:batch?{}:undefined,npcEntityIds:batch?[0]:[],
        npcDataTextureOffsets:[],getRenderBaseTileX:()=>baseX,getRenderBaseTileY:()=>baseY,getLocalTileSpan:()=>104};
    const ecs={getWorldX:()=>worldX,getWorldY:()=>worldY,getWorldViewId:()=>-1,getLevel:()=>1,
        getRotation:()=>0,getServerId:()=>99,getColorOverride:()=>({amount:0}),getServerLinkedEcsIds:()=>[0],
        getNpcTypeId:()=>14965,getMapX:()=>60,getMapY:()=>100};
    const host:any={unifiedActorData:true,loadNpcs:true,osrsClient:{npcEcs:ecs},actorRenderCount:0,
        actorRenderData:new Uint16Array(8),unbatchedNpcRenderEntries:[],shouldRenderNpcFromMap:()=>true,
        getEffectiveNpcType:()=>({}),mapManager:{visibleMapCount:1,visibleMaps:[map]}};
    if(batch)batched(host,map);else unbatched(host);
    assert.equal(host.actorRenderCount,1);
    assert.equal(host.actorRenderData[0]+baseX*128,worldX,"rendered X must reconstruct actor world X");
    assert.equal(host.actorRenderData[1]+baseY*128,worldY,"rendered Y must reconstruct actor world Y");
    assert.equal(host.actorRenderData[2],1);
}
console.log("Batched and unbatched NPC buffers preserve world positions for ordinary and offset instance origins");
