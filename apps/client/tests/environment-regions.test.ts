// @test-environment: unit
import assert from 'node:assert/strict';
import {environmentAt,resolveEnvironments} from '../render/EnvironmentRegions';
const base={sky:[20,40,60],fog:[30,50,70]};
const input={bounds:{x:100,y:200,width:4,height:5,level:1},sky:'#804020',tint:'#80ff40'};
const regions=resolveEnvironments([input],base);
const room=environmentAt(regions,100,200,1);
assert.equal(room,regions[0]);
assert.equal(environmentAt(regions,103.9,204.9,1),room);
for(const [x,y,l] of [[99,200,1],[104,200,1],[100,205,1],[100,200,0]])assert.equal(environmentAt(regions,x,y,l),regions[1]);
assert.ok(Math.abs(room.sky[0]-(128/255)**2)<1e-6);
assert.deepEqual(room.sky,room.fog,'fog follows tinted sky by default');
assert.deepEqual(Array.from(regions[1].tint),[1,1,1,1],'leaving a region restores neutral light');
assert.ok(Math.abs(regions[1].sky[0]-20/255)<1e-6);
assert.equal(input.sky,'#804020','resolving does not mutate authored data');
assert.equal(resolveEnvironments([{...input,music:'riverbank'}],base)[0].music,'riverbank','a region carries its music track');
assert.equal(regions[1].music,undefined,'outside every region the game default plays');
for(const invalid of [{...input,sky:'red'},{...input,tint:'#fff'},{...input,bounds:{...input.bounds,width:0}},{...input,bounds:{...input.bounds,x:NaN}}])assert.throws(()=>resolveEnvironments([invalid],base));
console.log('Environment regions: bounds, planes, colour multiplication and fallback pass');
