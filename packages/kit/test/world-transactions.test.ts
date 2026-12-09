// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareOwnedNpcPlacement, preparePlayerRelocation } from '../src/worldTransactions';
import { worldTransactionFixture } from '../src/testing';
const destination={x:100,y:200,level:2};
const actor={id:99,x:101,y:201,level:2,worldViewId:-1,ownerPlayerId:1,wanderRadius:0};

for(const response of ['normal','lost'] as const)test(`relocation confirms ${response} response and compensates only its move`,()=>{
  const f=worldTransactionFixture(),move=f.world.host.movement.teleport;
  if(response==='lost')f.world.host.movement.teleport=(...args)=>{move(...args);throw Error('lost response');};
  const tx=preparePlayerRelocation(f.player,f.world.host,destination);tx.validate?.();tx.commit();
  assert.deepEqual(f.player.position,{...destination,worldViewId:-1});tx.rollback();
  assert.deepEqual(f.player.position,{x:10,y:20,level:0,worldViewId:-1});tx.rollback();
});
for(const mode of ['silent','before','wrong'] as const)test(`relocation refuses ${mode} movement and restores its own partial application`,()=>{
  const f=worldTransactionFixture(),move=f.world.host.movement.teleport;let once=true;
  f.world.host.movement.teleport=(...args)=>{
    if(!once)return move(...args);once=false;
    if(mode==='before')throw Error('unavailable');if(mode==='wrong')move(args[0],999,999,2);
  };
  const tx=preparePlayerRelocation(f.player,f.world.host,destination);assert.throws(()=>tx.commit());tx.rollback();
  assert.deepEqual(f.player.position,{x:10,y:20,level:0,worldViewId:-1});
});
for(const change of ['walk','teleport','scope'] as const)test(`relocation refuses changed ${change} origin`,()=>{
  const f=worldTransactionFixture(),tx=preparePlayerRelocation(f.player,f.world.host,destination);
  if(change==='walk')Object.assign(f.player.position,{x:f.player.position.x+1});
  if(change==='teleport')f.player.movement.teleportGeneration++;
  if(change==='scope')f.player.position.worldViewId=8;
  const before={...f.player.position};assert.throws(()=>tx.validate?.());assert.throws(()=>tx.commit());tx.rollback();assert.deepEqual(f.player.position,before);
});
for(const change of ['walk','teleport','scope'] as const)test(`relocation rollback preserves independent ${change} after arrival`,()=>{
  const f=worldTransactionFixture(),tx=preparePlayerRelocation(f.player,f.world.host,destination);tx.commit();
  if(change==='walk')Object.assign(f.player.position,{x:f.player.position.x+1});
  if(change==='teleport')f.player.movement.teleportGeneration++;
  if(change==='scope')f.player.position.worldViewId=8;
  const before={...f.player.position};tx.rollback();assert.deepEqual(f.player.position,before);
});
test('unconfirmed relocation compensation throws',()=>{
  const f=worldTransactionFixture(),tx=preparePlayerRelocation(f.player,f.world.host,destination);tx.commit();
  f.world.host.movement.teleport=()=>{};assert.throws(()=>tx.rollback(),/restoration/);
});
for(const response of ['normal','lost','empty'] as const)test(`owned NPC confirms ${response} spawn response and removes only its actor on rollback`,()=>{
  const f=worldTransactionFixture(),spawn=f.world.host.npcs.spawn;
  if(response!=='normal')f.world.host.npcs.spawn=config=>{spawn(config);if(response==='lost')throw Error('lost response');return undefined;};
  const tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);tx.commit();assert.equal(f.npcs.size,1);tx.rollback();assert.equal(f.npcs.size,0);tx.rollback();
});
test('owned NPC adopts an existing exact actor without taking cleanup ownership',()=>{
  const f=worldTransactionFixture(),npc=f.place(actor),tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);
  tx.commit();assert.equal(f.npcs.size,1);tx.rollback();assert.equal(f.npcs.get(npc.id),npc);
});
for(const variant of [{ownerPlayerId:2},{id:100},{worldViewId:9},{x:102},{level:1}])test(`owned NPC leaves unrelated actor ${JSON.stringify(variant)} untouched`,()=>{
  const f=worldTransactionFixture(),npc=f.place({...actor,...variant}),tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);
  tx.commit();assert.equal(f.npcs.size,2);tx.rollback();assert.equal(f.npcs.size,1);assert.equal(f.npcs.get(npc.id),npc);
});
test('owned NPC refuses ambiguous pre-existing actors without deleting either',()=>{
  const f=worldTransactionFixture();f.place(actor);f.place(actor);const tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);
  assert.throws(()=>tx.commit(),/Ambiguous/);tx.rollback();assert.equal(f.npcs.size,2);
});
for(const mode of ['silent','before'] as const)test(`owned NPC rejects ${mode} spawn refusal`,()=>{
  const f=worldTransactionFixture();f.world.host.npcs.spawn=()=>{if(mode==='before')throw Error('unavailable');return undefined;};
  const tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);assert.throws(()=>tx.commit());tx.rollback();assert.equal(f.npcs.size,0);
});
test('owned NPC cleanup resolves a lost remove response',()=>{
  const f=worldTransactionFixture(),tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);tx.commit();
  f.world.host.npcs.remove=id=>{f.npcs.delete(id);throw Error('lost response');};tx.rollback();assert.equal(f.npcs.size,0);
});
test('owned NPC cleanup refusal is explicit and remains retryable',()=>{
  const f=worldTransactionFixture(),tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);tx.commit();
  f.world.host.npcs.remove=()=>false;assert.throws(()=>tx.rollback(),/cleanup/);assert.equal(f.npcs.size,1);
  f.world.host.npcs.remove=id=>f.npcs.delete(id);tx.rollback();assert.equal(f.npcs.size,0);
});
test('owned NPC cleanup preserves a replacement that reused the same ID',()=>{
  const f=worldTransactionFixture(),tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);tx.commit();
  const id=[...f.npcs.keys()][0],replacement=f.place(actor,id,2);tx.rollback();assert.equal(f.npcs.get(id),replacement);
});
test('owned NPC can resolve and compensate a lost spawn followed by a failed read',()=>{
  const f=worldTransactionFixture(),spawn=f.world.host.npcs.spawn,query=f.world.host.npcs.nearbyAt;let calls=0;
  f.world.host.npcs.spawn=config=>{spawn(config);throw Error('lost response');};
  f.world.host.npcs.nearbyAt=(...args)=>{if(++calls===2)throw Error('read unavailable');return query(...args);};
  const tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);assert.throws(()=>tx.commit());tx.rollback();assert.equal(f.npcs.size,0);
});
test('world transaction declarations reject malformed coordinates and ownership',()=>{
  const f=worldTransactionFixture();for(const bad of [{x:0.1},{y:Infinity},{level:-1}])assert.throws(()=>preparePlayerRelocation(f.player,f.world.host,{...destination,...bad}));
  for(const bad of [{ownerPlayerId:2},{worldViewId:undefined},{wanderRadius:1},{follower:{itemId:8}},{respawn:true}])assert.throws(()=>prepareOwnedNpcPlacement(f.player,f.world.host,{...actor,...bad}));
});

test('fake-host replacement takes effect after a method was read while the captured original stays callable',async()=>{
  const {createFakeWorld}=await import('../src/testing');const seen:string[]=[];
  const f=createFakeWorld({animation:{playerSeq:()=>seen.push('original')}}),p=f.player(1),original=f.host.animation.playerSeq;
  f.host.animation.playerSeq=(...args)=>{seen.push('replacement');original(...args);};
  f.host.animation.playerSeq(p,4);assert.deepEqual(seen,['replacement','original']);
});
test('fake-host deletion retires the cached implementation',async()=>{
  const {createFakeWorld}=await import('../src/testing');let count=0;
  const f=createFakeWorld({animation:{playerSeq:()=>count++}}),p=f.player(1);f.host.animation.playerSeq(p,4);
  Reflect.deleteProperty(f.host.animation,'playerSeq');f.host.animation.playerSeq(p,4);assert.equal(count,1);
});

test('owned NPC placement rejects an ID replacement during confirmation and preserves the replacement',()=>{
  const f=worldTransactionFixture(),query=f.world.host.npcs.nearbyAt;let calls=0;
  f.world.host.npcs.nearbyAt=(...args)=>{
    if(++calls===2){const id=[...f.npcs.keys()][0];f.place(actor,id,2);}return query(...args);
  };
  const tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);assert.throws(()=>tx.commit());tx.rollback();
  assert.equal(f.npcs.size,1);assert.equal([...f.npcs.values()][0].interactionGeneration,2);
});
test('relocation rejects exhausted generation before calling the host',()=>{
  const f=worldTransactionFixture();f.player.movement.teleportGeneration=Number.MAX_SAFE_INTEGER;
  assert.throws(()=>preparePlayerRelocation(f.player,f.world.host,destination));assert.equal(f.player.position.x,10);
});

test('owned NPC placement does not adopt a dying actor',()=>{
  const f=worldTransactionFixture(),dying=f.place(actor);Object.assign(dying.combat,{isDying:true});
  const tx=prepareOwnedNpcPlacement(f.player,f.world.host,actor);tx.commit();assert.equal(f.npcs.size,2);
  tx.rollback();assert.equal(f.npcs.size,1);assert.equal(f.npcs.get(dying.id),dying);
});

test('relocation receipts expose detached current ownership after commit and compensation',()=>{
  const f=worldTransactionFixture(),tx=preparePlayerRelocation(f.player,f.world.host,destination);
  assert.equal(tx.current(),undefined);tx.commit();const applied=tx.current()!;
  assert.deepEqual(applied,{...destination,worldViewId:-1,teleportGeneration:1,phase:'applied'});
  (applied as any).x=999;assert.equal(tx.current()!.x,100);tx.rollback();
  assert.deepEqual(tx.current(),{x:10,y:20,level:0,worldViewId:-1,teleportGeneration:2,phase:'restored'});
  tx.rollback();assert.equal(tx.current()!.teleportGeneration,2);
});
for(const phase of ['applied','restored'])for(const change of ['session','replacement','teleport','walk','scene'])test(`${phase} receipt rejects unrelated ${change}`,()=>{
  const f=worldTransactionFixture(),tx=preparePlayerRelocation(f.player,f.world.host,destination);tx.commit();if(phase==='restored')tx.rollback();
  if(change==='session')Object.assign(f.player,{sessionIdentity:'replacement'});
  if(change==='replacement')f.world.host.world.player=()=>undefined;
  if(change==='teleport')f.player.movement.teleportGeneration++;
  if(change==='walk')Object.assign(f.player.position,{x:f.player.position.x+1});
  if(change==='scene')f.player.position.worldViewId=10;
  const before={...f.player.position};assert.equal(tx.current(),undefined);tx.rollback();assert.deepEqual(f.player.position,before);
});
test('relocation refuses a new player session even at the captured origin',()=>{
  const f=worldTransactionFixture(),tx=preparePlayerRelocation(f.player,f.world.host,destination);
  Object.assign(f.player,{sessionIdentity:'replacement'});assert.throws(()=>tx.commit());assert.equal(tx.current(),undefined);assert.equal(f.player.position.x,10);
});
test('a lost compensation reply still yields a verified restored receipt',()=>{
  const f=worldTransactionFixture(),tx=preparePlayerRelocation(f.player,f.world.host,destination);tx.commit();
  const move=f.world.host.movement.teleport;f.world.host.movement.teleport=(...a)=>{move(...a);throw Error('lost');};tx.rollback();assert.equal(tx.current()!.phase,'restored');
});
