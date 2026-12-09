// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Npc } from '../src/index';
import { production, type Unit } from '../src/production';
import { captureNpcTarget } from '../src/npcTarget';
import { PENDING_XP_GRANTS } from '../src/xpGrants';
import { createFakeWorld } from '../src/testing';
function fixture() {
    const npc = { id: 4, typeId: 70, interactionGeneration: 9, position: { x: 10, y: 11, level: 2, worldViewId: 8 }, combat: { isDying: false } } as Npc;
    let live = true, refuse = false, retired = 0, rejectParticipant = false;
    const world = createFakeWorld({ npcs: { get: () => live ? npc : undefined, isVisibleTo: () => true }, locs: { isAdjacentToNpc: () => true, isWithinNpcRange: () => true } });
    const player = world.player(1, { x: 10, y: 10, level: 2, worldViewId: 8 }); player.inv[0] = { slot: 0, itemId: 101, quantity: 1 };
    const target = captureNpcTarget(npc);
    const retire = () => {
        assert.equal(player.inv[0].itemId, 202, 'inventory has committed before retirement');
        assert.equal(player.state.get('caught'), true, 'game state has committed');
        assert.ok(player.state.has(PENDING_XP_GRANTS), 'XP intention exists before retirement');
        assert.equal(world.callsTo('skills.grantXpTotal').length, 0, 'XP delivery follows retirement');
        if (refuse) return false;
        retired++; live = false; return true;
    };
    world.host.npcs.despawnForRespawn = (n, delay) => { assert.equal(n, npc); assert.equal(delay, 7); return retire(); };
    world.host.npcs.remove = id => { assert.equal(id, npc.id); return retire(); };
    const run = (retireNpc: Unit['retireNpc'] = { target, respawnTicks: 7 }) => production<true, { count: number }>({ kind: 'catch', skill: 4, delay: 0,
        recipe: () => true, more: () => false, unit: () => ({ exchange: { take: [{ item: 101, quantity: 1 }], give: [{ item: 202, quantity: 1 }] },
            state: { caught: true }, xp: 3, retireNpc,
            transaction: { commit() { if (rejectParticipant) throw Error('refused'); }, rollback() {} },
        }),
    }).run({ player, services: world.host, tick: 0, data: { count: 1 } });
    return { world, player, npc, target, run, retired: () => retired, refuse: () => { refuse = true; }, reject: () => { rejectParticipant = true; } };
}
for (const respawn of [false, true]) test(`NPC retirement follows item/state/XP intent commits, respawn=${respawn}`, () => {
    const f = fixture(); assert.equal(f.run({ target: f.target, ...(respawn ? { respawnTicks: 7 } : {}) }).ok, true);
    assert.equal(f.retired(), 1); assert.equal(f.player.inv[0].itemId, 202);
    assert.equal(f.world.callsTo('skills.grantXpTotal').length, 1);
    assert.equal(f.run().ok, false); assert.equal(f.retired(), 1);
});
for (const kind of ['refuse', 'participant', 'inventory', 'state', 'xp', 'generation', 'scope', 'reach', 'visibility', 'removed'] as const) test(`${kind} refusal preserves actor and compensates the catch`, () => {
    const f = fixture();
    if (kind === 'refuse') f.refuse(); if (kind === 'participant') f.reject();
    if (kind === 'inventory') { const set = f.world.host.inventory.setSlot; let once = true; f.world.host.inventory.setSlot = (...a) => { if (once) { once = false; set(...a); throw Error('lost response'); } set(...a); }; }
    if (kind === 'state' || kind === 'xp') { const set = f.player.state.set; let once = true;
        f.player.state.set = (k, v) => { if (once && k === (kind === 'state' ? 'caught' : PENDING_XP_GRANTS)) { once = false; set(k, v); throw Error('refused'); } set(k, v); }; }
    if (kind === 'generation' || kind === 'scope') { const set = f.world.host.inventory.setSlot; let once = true;
        f.world.host.inventory.setSlot = (...a) => { set(...a); if (!once) return; once = false;
            if (kind === 'generation') Object.assign(f.npc, { interactionGeneration: 10 }); else Object.assign(f.npc.position, { worldViewId: 9 }); }; }
    if (kind === 'reach') f.world.host.locs.isAdjacentToNpc = () => false;
    if (kind === 'visibility') f.world.host.npcs.isVisibleTo = () => false;
    if (kind === 'removed') f.world.host.npcs.get = () => undefined;
    assert.equal(f.run().ok, false); assert.equal(f.player.inv[0].itemId, 101);
    assert.equal(f.player.state.get('caught'), undefined); assert.equal(f.player.state.has(PENDING_XP_GRANTS), false);
    assert.equal(f.retired(), 0); assert.equal(f.world.callsTo('skills.grantXpTotal').length, 0);
});
for (const value of [null, {}, { target: {} }, { respawnTicks: 0 }, { respawnTicks: 1.5 }, { respawnTicks: NaN }, { respawnTicks: 2147483648 }, { range: null }, { range: 0 }, { range: 33 }, { unknown: 1 }]) test(`invalid retirement ${JSON.stringify(value)} refuses before writes`, () => {
    const f = fixture(); const retirement = value === null ? null : Object.keys(value).length === 0 ? {} : { target: f.target, ...value };
    assert.equal(f.run(retirement as any).ok, false); assert.equal(f.player.inv[0].itemId, 101); assert.equal(f.retired(), 0);
});
test('XP delivery failure leaves an intent after successful retirement rather than recreating the actor', () => {
    const f = fixture(); f.world.host.skills.grantXpTotal = () => { throw Error('temporarily unavailable'); };
    assert.equal(f.run().ok, true); assert.equal(f.retired(), 1); assert.equal(f.player.inv[0].itemId, 202);
    assert.equal(f.player.state.has(PENDING_XP_GRANTS), true); assert.equal(f.run().ok, false);
});

test('anchored world-controller retirement follows the captured life while its owner is elsewhere',()=>{
    const f=fixture();Object.assign(f.player.position,{x:1000,y:1000,level:0,worldViewId:9});
    f.world.host.npcs.isVisibleTo=()=>false;f.world.host.locs.isAdjacentToNpc=()=>false;
    assert.equal(f.run({target:f.target,at:{x:10,y:11},respawnTicks:7}).ok,true);assert.equal(f.retired(),1);
});
test('anchored retirement rechecks the exact tile after reversible participants',()=>{
    const f=fixture(),write=f.world.host.inventory.setSlot;
    f.world.host.inventory.setSlot=(...args)=>{write(...args);Object.assign(f.npc.position,{x:11});};
    assert.equal(f.run({target:f.target,at:{x:10,y:11},respawnTicks:7}).ok,false);
    assert.equal(f.retired(),0);assert.equal(f.player.inv[0].itemId,101);assert.equal(f.player.state.has(PENDING_XP_GRANTS),false);
});
for(const at of [null,{},[],{x:NaN,y:11},{x:2147483648,y:11},{x:10,y:11,extra:1}])test(`malformed anchor refuses ${JSON.stringify(at)}`,()=>{
    const f=fixture();assert.equal(f.run({target:f.target,at}as any).ok,false);assert.equal(f.player.inv[0].itemId,101);
});
test('retirement cannot mix player reach and a world anchor',()=>{
    const f=fixture();assert.equal(f.run({target:f.target,at:{x:10,y:11},range:1}).ok,false);assert.equal(f.retired(),0);
});
for(const mode of ['normal','lost reply','refused'] as const)test(`companion replacement ${mode} settles costs against authoritative identity`,()=>{
    const f=fixture();let active=4;const actors=new Map<number,Npc>([[4,f.npc]]);
    Object.assign(f.npc,{follower:{state:()=>({ownerPlayerId:1,itemId:101})}});
    Object.defineProperty(f.player,'companion',{value:{npcId:()=>active}});
    f.world.host.npcs.get=id=>actors.get(id);
    f.world.host.npcs.replace=(npc,type,_lifetime,item)=>{
        assert.equal(f.player.inv[0].itemId,202);assert.equal(f.player.state.get('caught'),true);
        assert.equal(npc.id,4);assert.equal(type,71);assert.equal(item,202);
        if(mode==='refused')return;
        const next={...f.npc,id:5,typeId:71,follower:{state:()=>({ownerPlayerId:1,itemId:202})}} as Npc;
        actors.delete(4);actors.set(5,next);active=5;
        if(mode==='lost reply')throw Error('reply lost');return next;
    };
    assert.equal(f.run({target:f.target,replaceType:71,companionItemId:202}).ok,mode!=='refused');
    assert.equal(f.player.inv[0].itemId,mode==='refused'?101:202);
    assert.equal(f.player.state.get('caught'),mode==='refused'?undefined:true);
    assert.equal(active,mode==='refused'?4:5);
    assert.equal(f.world.callsTo('skills.grantXpTotal').length,mode==='refused'?0:1);
});
test('companion replacement refuses foreign ownership without retiring or charging',()=>{
    const f=fixture();Object.assign(f.npc,{follower:{state:()=>({ownerPlayerId:2,itemId:101})}});
    Object.defineProperty(f.player,'companion',{value:{npcId:()=>4}});
    assert.equal(f.run({target:f.target,replaceType:71,companionItemId:202}).ok,false);
    assert.equal(f.player.inv[0].itemId,101);assert.equal(f.world.callsTo('npcs.replace').length,0);
});
for(const spec of [{companionItemId:202},{replaceType:71,companionItemId:0},{replaceType:71,companionItemId:1.5},{replaceType:71,companionItemId:2147483648},{replaceType:71,companionItemId:202,at:{x:10,y:11}}])test(`malformed companion replacement ${JSON.stringify(spec)} refuses before writes`,()=>{
    const f=fixture();assert.equal(f.run({target:f.target,...spec}).ok,false);assert.equal(f.player.inv[0].itemId,101);
});
