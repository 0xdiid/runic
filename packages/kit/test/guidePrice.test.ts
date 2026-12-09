// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';
test('guide price preserves strict source selection across the host boundary',()=>{
 const calls:unknown[]=[];const kit=createKit({call(method,args){calls.push({method,args});return args[1]?null:40000;}});
 assert.equal(kit.host.data.guidePrice(1511),40000);
 assert.equal(kit.host.data.guidePrice(1511,{allowFallback:false}),undefined);
 assert.deepEqual(calls,[{method:'data.guidePrice',args:[1511]},{method:'data.guidePrice',args:[1511,{allowFallback:false}]}]);
});
