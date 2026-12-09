// @test-environment: unit
import assert from "node:assert/strict";
import { WorldViewManager } from "../game/worldview/WorldViewManager";
import { projectMinimapPoint } from "../game/worldview/WorldEntityMinimap";
const manager=new WorldViewManager();
manager.createWorldView(3426,104,104,{worldX:3054,worldY:3193,configId:2});
const actor={x:3054.5,y:3193.5};
assert.deepEqual(projectMinimapPoint(manager,3426,actor.x,actor.y),actor,"uninitialized pose must not move actors to zero");
const entity=manager.getWorldEntity(3426)!;
for(const orientation of [0,512,1024,1536,2047]) {
    entity.setPosition({x:4000*128,y:0,z:4500*128,orientation});
    const point=projectMinimapPoint(manager,3426,actor.x,actor.y);
    assert.ok(Math.hypot(point.x-4000,point.y-4500)<1);
    const roundtrip=projectMinimapPoint(manager,3426,point.x,point.y,true);
    assert.ok(Math.abs(roundtrip.x-actor.x)<.001&&Math.abs(roundtrip.y-actor.y)<.001);
    assert.deepEqual(projectMinimapPoint(manager,-1,actor.x,actor.y),actor,"primary-world dots stay on shore");
}
entity.setPosition({x:4000*128,y:0,z:4500*128,orientation:512});
assert.deepEqual(projectMinimapPoint(manager,3426,3054,3192),{x:3999,y:4500},"bow and minimap dot use the same rotation");
assert.deepEqual(projectMinimapPoint(manager,999,actor.x,actor.y),actor);
console.log("Minimap points follow entity translation/rotation and invert back to passenger coordinates");
