// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { npcDisposalQueue } from '../src/npcDisposal';
import { worldTransactionFixture } from '../src/testing';

function fixture(){
  const f=worldTransactionFixture();
  const config={id:100,x:10,y:20,level:0,worldViewId:-1,ownerPlayerId:f.player.id,wanderRadius:0};
  const first=f.place(config),second=f.place({...config,id:101});
  return {...f,config,first,second,queue:()=>npcDisposalQueue(f.world.host,'fixture')};
}
test('failed removal does not block peers, and a fresh queue retries persisted receipts',()=>{
  const f=fixture(),remove=f.world.host.npcs.remove;
  f.world.host.npcs.remove=id=>{if(id===f.first.id)throw Error('release refused');return remove(id);};
  f.queue().enqueue([f.first,f.second]);
  assert.equal(f.queue().flush(),1);assert.equal(f.npcs.has(f.second.id),false);
  f.world.host.npcs.remove=remove;
  assert.equal(f.queue().flush(),0);assert.equal(f.npcs.has(f.first.id),false);
});
test('lost removal reply is confirmed without removing a replacement identity',()=>{
  const f=fixture(),remove=f.world.host.npcs.remove;
  f.queue().enqueue([f.first]);
  f.world.host.npcs.remove=id=>{remove(id);f.place(f.config,id,2);throw Error('lost response');};
  assert.equal(f.queue().flush(),0);assert.equal(f.npcs.get(f.first.id)?.interactionGeneration,2);
  assert.equal(f.queue().flush(),0);assert.equal(f.npcs.has(f.first.id),true);
});
for(const change of ['generation','owner','world','type'] as const)test(`superseded ${change} cancels a pending disposal`,()=>{
  const f=fixture();f.queue().enqueue([f.first]);
  if(change==='generation')Object.assign(f.first,{interactionGeneration:2});
  if(change==='owner')Object.assign(f.first,{ownerPlayerId:2});
  if(change==='world')Object.assign(f.first.position,{worldViewId:9});
  if(change==='type')Object.assign(f.first,{typeId:102});
  let removals=0;f.world.host.npcs.remove=()=>{removals++;return true;};
  assert.equal(f.queue().flush(),0);assert.equal(removals,0);assert.equal(f.npcs.has(f.first.id),true);
});
test('lost receipt write is verified before release; refused registration cannot delete',()=>{
  const f=fixture(),set=f.world.host.world.state.set;
  f.world.host.world.state.set=(key,value)=>{set(key,value);throw Error('lost write reply');};
  f.queue().enqueue([f.first]);assert.equal(f.queue().flush(),0);
  assert.equal(f.npcs.has(f.first.id),false);
  f.world.host.world.state.set=()=>{throw Error('store refused');};
  assert.throws(()=>f.queue().enqueue([f.second]),/not confirmed/);
  assert.equal(f.npcs.has(f.second.id),true);
});
test('malformed receipts refuse, and an empty queue needs no state write',()=>{
  const f=fixture();let writes=0;const set=f.world.host.world.state.set;
  f.world.host.world.state.set=(key,value)=>{writes++;set(key,value);};
  assert.equal(f.queue().flush(),0);assert.equal(writes,0);
  set('runic.npcDisposal.fixture',[{id:1}]);
  assert.throws(()=>f.queue().flush(),/Invalid/);
});

test('publication during removal survives the current flush',()=>{
  const f=fixture(),remove=f.world.host.npcs.remove;let publish=true;
  f.queue().enqueue([f.first]);
  f.world.host.npcs.remove=id=>{if(publish){publish=false;f.queue().enqueue([f.second]);}return remove(id);};
  assert.equal(f.queue().flush(),1);assert.equal(f.npcs.has(f.second.id),true);
  assert.equal(f.queue().flush(),0);assert.equal(f.npcs.has(f.second.id),false);
});
test('a confirmed adoption cancels a refused removal without restoring its receipt',()=>{
  const f=fixture();f.queue().enqueue([f.first]);
  f.world.host.npcs.remove=()=>{f.queue().cancel(f.first);return false;};
  assert.equal(f.queue().flush(),0);assert.equal(f.npcs.has(f.first.id),true);
  f.world.host.npcs.remove=()=>{throw Error('must not retry an adopted actor');};
  assert.equal(f.queue().flush(),0);
});

test('shared actors require explicit capture and preserve the no-owner identity in receipts',()=>{
  const f=fixture(),shared=f.place({...f.config,ownerPlayerId:undefined});
  assert.throws(()=>f.queue().enqueue([shared]),/Invalid owned/);
  assert.throws(()=>f.queue().enqueueShared([f.first]),/Invalid shared/);
  f.queue().enqueueShared([shared]);
  const receipts=f.world.host.world.state.get('runic.npcDisposal.fixture') as {owner:number|null}[];
  assert.equal(receipts[0].owner,null);
  assert.equal(f.queue().flush(),0);
  assert.equal(f.npcs.has(shared.id),false);
  assert.equal(f.npcs.has(f.first.id),true);
});

for(const change of ['generation','owner','world','type'] as const)test(`shared disposal cannot cross changed ${change}`,()=>{
  const f=fixture(),shared=f.place({...f.config,ownerPlayerId:undefined});
  f.queue().enqueueShared([shared]);
  f.world.host.npcs.remove=()=>false;
  assert.equal(f.queue().flush(),1);
  if(change==='generation')Object.assign(shared,{interactionGeneration:2});
  if(change==='owner')Object.assign(shared,{ownerPlayerId:f.player.id});
  if(change==='world')Object.assign(shared.position,{worldViewId:7});
  if(change==='type')Object.assign(shared,{typeId:102});
  let removals=0;f.world.host.npcs.remove=()=>{removals++;return true;};
  assert.equal(f.queue().flush(),0);assert.equal(removals,0);assert.equal(f.npcs.has(shared.id),true);
});

test('shared receipts honor adoption and publication during a lost removal reply',()=>{
  const f=fixture(),first=f.place({...f.config,ownerPlayerId:undefined}),second=f.place({...f.config,ownerPlayerId:undefined});
  f.queue().enqueueShared([first]);
  f.world.host.npcs.remove=()=>{f.queue().cancel(first);f.queue().enqueueShared([second]);throw Error('lost reply');};
  assert.equal(f.queue().flush(),1);
  f.world.host.npcs.remove=id=>f.npcs.delete(id);
  assert.equal(f.queue().flush(),0);
  assert.equal(f.npcs.has(first.id),true);
  assert.equal(f.npcs.has(second.id),false);
});
test('optional death preservation retires disposal receipts without cancelling native loot or despawn',()=>{
 for(const processed of [true,false]){const f=fixture();Object.assign(f.first.combat,{isDying:processed});Object.assign(f.first,{hp:{current:()=>0}});f.queue().enqueue([f.first]);assert.equal(f.queue().flush({preserveDeaths:true}),0);assert.equal(f.npcs.get(f.first.id),f.first);assert.equal(f.queue().flush(),0);assert.equal(f.npcs.get(f.first.id),f.first);}
});
