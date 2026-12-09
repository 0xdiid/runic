// @test-environment: unit
import assert from 'node:assert/strict';
import { Scene } from '../rs/scene/Scene';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';
import { getSceneLocs } from '../render/loc/SceneLocs';
import { SceneBuffer } from '../render/buffer/SceneBuffer';
import { LocAnimated } from '../render/loc/LocAnimated';
import { SeqType } from '../rs/config/seqtype/SeqType';

const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
    locOverrides: new Map(),
    locTypeLoader: {load: () => ({sizeX:1,sizeY:1,seqId:123,seqRandomStart:false,
        isInteractive:1,clipType:0,contourGroundType:0})},
});
const scene=new Scene(4,16,16);
for (const shape of [0,4,22,10]) {
    for (const name of ['one','two']) {
        builder.setLocOverride(4,5,1,-1,100,undefined,undefined,undefined,123,false,shape,1,`${shape}:${name}`,100);
        builder.addLoc(scene,1,4,5,100,shape,1,undefined,LocLoadType.NO_MODELS,
            undefined,undefined,`${shape}:${name}`);
    }
}
// Also retain the distinction between an unnamed cache object and authored sources.
builder.addLoc(scene,1,4,5,100,10,1,undefined,LocLoadType.NO_MODELS);
scene.tileRenderFlags[1][4][5]=2;
scene.applyBridgeLinks();
const sources=getSceneLocs(builder.locTypeLoader,scene,0,1,16).locEntities;
assert.equal(sources.length,9);
const buffer=new SceneBuffer({} as ConstructorParameters<typeof SceneBuffer>[0],new Map(),0);
const workerData=buffer.addLocAnimatedGroups([{locs:sources,anim:{frames:[],framesAlpha:undefined}}]);
const transferred=structuredClone(workerData);
const sequence={id:123,frameStep:-1} as SeqType;
const animations=transferred.map(data=>LocAnimated.fromData(data,sequence,500));
for (const shape of [0,4,22,10]) {
    const first=animations.find(a=>a.sourceKey===`${shape}:one`)!;
    const second=animations.find(a=>a.sourceKey===`${shape}:two`)!;
    assert(first && second,'both identical siblings reach live animation objects');
    assert.equal(first.shape,shape);
    assert.equal(second.shape,shape);
    assert.equal(first.id,100);
    assert.equal(first.rotation,1);
    assert.equal(first.level,1,'bridge preserves original render plane');
    assert.notEqual(first.drawRangeIndex,second.drawRangeIndex);
    first.frame=7;
    first.cycleStart=480;
    assert.equal(second.frame,0,'sibling timelines remain independent');
    assert.equal(second.cycleStart,99,'request start survives scene/buffer/worker transfer');
}
assert.equal(animations.filter(a=>a.sourceKey===undefined).length,1);
assert.deepEqual(animations.map(a=>a.drawRangeInteractIndex),workerData.map(d=>d.drawRangeInteractIndex));
assert.deepEqual(animations.map(a=>a.sourceKey),sources.map(s=>s.sceneLoc.sourceKey));
console.log('Animated sources retain shape and name through scene extraction, worker transfer and live construction');

// A rebuild at any cycle agrees with uninterrupted playback, including loop tails.
const frameLoader = {} as Parameters<LocAnimated['update']>[0];
for (const skeletal of [false,true]) {
    for (const step of [-1,2]) {
        const seq:SeqType=Object.assign(Object.create(SeqType.prototype),{
            id:123,frameIds:[0,1,2],frameLengths:[3,5,7],frameStep:step,
            skeletalId:skeletal?1:-1,skeletalStart:0,skeletalEnd:15,
        });
        const data=transferred.find(data=>data.sourceKey==='10:one')!;
        const running=LocAnimated.fromData(data,seq,100);
        for(let cycle=100;cycle<=1000;cycle++) {
            running.update(frameLoader,cycle);
            if([100,103,114,115,116,200,999,1000].includes(cycle)) {
                const rebuilt=LocAnimated.fromData(structuredClone(data),seq,cycle);
                rebuilt.update(frameLoader,cycle);
                assert.equal(rebuilt.frame,running.frame,`rebuild frame at ${cycle}, skeletal=${skeletal}, step=${step}`);
                assert.equal(rebuilt.seqType!==undefined,running.seqType!==undefined,'finished one-shots stay finished');
            }
        }
        const restarted=LocAnimated.fromData({...data,seqStartCycle:1000},seq,1000);
        assert.equal(restarted.cycleStart,999,'a new request of the same sequence starts anew');
        assert(restarted.seqType);
    }
}

const zeroLengthSeq:SeqType=Object.assign(Object.create(SeqType.prototype),{
    id:123,frameIds:[0,1,2],frameLengths:[0,0,0],frameStep:3,skeletalId:-1,
});
const longLived=LocAnimated.fromData(transferred[0],zeroLengthSeq,1_000_000_000);
longLived.update(frameLoader,1_000_000_000);
assert(longLived.frame>=0 && longLived.frame<3,'zero-duration looping frames make bounded progress during catch-up');
