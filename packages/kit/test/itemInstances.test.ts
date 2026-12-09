// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit } from '../src/runtime';
test('instance issuance binds the player reference and preserves the opaque result',()=>{
    const calls:unknown[]=[];
    const id='0123456789abcdef0123456789abcdef';
    const kit=createKit({call(method,args){calls.push([method,args]);return id;}});
    assert.equal(kit.host.itemInstances.issue(kit.player(7)),id);
    assert.deepEqual(calls,[['itemInstances.issue',[{$player:7}]]]);
});
