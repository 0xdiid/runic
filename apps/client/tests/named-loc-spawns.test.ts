// @test-environment: unit
import assert from 'node:assert/strict';
import { onLocChange } from '../render/render/locs';
import { onZoneReset } from '../render/render/locs2';

for (const instanceActive of [false,true]) {
    const rebuilt:string[]=[];
    const host={
        instanceActive,instanceBaseX:3200,instanceBaseY:3200,instanceNeedsRebuild:false,
        osrsClient:{locTypeLoader:{load:()=>({})}},
        locSpawns:new Map(),locOverrides:new Map(),addedLocs:new Map(),
        gamemodeWorldLocSpawnKeys:new Set(),gamemodeWorldLocOverrideKeys:new Set(),
        pendingLocUpdates:new Set(),pendingDoorLocUpdates:new Set(),pendingLocGeometryUpdates:new Set(),
        getLocIdsAtTileAllLevels:()=>[],scheduleLocGeometryUpdate(){},scheduleInstanceLocRebuild(){},
        scheduleLocReload(x:number,y:number){rebuilt.push(`${x},${y}`);},
    } as unknown as Parameters<typeof onLocChange>[0];
    const at={x:3224,y:3220}, to={x:3300,y:3220};
    const spawn=(sourceKey:string)=>onLocChange(host,0,100,at,0,{sourceKey,newShape:10,newRotation:2});
    spawn('one');spawn('two');spawn('one');
    assert.equal(host.locSpawns.size,2,'same ID/shape/orientation must not collapse roots');
    const first=[...host.locSpawns.entries()].find(([,v])=>v.sourceKey==='one')!;
    const second=[...host.locSpawns.entries()].find(([,v])=>v.sourceKey==='two')!;
    onLocChange(host,100,101,at,0,{sourceKey:'one',newTile:to});
    assert.equal(host.locSpawns.get(first[0])?.moveToX,to.x);
    assert.equal(host.locSpawns.get(first[0])?.rotation,2);
    assert.equal(host.locSpawns.get(second[0])?.id,100);
    rebuilt.length=0;
    onLocChange(host,0,0,at,0,{sourceKey:'one'});
    assert.equal(host.locSpawns.size,1);
    assert.ok(rebuilt.includes('51,50'),'root-addressed removal rebuilds the prior destination');
    spawn('one');onLocChange(host,100,101,at,0,{sourceKey:'one',newTile:to});
    onZoneReset(host,to.x>>3,to.y>>3,0);
    assert.equal(host.locSpawns.size,1,'destination reset retires only the arriving root');
    assert.equal(host.locSpawns.get(second[0])?.id,100);
    // Unnamed legacy spawns retain their tile slot and support movement.
    onLocChange(host,0,200,at,0,{newRotation:3});
    onLocChange(host,200,201,at,0,{newTile:to});
    assert.equal(host.locSpawns.get('3224,3220,0')?.moveToX,to.x);
    onLocChange(host,201,0,to,0);
    assert.equal(host.locSpawns.size,1);
}
console.log('Named and legacy spawn lifecycles retain independent roots through moves and resets');
