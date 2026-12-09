// @test-environment: unit
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { Model } from '../rs/model/Model';
import { LocTypeLoader } from '../rs/config/loctype/LocTypeLoader';
import { getSceneLocs } from '../render/loc/SceneLocs';
import { Scene } from '../rs/scene/Scene';
import { Entity } from '../rs/scene/entity/Entity';
import { calculateEntityTag, EntityType } from '../rs/scene/entity/EntityTag';
import { LocModelType } from '../rs/config/loctype/LocModelType';
import { InteractType } from '../render/InteractType';
import { appendLocPickEntry, collectTileLocPickEntries } from '../render/loader/LocPickingMetadata';

class ModelStub extends Entity {}
const scene=new Scene(4,16,16), entity=new ModelStub();
const tag=calculateEntityTag(4,5,EntityType.LOC,false,100);
const names=['one','two','three','four','five','six','seven'];
for(const name of names) assert(scene.newLoc(1,4,5,0,1,1,entity,0,tag,10,name));
scene.newWall(1,4,5,0,entity,undefined,tag,0,'wall');
scene.newFloorDecoration(1,4,5,0,entity,tag,22,'floor');
scene.newWallDecoration(1,4,5,0,entity,undefined,0,0,tag,4,'decor');
scene.tileRenderFlags[1][4][5]=2;
scene.applyBridgeLinks();
for(const tile of [scene.tiles[0][4][5],scene.bridgeReplicas[1][4][5]!]) {
    assert.deepEqual(tile.locs.map(loc=>loc.sourceKey),names);
    assert.equal(tile.namedWalls[0]?.sourceKey,'wall');
    assert.equal(tile.namedFloorDecorations[0]?.sourceKey,'floor');
    assert.equal(tile.namedWallDecorations[0]?.sourceKey,'decor');
}
const entries=collectTileLocPickEntries(scene.tiles[0][4][5],4,5);
const expectedSources=['wall','decor','floor',...names,undefined];
appendLocPickEntry(entries,100,10,'one');
appendLocPickEntry(entries,100,10);
assert.deepEqual(entries.map(entry=>entry.sourceKey),expectedSources,'named siblings remain distinct; exact replay deduplicates');

// Run the real CPU picking traversal without constructing WebGL/browser services.
const path=new URL('../game/scene/SceneRaycaster.ts',import.meta.url);
const source=ts.createSourceFile(path.pathname,fs.readFileSync(path,'utf8'),ts.ScriptTarget.Latest,true);
let method:ts.MethodDeclaration|undefined;
function visit(node:ts.Node):void {
    if(ts.isMethodDeclaration(node)&&node.name.getText(source)==='collectTileHits')method=node;
    ts.forEachChild(node,visit);
}
visit(source);assert(method);
const Harness=new Function('Scene','LocModelType','InteractType',ts.transpileModule(`class Harness { ${method.getText(source)} }; return Harness;`,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText)(Scene,LocModelType,InteractType);
const caster=new Harness();
Object.assign(caster,{
    osrsClient:{groundItems:{getStacksAt:()=>[]}},
    getMapLocalTile:()=>({x:4,y:5}),
    getResolvedLocType:()=>({sizeX:1,sizeY:1}),isLocTypeInteractive:()=>true,
    decodeLocModelTypeRotation:()=>({modelType:10,rawRotation:0,modelRotation:0}),
    sampleHeightAt:()=>0,intersectLocModel:()=>1,
});
const map={id:1,interactionPlane:-1,getLocalTileSpan:()=>16,getRenderBaseTileX:()=>3200,getRenderBaseTileY:()=>3200,
    getLocIdsAtLocal:(level:number,x:number,y:number)=>level===0&&x===4&&y===5?entries.map(entry=>entry.id):[],
    getLocTypeRotsAtLocal:()=>entries.map(entry=>entry.typeRotation),
    getLocSourceKeyAtLocal:(_level:number,_x:number,_y:number,index:number)=>entries[index]?.sourceKey,
};
const hits:Array<{sourceKey?:string}>=[], seen=new Set<string>();
caster.collectTileHits(map,{},3204,3205,20,hits,seen);
caster.collectTileHits(map,{},3204,3205,20,hits,seen);
assert.deepEqual(hits.map(hit=>hit.sourceKey),expectedSources,'ray traversal preserves siblings without duplicating repeated tile visits');
console.log('Named sources survive bridge copies, picking metadata and raycast deduplication');

// Every covered tile retains every contributor, and invalid footprints insert nothing.
const crowded=new Scene(4,16,16);
for(const name of names) assert(crowded.newLoc(0,4,5,0,2,3,entity,0,tag,10,name));
for(let x=4;x<6;x++) for(let y=5;y<8;y++) {
    assert.deepEqual(crowded.tiles[0][x][y].locs.map(loc=>loc.sourceKey),names);
    assert.equal(crowded.tiles[0][x][y].locs[6],crowded.tiles[0][4][5].locs[6]);
}
assert.equal(crowded.newLoc(0,15,15,0,2,2,entity,0,tag,10,'outside'),false);
assert.equal(crowded.tiles[0][15][15],undefined,'rejected footprint leaves no partial insertion');

const loader={load:()=>({isInteractive:1,contourGroundType:0})} as unknown as LocTypeLoader;
for(const loc of crowded.tiles[0][4][5].locs) loc.entity=new Model();
assert.equal(getSceneLocs(loader,crowded,0,0,16).locs.length,names.length,
    'render extraction emits every overlapping contributor once, not once per covered tile');
