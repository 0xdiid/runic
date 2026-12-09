// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';
import {prepareState,commitStates} from '../src/stateTransactions';
import type {Json} from '../src/wire';
function fixture(){
 const stores=new Map<string,Map<string,Json>>();
 const kit=createKit({call(method,args){
  const player=method.startsWith('player.'),scope=player?JSON.stringify(args[0]):'world',key=String(args[player?1:0]);
  const store=stores.get(scope)??new Map<string,Json>();stores.set(scope,store);
  if(method.endsWith('.get'))return store.get(key)??null;
  if(method.endsWith('.has'))return store.has(key);
  if(method.endsWith('.set')){store.set(key,args[player?2:1]);return null;}
  if(method.endsWith('.delete'))return store.delete(key);
  throw Error(method);
 }});
 return {player:kit.player(7).state,other:kit.player(8).state,world:kit.host.world.state};
}
for(const scope of ['player','world'] as const){
 for(const value of [null,false,0,'',[],{nested:null,values:[null,0]}] as Json[])test(`${scope} JSON store preserves ${JSON.stringify(value)} rather than treating it as absent`,()=>{
  const f=fixture(),store=f[scope];assert.equal(store.get('value'),undefined);assert.equal(store.has('value'),false);
  store.set('value',value);assert.equal(store.has('value'),true);assert.deepEqual(store.get('value'),value);
  assert.equal(store.delete('value'),true);assert.equal(store.get('value'),undefined);assert.equal(store.has('value'),false);
 });
 test(`${scope} null state writes commit, compensate and reject stale plans through the native-shaped bridge`,()=>{
  const store=fixture()[scope];assert.equal(commitStates([prepareState(store,{value:null})]),true);assert.equal(store.get('value'),null);
  const stale=prepareState(store,{value:2});store.delete('value');assert.equal(commitStates([stale]),false);assert.equal(store.get('value'),undefined);
  const publish=prepareState(store,{value:null}),later=prepareState(store,{other:1});store.set('other',2);
  assert.equal(commitStates([publish,later]),false);assert.equal(store.get('value'),undefined);assert.equal(store.get('other'),2);
 });
}
test('stored null remains scoped to its player or world',()=>{
 const f=fixture();f.player.set('same',null);assert.equal(f.other.get('same'),undefined);assert.equal(f.world.get('same'),undefined);
 f.world.set('same',false);assert.equal(f.player.get('same'),null);assert.equal(f.world.get('same'),false);
});
