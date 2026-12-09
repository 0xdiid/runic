// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {WorldMarkers,projectMarkerPoint} from '../game/markers/WorldMarkers';
import {readWorldMarker} from '@runic/protocol/worldMarkers';
const marker={x:100,y:200,level:0,worldViewId:-1,height:192,archiveId:441,frame:0,blinkCycles:10,expiresTick:50};
test('private marker streams replace and clear individual names without leaking across connections or scenes',()=>{
    assert.ok(readWorldMarker({...marker,x:-100,y:50000}),'marker coordinates use the engine integer range, without a game map bound');
    const a=new WorldMarkers(),b=new WorldMarkers();a.receive({key:'course.goal',marker});a.receive({key:'quest.target',marker:{...marker,x:300}});
    assert.equal(b.visible(10,-1,0).length,0);assert.equal(a.visible(10,1,0).length,0);assert.equal(a.visible(10,-1,1).length,0);
    a.receive({key:'course.goal',marker:{...marker,x:110}});assert.deepEqual(a.visible(10,-1,0).map(m=>m.x),[110,300]);
    a.receive({key:'course.goal'});assert.deepEqual(a.visible(10,-1,0).map(m=>m.key),['quest.target']);a.clear();assert.deepEqual(a.visible(10,-1,0),[]);
});
test('blink uses client cycles, expiry uses server ticks even while another scene is shown',()=>{
    const a=new WorldMarkers();a.receive({key:'course.goal',marker});assert.equal(a.visible(10,-1,0,9).length,1);assert.equal(a.visible(10,-1,0,10).length,0);assert.equal(a.visible(10,-1,0,20).length,1);
    a.visible(50,99,3);assert.equal(a.visible(49,-1,0).length,0);
});
test('malformed replacement preserves the last valid marker and the connection caps live names',()=>{
    const a=new WorldMarkers();a.receive({key:'a',marker});
    for(const patch of [{x:NaN},{worldViewId:-2},{height:-1},{blinkCycles:0.5},{frame:65536},{expiresTick:Infinity}]){assert.equal(readWorldMarker({...marker,...patch}),undefined);a.receive({key:'a',marker:{...marker,...patch}});}
    assert.equal(a.visible(1,-1,0).length,1);for(let i=0;i<40;i++)a.receive({key:`b${i}`,marker});assert.equal(a.visible(1,-1,0).length,32);
    a.receive({key:'a',marker:{...marker,x:101}});assert.equal(a.visible(1,-1,0)[0].x,101);
});
test('projection rejects behind-camera, near/far-plane, off-screen and invalid positions',()=>{
    assert.deepEqual(projectMarkerPoint([0,0,0,1],800,600),{x:400,y:300});
    for(const p of [[0,0,0,-1],[0,0,0,0],[2,0,0,1],[0,2,0,1],[0,0,2,1],[NaN,0,0,1]])assert.equal(projectMarkerPoint(p,800,600),undefined);
});
