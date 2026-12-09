// @test-environment: unit
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { rayIntersectsBox } from "../game/math/Raycast";
import { InteractType } from "../render/InteractType";
import { NpcEcs } from "../game/ecs/NpcEcs";
const source=ts.createSourceFile("SceneRaycaster.ts",fs.readFileSync("game/scene/SceneRaycaster.ts","utf8"),ts.ScriptTarget.Latest,true);
let method:ts.MethodDeclaration|undefined;
function visit(node:ts.Node):void {
    if(ts.isMethodDeclaration(node)&&node.name.getText(source)==="collectNpcHitsForMap")method=node;
    ts.forEachChild(node,visit);
}
visit(source);assert(method);
const Harness=new Function("rayIntersectsBox","InteractType",ts.transpileModule(`class Harness { ${method.getText(source)} }; return Harness;`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(rayIntersectsBox,InteractType);
for(const typeId of [0,757,-1])for(const mode of ["visible","inactive","unlinked","map","plane","hidden","distant"]) {
    const caster=new Harness();caster.sampleHeightAt=()=>0;caster.mapManager={worldEntityMapIds:new Set()};
    caster.osrsClient={npcEcs:{queryByMap:()=>[1],isActive:()=>mode!=="inactive",isLinked:()=>mode!=="unlinked",
        getWorldViewId:()=>-1,getMapId:()=>mode==="map"?2:1,getWorldX:()=>1280,getWorldY:()=>1280,getSize:()=>1,getNpcTypeId:()=>typeId,getLevel:()=>mode==="plane"?1:0,getServerId:()=>42},
        npcTypeLoader:{load:()=>mode==="hidden"?{transforms:[-1],transform:()=>undefined}:{widthScale:128,heightScale:128}},varManager:{}};
    const hits:any[]=[];
    caster.collectNpcHitsForMap({id:1,mapX:0,mapY:0},{origin:[10,-10,10],direction:[0,1,0]},mode==="distant"?1:20,hits,0);
    assert.equal(hits.length,typeId>=0&&mode==="visible"?1:0,`${typeId}/${mode}`);
    if(hits.length){assert.equal(hits[0].interactId,typeId);assert.equal(hits[0].npcServerId,42);assert.equal(hits[0].interactType,InteractType.NPC);}
}
console.log("Native NPC type zero is pickable; negative IDs, hidden/unlinked/off-plane entities and range limits still reject hits");

// Same deck coordinates can belong to independent boats or the root world.
const caster=new Harness();caster.sampleHeightAt=()=>0;
caster.mapManager={worldEntityMapIds:new Set([100,101])};
const realNpcs=new NpcEcs();
for(const [view,server] of [[7,41],[8,42],[-1,43],[9,44]]) {
    const id=realNpcs.createNpc(0,0,14958,1,1280,1280,0,0,10,10);
    realNpcs.setWorldViewId(id,view);realNpcs.setServerMapping(id,server);
}
caster.osrsClient={npcEcs:realNpcs,npcTypeLoader:{load:()=>({widthScale:128,heightScale:128})},
    worldViewManager:{getWorldView:(id:number)=>id===9?undefined:{overlayMapId:id===7?100:101}}};
for(const [mapId,serverId] of [[0,43],[100,41],[101,42]]) {
    const hits:any[]=[];
    caster.collectNpcHitsForMap({id:mapId,mapX:0,mapY:mapId},{origin:[10,-10,10],direction:[0,1,0]},20,hits,0);
    assert.deepEqual(hits.map(hit=>hit.npcServerId),[serverId],"NPC picking uses its own rendered world view");
}
