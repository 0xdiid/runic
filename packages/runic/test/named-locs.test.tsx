// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useState } from 'react';
import { getRunicRoot, namedLoc, temporaryLoc } from '../src';
import type { Json, LocationCommit, LocationEdit } from '@runic/kit';
import { createFakeWorld } from '@runic/kit/testing';

function fixture() {
  const state=new Map<string,Json>();
  const geometry=new Map<string,LocationEdit>();let reject=false, loseReply=false, visible=true;
  const world=createFakeWorld({world:{state:{get:(key:string)=>state.get(key)}},locs:{livePlacement:(_player:unknown,_tile:unknown,_level:unknown,_id:unknown,sourceKey:string)=>visible?({identity:`live:${sourceKey}`}):undefined,commitChanges:(transaction:LocationCommit)=>{
    for(const entry of transaction.state ?? []) assert.deepEqual(state.get(entry.key),entry.expected.kind==='missing'?undefined:entry.expected.value);
    if(reject) throw Error('batch refused');
    for(const edit of transaction.changes) {
      const key=JSON.stringify([transaction.worldViewId,edit.level,edit.sourceKey]);
      if(edit.newId===0) geometry.delete(key);else geometry.set(key,structuredClone(edit));
    }
    for(const entry of transaction.state ?? []) {
      if(entry.next?.kind==='value')state.set(entry.key,structuredClone(entry.next.value));
      else if(entry.next?.kind==='missing')state.delete(entry.key);
    }
    if(loseReply) { loseReply=false; throw Error('lost commit reply'); }
  }}});
  return {world,state,geometry,replaceSource:()=>{visible=false;},refuse:(value:boolean)=>{reject=value;},loseNextReply:()=>{loseReply=true;}};
}
const at={x:3224,y:3220,level:0};

test('shared JSX locations retain independent named ownership and scoped cleanup',()=>{
  const {world,geometry}=fixture();const root=getRunicRoot(world.registry,world.host);
  try {
    const first=root.mountWorld(<loc sourceKey="one" id={100} at={at} shape={10} worldView={4001} />);
    const second=root.mountWorld(<loc sourceKey="two" id={100} at={at} shape={10} worldView={4001} />);
    assert.equal(geometry.size,2);
    first();assert.equal(geometry.size,1);
    assert.equal([...geometry.values()][0].sourceKey,'two');
    second();assert.equal(geometry.size,0);
    assert.equal(world.callsTo('locs.emitChange').length,0);
    assert.ok(world.callsTo('locs.commitChanges').every(args=>args[0].worldViewId===4001));
  } finally {root.unmount();}
});

test('newer named ownership survives stale cleanup and restored tombstones',()=>{
  const {world,state,geometry}=fixture();
  const first=namedLoc(world.host,{sourceKey:'one',id:100,at});
  const second=namedLoc(world.host,{sourceKey:'one',id:101,at:{...at,x:3300}});
  assert.equal(first(),false);assert.equal([...geometry.values()][0].newId,101);
  assert.equal(second(),true);assert.equal(second(),false);
  for(const [key,value] of state)state.set(key,JSON.parse(JSON.stringify(value)));
  const third=namedLoc(world.host,{sourceKey:'one',id:102,at});
  assert.equal(second(),false);assert.equal([...geometry.values()][0].newId,102);
  assert.equal(third(),true);
});

test('native refusal publishes neither named geometry nor ownership and cleanup can retry',()=>{
  const {world,state,geometry,refuse}=fixture();refuse(true);
  assert.throws(()=>namedLoc(world.host,{sourceKey:'one',id:100,at}),/batch refused/);
  assert.equal(state.size,0);assert.equal(geometry.size,0);
  refuse(false);const remove=namedLoc(world.host,{sourceKey:'one',id:100,at});
  refuse(true);assert.throws(remove,/batch refused/);assert.equal(geometry.size,1);
  refuse(false);assert.equal(remove(),true);assert.equal(geometry.size,0);
});

test('duplicate mounted names cannot overwrite an existing declaration',()=>{
  const {world,geometry}=fixture();const root=getRunicRoot(world.registry,world.host);
  try {
    root.mountWorld(<loc sourceKey="one" id={100} at={at} />);
    root.mountWorld(<loc sourceKey="one" id={101} at={at} />);
    assert.equal(world.callsTo('locs.commitChanges').length,1);
    assert.equal([...geometry.values()][0].newId,100);
  } finally {root.unmount();}
});

test('world reattachment reclaims saved generations before subsequent cleanup',()=>{
  const {world,state,geometry}=fixture();
  const remove=namedLoc(world.host,{sourceKey:'one',id:100,at});
  const key=[...state.keys()][0];state.set(key,{generation:8,active:true});
  world.events.emit('world:reattach',{});
  assert.deepEqual(state.get(key),{generation:9,active:true});
  assert.equal(remove(),true);assert.equal(geometry.size,0);
  world.events.emit('world:reattach',{});
  assert.equal(geometry.size,0,'retired declarations unsubscribe from epoch recovery');
});


test('changing a named JSX placement retires its prior world and preserves its sibling',()=>{
  const {world,geometry}=fixture();const root=getRunicRoot(world.registry,world.host);
  let move!:()=>void;
  function Moving() {
    const [moved,setMoved]=useState(false);move=()=>setMoved(true);
    return <loc sourceKey="one" id={moved?101:100} at={{...at,x:moved?3300:at.x}} worldView={moved?4002:4001} />;
  }
  try {
    root.mountWorld(<Moving />);
    root.mountWorld(<loc sourceKey="two" id={100} at={at} worldView={4001} />);
    move();root.flush();
    assert.equal(geometry.size,2);
    assert.ok(!geometry.has(JSON.stringify([4001,0,'one'])));
    assert.equal(geometry.get(JSON.stringify([4002,0,'one']))?.newTile.x,3300);
    assert.equal(geometry.get(JSON.stringify([4001,0,'two']))?.newId,100);
  } finally {root.unmount();}
  assert.equal(geometry.size,0);
});


test('superseded imperative owners cannot reclaim a retired source on world reattachment',()=>{
  const {world,geometry,state}=fixture();
  const first=namedLoc(world.host,{sourceKey:'one',id:100,at});
  const second=namedLoc(world.host,{sourceKey:'one',id:101,at});
  world.events.emit('world:reattach',{});
  assert.deepEqual([...state.values()],[{generation:3,active:true}], 'only the current mount reclaims ownership');
  assert.equal([...geometry.values()][0].newId,101);
  assert.equal(second(),true);
  const saved=JSON.stringify([...state]);
  world.events.emit('world:reattach',{});
  assert.equal(geometry.size,0,'the obsolete mount cannot resurrect its geometry');
  assert.equal(JSON.stringify([...state]),saved);
  assert.equal(first(),false);
});

test('refused replacement keeps the current owner subscribed and able to clean up',()=>{
  const {world,geometry,refuse}=fixture();
  const first=namedLoc(world.host,{sourceKey:'one',id:100,at});
  refuse(true);
  assert.throws(()=>namedLoc(world.host,{sourceKey:'one',id:101,at}),/batch refused/);
  refuse(false);
  world.events.emit('world:reattach',{});
  assert.equal([...geometry.values()][0].newId,100);
  assert.equal(first(),true);
  assert.equal(geometry.size,0);
});

test('failed removal cannot reclaim ownership on world reattachment',()=>{
  const {world,state,geometry,refuse}=fixture();
  const remove=namedLoc(world.host,{sourceKey:'one',id:100,at});
  refuse(true);assert.throws(remove,/batch refused/);
  const before=JSON.stringify([...state]);
  assert.doesNotThrow(()=>world.events.emit('world:reattach',{}));
  assert.equal(JSON.stringify([...state]),before);
  refuse(false);assert.equal(remove(),true);assert.equal(geometry.size,0);
});

test('failed named JSX cleanup retries after root unmount without leaving its handlers',()=>{
  const {world,geometry,refuse}=fixture();const root=getRunicRoot(world.registry,world.host);
  root.mountWorld(<loc sourceKey="one" id={100} at={at} ops={{open:()=>{throw Error('retired handler');}}} />);
  refuse(true);root.unmount();
  assert.equal(geometry.size,1);
  assert.equal(root.bindings.size,0,'failed geometry retirement does not retain interaction handlers');
  assert.doesNotThrow(()=>world.events.emit('world:reattach',{}));
  refuse(false);world.advance();
  assert.equal(geometry.size,0);
  const calls=world.callsTo('locs.commitChanges').length;
  world.advance(2);assert.equal(world.callsTo('locs.commitChanges').length,calls);
});

test('pending unmount cleanup cannot delete a newer declaration with the same name',()=>{
  const {world,geometry,refuse}=fixture();const root=getRunicRoot(world.registry,world.host);
  try {
    const unmount=root.mountWorld(<loc sourceKey="one" id={100} at={at} />);
    refuse(true);unmount();refuse(false);
    const next=root.mountWorld(<loc sourceKey="one" id={101} at={at} />);
    world.advance();
    assert.equal([...geometry.values()][0].newId,101);
    next();assert.equal(geometry.size,0);
  } finally {root.unmount();}
});

test('one failing rune cleanup does not skip the remaining callbacks',()=>{
  const {world}=fixture();const root=getRunicRoot(world.registry,world.host);
  const calls:string[]=[];
  const instance:import('../src/reconciler').RuneInstance={kind:'loc',props:{},parent:null,mounted:true,children:[],cleanups:[
    ()=>{calls.push('first');},
    ()=>{calls.push('failed');throw Error('cleanup refused');},
    ()=>{calls.push('last');},
  ]};
  try {
    assert.doesNotThrow(()=>root.unmountRune(instance));
    assert.deepEqual(calls,['last','failed','first']);
    root.unmountRune(instance);assert.equal(calls.length,3);
  } finally {root.unmount();}
});


test('cleanup recovers a lost native reply without repeating the committed removal',()=>{
  const {world,geometry,loseNextReply}=fixture();const root=getRunicRoot(world.registry,world.host);
  root.mountWorld(<loc sourceKey="one" id={100} at={at} />);
  loseNextReply();root.unmount();
  assert.equal(geometry.size,0,'native removal committed before its reply was lost');
  const calls=world.callsTo('locs.commitChanges').length;
  world.advance(2);
  world.events.emit('world:reattach',{});
  assert.equal(geometry.size,0);
  assert.equal(world.callsTo('locs.commitChanges').length,calls,'saved tombstone settles the retry');
});

test('named temporary declarations keep sibling tokens and scope through cleanup',()=>{
  const world=createFakeWorld();const root=getRunicRoot(world.registry,world.host);
  try {
    const first=root.mountPlayer(<loc sourceKey="one" id={100} at={at} />);
    const second=root.mountPlayer(<loc sourceKey="two" id={100} at={at} />);
    const owner=world.player(17,{worldViewId:4001});root.ensurePlayer(owner);
    const writes=world.callsTo('locs.replaceTemporary');
    assert.equal(writes.length,2);
    assert.deepEqual(writes.map(args=>args[0]),[{worldViewId:4001,ownerPlayerId:17},{worldViewId:4001,ownerPlayerId:17}]);
    assert.deepEqual(writes.map(args=>args[5].sourceKey),['one','two']);
    first();second();
    const clears=world.callsTo('locs.clearTemporary');
    assert.deepEqual(clears.map(args=>args[6]),['one','two']);
    assert.notEqual(clears[0][5],clears[1][5]);
    assert.equal(world.callsTo('locs.commitChanges').length,0);
  } finally {root.unmount();}
});

test('shared named lifetime uses a temporary ownership receipt',()=>{
  const world=createFakeWorld();const root=getRunicRoot(world.registry,world.host);
  try {
    const remove=root.mountWorld(<loc sourceKey="timed" id={100} at={at} lifetime={5} worldView={4001} />);
    assert.deepEqual(world.callsTo('locs.replaceTemporary')[0], [{worldViewId:4001},0,100,{x:at.x,y:at.y},at.level,{sourceKey:'timed',lifetimeTicks:5}]);
    remove();assert.equal(world.callsTo('locs.clearTemporary')[0][6],'timed');
  } finally {root.unmount();}
});


test('imperative named temporary cleanup follows identity across moves without consuming replacements',()=>{
  const world=createFakeWorld();
  const first=temporaryLoc(world.host,{sourceKey:'one',id:100,at});
  const sibling=temporaryLoc(world.host,{sourceKey:'two',id:100,at});
  const moved=temporaryLoc(world.host,{sourceKey:'one',id:100,at:{...at,x:3300}});
  assert.equal(first(),false);
  assert.equal(sibling(),true);
  assert.equal(moved(),true);
  assert.equal(moved(),false);
});

test('named handlers select source, world and plane before generic fallbacks',()=>{
  const {world}=fixture();const root=getRunicRoot(world.registry,world.host);
  const seen:string[]=[];const owner=world.player(17,{worldViewId:-1});
  try {
    root.mountWorld(<loc sourceKey="one" id={100} at={at} ops={{open:(event)=>{seen.push('one');event.next?.(event);}}} itemOn={{995:()=>seen.push('item:one')}} />);
    root.mountWorld(<loc sourceKey="two" id={100} at={at} ops={{open:()=>seen.push('two')}} itemOn={{995:()=>seen.push('item:two')}} />);
    // Generic registration order must not steal exact named events.
    root.mountWorld(<loc id={100} hydrate at={at} ops={{open:()=>seen.push('generic')}} />);
    const dispatch=(key?:string,level=0)=>world.registry.findLocInteraction(100,'open')!({player:owner,locId:100,tile:at,level,sourceKey:key,...(key===undefined?{}:{locationIdentity:`live:${key}`})});
    dispatch('one');assert.deepEqual(seen,['one','generic']);
    seen.length=0;dispatch('two');assert.deepEqual(seen,['two']);
    seen.length=0;dispatch();assert.deepEqual(seen,['generic']);
    seen.length=0;dispatch('one',1);assert.deepEqual(seen,['generic']);
    const peer=world.player(18,{worldViewId:4001});
    seen.length=0;world.registry.findLocInteraction(100,'open')!({player:peer,locId:100,tile:at,level:0,sourceKey:'one',locationIdentity:'live:one'});assert.deepEqual(seen,['generic']);
    world.registry.findItemOnLoc(995,100)!({player:owner,source:{slot:0,itemId:995},target:{locId:100,tile:at,level:0,sourceKey:'two',locationIdentity:'live:two'}});
    assert.equal(seen.at(-1),'item:two');
  } finally {root.unmount();}
});

test('named next cannot invoke a generic handler after its source changes',()=>{
  const {world,replaceSource}=fixture();const root=getRunicRoot(world.registry,world.host);
  const owner=world.player(17);const seen:string[]=[];
  try {
    root.mountWorld(<loc id={100} hydrate at={at} ops={{open:()=>seen.push('generic')}} />);
    root.mountWorld(<loc sourceKey="one" id={100} at={at} ops={{open:(event)=>{seen.push('one');replaceSource();event.next?.(event);}}} />);
    const event={player:owner,locId:100,tile:at,level:0,sourceKey:'one',locationIdentity:'live:one'};
    world.registry.findLocInteraction(100,'open')!(event);
    assert.deepEqual(seen,['one']);
    world.registry.findLocInteraction(100,'open')!(event);
    assert.deepEqual(seen,['one'],'stale queued named events cannot fall through to generic handlers');
  } finally {root.unmount();}
});
