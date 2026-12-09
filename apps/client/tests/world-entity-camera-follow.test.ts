// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { mat4, vec3 } from "gl-matrix";
import { sampleBridgeHeightForMap } from "../game/scene/BridgeHeightSampler";
import { createWorldEntityPose } from "../game/worldview/WorldEntityTransform";

// Exercise the production follow function without loading browser/WebGL modules.
const source = ts.createSourceFile("camera2.ts", readFileSync(new URL("../render/render/camera2.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const fn = source.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "updateCameraFollow")!;
const compiled = ts.transpileModule(fn.getText(source).replace("export function", "function"), {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const samples: number[][] = [];
const follow = new Function("mat4", "vec3", "createWorldEntityPose", "getClientCycle", "sampleBridgeHeightForWorldTile", "sampleBridgeHeightForMap", "BridgePlaneStrategy", "clamp", "RS_TO_RADIANS", "setPsxFocusDepth", `${compiled}; return updateCameraFollow;`)(
    mat4, vec3, createWorldEntityPose, () => 0,
    (_map: unknown, x: number, z: number) => {samples.push([x,z]); return {valid:true,height:-2};},
    sampleBridgeHeightForMap, {RENDER:"render"}, (x:number,a:number,b:number) => Math.max(a,Math.min(b,x)), Math.PI / 1024, () => {},
);
const anchorX = 3054, anchorZ = 3193;
const entity = {hasReceivedPosition:true, position:{x:anchorX*128,y:0,z:anchorZ*128,orientation:0}};
let worldViewId = 3426;
const cameraPosition = [0,0,0];
const camera = {yaw:1024, viewportWidth:800,viewportHeight:600,
    computeViewportMetricsForSize: () => ({viewportHeight:600}), getScenePitchAngle: () => 256,
    setScenePitchFloor() {},
    snapToPosition(x?:number,y?:number,z?:number) {for(const [axis,v] of [x,y,z].entries()) if(v !== undefined) cameraPosition[axis]=v;},
};
let terrainUpdates = 0;
const heights = new Int16Array(4 * 104 * 104);
heights.fill(32,104*104,2*104*104);
const deck = {heightMapData:heights,heightMapSize:104,interactionPlane:1};
const host = {
    mapManager:{getMap:(x:number,y:number)=> x===3626 && y===3626 ? deck : undefined},
    osrsClient:{camera,zoomWidth:256,zoomHeight:256,camFollowHeight:64,
        playerEcs:{getX:()=> (anchorX+2)*128,getY:()=>anchorZ*128,getLevel:()=>0},
        worldViewManager:{getWorldEntity:()=>entity,getWorldView:()=>({worldX:anchorX,worldY:anchorZ,sizeX:104,sizeY:104})}},
    getControlledPlayerEcsIndex:()=>0,getControlledPlayerWorldViewId:()=>worldViewId,
    playerPosUni:[0,0],followCamFocalInitialized:false,followCamFocalLastClientCycle:-1,
    followCamFocalXSub:0,followCamFocalZSub:0,cameraTerrainPitchPressure:32768,
    updateCameraTerrainPitchPressure:()=>terrainUpdates++,getSceneViewportWidgetRect:()=>({width:800,height:600}),
    cameraShakeEnabled:[],cameraShakeWaveAmplitude:[],followCamRot:mat4.create(),
    followCamForward:vec3.create(),followCamForwardAxis:vec3.fromValues(0,0,-1),
};
follow(host);
const docked = [...cameraPosition];
entity.position = {x:(anchorX+10)*128,y:64,z:(anchorZ-5)*128,orientation:512};
follow(host); // Same client cycle: ship movement must still carry the focal point.
for(const [axis,delta] of [8,0.5,-7].entries()) assert.ok(Math.abs(cameraPosition[axis]-docked[axis]-delta)<1/128,`pose axis ${axis}`);
assert.equal(terrainUpdates,0);
assert.deepEqual(host.playerPosUni,[anchorX+10,anchorZ-7],"fog center follows the rendered passenger");
assert.deepEqual(samples,[],"passenger height must not require the old primary-world dock map");
assert.ok(Math.abs(cameraPosition[1]-docked[1]-0.5)<1/128);
assert.equal(host.followCamFocalXSub,(anchorX+2)*128,"ship motion must not contaminate local walking smoothing");
entity.hasReceivedPosition = false;
follow(host);
assert.deepEqual(cameraPosition,docked,"no network pose retains the anchor camera");
entity.hasReceivedPosition = true;
worldViewId = -1;
follow(host);
assert.deepEqual(cameraPosition,docked,"primary-world player must not inherit a ship pose");
assert.equal(terrainUpdates,1);
assert.deepEqual(host.playerPosUni,[anchorX+2,anchorZ],"primary-world fog uses the ordinary player position");
console.log("Passenger camera follows translated/rotated ship pose while preserving local height sampling and primary-world behavior");
// Instance-local samples beyond tile63 must not clamp to a normal 64-tile map.
heights[104 * 104 + 80 * 104 + 80] = 64;
assert.equal(sampleBridgeHeightForMap(deck as never,80,80,1).height,-4);
assert.equal(sampleBridgeHeightForMap(undefined,52,52,1).valid,false);

// A scripted camera stays fixed while fog/streaming follows a transferred actor.
(host.osrsClient as any).followPlayerCamera = false;
host.osrsClient.playerEcs.getX = () => 3844 * 128;
host.osrsClient.playerEcs.getY = () => 6402 * 128;
const fixedCamera = [...cameraPosition];
follow(host);
assert.deepEqual(host.playerPosUni,[3844,6402]);
assert.deepEqual(cameraPosition,fixedCamera,"scripted camera must remain fixed");
worldViewId = 3426;
follow(host);
const transformed = vec3.transformMat4(vec3.create(),vec3.fromValues(3844,0,6402),createWorldEntityPose(anchorX,anchorZ,entity.position));
assert.deepEqual(host.playerPosUni,[transformed[0],transformed[2]],"scripted camera still tracks an entity's rendered position for fog");
assert.deepEqual(cameraPosition,fixedCamera);
