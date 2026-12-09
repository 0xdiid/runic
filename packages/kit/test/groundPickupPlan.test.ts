// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKit, planGroundPickup } from '../src/runtime';
const pile = { stackId: 1, itemId: 995, quantity: 10, tile: { x: 1, y: 1, level: 0 }, worldViewId: -1 };
const validPlans = [undefined, {limit:0}, {limit:2,discardExcess:true,discardMessage:'Excess discarded'}];
for (const value of [...validPlans,
    null, true, 2, [], Promise.resolve({limit:2}), {limit:NaN}, {limit:-1}, {limit:2147483648}, {limit:1.5},
    {limit:2,discardExcess:1}, {limit:2,discardMessage:'bad'}, {limit:2,discardExcess:true,discardMessage:''},
    {limit:2,discardExcess:true,discardMessage:'a'.repeat(1001)}, {limit:2,unknown:true}]) test(`pickup plan schema ${String(value)}`, () => {
    let wire:any, reads=0;
    const kit=createKit({call(method,args){if(method==='hooks.gamemode')wire=args[0];return null;},readPolicy:fn=>{reads++;return fn();}});
    const policy=()=>value as never;kit.hooks.setGamemode({getGroundItemPickupPlan:policy});
    const invoke=()=>kit.entry.callback(wire.getGroundItemPickupPlan.$fn,[{$player:7},pile]);
    const scripted=()=>planGroundPickup(kit.player(7),pile,policy);
    const valid=validPlans.includes(value as never);
    if(valid){assert.deepEqual(invoke(),value??null);assert.deepEqual(scripted(),value);}else{assert.throws(invoke,/Invalid ground pickup plan/);assert.throws(scripted,/Invalid ground pickup plan/);}
    assert.equal(reads,1);
});
test('scripted planning isolates the selected snapshot and requires a host policy boundary',()=>{
    let reads=0;const kit=createKit({call:()=>null,readPolicy:fn=>{reads++;return fn();}});
    planGroundPickup(kit.player(7),pile,(_p,stack)=>{stack.quantity=1;return {limit:1};});
    assert.equal(pile.quantity,10);assert.equal(reads,1);
    const unsupported=createKit({call:()=>null});
    assert.equal(planGroundPickup(unsupported.player(7),pile),undefined);
    assert.throws(()=>planGroundPickup(unsupported.player(7),pile,()=>({limit:1})),/does not support read-only policies/);
});
test('atomic discard options and stable ownership bind the player reference',()=>{
    const calls:unknown[]=[];const kit=createKit({call:(m,a)=>{calls.push([m,a]);return m==='groundItems.isOwnedBy'?true:{removed:10,collected:2,discarded:8};}});
    assert.equal(kit.host.groundItems.isOwnedBy(kit.player(7),pile),true);
    assert.equal(kit.host.groundItems.collect(kit.player(7),pile,2,{discard:8})?.discarded,8);
    assert.deepEqual(calls[1],['groundItems.collect',[{$player:7},pile,2,{discard:8}]]);
});

test('planning freezes accessor results before crossing the wire',()=>{
 let wire:any,reads=0;const kit=createKit({call:(m,a)=>{if(m==='hooks.gamemode')wire=a[0];return null;},readPolicy:fn=>fn()});
 const policy=()=>({get limit(){return reads++===0?2:NaN;}});
 kit.hooks.setGamemode({getGroundItemPickupPlan:policy});
 assert.deepEqual(kit.entry.callback(wire.getGroundItemPickupPlan.$fn,[{$player:7},pile]),{limit:2});assert.equal(reads,1);
 reads=0;assert.deepEqual(planGroundPickup(kit.player(7),pile,policy),{limit:2});assert.equal(reads,1);
});

const storage = {quantity:7,inventory:[{slot:0,itemId:123,quantity:1}],state:[
    {key:'bag',expected:{kind:'missing' as const},next:{kind:'value' as const,value:{count:7}}}],message:'Stored.'};
test('storage pickup plans cross both read-only entry points as detached JSON',()=>{
    let wire:any;const kit=createKit({call:(m,a)=>{if(m==='hooks.gamemode')wire=a[0];return null;},readPolicy:fn=>fn()});
    const policy=()=>({limit:10,storage});kit.hooks.setGamemode({getGroundItemPickupPlan:policy});
    assert.deepEqual(kit.entry.callback(wire.getGroundItemPickupPlan.$fn,[{$player:7},pile]),{limit:10,storage});
    const planned=planGroundPickup(kit.player(7),pile,policy)!;
    (planned.storage!.state[0].next as any).value.count=100;
    assert.deepEqual(storage.state[0].next.value,{count:7});
});
for(const change of [
    (s:any)=>{s.quantity=0;},(s:any)=>{s.quantity=11;},(s:any)=>{s.quantity=1.5;},(s:any)=>{s.unknown=true;},
    (s:any)=>{s.state=[];},(s:any)=>{delete s.state[0].next;},(s:any)=>{s.state[0].expected={kind:'missing',value:0};},
    (s:any)=>{s.state[0].next={kind:'value',value:NaN};},(s:any)=>{s.state[0].next={kind:'value',value:()=>1};},
    (s:any)=>{const value:any[]=Array(1);Object.assign(value,{extra:1});s.state[0].next={kind:'value',value};},
    (s:any)=>{s.state.push({...s.state[0]});},(s:any)=>{s.state[0].key='';},(s:any)=>{s.state[0].key='x'.repeat(257);},
    (s:any)=>{s.inventory.push({...s.inventory[0]});},(s:any)=>{s.inventory[0].slot=-1;},(s:any)=>{s.inventory[0].quantity=0;},
    (s:any)=>{s.inventory[0].state=null;},(s:any)=>{s.inventory[0].state={version:2};},(s:any)=>{s.inventory[0].state={version:1,charges:-1};},
    (s:any)=>{s.inventory[0].state={version:1,instanceId:'wrong'};},(s:any)=>{s.inventory[0].state={version:1,extra:1};},
    (s:any)=>{s.message='😀'.repeat(501);},(s:any)=>{s.message='';},
])test(`invalid storage proposal ${change.toString()}`,()=>{
    const changed=JSON.parse(JSON.stringify(storage));change(changed);
    let wire:any;const kit=createKit({call:(m,a)=>{if(m==='hooks.gamemode')wire=a[0];return null;},readPolicy:fn=>fn()});
    const policy=()=>({limit:10,storage:changed});kit.hooks.setGamemode({getGroundItemPickupPlan:policy});
    assert.throws(()=>kit.entry.callback(wire.getGroundItemPickupPlan.$fn,[{$player:7},pile]),/Invalid ground (storage|pickup) plan/);
    assert.throws(()=>planGroundPickup(kit.player(7),pile,policy),/Invalid ground (storage|pickup) plan/);
});
test('storage accessors are frozen once and cycles cannot reach the host',()=>{
    let reads=0;const kit=createKit({call:()=>null,readPolicy:fn=>fn()});
    const proposal={...storage,get quantity(){return ++reads===1?7:0;}};
    assert.equal(planGroundPickup(kit.player(7),pile,()=>({limit:10,storage:proposal}))?.storage?.quantity,7);assert.equal(reads,1);
    const cyclic:any={};cyclic.self=cyclic;
    assert.throws(()=>planGroundPickup(kit.player(7),pile,()=>({limit:10,storage:{...storage,state:[{key:'bag',expected:{kind:'missing'},next:{kind:'value',value:cyclic}}]}})),/Invalid ground storage plan/);
});
