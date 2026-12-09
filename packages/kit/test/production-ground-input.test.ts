// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {production,type Unit} from '../src/production';
import {deepEqual,type GroundItem} from '../src/index';
import {PENDING_XP_GRANTS} from '../src/xpGrants';
import {createFakeWorld} from '../src/testing';
function fixture(){
    let current:GroundItem|undefined={stackId:8,itemId:77,quantity:2,tile:{x:10,y:11,level:0},worldViewId:-1},visible=true,refuse=false,change=false;
    const expected=structuredClone(current),w=createFakeWorld(),p=w.player(1);p.inv[0]={slot:0,itemId:101,quantity:1};
    w.host.groundItems.query=()=>visible&&current?[structuredClone(current)]:[];
    w.host.groundItems.collect=(_p,target,quantity,options)=>{
        assert.equal(quantity,0);assert.equal(options?.discard,1);assert.equal(p.inv[0].itemId,202);assert.equal(p.state.get('made'),true);
        assert.equal(w.callsTo('skills.grantXpTotal').length,0);assert.ok(p.state.has(PENDING_XP_GRANTS));
        if(refuse||!deepEqual(current,target))return;current={...current!,quantity:current!.quantity-1};return {removed:1,discarded:1,collected:0,remaining:current.quantity};
    };
    const run=(consumeGround:Unit['consumeGround']={target:expected,quantity:1})=>production<true,{count:number}>({kind:'ground.input',skill:1,delay:0,recipe:()=>true,more:()=>false,
        unit:()=>({writes:[[0,202,1]],state:{made:true},xp:4,consumeGround,transaction:{commit(){if(change)current={...current!,quantity:3};},rollback(){}}}),
    }).run({player:p,services:w.host,tick:0,data:{count:1}});
    return{w,p,expected,run,current:()=>current,hide:()=>visible=false,refuse:()=>refuse=true,change:()=>change=true};
}
test('ground input is consumed only after inventory, state and XP intent commit',()=>{const f=fixture();assert.equal(f.run().ok,true);assert.equal(f.current()!.quantity,1);assert.equal(f.w.callsTo('skills.grantXpTotal').length,1);});
for(const mode of ['hidden','stale','native-refusal','changed-at-commit'])test(`ground input ${mode} refuses without an accepted production`,()=>{
    const f=fixture();if(mode==='hidden')f.hide();if(mode==='stale')f.expected.quantity=3;if(mode==='native-refusal')f.refuse();if(mode==='changed-at-commit')f.change();
    assert.equal(f.run().ok,false);assert.equal(f.p.inv[0].itemId,101);assert.equal(f.p.state.has('made'),false);assert.equal(f.p.state.has(PENDING_XP_GRANTS),false);assert.equal(f.w.callsTo('skills.grantXpTotal').length,0);
});
for(const value of [null,{}, {target:{}}, {quantity:0},{quantity:3},{quantity:NaN},{target:{stackId:8,quantity:2}},{extra:1}])test(`malformed ground consumption ${JSON.stringify(value)} refuses before inventory`,()=>{
    const f=fixture();const v=value===null?null:Object.keys(value).length===0?{}:{target:f.expected,quantity:1,...value};assert.equal(f.run(v as any).ok,false);assert.equal(f.p.inv[0].itemId,101);
});
