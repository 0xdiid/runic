// @test-environment: unit
import assert from "node:assert/strict";
import { WorldEntity, type Position } from "../game/worldview/WorldEntity";
const pose=(x:number,z:number,orientation=0):Position=>({x,y:0,z,orientation});
{
    const entity=new WorldEntity(1);
    const a=pose(0,0),b=pose(128,0,512),c=pose(128,128,1024);
    entity.setPosition(a); entity.queuePosition(b); entity.queuePosition(c);
    const reached:Position[]=[];
    for(let cycle=1;cycle<100&&entity.pendingPathStepCount;cycle++) {
        const pending=entity.pendingPathStepCount;
        entity.interpolatePath(cycle,0);
        if(pending===2) assert.equal(entity.position.z,0,"first leg cannot shortcut the corner");
        else assert.equal(entity.position.x,128,"second leg starts at completed corner");
        if(entity.pendingPathStepCount<pending) reached.push({...entity.position});
    }
    assert.deepEqual(reached,[b,c]);
    entity.interpolatePath(100,0);assert.deepEqual(entity.position,c);
}
{
    const entity=new WorldEntity(2);entity.setPosition(pose(0,0,2040));
    entity.queuePosition(pose(128,0,8));entity.interpolatePath(1,0);entity.interpolatePath(17,0);
    const during={...entity.position};
    entity.queuePosition(pose(128,128,512));
    assert.deepEqual(entity.position,during,"arrival cannot snap or reset the active interpolation");
    entity.interpolatePath(34,0);
    assert.deepEqual(entity.position,pose(128,0,8));
    // Starting a new leg in the same cycle must not rewind the prior leg.
    entity.interpolatePath(34,0);
    assert.equal(entity.position.x,128);assert.ok(entity.position.orientation>=8);
    entity.interpolatePath(67,0);assert.deepEqual(entity.position,pose(128,128,512));
}
{
    const entity=new WorldEntity(3);entity.setPosition(pose(0,0));
    const expected=Array.from({length:20},(_,i)=>pose((i+1)*128,(i%2)*128,(i*113)&2047));
    // Begin one leg, then overflow the old nine-sample limit while it is active.
    entity.queuePosition(expected[0]);entity.interpolatePath(1,0);
    for(const p of expected.slice(1))entity.queuePosition(p);
    assert.equal(entity.pendingPathStepCount,20);
    const reached:Position[]=[];
    for(let cycle=2;cycle<300&&entity.pendingPathStepCount;cycle++) {
        const pending=entity.pendingPathStepCount;
        entity.interpolatePath(cycle,.5);
        if(entity.pendingPathStepCount<pending) reached.push({...entity.position});
    }
    assert.deepEqual(reached,expected,"bursts must retain every received waypoint in order");
    entity.queuePosition(pose(9000,9000));entity.setPosition(pose(1,2));
    entity.interpolatePath(301,0);assert.deepEqual(entity.position,pose(1,2));
}
console.log("World-entity interpolation consumes ordered waypoints without corner shortcuts or rewinds");
{
    // Server updates every 600ms, client cycles every 20ms. Isolated smoothing
    // lasts longer than one server tick; the backlog must not grow indefinitely.
    const entity=new WorldEntity(4);entity.setPosition(pose(0,0));
    const expected:Position[]=[],reached:Position[]=[];
    let maxPending=0;
    for(let cycle=1;cycle<=3100;cycle++) {
        if(cycle<=3000&&(cycle-1)%30===0) {
            const p=pose(expected.length*128,(expected.length%2)*128);
            expected.push(p);entity.queuePosition(p);
        }
        const pending=entity.pendingPathStepCount;
        maxPending=Math.max(maxPending,pending);
        entity.interpolatePath(cycle,0);
        if(entity.pendingPathStepCount<pending)reached.push({...entity.position});
    }
    assert.deepEqual(reached,expected);
    assert.ok(maxPending<=4,`ordinary 600ms updates accumulated ${maxPending} pending poses`);
    assert.equal(entity.pendingPathStepCount,0);
}
