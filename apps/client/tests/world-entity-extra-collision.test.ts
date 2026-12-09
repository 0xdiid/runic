// @test-environment: unit
import { LocType } from '../rs/config/loctype/LocType';
import { VarManager } from '../rs/config/vartype/VarManager';
import { collectTileLocPickEntries } from '../render/loader/LocPickingMetadata';
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import ts from "typescript";
import {Scene} from "../rs/scene/Scene";
import {SceneBuilder, LocLoadType} from "../rs/scene/SceneBuilder";
import {CollisionFlagBits as F} from "@runic/kit/CollisionFlag";

// Execute the actual extra-geometry worker path and collision builder.
const loader=readFileSync(new URL("../render/loader/SdMapDataLoader.ts",import.meta.url),"utf8");
const start=loader.indexOf("        // Inject extra locs");
const end=loader.indexOf("        console.timeEnd",start);
assert(start>=0 && end>start);
const inject=new Function("state","extraLocsInput","baseX","baseY","scene","locLoadType",
    ts.transpileModule(loader.slice(start,end),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText);
const defs=new Map([[9990,{clipType:2,sizeX:2,sizeY:1}],[9991,{clipType:2,sizeX:1,sizeY:1}],
    [9992,{clipType:1,sizeX:1,sizeY:1}],[9993,{clipType:0,sizeX:1,sizeY:1}]]);
const builder:SceneBuilder=Object.assign(Object.create(SceneBuilder.prototype),{
    locOverrides:new Map(),locSpawns:new Map(),
    locTypeLoader:{load:(id:number)=>({...defs.get(id),blocksProjectile:true,seqId:999,seqRandomStart:false,isInteractive:1,contourGroundType:0})},
});
const extras=[
    {id:9990,x:24,y:20,level:1,shape:10,rotation:1},
    {id:9991,x:24,y:22,level:1,shape:0,rotation:0},
    {id:9992,x:25,y:22,level:1,shape:22,rotation:0},
    {id:9993,x:25,y:21,level:1,shape:10,rotation:0},
    {id:9990,x:23,y:20,level:0,shape:10,rotation:0},
];
const build=(locs:typeof extras)=>{
    const scene=new Scene(4,104,104);
    inject({sceneBuilder:builder},structuredClone(locs),0,0,scene,LocLoadType.NO_MODELS);
    return scene;
};
const scene=build(extras);
const flag=(x:number,y:number)=>scene.collisionMaps[1].getFlag(x,y);
assert.equal(flag(24,20),F.OBJECT|F.OBJECT_PROJECTILE_BLOCKER);
assert.equal(flag(24,21),F.OBJECT|F.OBJECT_PROJECTILE_BLOCKER);
assert.equal(flag(25,20),0);
assert.equal(flag(23,20),0,"below-deck hull does not block the deck");
assert.equal(flag(25,21),0,"nonblocking extra");
assert.equal(flag(24,22),F.WALL_WEST|F.WALL_WEST_PROJECTILE_BLOCKER);
assert.equal(flag(23,22),F.WALL_EAST|F.WALL_EAST_PROJECTILE_BLOCKER);
assert.equal(flag(25,22),F.FLOOR_DECORATION);
assert.equal(build([]).collisionMaps[1].getFlag(24,20),0,"replacement rebuild removes old blockers");

// Appearance transforms must not silently replace an entity's declared collider.
// Run the real transform resolver alongside the actual worker injection path.
const root = Object.assign(Object.create(LocType.prototype), {
    id: 9994, sizeX: 3, sizeY: 1, clipType: 2, blocksProjectile: true,
    seqId: -1, seqRandomStart: false, isInteractive: 1, contourGroundType: 0,
    transformVarbit: -1, transformVarp: 47, transforms: [9995, -1],
});
const child = Object.assign(Object.create(LocType.prototype), {
    id: 9995, sizeX: 7, sizeY: 8, clipType: 0, blocksProjectile: false,
    seqId: -1, seqRandomStart: false, isInteractive: 1, contourGroundType: 0,
});
const load = builder.locTypeLoader.load;
builder.locTypeLoader.load = id => id === 9994 ? root : id === 9995 ? child : load(id);
for (const value of [0, 1]) for (const level of [0, 1]) for (const rotation of [0, 1]) {
    const vars = new VarManager({ load: () => { throw Error('varp fixture'); }, getCount: () => 0, clearCache() {} });
    vars.setVarp(47, value);
    assert.equal(root.transform(vars, builder.locTypeLoader), value === 0 ? child : undefined);
    for (const id of [9994, 9995, 9994]) {
        const rebuilt = build([{ id, x: 24, y: 20, level, shape: 10, rotation }]);
        for (let x = 23; x <= 32; x++) for (let y = 19; y <= 29; y++) {
            const blocked = id === 9994 && (rotation === 0
                ? y === 20 && x >= 24 && x <= 26 : x === 24 && y >= 20 && y <= 22);
            assert.equal(rebuilt.collisionMaps[level].getFlag(x, y) & (F.OBJECT | F.OBJECT_PROJECTILE_BLOCKER),
                blocked ? F.OBJECT | F.OBJECT_PROJECTILE_BLOCKER : 0,
                `appearance=${value}, root=${id}, level=${level}, rotation=${rotation}, tile=${x},${y}`);
            assert.equal(rebuilt.collisionMaps[1 - level].getFlag(x, y), 0, 'other deck plane stays independent');
        }
    }
}


const namedExtras = ['deck:🍄,one', 'deck:🍄,two'].map(sourceKey => ({
    sourceKey, id: 9991, x: 24, y: 20, level: 1, shape: 0, rotation: 0,
}));
for (const sources of [namedExtras, namedExtras.slice(1), namedExtras]) {
    const rebuilt = build(sources);
    assert.deepEqual(collectTileLocPickEntries(rebuilt.tiles[1][24][20], 24, 20).map(entry => entry.sourceKey),
        sources.map(source => source.sourceKey), 'actual worker injection preserves independently pickable entity walls');
    assert.equal(rebuilt.collisionMaps[1].getFlag(24, 20) & (F.WALL_WEST | F.WALL_WEST_PROJECTILE_BLOCKER),
        F.WALL_WEST | F.WALL_WEST_PROJECTILE_BLOCKER, 'removing one named wall retains the sibling collider');
}
