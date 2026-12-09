// @test-environment: unit
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createAdventureHud} from '@runic/kit/adventureHud';
import {hudActions, readAdventureHud} from '@runic/protocol/adventureHud';
import {salvageHud} from '@runic/kit/testing';
import {createFakeWorld} from '@runic/kit/testing';
import {getRunicRoot,useAdventureHud,usePlayerState} from '../src';

test('HUD offers are session-bound, single-use, replaceable and explicit',()=>{
    const w=createFakeWorld(),p=w.player(1),peer=w.player(2),controller=createAdventureHud(w.registry),owner={};
    let calls=0,refreshes=0;
    const view=salvageHud('hold');
    const handlers=Object.fromEntries(hudActions(view).map(a=>[a.id,()=>{calls++;}]));
    const publish=(key='')=>controller.publish(p,owner,view,handlers,()=>refreshes++,key);
    const first=publish();assert.equal(publish().revision,first.revision);
    const dispatch=w.registry.all('intent:adventure_hud_action').at(-1)!;
    const send=(revision:string,action:string,player=p)=>dispatch({player,fields:{revision,action},services:w.host,tick:1});
    send(first.revision,'sample.inspect',peer);send(first.revision,'capsule.open');send(first.revision,'hidden');
    assert.equal(calls,0);
    send(first.revision,'sample.inspect');send(first.revision,'sample.inspect');assert.equal(calls,1);assert.equal(refreshes,1);
    const second=publish();assert.notEqual(second.revision,first.revision);
    const replaced=publish('different semantic target');send(second.revision,'sample.inspect');assert.equal(calls,1);
    controller.close(p,{});send(replaced.revision,'sample.inspect');assert.equal(calls,2,'foreign cleanup cannot close a live owner');
    const closed=publish();controller.close(p,owner);send(closed.revision,'sample.inspect');assert.equal(calls,2);
    const beforeSession=publish();Object.defineProperty(p,'sessionIdentity',{value:'1:new',configurable:true});send(beforeSession.revision,'sample.inspect');assert.equal(calls,2);
    const fresh=publish();send(fresh.revision,'sample.inspect');assert.equal(calls,3);
    controller.dispose();
    const reloaded=createAdventureHud(w.registry),last=reloaded.publish(p,{},view,handlers,()=>{});
    assert.notEqual(last.revision,fresh.revision,'saved sequence prevents content-epoch replay');
    assert.throws(()=>reloaded.publish(p,{},view,{},()=>{}),/must match/);
});

test('mounted HUD actions rerender and unmount retires the offer',()=>{
    const w=createFakeWorld();w.player(1);
    const snapshots:string[]=[];
    function Surface(){const [page,setPage]=usePlayerState('hud.page','briefing');const view=salvageHud(page);
        const handlers=Object.fromEntries(hudActions(view).map(a=>[a.id,()=>setPage('hold')]));
        const text=useAdventureHud(view,handlers);snapshots.push(text);
        return <interface group={943} slot={100} type={1}><component at={7} text={text}/></interface>;
    }
    const root=getRunicRoot(w.registry,w.host);const unmount=root.mountPlayer(<Surface/>);
    assert.equal(w.player(1).state.get('runic.hudRevision'),undefined,'probe does not publish offers');
    assert.equal(w.registry.all('intent:adventure_hud_action').length,0);
    w.events.emit("player:login",{player:w.player(1)});root.flush();
    const first=readAdventureHud(snapshots.at(-1))!;assert.ok(first);
    w.registry.all('intent:adventure_hud_action').at(-1)!({player:w.player(1),fields:{revision:first.revision,action:'survey.start'},services:w.host,tick:1});root.flush();
    const next=readAdventureHud(snapshots.at(-1))!;assert.equal(next.view.panel?.kind,'inventory');assert.notEqual(next.revision,first.revision);
    w.events.emit('player:logout',{playerId:1});root.flush();
    const loggedOutCount=snapshots.length;
    w.registry.all('intent:adventure_hud_action').at(-1)!({player:w.player(1),fields:{revision:next.revision,action:'sample.inspect'},services:w.host,tick:1});root.flush();
    assert.equal(snapshots.length,loggedOutCount,'logout retires actions');
    w.events.emit('player:reattach',{player:w.player(1)});root.flush();
    const reattached=readAdventureHud(snapshots.at(-1))!;
    assert.notEqual(reattached.revision,next.revision);
    unmount();const count=snapshots.length;
    w.registry.all('intent:adventure_hud_action').at(-1)!({player:w.player(1),fields:{revision:reattached.revision,action:'sample.inspect'},services:w.host,tick:1});
    assert.equal(snapshots.length,count);
});
