// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {prepareNamedNpcSpawn} from '../src/worldTransactions';
import {worldTransactionFixture} from '../src/testing';
const spec={id:99,sourceKey:'test.round.1',x:10,y:20,level:0,worldViewId:-1,wanderRadius:0,respawn:false};
function fixture(){const f=worldTransactionFixture(),place=f.place;
    f.world.host.npcs.spawn=c=>{const n=place(c);Object.assign(n,{sourceKey:c.sourceKey});return n;};
    f.world.host.npcs.findBySource=(key,view,owner)=>[...f.npcs.values()].find(n=>n.sourceKey===key&&n.position.worldViewId===view&&n.ownerPlayerId===owner);
    return f;
}
for(const owner of [undefined,1])for(const reply of ['normal','empty','lost'])test(`named actor owner=${owner} resolves ${reply} publication`,()=>{
    const f=fixture(),spawn=f.world.host.npcs.spawn;
    f.world.host.npcs.spawn=c=>{const n=spawn(c);if(reply==='lost')throw Error('lost');return reply==='empty'?undefined:n;};
    const tx=prepareNamedNpcSpawn(f.world.host,{...spec,...(owner===undefined?{}:{ownerPlayerId:owner})});tx.commit();assert.equal(tx.current()?.ownerPlayerId,owner);assert.equal(f.npcs.size,1);tx.rollback();assert.equal(f.npcs.size,0);
});
test('an occupied name is never adopted or removed',()=>{const f=fixture(),n=f.world.host.npcs.spawn(spec);const tx=prepareNamedNpcSpawn(f.world.host,spec);assert.throws(()=>tx.commit());tx.rollback();assert.equal(f.npcs.get(n!.id),n);});
for(const change of ['walk','life','scope','name'])test(`named compensation preserves independent ${change}`,()=>{const f=fixture(),tx=prepareNamedNpcSpawn(f.world.host,spec);tx.commit();const n=tx.current()!;
    if(change==='walk')Object.assign(n.position,{x:11});if(change==='life')Object.assign(n,{interactionGeneration:5});if(change==='scope')Object.assign(n.position,{worldViewId:2});if(change==='name')Object.assign(n,{sourceKey:'other'});
    tx.rollback();assert.equal(f.npcs.size,1);
});
for(const mode of ['silent','lost'])test(`named cleanup verifies ${mode} removal`,()=>{const f=fixture(),tx=prepareNamedNpcSpawn(f.world.host,spec);tx.commit();const remove=f.world.host.npcs.remove;f.world.host.npcs.remove=id=>{if(mode==='silent')return false;remove(id);throw Error('lost');};if(mode==='silent')assert.throws(()=>tx.rollback());else tx.rollback();assert.equal(f.npcs.size,mode==='silent'?1:0);});
for(const bad of [{sourceKey:''},{sourceKey:'a\0b'},{sourceKey:undefined},{wanderRadius:-1},{worldViewId:undefined},{ownerPlayerId:0},{respawn:true},{lifetimeTicks:0}])test(`named actor validates ${JSON.stringify(bad)}`,()=>{const f=fixture();assert.throws(()=>prepareNamedNpcSpawn(f.world.host,{...spec,...bad}));assert.equal(f.npcs.size,0);});
