// @test-environment: unit
import assert from "node:assert/strict";
import { PlayerEcs } from "../game/ecs/PlayerEcs";
import { PlayerAppearance } from "../rs/config/player/PlayerAppearance";
// PicoGL expects the browser global at module initialization; no GPU is needed for batching.
(globalThis as any).self=globalThis;
const {PlayerRenderer}=require("../render/player/PlayerRenderer");
const ecs=new PlayerEcs(),index=ecs.allocatePlayer(1);
ecs.setAnimSet(index,{idle:-1});
ecs.setAnimSeqId(index,-1);
const app=new PlayerAppearance(0,[0,0,0,0,0],[],new Array(14).fill(-1));
const map:any={playerDataTextureOffsets:[0],renderPosX:0,renderPosY:0,borderSize:0};
const draw:any={uniform(){return this;},texture(){return this;}};
const host:any={osrsClient:{playerEcs:ecs,controlledPlayerServerId:1},
 configureDrawCall:()=>draw,getWorldEntityDeckHeight:()=>0,
 app:{enable(){},disable(){}},mapManager:{visibleMapCount:1,visibleMaps:[map]},playerIdleSeqId:-1};
const renderer:any=new PlayerRenderer(host);
renderer.drawCall=draw;renderer.drawCallAlpha=draw;renderer.drawRanges=[];renderer.drawRangesAlpha=[];
renderer.getRenderPlayersForMap=()=>[index];
// Isolate actual batch selection from geometry loading/GPU submission.
renderer.ensureBaseForAppearance=()=>undefined;
ecs.getAppearance=()=>app;
renderer.renderOpaqueForMap(map,0,{});
assert.equal(renderer.batchGroups.size,1,"unanimated players must reach opaque geometry batching");
assert.equal([...renderer.batchGroups.values()][0].seqId,-1,"base pose must not invent an animation");
renderer.renderTransparentPlayerPass(0,{});
assert.equal(renderer.alphaBatchGroups.size,1,"unanimated players must reach transparent geometry batching");
assert.equal([...renderer.alphaBatchGroups.values()][0].seqId,-1);
console.log("Players with disabled animation remain in opaque and transparent render batches");

const {Model}=require("../rs/model/Model");
let model=new Model();
Object.assign(model,{
 verticesCount:3,usedVertexCount:3,verticesX:Int32Array.from([-12,0,12]),
 verticesY:Int32Array.from([-12,12,-12]),verticesZ:Int32Array.from([0,0,0]),
 faceCount:3,indices1:Int32Array.from([0,0,0]),indices2:Int32Array.from([1,1,1]),indices3:Int32Array.from([2,2,2]),
 faceColors1:Int32Array.from([960,960,960]),faceColors2:Int32Array.from([960,960,960]),
 faceColors3:Int32Array.from([-1,-1,-1]),faceAlphas:Int8Array.from([0,127,255]),
});
const uploads=new Map<string,Uint8Array|Int32Array>();
for(const [key,label] of [["playerInterleavedBuffer","opaque vertices"],["playerIndexBuffer","opaque indices"],
 ["playerInterleavedBufferAlpha","alpha vertices"],["playerIndexBufferAlpha","alpha indices"]]){
 host[key]={data:(value:any)=>uploads.set(label,value.slice())};
}
host.osrsClient.textureLoader={isTransparent:()=>false};
host.textureIdIndexMap=new Map([[0,0]]);
let sequenceLoads=0;
host.osrsClient.seqTypeLoader={load:()=>{sequenceLoads++;return undefined;}};
// Only buffer capacity allocation/upload is simulated; Model and SceneBuffer are production code.
renderer.ensurePlayerGpuCapacity=()=>{};
renderer.ensurePlayerGpuCapacityAlpha=()=>{};
const remote=ecs.allocatePlayer(2);
for(const textured of [false,true]){
 model=Model.copyAnimated(model,false,true);
 model.faceTextures=textured?Int16Array.from([0,0,0]):undefined;
 model.uvs=textured?Float32Array.from(Array(3).fill([0,0,0,1,1,0]).flat()):undefined;
 let localUploads:Map<string,Uint8Array|Int32Array>|undefined;
for(const pid of [index,remote]){
 uploads.clear();
 const counts=renderer.dynamicUpdateBuffersFor(model,0,0,-1,0,undefined,pid,"idle");
 assert.deepEqual(counts,{countOpaque:3,countAlpha:3},"opaque and partial-alpha triangles survive; transparency 255 is invisible");
 assert.equal(uploads.get("opaque indices")!.length,3);
 assert.equal(uploads.get("alpha indices")!.length,3);
 assert.ok(uploads.get("opaque vertices")!.byteLength>0);
 assert.ok(uploads.get("alpha vertices")!.byteLength>0);
 if(pid===index)localUploads=new Map(uploads);
 else assert.deepEqual(uploads,localUploads,"local and remote players generate identical mesh buffers");
 assert.deepEqual(Array.from(model.faceAlphas),[0,127,-1],"geometry generation preserves the cached base model");
 assert.deepEqual(Array.from(model.verticesX),[-12,0,12]);
}
}
assert.equal(sequenceLoads,0,"base-pose geometry must not request invalid sequence -1");
console.log("Local and remote base poses generate opaque and transparent geometry without loading a sequence");
