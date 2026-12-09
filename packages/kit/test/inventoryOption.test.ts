// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';

test('inventory option requests retain the selected entry and encode its player',()=>{
    const calls:unknown[]=[];
    const kit=createKit({call:(method,args)=>{calls.push([method,args]);return true;}});
    const selected={slot:4,itemId:179,quantity:1,state:{version:1 as const,charges:7}};
    assert.equal(kit.host.inventory.invokeOption(kit.player(8),selected,'Drink'),true);
    assert.deepEqual(calls,[['inventory.invokeOption',[{$player:8},selected,'Drink']]]);
});
test('an inventory request reports refusal rather than implying consumption',()=>{
    const kit=createKit({call:()=>false});
    assert.equal(kit.host.inventory.invokeOption(kit.player(8),{slot:4,itemId:179,quantity:1},'Drink'),false);
});
