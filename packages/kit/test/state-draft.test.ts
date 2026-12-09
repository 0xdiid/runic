// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '../src/index';
import { draftState, prepareState, commitStates, locationStateEdits } from '../src/stateTransactions';

test('state drafts isolate reads and writes and freeze their declared edits', () => {
  const source = new Map<string,Json>([['door',{open:false}],['policy',1]]);
  const draft = draftState(source);
  const door = draft.store.get('door') as {open:boolean}; door.open=true;
  assert.deepEqual(draft.store.get('door'),{open:false});
  draft.store.set('door',door); door.open=false;
  assert.deepEqual(draft.store.get('door'),{open:true});
  assert.equal(draft.store.get('policy'),1);
  assert.equal(draft.store.delete('missing'),false);
  const first=draft.finish(); draft.store.set('door',{open:false});
  assert.deepEqual(first.writes.door,{open:true});
  assert.deepEqual(source.get('door'),{open:false});
  assert.equal(source.has('missing'),false);
  assert.equal(commitStates([prepareState(source,first.writes,first.expected)]),true);
  assert.deepEqual(source.get('door'),{open:true});
});

test('read-only dependencies reject stale drafts without overwriting newer state', () => {
  const source=new Map<string,Json>([['policy',1],['door','closed']]);
  const draft=draftState(source); draft.store.get('policy'); draft.store.set('door','open');
  const plan=draft.finish();
  const prepared=prepareState(source,plan.writes,plan.expected);
  plan.expected.policy=2; // Prepared conditions are detached too.
  source.set('policy',2);
  assert.equal(commitStates([prepared]),false);
  assert.equal(source.get('door'),'closed'); assert.equal(source.get('policy'),2);
});

test('draft commits compensate partial writes but never rewrite read-only dependencies', () => {
  const source=new Map<string,Json>([['policy',1],['a',1],['b',2]]);
  const draft=draftState(source); draft.store.get('policy'); draft.store.delete('a'); draft.store.set('b',3);
  const plan=draft.finish(); let fail=true; const keys:string[]=[];
  const store={get:(key:string)=>source.get(key),delete:(key:string)=>{keys.push(key);return source.delete(key);},
    set(key:string,value:Json){keys.push(key);source.set(key,value);if(key==='b' && fail){fail=false;throw Error('lost write reply');}}};
  assert.equal(commitStates([prepareState(store,plan.writes,plan.expected)]),false);
  assert.deepEqual([...source].sort(),[['a',1],['b',2],['policy',1]]);
  assert.ok(!keys.includes('policy'));
});


test('native state edits preserve read dependencies and explicit absence across JSON', () => {
  const draft=draftState(new Map<string,Json>([['read',null],['delete',7]]));
  draft.store.get('read'); draft.store.delete('delete'); draft.store.set('create',null);
  const edits=draft.finish();
  const wire=locationStateEdits(edits);
  assert.deepEqual(JSON.parse(JSON.stringify(wire)),[
    {key:'read',expected:{kind:'value',value:null}},
    {key:'delete',expected:{kind:'value',value:7},next:{kind:'missing'}},
    {key:'create',expected:{kind:'missing'},next:{kind:'value',value:null}},
  ]);
  edits.writes.create={changed:true};
  assert.deepEqual(wire[2].next,{kind:'value',value:null});
  assert.throws(()=>locationStateEdits({expected:{},writes:{unobserved:true}}),/Missing state precondition/);
});
