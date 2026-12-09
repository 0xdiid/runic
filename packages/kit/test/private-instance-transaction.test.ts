// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { InstanceHandle } from '../src/index';
import { preparePrivateInstanceEntry } from '../src/worldTransactions';
import { worldTransactionFixture } from '../src/testing';
const spec={destination:{x:100,y:200,level:1},templateChunks:[],exit:{x:10,y:20,level:0},travelKind:'teleport' as const};
function fixture(){
 const f=worldTransactionFixture();let handle:InstanceHandle|undefined;
 f.world.host.instances.get=()=>handle;
 f.world.host.instances.create=(_p,s)=>{handle={playerId:1,worldViewId:50,baseX:48,baseY:152,exit:s.exit};Object.assign(f.player.position,{...s.destination,worldViewId:50});f.player.movement.teleportGeneration++;return handle;};
 f.world.host.instances.dispose=(_p,to)=>{handle=undefined;Object.assign(f.player.position,{...(to??spec.exit),worldViewId:-1});f.player.movement.teleportGeneration++;return true;};
 return {...f,replace:(value:InstanceHandle|undefined)=>{handle=value;}};
}
for(const response of ['normal','lost','empty'])test(`private instance ${response} entry is read back and compensated`,()=>{
 const f=fixture(),create=f.world.host.instances.create;if(response!=='normal')f.world.host.instances.create=(...args)=>{create(...args);if(response==='lost')throw Error('lost');return undefined;};
 const tx=preparePrivateInstanceEntry(f.player,f.world.host,spec);tx.validate?.();tx.commit();assert.equal(f.player.position.worldViewId,50);tx.rollback();assert.deepEqual(f.player.position,{x:10,y:20,level:0,worldViewId:-1});assert.equal(f.world.host.instances.get(1),undefined);tx.rollback();
});
for(const mode of ['refused','throws','wrong tile'])test(`private instance rejects ${mode}`,()=>{
 const f=fixture(),create=f.world.host.instances.create;f.world.host.instances.create=(...args)=>{if(mode==='throws')throw Error('refused');if(mode==='wrong tile'){const h=create(...args);Object.assign(f.player.position,{x:101});return h;}return undefined;};
 const tx=preparePrivateInstanceEntry(f.player,f.world.host,spec);assert.throws(()=>tx.commit());tx.rollback();assert.deepEqual(f.player.position,{x:10,y:20,level:0,worldViewId:-1});
});
for(const mode of ['walk','session','teleport','existing'])test(`private instance rejects changed ${mode} origin`,()=>{
 const f=fixture(),tx=preparePrivateInstanceEntry(f.player,f.world.host,spec);
 if(mode==='walk')Object.assign(f.player.position,{x:11});if(mode==='session')Object.assign(f.player,{sessionIdentity:'new'});if(mode==='teleport')f.player.movement.teleportGeneration++;if(mode==='existing')f.replace({playerId:1,worldViewId:60,baseX:48,baseY:152});
 assert.throws(()=>tx.commit());assert.throws(()=>tx.validate?.());
});
for(const mode of ['walk','session','teleport','replacement'])test(`private instance rollback preserves subsequent ${mode}`,()=>{
 const f=fixture(),tx=preparePrivateInstanceEntry(f.player,f.world.host,spec);tx.commit();
 if(mode==='walk')Object.assign(f.player.position,{x:101});if(mode==='session')Object.assign(f.player,{sessionIdentity:'new'});if(mode==='teleport')f.player.movement.teleportGeneration++;if(mode==='replacement')f.replace({playerId:1,worldViewId:51,baseX:48,baseY:152});
 const before={...f.player.position};tx.rollback();assert.deepEqual(f.player.position,before);assert.ok(f.world.host.instances.get(1));
});
test('private instance refuses unconfirmed compensation and an existing source instance',()=>{
 const f=fixture(),tx=preparePrivateInstanceEntry(f.player,f.world.host,spec);tx.commit();f.world.host.instances.dispose=()=>false;assert.throws(()=>tx.rollback(),/restoration/);assert.throws(()=>preparePrivateInstanceEntry(f.player,f.world.host,spec));
});
