// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';

test('venom protection uses the native clock and reports whether the deadline extended',()=>{
    const calls:unknown[]=[];
    const kit=createKit({call:(method,args)=>{calls.push([method,args]);return calls.length===1;}});
    assert.equal(kit.player(8).combat.protectVenom(12),true);
    assert.equal(kit.player(8).combat.protectVenom(3),false);
    assert.deepEqual(calls,[['player.combat.protectVenom',[8,12]],['player.combat.protectVenom',[8,3]]]);
});

test('application prevention transports selected kinds separately from immunity',()=>{
    const calls:unknown[]=[];const kit=createKit({call:(method,args)=>{calls.push([method,args]);return true;}});
    assert.equal(kit.player(3).combat.preventStatusApplications(['poison','venom'],30),true);
    assert.deepEqual(calls,[['player.combat.preventStatusApplications',[3,['poison','venom'],30]]]);
});
