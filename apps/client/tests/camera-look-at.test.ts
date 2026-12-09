// @test-environment: unit
import assert from "node:assert/strict";
import { vec3 } from "gl-matrix";
import { Camera } from "../game/Camera";

for (const [dx, dz] of [[6,-1],[0,10],[10,0],[0,-10],[-10,0],[-4,7]]) {
    for (const elevation of [25,45,65]) {
        const c = new Camera(3838, -650/128, 6404, 256, 0);
        const dy = Math.hypot(dx,dz) * Math.tan(elevation*Math.PI/180);
        c.lookAt(c.getPosX()+dx,c.getPosY()+dy,c.getPosZ()+dz,true);
        c.update(800,600);
        const actual = vec3.fromValues(-c.cameraMatrix[8],-c.cameraMatrix[9],-c.cameraMatrix[10]);
        const desired = vec3.normalize(vec3.create(),vec3.fromValues(dx,dy,dz));
        assert.ok(vec3.dot(actual,desired)>0.99998,`rendered direction misses target ${dx},${dy},${dz}`);
    }
}
const c = new Camera(0,0,0,256,600);
c.lookAt(0,0,0,true);
assert.equal(c.yaw,600); assert.equal(c.pitch,256);
c.lookAt(0,10,0,true);
assert.equal(c.yaw,600); assert.equal(c.getScenePitchAngle(),383);
c.lookAt(10,-10,0,true);
assert.equal(c.getScenePitchAngle(),128,"upward targets respect current supported camera pitch bounds");
c.lookAt(0,10,10,false);
assert.equal(c.getScenePitchAngle(),128,"smooth look does not snap immediately");
for(let i=0;i<100;i++)c.applySmoothing(100);
c.update(800,600);
assert.ok(vec3.dot(vec3.fromValues(-c.cameraMatrix[8],-c.cameraMatrix[9],-c.cameraMatrix[10]),vec3.normalize(vec3.create(),vec3.fromValues(0,10,10)))>0.99998);
console.log("Scripted look-at points rendered camera toward targets across quadrants and preserves smoothing/pitch bounds");
