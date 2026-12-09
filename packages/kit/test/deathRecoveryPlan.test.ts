// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createKit} from '../src/runtime';

const edit={key:'recovery',expected:{kind:'missing'},next:{kind:'value',value:{items:[{itemId:123,quantity:1,state:{version:1,charges:7}}]}}};
function invoke(value:unknown){
    let wire:any;
    const kit=createKit({call:(m,a)=>{if(m==='hooks.gamemode')wire=a[0];return null;}});
    kit.hooks.setGamemode({getPlayerDeathRecoveryPlan:()=>value as never});
    return kit.entry.callback(wire.getPlayerDeathRecoveryPlan.$fn,[{$player:7},{deathType:'dangerous',deathTick:23},[]]);
}
for(const value of [undefined,{disposition:'default'},{disposition:'default',state:[]},
    {disposition:'redirect',state:[edit]},
    {disposition:'default',state:[{key:'old',expected:{kind:'value',value:null},next:{kind:'missing'}},
        {key:'guard',expected:{kind:'missing'}}]}])test(`valid death recovery plan ${JSON.stringify(value)}`,()=>{
    assert.deepEqual(invoke(value),value??null);
});
for(const value of [null,true,[],Promise.resolve(undefined),{disposition:'other'},{disposition:'redirect'},
    {disposition:'redirect',state:[]},{disposition:'default',state:null},{disposition:'default',unknown:1},
    ...[
        {...edit,key:''},{...edit,key:'a'.repeat(257)},{...edit,key:'a\0b'},
        {...edit,expected:{kind:'missing',value:null}},{...edit,next:null},
        {...edit,next:{kind:'value',value:NaN}},{...edit,next:{kind:'value',value:Infinity}},
        {...edit,next:{kind:'value',value:()=>1}},{...edit,next:{kind:'value',value:Promise.resolve(1)}},
        {...edit,next:{kind:'value',value:Array(1)}},{...edit,next:{kind:'value'}},
    ].map(e=>({disposition:'redirect',state:[e]})),
    {disposition:'redirect',state:[edit,edit]},
    {disposition:'redirect',state:[{key:'guard',expected:{kind:'missing'}}]},
])test(`invalid death recovery proposal ${String(value)}`,()=>assert.throws(()=>invoke(value),/Invalid death recovery plan/));
test('snapshots getters once, detaches data and refuses cycles',()=>{
    let reads=0;
    const result=invoke({disposition:'redirect',get state(){reads++;return [edit];}}) as any;
    assert.equal(reads,1);result.state[0].next.value.items[0].state.charges=0;
    assert.equal(edit.next.value.items[0].state.charges,7);
    const cycle:any={};cycle.self=cycle;
    assert.throws(()=>invoke({disposition:'default',state:[{...edit,next:{kind:'value',value:cycle}}]}),/Invalid death recovery plan/);
});
test('rejects non-function hooks at registration',()=>{
    const kit=createKit({call:()=>null});
    assert.throws(()=>kit.hooks.setGamemode({getPlayerDeathRecoveryPlan:true as never}),/must be a function/);
});
