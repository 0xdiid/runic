// @test-environment: unit
import assert from "node:assert/strict";
import { mat4, vec3 } from "gl-matrix";
import { composeWorldEntityTransform } from "../game/worldview/WorldEntityTransform";
const anchorX = 3054, anchorZ = 3193;
const point = vec3.fromValues(anchorX+2, 0, anchorZ);
const pose = {x:(anchorX+10)*128,y:64,z:(anchorZ-5)*128,orientation:512};
const view = mat4.lookAt(mat4.create(), [3040,10,3170], [anchorX,0,anchorZ], [0,1,0]);
const animation = mat4.fromTranslation(mat4.create(), [0,0.25,0]);
const transform = composeWorldEntityTransform(anchorX,anchorZ,pose,view,animation);
const actual = vec3.transformMat4(vec3.create(),vec3.transformMat4(vec3.create(),point,view),transform);
// Quarter turn around the rebuild anchor, then world translation and camera animation.
const expectedWorld = vec3.fromValues(anchorX+10,0.5,anchorZ-7);
const expected = vec3.transformMat4(vec3.create(),vec3.transformMat4(vec3.create(),expectedWorld,view),animation);
for(let axis=0;axis<3;axis++)assert.ok(Math.abs(actual[axis]-expected[axis])<0.002,`axis ${axis}`);
// Picking uses the inverse of exactly this same view-space transform.
const inverse = mat4.multiply(mat4.create(),mat4.invert(mat4.create(),view)!,mat4.invert(mat4.create(),transform)!);
mat4.multiply(inverse,inverse,view);
const renderedWorld = vec3.transformMat4(vec3.create(),actual,mat4.invert(mat4.create(),view)!);
const picked = vec3.transformMat4(vec3.create(),renderedWorld,inverse);
for(let axis=0;axis<3;axis++)assert.ok(Math.abs(picked[axis]-point[axis])<0.003,`picking axis ${axis}`);
const stationary = composeWorldEntityTransform(anchorX,anchorZ,{x:anchorX*128,y:0,z:anchorZ*128,orientation:0},view,animation);
for(let i=0;i<16;i++)assert.ok(Math.abs(stationary[i]-animation[i])<0.001);
console.log("World pose pivots around the boat anchor, composes camera-space animation, and inverts for picking");
