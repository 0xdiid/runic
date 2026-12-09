// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareOwnedNpcSpawn } from '../src/worldTransactions';
import { worldTransactionFixture } from '../src/testing';
const spec={id:99,x:10,y:20,level:0,worldViewId:-1,ownerPlayerId:1,wanderRadius:2,lifetimeTicks:50,respawn:false};
for(const reply of ['normal','lost','empty'])test(`fresh timed actor resolves ${reply} reply without adopting a prior actor`,()=>{
 const f=worldTransactionFixture(),old=f.place(spec),spawn=f.world.host.npcs.spawn;
 if(reply!=='normal')f.world.host.npcs.spawn=c=>{spawn(c);if(reply==='lost')throw Error('lost');return undefined;};
 const tx=prepareOwnedNpcSpawn(f.player,f.world.host,spec);tx.commit();assert.equal(f.npcs.size,2);assert.notEqual(tx.current()?.id,old.id);
 const born=tx.current()!;Object.assign(born.position,{x:11});assert.equal(tx.current(),born);Object.assign(born.position,{x:10});
 tx.rollback();assert.equal(f.npcs.size,1);assert.equal(f.npcs.get(old.id),old);tx.rollback();
});
for(const reply of ['refused','throw'])test(`fresh actor ${reply} cannot adopt a pre-existing match`,()=>{
 const f=worldTransactionFixture(),old=f.place(spec);f.world.host.npcs.spawn=()=>{if(reply==='throw')throw Error('refused');return undefined;};
 const tx=prepareOwnedNpcSpawn(f.player,f.world.host,spec);assert.throws(()=>tx.commit());tx.rollback();assert.equal(tx.current(),undefined);assert.equal(f.npcs.get(old.id),old);
});
for(const change of ['walk','generation','scope','replacement'])test(`fresh actor rollback preserves independent ${change}`,()=>{
 const f=worldTransactionFixture(),tx=prepareOwnedNpcSpawn(f.player,f.world.host,spec);tx.commit();const n=tx.current()!;
 if(change==='walk')Object.assign(n.position,{x:11});if(change==='generation')Object.assign(n,{interactionGeneration:3});
 if(change==='scope')Object.assign(n.position,{worldViewId:4});if(change==='replacement')f.place(spec,n.id,2);
 tx.rollback();assert.equal(f.npcs.size,1);
});
test('fresh actor rollback verifies refused and lost removal responses',()=>{
 const f=worldTransactionFixture(),tx=prepareOwnedNpcSpawn(f.player,f.world.host,spec);tx.commit();
 const remove=f.world.host.npcs.remove;f.world.host.npcs.remove=()=>false;assert.throws(()=>tx.rollback(),/cleanup/);assert.ok(tx.current());
 f.world.host.npcs.remove=id=>{remove(id);throw Error('lost');};tx.rollback();assert.equal(f.npcs.size,0);
});
test('ambiguous unacknowledged fresh actors refuse both commit and unsafe compensation',()=>{
 const f=worldTransactionFixture();f.world.host.npcs.spawn=c=>{f.place(c);f.place(c);return undefined;};
 const tx=prepareOwnedNpcSpawn(f.player,f.world.host,spec);assert.throws(()=>tx.commit());assert.throws(()=>tx.rollback(),/identify/);
});
test('a fresh participant cannot be committed twice',()=>{const f=worldTransactionFixture(),tx=prepareOwnedNpcSpawn(f.player,f.world.host,spec);tx.commit();assert.throws(()=>tx.commit());assert.equal(f.npcs.size,1);});
for(const bad of [{ownerPlayerId:2},{wanderRadius:-1},{lifetimeTicks:0},{respawn:true},{follower:{itemId:1}},{worldViewId:undefined}])test(`fresh actor rejects ${JSON.stringify(bad)}`,()=>{
 const f=worldTransactionFixture();assert.throws(()=>prepareOwnedNpcSpawn(f.player,f.world.host,{...spec,...bad}));assert.equal(f.npcs.size,0);
});
test('fresh actor without a host lifetime remains content-owned and rollback-safe',()=>{
 const f=worldTransactionFixture(),{lifetimeTicks:_,...untimed}=spec;
 const old=f.place(untimed),tx=prepareOwnedNpcSpawn(f.player,f.world.host,untimed);tx.commit();
 assert.notEqual(tx.current()?.id,old.id);tx.rollback();assert.equal(f.npcs.size,1);assert.equal(f.npcs.get(old.id),old);
});
