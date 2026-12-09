// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ActionContext, Json, LocInteractionEvent, NpcInteractionEvent } from '@runic/kit';
import { isGatheringLocation, runGathering, type GatheringSkill, type Halt } from '@runic/kit/gathering';
import { createDepletion, type Depletion } from '@runic/kit/depletion';
import { GatheringLoop, ResourceNode, useDepletion, getRunicRoot } from '../src/index';
import { createFakeWorld } from '@runic/kit/testing';
import { createTrackedWorld as trackers } from '@runic/kit/testing';

test('depletion and respawn stay in their world without requiring identity in game payloads', () => {
  const fixture = trackers(), { world } = fixture;
  const nodes = createDepletion<string>('crystals', { live: 11, depleted: 12 });
  const close = nodes.mount(world.host);
  const base = { tile: { x: 5, y: 7 }, level: 0, tick: 10, ticks: 5, data: 'blue crystal' };
  assert.equal(nodes.deplete(world.host, { ...base, worldViewId: 1 }), true);
  assert.equal(nodes.deplete(world.host, { ...base, worldViewId: 2, ticks: 8 }), true);
  assert.equal(nodes.isDepleted(world.host, base.tile, 0, -1), false);
  assert.equal(nodes.get(world.host, base.tile, 0, 1)?.data, 'blue crystal');
  fixture.expire(14);
  assert.equal(world.callsTo('locs.replaceTemporary').length, 2);
  fixture.expire(15);
  assert.equal(nodes.isDepleted(world.host, base.tile, 0, 1), false);
  assert.equal(nodes.isDepleted(world.host, base.tile, 0, 2), true);
  assert.deepEqual(world.callsTo('locs.clearTemporary')[0], [{ worldViewId: 1 }, 11, base.tile, 0, 10, 'temporary:1']);
  fixture.expire(18);
  assert.deepEqual(world.callsTo('locs.clearTemporary')[1], [{ worldViewId: 2 }, 11, base.tile, 0, 10, 'temporary:2']);
  close(); close();
  assert.equal(world.callsTo('gathering.unregisterTracker').length, 1);
});

test('duplicate depletion retains its deadline and does not redraw random durations', () => {
  const fixture = trackers(), { world } = fixture;
  const nodes = createDepletion<{ kind: string }>('reeds');
  const close = nodes.mount(world.host);
  const node = { tile: { x: 0, y: 0 }, level: 0, worldViewId: -1, tick: 20, ticks: { min: 3, max: 6 }, data: { kind: 'reed' } };
  assert.equal(nodes.deplete(world.host, node), true);
  node.data.kind = 'changed';
  assert.equal(nodes.deplete(world.host, { ...node, tick: 22 }), false);
  assert.equal(nodes.get(world.host, node.tile, 0, -1)?.expiryTick, 23);
  assert.deepEqual(nodes.get(world.host, node.tile, 0, -1)?.data, { kind: 'reed' });
  assert.equal(fixture.draws(), 1);
  assert.throws(() => createDepletion('reeds').mount(world.host), /already mounted/);
  fixture.expire(23);
  assert.equal(nodes.deplete(world.host, { ...node, tick: 23, ticks: { min: 2, max: 2 } }), true);
  assert.equal(fixture.draws(), 1);
  close();
});

test('invalid or unmounted depletion cannot swap a loc without a respawn timer', () => {
  const { world } = trackers();
  const nodes = createDepletion('unmounted', { live: 1, depleted: 2 });
  const node = { tile: { x: 0, y: 0 }, level: 0, worldViewId: 1, tick: 0, ticks: 3, data: null };
  assert.throws(() => nodes.deplete(world.host, node), /not mounted/);
  const close = nodes.mount(world.host);
  for (const ticks of [0, -1, 1.5, Infinity, { min: 3, max: 2 }]) assert.throws(() => nodes.deplete(world.host, { ...node, ticks }), /Invalid/);
  assert.equal(world.callsTo('locs.replaceTemporary').length, 0);
  close();
});

function phases(log: string[]): GatheringSkill<ActionContext, LocInteractionEvent> {
  return {
    kind: 'harvest', request: () => ({ data: { started: false }, delay: 1 }),
    prepare: ctx => { log.push('prepare'); return ctx; },
    interval: () => { log.push('interval'); return 3; },
    start: () => { log.push('start'); },
    rollNow: () => { log.push('roll'); return true; },
    attempt: () => { log.push('attempt'); return { inventorySnapshot: true }; },
    canContinue: () => { log.push('continue'); return true; },
    next: () => { log.push('next'); return { started: true, identity: 'a'.repeat(64) }; }, stopMessage: 'Harvest stopped.',
  };
}

test('shared gathering preserves first-swing and subsequent attempt ordering and ticks', () => {
  const world = createFakeWorld({ actions: { schedule: () => ({ ok: true }) } });
  const player = world.player(1), log: string[] = [], skill = phases(log);
  const ctx = { player, services: world.host, tick: 10, data: {} };
  const first = runGathering(skill, ctx);
  assert.deepEqual(log, ['prepare', 'interval', 'start', 'next']);
  assert.equal(first.cooldownTicks, 3);
  assert.equal(world.callsTo('actions.schedule')[0][2], 10);
  log.length = 0;
  const second = runGathering(skill, { ...ctx, tick: 13, data: { started: true, identity: 'a'.repeat(64) } }, () => { log.push('present'); });
  assert.deepEqual(log, ['prepare', 'interval', 'roll', 'attempt', 'present', 'continue', 'next']);
  assert.deepEqual(second.effects, [{ type: 'inventorySnapshot', playerId: 1 }]);
  assert.equal(world.callsTo('actions.schedule')[1][1].delayTicks, 3);
});

test('halt, invalid timing and depleted outcomes stop further attempts or scheduling', () => {
  const world = createFakeWorld({ actions: { schedule: () => ({ ok: true }) } });
  const player = world.player(1), log: string[] = [], skill = phases(log);
  const ctx = { player, services: world.host, tick: 0, data: { started: true, identity: 'a'.repeat(64) } };
  assert.equal(runGathering({ ...skill, prepare: (): ActionContext | Halt => ({ halt: { ok: false, reason: 'reach' } }) }, ctx).reason, 'reach');
  assert.deepEqual(log, []);
  assert.equal(runGathering({ ...skill, interval: () => 0 }, ctx).reason, 'invalid_interval');
  log.length = 0;
  runGathering({ ...skill, attempt: () => ({ depleted: true }), canContinue: (_, outcome) => !outcome.depleted }, ctx);
  assert.deepEqual(log, ['prepare', 'interval', 'roll']);
  assert.equal(world.callsTo('actions.schedule').length, 0);
});

test('a refused reschedule follows the game stop policy without another roll', () => {
  const world = createFakeWorld({ actions: { schedule: () => ({ ok: false }) } });
  const player = world.player(1), log: string[] = [];
  const result = runGathering({ ...phases(log), reserveCooldown: false, stopOnRescheduleFail: true }, { player, services: world.host, tick: 0, data: {} });
  assert.deepEqual(log, ['prepare', 'interval', 'start', 'next']);
  assert.equal(world.callsTo('gathering.stopInteraction').length, 1);
  assert.equal(world.callsTo('actions.schedule')[0][1].cooldownTicks, 0);
  assert.deepEqual(result.effects, [{ type: 'message', playerId: 1, message: 'Harvest stopped.' }]);
});

test('JSX gathering bindings and depletion trackers are owned by the mounted world component', () => {
  const fixture = trackers(), { world } = fixture;
  const root = getRunicRoot(world.registry, world.host);
  let node: Depletion<Json> | undefined;
  function Grove() {
    node = useDepletion('grove');
    return <GatheringLoop skill={phases([])} locOps={['harvest']} />;
  }
  root.mountWorld(<Grove />);
  assert.ok(fixture.all.has('grove'));
  assert.ok(node);
  assert.ok(world.registry.findActionHandler('harvest'));
  root.unmount();
  assert.equal(fixture.all.has('grove'), false);
  assert.equal(world.registry.findActionHandler('harvest'), undefined);
});

test('NPC gathering declarations scope identical verbs to independent source types', () => {
  const world = createFakeWorld({ actions: { request: () => ({ ok: true }) } });
  const root = getRunicRoot(world.registry, world.host), player = world.player(1);
  const skill = (kind: string): GatheringSkill<ActionContext, NpcInteractionEvent> => ({ ...phases([]), kind,
    request: (event, option) => ({ delay: 2, data: { npc: event.npc.id, option } }),
  });
  root.mountWorld(<><GatheringLoop skill={skill('reeds')} npcOps={['gather']} npcIds={[700, 701]} />
    <GatheringLoop skill={skill('berries')} npcOps={['gather']} npcIds={[702]} /></>);
  try {
    for (const typeId of [700, 701, 702]) world.registry.findNpcInteraction(typeId, 'gather')!({
      player, services: world.host, tick: 3, npc: { id: typeId + 100, typeId } as NpcInteractionEvent['npc'],
    });
    assert.deepEqual(world.callsTo('actions.request').map(call => [call[1].kind, call[1].data]), [
      ['reeds', { npc: 800, option: 'gather' }], ['reeds', { npc: 801, option: 'gather' }], ['berries', { npc: 802, option: 'gather' }],
    ]);
    assert.equal(world.registry.findNpcInteraction(703, 'gather'), undefined);
  } finally { root.unmount(); }
  assert.equal(world.registry.findNpcInteraction(700, 'gather'), undefined);
  assert.equal(world.registry.findActionHandler('reeds'), undefined);
});

test('omitting NPC types preserves the generic gathering fallback', () => {
  const world = createFakeWorld(), root = getRunicRoot(world.registry, world.host);
  const skill: GatheringSkill<ActionContext, NpcInteractionEvent> = { ...phases([]), request: () => undefined };
  root.mountWorld(<GatheringLoop skill={skill} npcOps={['gather']} />);
  try { assert.ok(world.registry.findNpcInteraction(703, 'gather')); }
  finally { root.unmount(); }
  assert.equal(world.registry.findNpcInteraction(703, 'gather'), undefined);
});

test('a rejected tracker write leaves the resource visual live', () => {
  const fixture = trackers(), { world } = fixture;
  const nodes = createDepletion('silent', { live: 1, depleted: 2 });
  const close = nodes.mount(world.host);
  fixture.all.get('silent')!.api.add = () => {};
  assert.throws(() => nodes.deplete(world.host, { tile: { x: 1, y: 1 }, level: 0, worldViewId: -1, tick: 0, ticks: 2, data: {} }), /write rejected/);
  assert.equal(world.callsTo('locs.replaceTemporary').length, 0);
  close();
});

test('presentation failure does not suppress scheduling after a gathering attempt', () => {
  const world = createFakeWorld({ actions: { schedule: () => ({ ok: true }) } });
  const player = world.player(1), log: string[] = [];
  const result = runGathering(phases(log), { player, services: world.host, tick: 0, data: { started: true, identity: 'a'.repeat(64) } }, () => { throw new Error('Panel unavailable'); });
  assert.equal(result.ok, true);
  assert.deepEqual(log, ['prepare', 'interval', 'roll', 'attempt', 'continue', 'next']);
  assert.equal(world.callsTo('actions.schedule').length, 1);
});

test('prepared depletion freezes requests, rejects stale plans and rolls back owned geometry and timers', () => {
  const fixture = trackers(), { world } = fixture;
  const node = createDepletion<{ label: string }>('prepared', { live: 1, depleted: 2 });
  let close = node.mount(world.host);
  const request = { tile: { x: 1, y: 2 }, level: 0, worldViewId: -1, tick: 3, ticks: 4, data: { label: 'blue' } };
  const first = node.prepare(world.host, request)!, stale = node.prepare(world.host, request)!;
  request.tile.x = 99; request.data.label = 'red';
  first.commit();
  assert.equal(world.callsTo('locs.replaceTemporary').length, 1);
  assert.deepEqual(node.get(world.host, { x: 1, y: 2 }, 0, -1)?.data, { label: 'blue' });
  assert.throws(() => stale.commit(), /Stale/);
  stale.rollback();
  assert.equal(fixture.all.get('prepared')!.nodes.size, 1, 'stale rollback does not remove another plan');
  first.rollback(); first.rollback(); first.afterCommit();
  assert.equal(fixture.all.get('prepared')!.nodes.size, 0);
  assert.equal(world.callsTo('locs.clearTemporary').length, 1);
  assert.equal(world.callsTo('locs.replaceTemporary').length, 1);
  const old = node.prepare(world.host, request)!;
  close(); close = node.mount(world.host);
  assert.throws(() => old.commit(), /Stale/);
  close();
});

for (const failure of ['silent', 'after', 'wrong-world', 'wrong-data'] as const) test(`resource declaration compensates ${failure} timer writes with its reward and XP`, () => {
  let reject = true;
  const fixture = trackers({ locs: { livePlacement: (player: import("@runic/kit").Player, _tile: import("@runic/kit").Tile, level: number, id?: number) => ({ id: id!, resolvedId: id!, shape: 10, rotation: 0, level, worldViewId: player.position.worldViewId, identity: 'a'.repeat(64) }), isAdjacentToLoc: () => true }, actions: { request: () => ({ ok: true }), schedule: () => ({ ok: true }) } }, true);
  const { world } = fixture, player = world.player(1);
  const root = getRunicRoot(world.registry, world.host);
  root.mountWorld(<ResourceNode ops={['gather']} definition={{ kind: 'crystal', locIds: [700], skill: 42, interval: 3,
    respawnTicks: 5, depletedLocId: 701, reward: { exchange: { give: [{ item: 800, quantity: 1 }] }, xp: 4 },
  }} />);
  const resource = fixture.all.get('crystal.resources')!;
  const add = resource.api.add;
  resource.api.add = (key, tile, level, expiry, data, options) => {
    if (!reject) return add(key, tile, level, expiry, data, options);
    reject = false;
    if (failure === 'silent') return;
    add(key, tile, level, expiry, failure === 'wrong-data' ? {} : data,
      failure === 'wrong-world' ? { worldViewId: 22 } : options);
    if (failure === 'after') throw new Error('Lost timer response');
  };
  const handler = world.registry.findActionHandler('crystal')!;
  const data = { locId: 700, tile: { x: 1, y: 2 }, level: 0, worldViewId: -1, started: true, identity: 'a'.repeat(64) };
  const run = (tick: number) => handler({ player, services: world.host, tick, data });
  try {
    const before = JSON.stringify(player.inv);
    assert.equal(run(10).ok, false);
    assert.equal(reject, false);
    assert.equal(JSON.stringify(player.inv), before);
    assert.equal(resource.nodes.size, 0);
    assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
    assert.equal(world.callsTo('locs.replaceTemporary').length, 0);
    assert.equal(run(11).ok, true);
    assert.equal(player.inv[0].itemId, 800);
    assert.equal(world.callsTo('skills.grantXpTotal').length, 1);
    assert.equal(resource.api.getByTile(data.tile, 0, -1)?.expiryTick, 16);
    assert.equal(world.callsTo('locs.replaceTemporary').length, 1);
    assert.equal(run(12).ok, false);
    fixture.expire(16);
    assert.equal(world.callsTo('locs.clearTemporary').length, 1);
    assert.equal(run(16).ok, true);
    assert.equal(world.callsTo('skills.grantXpTotal').length, 2);
  } finally { root.unmount(); }
  assert.equal(fixture.all.size, 0);
});

test('resource declarations own first swing, repeat scheduling, live requirements and independent bindings', () => {
  let allowed = true, adjacent = true, rolls = 0;
  const fixture = trackers({ locs: { livePlacement: (player: import("@runic/kit").Player, _tile: import("@runic/kit").Tile, level: number, id?: number) => ({ id: id!, resolvedId: id!, shape: 10, rotation: 0, level, worldViewId: player.position.worldViewId, identity: 'a'.repeat(64) }), isAdjacentToLoc: () => adjacent }, actions: { request: () => ({ ok: true }), schedule: () => ({ ok: true }) } });
  const { world } = fixture, player = world.player(1);
  const root = getRunicRoot(world.registry, world.host);
  const definition = { kind: 'reeds', locIds: [900], skill: 42, interval: 2,
    reward: { exchange: { give: [{ item: 901, quantity: 1 }] } }, requires: () => allowed,
    roll: () => { rolls++; return rolls > 1; },
  };
  root.mountWorld(<><ResourceNode ops={['gather']} definition={definition} />
    <ResourceNode ops={['gather']} definition={{ ...definition, kind: 'berries', locIds: [902] }} /></>);
  try {
    for (const locId of [900, 902]) world.registry.findLocInteraction(locId, 'gather')!({ player, services: world.host, tick: 3, locId, tile: { x: 1, y: 2 }, level: 0 });
    assert.deepEqual(world.callsTo('actions.request').map(call => call[1].kind), ['reeds', 'berries']);
    const handler = world.registry.findActionHandler('reeds')!;
    const data = world.callsTo('actions.request')[0][1].data;
    const run = (next = data) => handler({ player, services: world.host, tick: 3, data: next });
    assert.equal(run().ok, true);
    assert.equal(rolls, 0);
    const next = world.callsTo('actions.schedule')[0][1];
    assert.equal(next.delayTicks, 2);
    assert.equal(next.data.started, true);
    assert.equal(run(next.data).ok, true); // failed roll still schedules another attempt
    assert.equal(rolls, 1);
    assert.equal(player.inv[0].itemId, -1);
    assert.equal(run(next.data).ok, true);
    assert.equal(player.inv[0].itemId, 901);
    assert.equal(world.callsTo('actions.schedule').length, 3);
    allowed = false;
    assert.equal(run(next.data).ok, false);
    allowed = true; adjacent = false;
    assert.equal(run(next.data).ok, false);
    adjacent = true;
    assert.equal(run({ ...next.data, worldViewId: 9 }).ok, false);
    assert.equal(run({ ...next.data, tile: null }).ok, false);
    assert.equal(rolls, 2, 'rejected gates do not roll or schedule');
    assert.equal(world.callsTo('actions.schedule').length, 3);
  } finally { root.unmount(); }
});

test('unmount restores outstanding depleted visuals in their worlds without invoking respawn gameplay', () => {
  const fixture = trackers(), { world } = fixture;
  let respawns = 0;
  const node = createDepletion('cleanup', { live: 1, depleted: 2, onRespawn: () => { respawns++; } });
  const close = node.mount(world.host);
  for (const worldViewId of [8, 9]) node.deplete(world.host, {
    tile: { x: 1, y: 2 }, level: 0, worldViewId, tick: 0, ticks: 3, data: null,
  });
  close(); close();
  assert.equal(respawns, 0);
  assert.deepEqual(world.callsTo('locs.clearTemporary'), [
    [{ worldViewId: 8 }, 1, { x: 1, y: 2 }, 0, 10, 'temporary:1'],
    [{ worldViewId: 9 }, 1, { x: 1, y: 2 }, 0, 10, 'temporary:2'],
  ]);
  fixture.expire(5);
  assert.equal(world.callsTo('locs.clearTemporary').length, 2);
});

test('depletion geometry rejection compensates rewards and timers before a successful retry', () => {
  let reject = true;
  const fixture = trackers({ locs: { livePlacement: (player: import("@runic/kit").Player, _tile: import("@runic/kit").Tile, level: number, id?: number) => ({ id: id!, resolvedId: id!, shape: 10, rotation: 0, level, worldViewId: player.position.worldViewId, identity: 'a'.repeat(64) }), isAdjacentToLoc: () => true, replaceTemporary: () => { if (reject) { reject = false; throw new Error('Rejected geometry'); } return { token: 'retry', oldShape: 10 }; } } });
  const { world } = fixture, player = world.player(1), root = getRunicRoot(world.registry, world.host);
  root.mountWorld(<ResourceNode ops={['gather']} definition={{ kind: 'present', locIds: [1], skill: 42, interval: 2,
    respawnTicks: 5, depletedLocId: 2, reward: { exchange: { give: [{ item: 3, quantity: 1 }] } },
  }} />);
  const ctx = { player, services: world.host, tick: 2, data: { locId: 1, tile: { x: 0, y: 0 }, level: 0, worldViewId: -1, started: true, identity: 'a'.repeat(64) } };
  try {
    const run = world.registry.findActionHandler('present')!;
    assert.equal(run(ctx).ok, false);
    assert.equal(player.inv[0].itemId, -1);
    assert.equal(fixture.all.get('present.resources')!.nodes.size, 0);
    assert.equal(run(ctx).ok, true);
    assert.equal(player.inv[0].itemId, 3);
    assert.equal(run(ctx).ok, false);
    assert.equal(fixture.all.get('present.resources')!.nodes.size, 1);
  } finally { root.unmount(); }
});

test('full inventories never consume a resource timer or grant XP', () => {
  const fixture = trackers({ locs: { livePlacement: (player: import("@runic/kit").Player, _tile: import("@runic/kit").Tile, level: number, id?: number) => ({ id: id!, resolvedId: id!, shape: 10, rotation: 0, level, worldViewId: player.position.worldViewId, identity: 'a'.repeat(64) }), isAdjacentToLoc: () => true } });
  const { world } = fixture, player = world.player(1), root = getRunicRoot(world.registry, world.host);
  for (let slot = 0; slot < player.inv.length; slot++) player.inv[slot] = { slot, itemId: 99, quantity: 1 };
  root.mountWorld(<ResourceNode ops={['gather']} definition={{ kind: 'full', locIds: [1], skill: 42, interval: 2,
    respawnTicks: { min: 3, max: 5 }, reward: { exchange: { give: [{ item: 3, quantity: 1 }] }, xp: 4 },
  }} />);
  try {
    const ctx = { player, services: world.host, tick: 2, data: { locId: 1, tile: { x: 0, y: 0 }, level: 0, worldViewId: -1, started: true, identity: 'a'.repeat(64) } };
    const run = world.registry.findActionHandler('full')!;
    assert.equal(run(ctx).ok, false);
    assert.equal(fixture.all.get('full.resources')!.nodes.size, 0);
    assert.equal(fixture.draws(), 0);
    assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
    player.inv[0] = { slot: 0, itemId: -1, quantity: 0 };
    assert.equal(run(ctx).ok, true);
    assert.equal(fixture.draws(), 1);
    assert.equal(world.callsTo('skills.grantXpTotal').length, 1);
  } finally { root.unmount(); }
});

test('a throwing reschedule preserves the completed attempt and follows stop policy', () => {
  const world = createFakeWorld({ actions: { schedule: () => { throw Error('Scheduler unavailable'); } } });
  const player = world.player(1), log: string[] = [];
  const result = runGathering({ ...phases(log), reserveCooldown: false, stopOnRescheduleFail: true },
    { player, services: world.host, tick: 3, data: { started: true, identity: 'a'.repeat(64) } });
  assert.equal(result.ok, true); assert.equal(result.cooldownTicks, 3);
  assert.equal(log.filter(entry => entry === 'attempt').length, 1);
  assert.equal(world.callsTo('gathering.stopInteraction').length, 1);
  assert.deepEqual(result.effects, [{ type: 'inventorySnapshot', playerId: 1 }, { type: 'message', playerId: 1, message: 'Harvest stopped.' }]);
});

test('gathering validation gates execution, initial bindings and generated continuations', () => {
  const world = createFakeWorld(); const player = world.player(1), log: string[] = [];
  const skill = { ...phases(log), validateData: (data: unknown) => !!data && typeof data === 'object' && typeof (data as any).started === 'boolean' };
  for (const data of [null, [], {}, { started: 1 }]) {
    assert.equal(runGathering(skill, { player, services: world.host, tick: 0, data }).reason, 'invalid_gathering_data');
  }
  assert.equal(log.length, 0); assert.equal(world.callsTo('actions.schedule').length, 0);
  const root = getRunicRoot(world.registry, world.host);
  try {
    root.mountWorld(<GatheringLoop skill={{ ...skill, request: () => ({ data: {}, delay: 0 }) }} locOps={['harvest']} />);
    world.registry.findLocInteraction(900, 'harvest')!({ player, services: world.host, tick: 0, locId: 900, tile: { x: 1, y: 2 }, level: 0 });
    assert.equal(world.callsTo('actions.request').length, 0);
    const result = runGathering({ ...skill, next: () => ({}), stopOnRescheduleFail: true }, { player, services: world.host, tick: 0, data: { started: true, identity: 'a'.repeat(64) } });
    assert.equal(result.ok, true); assert.ok(log.includes('attempt'));
    assert.equal(world.callsTo('actions.schedule').length, 0);
    assert.ok(result.effects?.some(effect => effect.type === 'inventorySnapshot'));
  } finally { root.unmount(); }
});
test('location identity requires explicit finite native coordinates and world', () => {
  const valid = { tile: { x: -10, y: 20 }, level: 0, worldViewId: -1 };
  assert.equal(isGatheringLocation(valid), true);
  assert.equal(isGatheringLocation({ ...valid, level: -1, worldViewId: 7 }), true, "entity holds use signed relative planes");
  for (const value of [null, [], { ...valid, worldViewId: undefined }, { ...valid, worldViewId: -2 },
    { ...valid, level: '0' }, { ...valid, level: 1.5 }, { ...valid, level: -2147483649 }, { ...valid, level: 2147483648 }, { ...valid, tile: { x: Infinity, y: 20 } },
    { ...valid, tile: { x: 2147483648, y: 20 } }]) assert.equal(isGatheringLocation(value), false);
});

for (const phase of ['queued', 'requires', 'animation', 'roll', 'inventory', 'timer'] as const)
  test(`resource identity changes during ${phase} cancel without rewards or timers`, () => {
    let identity = 'a'.repeat(64), armed = false;
    const invalidate = () => { if (armed) identity = 'b'.repeat(64); };
    const fixture = trackers({
      locs: { isAdjacentToLoc: () => true, livePlacement: (player: import("@runic/kit").Player, _tile: import("@runic/kit").Tile, level: number, id?: number) => ({
        id: id!, resolvedId: id!, shape: 10, rotation: 0, level, worldViewId: player.position.worldViewId, identity,
      }) },
      actions: { request: () => ({ ok: true }), schedule: () => ({ ok: true }) },
      animation: { playerSeq: () => { if (phase === 'animation') invalidate(); } },
    });
    const { world } = fixture, player = world.player(1), root = getRunicRoot(world.registry, world.host);
    root.mountWorld(<ResourceNode ops={['gather']} definition={{ kind: 'guarded', locIds: [700], skill: 42,
      interval: 2, mode: 'single', animation: 1, respawnTicks: 5,
      reward: { exchange: { give: [{ item: 800, quantity: 1 }] }, xp: 4 },
      requires: () => { if (phase === 'requires') invalidate(); return true; },
      roll: () => { if (phase === 'roll') invalidate(); return true; },
    }} />);
    try {
      const click = world.registry.findLocInteraction(700, 'gather')!;
      const event = { player, services: world.host, tick: 0, locId: 700, tile: { x: 1, y: 2 }, level: 0 };
      click(event);
      const data = world.callsTo('actions.request')[0][1].data;
      const tracker = fixture.all.get('guarded.resources')!;
      const add = tracker.api.add;
      tracker.api.add = (...args) => { add(...args); if (phase === 'timer') invalidate(); };
      if (phase === 'inventory') {
        let slot = player.inv[0];
        Object.defineProperty(player.inv, 0, { configurable: true, get: () => slot,
          set: value => { slot = value; if (value.itemId === 800) invalidate(); } });
      }
      armed = true;
      if (phase === 'queued') invalidate();
      world.registry.findActionHandler('guarded')!({ player, services: world.host, tick: 1, data });
      assert.equal(player.inv[0].itemId, -1);
      assert.equal(tracker.nodes.size, 0);
      assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
      assert.equal(world.callsTo('actions.schedule').length, 0);
      // A stale event cannot attach itself to the replacement at the same coordinates.
      click({ ...event, locationIdentity: 'a'.repeat(64) });
      assert.equal(world.callsTo('actions.request').length, 1);
      armed = false;
      click(event);
      const fresh = world.callsTo('actions.request')[1][1].data;
      assert.equal(world.registry.findActionHandler('guarded')!({ player, services: world.host, tick: 2, data: fresh }).ok, true);
      assert.equal(player.inv[0].itemId, 800);
      assert.equal(tracker.nodes.size, 1);
    } finally { root.unmount(); }
  });

test('resource requests preserve named identity and reject absent sources and legacy continuations', () => {
  let visible = true;
  const fixture = trackers({ locs: { isAdjacentToLoc: () => true,
    livePlacement: (player: import('@runic/kit').Player, _tile: import('@runic/kit').Tile, level: number, id?: number, sourceKey?: string) => visible ? {
      id: id!, resolvedId: id!, sourceKey, shape: 10, rotation: 0, level,
      worldViewId: player.position.worldViewId, identity: 'a'.repeat(64),
    } : undefined,
  }, actions: { request: () => ({ ok: true }), schedule: () => ({ ok: true }) } });
  const { world } = fixture, player = world.player(1), root = getRunicRoot(world.registry, world.host);
  root.mountWorld(<ResourceNode ops={['gather']} definition={{ kind: 'named-resource', locIds: [700], skill: 42,
    interval: 2, mode: 'single', reward: { exchange: { give: [{ item: 800, quantity: 1 }] } },
  }} />);
  try {
    const click = world.registry.findLocInteraction(700, 'gather')!;
    const event = { player, services: world.host, tick: 0, locId: 700, sourceKey: 'garden.reed', locationIdentity: 'a'.repeat(64), tile: { x: 1, y: 2 }, level: 0 };
    visible = false;
    click(event);
    assert.equal(world.callsTo('actions.request').length, 0);
    visible = true;
    click(event);
    const data = world.callsTo('actions.request')[0][1].data;
    assert.equal(data.sourceKey, event.sourceKey);
    const run = (payload: Json) => world.registry.findActionHandler('named-resource')!({ player, services: world.host, tick: 1, data: payload });
    const { identity: _identity, ...legacy } = data;
    assert.equal(run(legacy).ok, false);
    visible = false;
    assert.equal(run(data).ok, false);
    visible = true;
    assert.equal(run(data).ok, true);
    assert.equal(player.inv[0].itemId, 800);
  } finally { root.unmount(); }
});

for (const hide of [false, true]) test(`${hide ? 'hidden' : 'replacement'} depletion delegates expiry and scopes cleanup to its temporary token`, () => {
  let current = 'first';
  const fixture = trackers({ locs: {
    removeTemporary: () => ({ token: current, oldShape: 10 }),
    replaceTemporary: () => ({ token: current, oldShape: 10 }),
    clearTemporary: (_scope: unknown, _id: number, _tile: unknown, _level: number, _shape: number, token: string) => {
      if (token !== current) return false;
      current = ''; return true;
    },
  } });
  const node = createDepletion('owned-hide', { live: 1, ...(hide ? { hide } : { depleted: 2 }) });
  const close = node.mount(fixture.world.host);
  node.deplete(fixture.world.host, { tile: { x: 1, y: 2 }, level: 0, worldViewId: 7, tick: 10, ticks: 5, data: null });
  assert.deepEqual(fixture.world.callsTo(hide ? 'locs.removeTemporary' : 'locs.replaceTemporary')[0],
    [{ worldViewId: 7 }, 1, ...(hide ? [] : [2]), { x: 1, y: 2 }, 0, { lifetimeTicks: 5 }]);
  current = 'replacement';
  fixture.expire(15);
  assert.equal(current, 'replacement', 'expired depletion cannot clear a newer overlay');
  assert.equal(fixture.world.callsTo('locs.clearTemporary')[0][5], 'first');
  node.deplete(fixture.world.host, { tile: { x: 1, y: 2 }, level: 0, worldViewId: 7, tick: 15, ticks: 5, data: null });
  close();
  assert.equal(current, '', 'unmount clears its own active hide');
});


for (const hide of [false, true]) test(`named ${hide ? 'hidden' : 'replacement'} resources deplete and restore independently at one tile`, () => {
  let token = 0;
  const overlays = new Map<string, string>();
  const write = (...args: unknown[]) => {
    const options = args.at(-1) as { targetSourceKey: string };
    const receipt = { sourceKey: options.targetSourceKey, oldShape: 10, token: String(++token) };
    overlays.set(receipt.sourceKey, receipt.token);
    return receipt;
  };
  const fixture = trackers({ locs: {
    isAdjacentToLoc: () => true,
    livePlacement: (player: import('@runic/kit').Player, _tile: import('@runic/kit').Tile, level: number, id: number, sourceKey: string) => ({
      id, resolvedId: id, sourceKey, shape: 10, rotation: 0, level,
      worldViewId: player.position.worldViewId, identity: 'a'.repeat(64),
    }),
    removeTemporary: write, replaceTemporary: write,
    clearTemporary: (_scope: unknown, _id: number, _tile: unknown, _level: number, _shape: number, expected: string, sourceKey: string) => {
      if (overlays.get(sourceKey) !== expected) return false;
      return overlays.delete(sourceKey);
    },
  } });
  const { world } = fixture, player = world.player(1), root = getRunicRoot(world.registry, world.host);
  root.mountWorld(<ResourceNode ops={['gather']} definition={{ kind: 'finite-named', locIds: [700], skill: 42,
    interval: 1, mode: 'single', respawnTicks: 5, ...(hide ? { hideWhenDepleted: true } : { depletedLocId: 701 }),
    reward: { exchange: { give: [{ item: 800, quantity: 1 }] } },
  }} />);
  const run = (sourceKey: string, tick: number) => world.registry.findActionHandler('finite-named')!({
    player, services: world.host, tick, data: { locId: 700, sourceKey, tile: { x: 1, y: 2 }, level: 0,
      worldViewId: -1, started: true, identity: 'a'.repeat(64) },
  });
  try {
    const first = 'garden:🍄,one', second = 'garden:🍄,two';
    assert.equal(run(first, 1).ok, true);
    assert.equal(run(first, 2).ok, false, 'same source retains its timer even if presentation still reports a live source');
    assert.equal(run(second, 2).ok, true, 'co-anchored sibling has an independent timer');
    assert.equal(fixture.all.get('finite-named.resources')!.nodes.size, 2);
    assert.deepEqual([...overlays.keys()], [first, second]);
    fixture.expire(6);
    assert.deepEqual([...overlays.keys()], [second], 'first expiry clears only its bound overlay');
    assert.equal(run(second, 6).ok, false);
    assert.equal(run(first, 6).ok, true, 'first source can be harvested again');
    overlays.set(second, 'newer-owner');
    fixture.expire(7);
    assert.equal(overlays.get(second), 'newer-owner', 'stale timer cleanup preserves a newer write');
    root.unmount();
    assert.deepEqual([...overlays], [[second, 'newer-owner']], 'unmount only removes owned source writes');
  } finally { root.unmount(); }
});

test('named depletion keys preserve legacy timers and validate names before timer writes', () => {
  const fixture = trackers(), nodes = createDepletion('keys');
  const close = nodes.mount(fixture.world.host);
  const node = { tile: { x: 1, y: 2 }, level: 0, worldViewId: -1, tick: 0, ticks: 5, data: null };
  try {
    assert.equal(nodes.key(node.tile, 0, -1), '0:1:2');
    const names = ['0:1:2', '[1,2]', 'a:b', 'a,b', '🍄'.repeat(128)];
    for (const sourceKey of names) assert.equal(nodes.deplete(fixture.world.host, { ...node, sourceKey }), true);
    assert.equal(nodes.deplete(fixture.world.host, node), true);
    assert.equal(fixture.all.get('keys')!.nodes.size, names.length + 1);
    for (const sourceKey of names) assert.equal(nodes.get(fixture.world.host, node.tile, 0, -1, sourceKey)?.expiryTick, 5);
    for (const sourceKey of ['', '🍄'.repeat(128) + 'a', 'a\0b', '\ud800', 42]) {
      assert.throws(() => nodes.deplete(fixture.world.host, { ...node, sourceKey: sourceKey as string }), /Invalid depletion source key/);
    }
    assert.equal(fixture.all.get('keys')!.nodes.size, names.length + 1);
  } finally { close(); }
});

for (const named of [false, true]) test(`private ${named ? 'named' : 'ordinary'} depletion owns its timer and cleanup across player ID reuse`, () => {
  const fixture = trackers();
  const { world } = fixture;
  const first = world.player(1), peer = world.player(2);
  const nodes = createDepletion('private', { live: 1, depleted: 2 });
  const close = nodes.mount(world.host);
  const sourceKey = named ? 'personal' : undefined;
  const owner = { playerId: first.id, sessionIdentity: first.sessionIdentity };
  const node = { tile: { x: 1, y: 2 }, level: 0, worldViewId: 7, tick: 0, ticks: 5, data: null, sourceKey, owner };
  try {
    const plan = nodes.prepare(world.host, node)!;
    owner.sessionIdentity = 'mutated-after-prepare';
    plan.commit(); plan.afterCommit();
    const original = { playerId: first.id, sessionIdentity: first.sessionIdentity };
    assert.equal(nodes.isDepleted(world.host, node.tile, 0, 7, sourceKey, original), true);
    assert.equal(nodes.isDepleted(world.host, node.tile, 0, 7, sourceKey), false);
    const other = { playerId: peer.id, sessionIdentity: peer.sessionIdentity };
    assert.equal(nodes.deplete(world.host, { ...node, owner: other }), true);
    assert.equal(world.callsTo('locs.replaceTemporary')[0][0].ownerPlayerId, first.id);
    const stale = nodes.prepare(world.host, { ...node, tile: { x: 3, y: 4 }, owner: original })!;
    Object.defineProperty(first, 'sessionIdentity', { value: '1:1', configurable: true });
    assert.throws(() => stale.commit(), /Stale depletion plan/);
    assert.throws(() => nodes.prepare(world.host, { ...node, owner: original }), /Stale depletion owner/);
    assert.equal(nodes.deplete(world.host, { ...node, tick: 2, owner: { playerId: first.id, sessionIdentity: first.sessionIdentity } }), true);
    fixture.expire(5);
    const clears = world.callsTo('locs.clearTemporary');
    assert.equal(clears.length, 1, 'retired session does not issue cleanup against a reused ID');
    assert.equal(clears[0][0].ownerPlayerId, peer.id);
    assert.equal(nodes.isDepleted(world.host, node.tile, 0, 7, sourceKey, { playerId: first.id, sessionIdentity: first.sessionIdentity }), true);
    fixture.expire(7);
    assert.equal(world.callsTo('locs.clearTemporary').length, 2);
  } finally { close(); }
});

test('below-deck depletion retains its signed plane through expiry', () => {
  const fixture = trackers(), { world } = fixture;
  const nodes = createDepletion('hold-resource', { live: 11, depleted: 12 });
  const close = nodes.mount(world.host);
  const tile = { x: 5, y: 7 };
  assert.equal(nodes.deplete(world.host, { tile, level: -1, worldViewId: 7, tick: 10, ticks: 5, data: null }), true);
  assert.equal(nodes.get(world.host, tile, -1, 7)?.level, -1);
  assert.equal(nodes.isDepleted(world.host, tile, 0, 7), false);
  assert.deepEqual(world.callsTo('locs.replaceTemporary')[0], [{ worldViewId: 7 }, 11, 12, tile, -1, { lifetimeTicks: 5 }]);
  fixture.expire(15);
  assert.deepEqual(world.callsTo('locs.clearTemporary')[0], [{ worldViewId: 7 }, 11, tile, -1, 10, 'temporary:1']);
  close();
});

test('depletion rollback attempts timer cleanup even if geometry cleanup throws', () => {
  let reject = true;
  const fixture = trackers({ locs: { clearTemporary: () => { if (reject) throw new Error('cleanup failed'); } } });
  const nodes = createDepletion('rollback-all', { live: 1, depleted: 2 });
  const close = nodes.mount(fixture.world.host);
  const plan = nodes.prepare(fixture.world.host, {tile: {x: 1, y: 2}, level: 0, worldViewId: 7, tick: 0, ticks: 5, data: null})!;
  plan.commit();
  assert.throws(() => plan.rollback(), /Depletion rollback failed/);
  assert.equal(fixture.all.get('rollback-all')!.nodes.size, 0);
  reject = false;
  plan.rollback();
  assert.equal(fixture.world.callsTo('locs.clearTemporary').length, 2, 'failed geometry cleanup retains its owned receipt for retry');
  close();
});

function activityResource(){
 let key:string|undefined='round:1',allowed=true;
 const fixture=trackers({locs:{livePlacement:(player:import('@runic/kit').Player,_tile:import('@runic/kit').Tile,level:number,id?:number)=>({id:id!,resolvedId:id!,shape:10,rotation:0,level,worldViewId:player.position.worldViewId,identity:'a'.repeat(64)}),isAdjacentToLoc:()=>true},actions:{request:()=>({ok:true}),schedule:()=>({ok:true})}},true);
 const {world}=fixture,player=world.player(1),root=getRunicRoot(world.registry,world.host);
 root.mountWorld(<ResourceNode ops={['gather']} definition={{kind:'activity.reeds',locIds:[900],skill:42,interval:3,respawnTicks:5,depletedLocId:902,
  reward:{exchange:{give:[{item:901,quantity:1}]}},continuationKey:()=>key,requires:()=>allowed,commitRequires:()=>allowed,animation:()=>777,
 }} />);
 const request=()=>world.registry.findLocInteraction(900,'gather')!({player,services:world.host,tick:0,locId:900,tile:{x:1,y:2},level:0});
 const handler=world.registry.findActionHandler('activity.reeds')!;
 const run=(data:Json)=>handler({player,services:world.host,tick:3,data});
 return {fixture,world,player,root,request,run,setKey:(value:string|undefined)=>{key=value;},disallow:()=>{allowed=false;}};
}
test('resource activity keys bind queued work and dynamic tool presentation',()=>{
 const f=activityResource();try{
  f.request();const data=f.world.callsTo('actions.request')[0][1].data;assert.equal(data.continuationKey,'round:1');
  assert.equal(f.run(data).ok,true);assert.equal(f.world.callsTo('animation.playerSeq')[0][1],777);
  const next=f.world.callsTo('actions.schedule')[0][1].data;assert.equal(next.continuationKey,'round:1');
  f.setKey('round:2');assert.equal(f.run(next).ok,false);assert.equal(f.player.inv[0].itemId,-1);
  assert.equal(f.run({...next,continuationKey:undefined}).ok,false);
  f.request();const fresh=f.world.callsTo('actions.request').at(-1)![1].data;assert.equal(f.run({...fresh,started:true}).ok,true);assert.equal(f.player.inv[0].itemId,901);
 }finally{f.root.unmount();}
});
for(const key of [undefined,'','x'.repeat(1025)])test(`resource refuses unavailable/malformed continuation key ${key?.length}`,()=>{
 const f=activityResource();try{f.setKey(key);f.request();assert.equal(f.world.callsTo('actions.request').length,0);}finally{f.root.unmount();}
});
for(const change of ['key','requirement'] as const)for(const phase of ['inventory','timer'] as const)test(`resource compensates changed ${change} at ${phase} commit`,()=>{
 const f=activityResource();try{
  f.request();const data=f.world.callsTo('actions.request')[0][1].data;
  const changeGate=()=>change==='key'?f.setKey('round:2'):f.disallow();
  if(phase==='inventory'){
   const write=f.world.host.inventory.setSlot;let once=true;
   f.world.host.inventory.setSlot=(...args)=>{write(...args);if(once){once=false;changeGate();}};
  }else{
   const tracker=f.fixture.all.get('activity.reeds.resources')!.api,add=tracker.add;
   tracker.add=(...args)=>{add(...args);changeGate();};
  }
  assert.equal(f.run({...data,started:true}).ok,false);assert.equal(f.player.inv[0].itemId,-1);
  assert.equal(f.fixture.all.get('activity.reeds.resources')!.nodes.size,0);
  assert.equal(f.world.callsTo('locs.replaceTemporary').length,0);
 }finally{f.root.unmount();}
});

test('resource preconditions may be consumed by the reward without becoming postconditions',()=>{
 const fixture=trackers({locs:{livePlacement:(player:import('@runic/kit').Player,_tile:import('@runic/kit').Tile,level:number,id?:number)=>({id:id!,resolvedId:id!,shape:10,rotation:0,level,worldViewId:player.position.worldViewId,identity:'a'.repeat(64)}),isAdjacentToLoc:()=>true}},true);
 const {world}=fixture,player=world.player(1),root=getRunicRoot(world.registry,world.host);
 root.mountWorld(<ResourceNode ops={['gather']} definition={{kind:'once',locIds:[900],skill:42,interval:3,
  requires:({player})=>player.state.get('claimed')!==true,reward:{state:{claimed:true},exchange:{give:[{item:901,quantity:1}]}},
 }} />);
 try{
  const handler=world.registry.findActionHandler('once')!,data={locId:900,tile:{x:1,y:2},level:0,worldViewId:-1,identity:'a'.repeat(64),started:true};
  assert.equal(handler({player,services:world.host,tick:3,data}).ok,true);assert.equal(player.inv[0].itemId,901);assert.equal(player.state.get('claimed'),true);
  assert.equal(handler({player,services:world.host,tick:4,data}).ok,false);assert.equal(player.inv.filter(e=>e.itemId===901).length,1);
 }finally{root.unmount();}
});
