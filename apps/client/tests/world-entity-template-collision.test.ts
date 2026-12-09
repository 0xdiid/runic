// @test-environment: unit
import assert from "node:assert/strict";
import {SceneBuilder,LocLoadType} from "../rs/scene/SceneBuilder";
import {CollisionFlagBits as F} from "@runic/kit/CollisionFlag";

// Same source geometry as the native entity-template regression, through actual
// terrain/loc decoding and bridge processing. Only cache IO and mesh work are stubbed.
for (const bridge of [false,true]) {
    const terrain:number[]=[];
    for(let p=0;p<4;p++) for(let x=0;x<64;x++) for(let y=0;y<64;y++) {
        if(bridge && p===2 && ((x===1 && y===2)||(x===3 && (y===2||y===3)))) terrain.push(0,51);
        terrain.push(0,0);
    }
    const position=((bridge?2:0)<<12)+(1<<6)+2+1;
    const smart=position<128?[position]:[(32768+position)>>8,(32768+position)&255];
    const loc=new Int8Array([2,...smart,40,0,0]);
    const builder:SceneBuilder=Object.assign(Object.create(SceneBuilder.prototype),{
        newTerrainFormat:true,centerLocHeightWithSize:true,
        locOverrides:new Map(),locSpawns:new Map(),terrainOverrides:new Map(),
        loadInstanceRegionArchives:()=>new Map([[0,{terrain:new Int8Array(terrain),loc}]]),
        addTileModels(){},
        locTypeLoader:{load:(id:number)=>({sizeX:id===2?1:2,sizeY:1,clipType:2,blocksProjectile:id!==2,
            seqId:999,seqRandomStart:false,isInteractive:1,contourGroundType:0})},
    });
    const template=bridge?[[[0]],[[ (2<<24)|2 ]]]:[[[2]]];
    const scene=builder.buildInstanceScene(template,0,0,104,104,false,LocLoadType.NO_MODELS);
    const rootPlane=bridge?1:0;
    const tailPlane=0;
    assert.equal(scene.collisionMaps[rootPlane].getFlag(2,5),F.OBJECT|F.OBJECT_PROJECTILE_BLOCKER);
    assert.equal(scene.collisionMaps[tailPlane].getFlag(2,6),F.OBJECT|F.OBJECT_PROJECTILE_BLOCKER,
        "bridge tail uses the projected collision plane exactly once");
    assert.equal(scene.collisionMaps[rootPlane].getFlag(3,5),0);
    builder.addLoc(scene,rootPlane,2,4,2,10,0,scene.collisionMaps[rootPlane],LocLoadType.NO_MODELS);
    assert.equal(scene.collisionMaps[0].getFlag(2,4),bridge?0:F.OBJECT,
        "post-bridge injection does not move an extra down a second time");
    if(bridge) {
        builder.addLoc(scene,0,3,4,2,10,0,scene.collisionMaps[0],LocLoadType.NO_MODELS);
        assert.equal(scene.collisionMaps[0].getFlag(3,4),F.OBJECT);
    }
}
