// @test-environment: unit
import assert from "node:assert/strict";
import { getModelFaces, getModelFacesFiltered } from "../render/buffer/SceneBuffer";
// Reference: RuneLite GPU SceneUploader packs unsigned transparency, and vert.glsl
// supplies fColor.a = 1 - transparency / 255. Signed -1 is therefore invisible.
const textureLoader:any={isTransparent:()=>false};
for(const textured of [false,true]){
 const model:any={faceCount:6,faceColors3:Int32Array.from([1,1,1,1,1,1]),
  faceAlphas:Int8Array.from([0,1,127,128,254,255]),
  faceTextures:textured?Int16Array.from([0,0,0,0,0,0]):undefined};
 const faces=getModelFaces(model);
 assert.deepEqual(faces.map(face=>[face.index,face.alpha]),[[0,255],[1,254],[2,128],[3,127],[4,1]]);
 assert.deepEqual(getModelFacesFiltered(model,textureLoader,false),[faces[0]]);
 assert.deepEqual(getModelFacesFiltered(model,textureLoader,true),faces.slice(1));
 model.faceColors3[1]=-2;
 assert.ok(getModelFaces(model).every(face=>face.index!==1),"hidden faces remain excluded");
 model.faceAlphas=undefined;
 assert.ok(getModelFaces(model).every(face=>face.alpha===255),"absent transparency means opaque");
}
console.log("Scene face alpha matches unsigned byte opacity for textured and untextured faces and filtered passes");
