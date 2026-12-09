// @test-environment: unit
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { NpcType } from "../rs/config/npctype/NpcType";
// Execute real methods without constructing DOM/WebGL services.
function method(file:string,name:string):Function {
    const path=new URL(file,import.meta.url);
    const source=ts.createSourceFile(path.pathname,fs.readFileSync(path,"utf8"),ts.ScriptTarget.Latest,true);
    let found:ts.MethodDeclaration|undefined;
    function visit(node:ts.Node):void {
        if(ts.isMethodDeclaration(node)&&node.name.getText(source)===name)found=node;
        ts.forEachChild(node,visit);
    }
    visit(source);assert(found);
    const js=ts.transpileModule(`class Harness { ${found.getText(source)} }; return Harness.prototype.${name};`,
        {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
    return new Function("rayIntersectsBox","InteractType",js)(()=>({tMin:1}),{NPC:1});
}
const resolve=method("../render/npc/DynamicNpcAnimLoader.ts","getResolvedNpcType");
const geometry=method("../render/npc/DynamicNpcAnimLoader.ts","getBaseGeometry");
const examine=method("../game/OsrsClient.ts","resolveNpcExamineTypeId");
const collect=method("../game/scene/SceneRaycaster.ts","collectNpcHitsForMap");
let state=0;
const types:any={1:{id:1,transforms:[2,-1,2],transformVarbit:5,transformVarp:-1,transform:NpcType.prototype.transform},2:{id:2}};
const loader={load:(id:number)=>types[id]},vars={getVarbit:()=>state};
const anim:any={npcTypeLoader:loader,varManager:vars,getResolvedNpcType:resolve,isReady:()=>true,
    geomCache:new Map([["1:base",{id:1}],["2:base",{id:2}]]),promoteGeometryEntry(){}};
const ecs:any={getEcsIdForServer:()=>1,getNpcTypeId:()=>1,queryByMap:()=>[1],isActive:()=>true,isLinked:()=>true,
    getMapId:()=>5,getWorldViewId:()=>-1,getWorldX:()=>128,getWorldY:()=>128,getSize:()=>1,getLevel:()=>0,getServerId:()=>1};
const client={npcTypeLoader:loader,varManager:vars,npcEcs:ecs};
for(const value of [0,1,0]) {
    state=value;const hidden=value===1;
    assert.equal(resolve.call(anim,1)?.id,hidden?undefined:2);
    assert.equal(geometry.call(anim,1)?.id,hidden?undefined:2,"cached parent geometry must not revive hidden NPC");
    assert.equal(examine.call(client,1),hidden?undefined:2);
    const hits:any[]=[];
    collect.call({osrsClient:client,sampleHeightAt:()=>0,mapManager:{worldEntityMapIds:new Set()}},{id:5,mapX:0,mapY:0},{},10,hits,0);
    assert.equal(hits.length,hidden?0:1);
}
console.log("Hidden NPC forms do not reuse parent animation geometry, examine identity or raycast hits");
