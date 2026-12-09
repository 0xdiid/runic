// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ItemRewardReceipt } from '@runic/kit';
import { production } from '@runic/kit/production';
import { ITEM_REWARD_JOURNAL, prepareItemRewards, deliverItemRewards, hasPendingItemReward } from '@runic/kit/itemRewards';
import { getRunicRoot } from '../src/index';
import { createFakeWorld } from '@runic/kit/testing';
const reward = { stream: 'lanterns', reward: { delivery: 'inventory-or-ground' as const, itemId: 202, quantity: 1,
  tile: { x: 4, y: 5, level: 0 }, worldViewId: 7 } };
function fixture(failure?: 'before' | 'after') {
  const world = createFakeWorld(); const player = world.player(1);
  const receipts = new Map<string, ItemRewardReceipt>(); let unavailable = !!failure, deliveries = 0;
  world.host.rewards.grant = (_p, stream, _reward, sequence = 1) => {
    if (unavailable && failure === 'before') throw Error('Unavailable');
    const key = `${stream}/${sequence}`;
    if (!receipts.has(key)) { deliveries++; receipts.set(key, { grantKey: stream, sequence, status: 'delivered', destination: 'inventory' }); }
    if (unavailable) throw Error('Lost response');
    return receipts.get(key);
  };
  player.inv[0] = { slot: 0, itemId: 101, quantity: 1 };
  const run = (reject = false) => production({ kind: 'lantern', skill: 4, delay: 0, recipe: (_: { count: number }) => true, more: () => false,
    unit: () => ({ exchange: { take: [{ item: 101, quantity: 1 }] }, xp: 3, state: { crafted: true }, rewards: [reward],
      transaction: reject ? { commit() { throw Error('Later participant rejected'); }, rollback() {} } : undefined }),
  }).run({ player, services: world.host, tick: 0, data: { count: 1 } });
  return { world, player, run, deliveries: () => deliveries, recover: () => { unavailable = false; } };
}
for (const mode of ['silent', 'after']) test(`reward intent compensates ${mode} journal write with the originating action`, () => {
  const { world, player, run, deliveries } = fixture(); let reject = true; const set = player.state.set;
  player.state.set = (key, value) => {
    if (key === ITEM_REWARD_JOURNAL && reject) { reject = false; if (mode === 'after') { set(key, value); throw Error('Lost intent write'); } return; } set(key, value);
  };
  assert.equal(run().ok, false); assert.equal(player.inv[0].itemId, 101);
  assert.equal(player.state.get(ITEM_REWARD_JOURNAL), undefined); assert.equal(player.state.get('crafted'), undefined);
  assert.equal(deliveries(), 0); assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
  assert.equal(run().ok, true); assert.equal(deliveries(), 1);
});
test('later participant failure restores the intent and issued sequence', () => {
  const { player, run, deliveries } = fixture();
  assert.equal(run(true).ok, false); assert.equal(player.state.get(ITEM_REWARD_JOURNAL), undefined);
  assert.equal(player.inv[0].itemId, 101); assert.equal(deliveries(), 0);
  assert.equal(run().ok, true); assert.deepEqual((player.state.get(ITEM_REWARD_JOURNAL) as any).issued, { lanterns: 1 });
});
for (const mode of ['before', 'after'] as const) test(`committed intent recovers ${mode} acknowledgement across root replacement`, () => {
  const { world, player, run, deliveries, recover } = fixture(mode);
  const root = getRunicRoot(world.registry, world.host);
  assert.equal(run().ok, true); assert.equal(player.state.get('crafted'), true);
  const inventory = JSON.stringify(player.inv); root.unmount(); recover(); Object.assign(player.position, { x: 100 });
  const nextWorld = createFakeWorld(); const nextPlayer = nextWorld.player(2);
  nextPlayer.inv.splice(0, nextPlayer.inv.length, ...JSON.parse(inventory));
  nextPlayer.state.set(ITEM_REWARD_JOURNAL, JSON.parse(JSON.stringify(player.state.get(ITEM_REWARD_JOURNAL))));
  nextWorld.host.rewards.grant = world.host.rewards.grant;
  const restored = getRunicRoot(nextWorld.registry, nextWorld.host);
  try {
    nextWorld.events.emit('player:login', { player: nextPlayer }); nextWorld.advance(20);
    assert.equal(deliveries(), 1); assert.equal(JSON.stringify(nextPlayer.inv), inventory);
    assert.equal((nextPlayer.state.get(ITEM_REWARD_JOURNAL) as any).pending.length, 0);
  } finally { restored.unmount(); }
});
for (const mode of ['silent', 'after']) test(`lost ${mode} acknowledgement write retries the same native delivery`, () => {
  const { world, player, run, deliveries } = fixture(); let reject = true; const set = player.state.set;
  player.state.set = (key, value) => {
    if (key === ITEM_REWARD_JOURNAL && (value as any)?.pending?.length === 0 && reject) {
      reject = false; if (mode === 'after') { set(key, value); throw Error('Lost ack'); } return;
    } set(key, value);
  };
  assert.equal(run().ok, true); assert.equal((player.state.get(ITEM_REWARD_JOURNAL) as any).pending.length, 1);
  assert.equal(deliverItemRewards(player, world.host), true); assert.equal(deliveries(), 1);
});
test('blocked streams retain order while independent streams progress', () => {
  const { world, player } = fixture(); const calls: string[] = []; let unavailable = true;
  world.host.rewards.grant = (_p, stream, _r, sequence = 1) => {
    calls.push(`${stream}/${sequence}`);
    if (stream === 'runic:lanterns' && unavailable) throw Error('Unavailable');
    return { grantKey: stream, sequence, status: 'delivered', destination: 'inventory' };
  };
  prepareItemRewards(player, [reward, reward, { ...reward, stream: 'other' }]).commit();
  assert.equal(deliverItemRewards(player, world.host), false);
  assert.deepEqual(calls, ['runic:lanterns/1', 'runic:other/1']);
  unavailable = false; assert.equal(deliverItemRewards(player, world.host), true);
  assert.deepEqual(calls.slice(2), ['runic:lanterns/1', 'runic:lanterns/2']);
});
test('invalid declarations and a full pending queue reject before mutating saved intent', () => {
  const { player } = fixture();
  for (const bad of [{ ...reward, stream: '' }, { ...reward, reward: { ...reward.reward, quantity: 0 } },
    { ...reward, reward: { ...reward.reward, state: null } }]) assert.throws(() => prepareItemRewards(player, [bad as any]));
  prepareItemRewards(player, Array(128).fill(reward)).commit();
  const before = JSON.stringify(player.state.get(ITEM_REWARD_JOURNAL));
  assert.throws(() => prepareItemRewards(player, [reward])); assert.equal(JSON.stringify(player.state.get(ITEM_REWARD_JOURNAL)), before);
});

test('pending reward queries distinguish streams and clear only after acknowledgement', () => {
  const { world, player, run, recover } = fixture('after');
  assert.equal(hasPendingItemReward(player, 'lanterns'), false);
  assert.equal(run().ok, true);
  assert.equal(hasPendingItemReward(player, 'lanterns'), true);
  assert.equal(hasPendingItemReward(player, 'other'), false);
  assert.throws(() => hasPendingItemReward(player, ''));
  recover(); assert.equal(deliverItemRewards(player, world.host), true);
  assert.equal(hasPendingItemReward(player, 'lanterns'), false);
});

test('pickup-credit policy survives saved intent and delivery, while malformed policies reject', () => {
  const {world,player}=fixture();
  const declared={...reward,reward:{...reward.reward,creditOnPickup:false}};
  prepareItemRewards(player,[declared]).commit();
  const saved=JSON.parse(JSON.stringify(player.state.get(ITEM_REWARD_JOURNAL)));
  player.state.set(ITEM_REWARD_JOURNAL,saved);
  let observed:unknown;
  world.host.rewards.grant=(_p,stream,entry,sequence=1)=>{observed=entry.creditOnPickup;return{grantKey:stream,sequence,status:'delivered',destination:'ground',stackId:1};};
  assert.equal(deliverItemRewards(player,world.host),true);assert.equal(observed,false);
  for(const value of [null,0,1,'false'])assert.throws(()=>prepareItemRewards(player,[{...reward,reward:{...reward.reward,creditOnPickup:value}} as any]));
});

test('consumption history survives saved reward intent and delivery without becoming a balance', () => {
  const {world,player}=fixture();
  const state={version:1 as const,charges:0,consumedCharges:17};
  prepareItemRewards(player,[{...reward,reward:{...reward.reward,state}}]).commit();
  player.state.set(ITEM_REWARD_JOURNAL,JSON.parse(JSON.stringify(player.state.get(ITEM_REWARD_JOURNAL))));
  let delivered:unknown;
  world.host.rewards.grant=(_p,stream,entry,sequence=1)=>{delivered=entry.state;return{grantKey:stream,sequence,status:'delivered',destination:'inventory'};};
  assert.equal(deliverItemRewards(player,world.host),true);assert.deepEqual(delivered,state);
  for(const consumedCharges of [-1,0.5,NaN,Infinity,2147483648])
    assert.throws(()=>prepareItemRewards(player,[{...reward,reward:{...reward.reward,state:{...state,consumedCharges}}}]));
});

test('instance identity survives deferred delivery recovery and invalid identities never enter the journal',()=>{
  const {world,player}=fixture();
  const state={version:1 as const,charges:0,instanceId:'0123456789abcdef0123456789abcdef'};
  prepareItemRewards(player,[{...reward,reward:{...reward.reward,state}}]).commit();
  world.host.rewards.grant=()=>{throw Error('Delivery unavailable');};
  assert.equal(deliverItemRewards(player,world.host),false);
  const saved=JSON.stringify(player.state.get(ITEM_REWARD_JOURNAL));
  for(const instanceId of [null,0,'','A'.repeat(32),'f'.repeat(31),'f'.repeat(33)]){
    assert.throws(()=>prepareItemRewards(player,[{...reward,reward:{...reward.reward,state:{...state,instanceId}}} as any]));
    assert.equal(JSON.stringify(player.state.get(ITEM_REWARD_JOURNAL)),saved);
  }
  const restored=world.player(2);restored.state.set(ITEM_REWARD_JOURNAL,JSON.parse(saved));
  let observed:unknown;
  world.host.rewards.grant=(_p,stream,entry,sequence=1)=>{observed=entry.state;return{grantKey:stream,sequence,status:'delivered',destination:'ground',stackId:1};};
  assert.equal(deliverItemRewards(restored,world.host),true);assert.deepEqual(observed,state);
  assert.equal(hasPendingItemReward(restored,reward.stream),false);
});
