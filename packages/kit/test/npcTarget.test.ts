// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isNpcTarget} from '../src/npcTarget';
const target={npcId:1,npcTypeId:0,npcGeneration:0,level:0,worldViewId:-1};
test('NPC type zero is valid while a live NPC identity remains positive',()=>{
    assert.equal(isNpcTarget(target),true);
    assert.equal(isNpcTarget({...target,npcId:0}),false);
    assert.equal(isNpcTarget({...target,npcTypeId:-1}),false);
    assert.equal(isNpcTarget({...target,npcTypeId:1.5}),false);
});
