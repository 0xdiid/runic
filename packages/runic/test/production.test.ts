// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProductionRollbackError, immediateInventory, productionGuard, production, recipeProduction, combineSingles, intoStack, type Unit } from '@runic/kit/production';
import { PENDING_XP_GRANTS } from '@runic/kit/xpGrants';
import { getRunicRoot } from '../src/index';
import { createFakeWorld, type FakePlayer } from '@runic/kit/testing';

// An original recipe: no vanilla imports, skill enums, menus or widget IDs.
const recipe = {
  exchange: { take: [{ item: 101, quantity: 1 }], give: [{ item: 202, quantity: 1 }] },
  xp: 2.5, animation: 7, message: 'Made a lantern.', crafted: { itemId: 202, count: 1 },
};
const lanterns = recipeProduction({
  kind: 'lanterns', group: 'workshop', skill: 4, delay: 3, maxCount: 10,
  recipe: (_data: { count: number }) => recipe,
});
function fill(player: FakePlayer, count: number) {
  for (let slot = 0; slot < count; slot++) player.inv[slot] = { slot, itemId: 101, quantity: 1 };
}

test('declared recipe repeats at authored ticks and stops when materials run out', () => {
  const world = createFakeWorld();
  const player = world.player(1);
  fill(player, 2);
  lanterns.request(player, world.host, { count: 5 }, 2);
  const request = world.callsTo('actions.request')[0][1];
  assert.deepEqual(request.groups, ['workshop']);
  assert.equal(request.replacePendingInGroups, true);
  assert.equal(request.delayTicks, 2);
  const first = lanterns.run({ player, services: world.host, tick: 10, data: { count: 5 } });
  assert.equal(first.ok, true);
  const scheduled = world.callsTo('actions.schedule')[0];
  assert.equal(scheduled[2], 10);
  assert.equal(scheduled[1].delayTicks, 3);
  assert.deepEqual(scheduled[1].groups, ['workshop']);
  assert.deepEqual(scheduled[1].data, { count: 4 });
  assert.equal(lanterns.run({ player, services: world.host, tick: 13, data: scheduled[1].data }).ok, true);
  assert.equal(world.callsTo('actions.schedule').length, 1);
  assert.equal(player.inv.filter(e => e.itemId === 202).length, 2);
  assert.deepEqual(world.callsTo('skills.grantXpTotal').map(([, , total]) => total), [2.5, 5]);
});

for (const failure of ['silent', 'after'] as const) test('recipe compensates ' + failure + ' output rejection including charged input', () => {
  let reject = true;
  const world = createFakeWorld({ inventory: { setSlot: (p: FakePlayer, slot: number, itemId: number, quantity: number, state?: FakePlayer['inv'][number]['state']) => {
    if (reject && itemId === 202) {
      reject = false;
      if (failure === 'after') { p.inv[slot] = { slot, itemId, quantity }; throw new Error('Lost write response'); }
      return;
    }
    p.inv[slot] = { slot, itemId, quantity, ...(state ? { state } : {}) };
  } } });
  const player = world.player(1);
  fill(player, 1);
  player.inv[0].state = { version: 1, charges: 8 };
  const ctx = { player, services: world.host, tick: 0, data: { count: 2 } };
  assert.equal(lanterns.run(ctx).ok, false);
  assert.equal(player.inv[0].itemId, 101);
  assert.equal(player.inv[0].state?.charges, 8);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
  assert.equal(world.callsTo('actions.schedule').length, 0);
  assert.equal(lanterns.run(ctx).ok, true);
  assert.equal(player.inv[0].itemId, 202);
  assert.equal(player.inv[0].state, undefined);
});

for (const field of ['state', 'varbit', 'journal'] as const) test('recipe state, vars and XP rollback with rejected ' + field, () => {
  const world = createFakeWorld();
  const player = world.player(1);
  fill(player, 1);
  player.state.set('uses', 3);
  player.vars.setVarbit(5, 1);
  const setState = player.state.set, setVarbit = player.vars.setVarbit;
  player.state.set = (key, value) => {
    if (field === 'state' && key === 'uses' && value === 4) return;
    if (field === 'journal' && key === PENDING_XP_GRANTS) return;
    setState(key, value);
  };
  player.vars.setVarbit = (key, value) => { if (field !== 'varbit' || value !== 2) setVarbit(key, value); };
  const loop = recipeProduction({ kind: 'stateful', skill: 4, delay: 1,
    recipe: (_: { count: number }) => ({ ...recipe, state: { uses: 4 }, vars: [{ kind: 'varbit' as const, id: 5, value: 2 }] }),
  });
  assert.equal(loop.run({ player, services: world.host, tick: 0, data: { count: 1 } }).ok, false);
  assert.equal(player.inv[0].itemId, 101);
  assert.equal(player.state.get('uses'), 3);
  assert.equal(player.vars.getVarbit(5), 1);
  assert.equal(player.state.has(PENDING_XP_GRANTS), false);
  assert.equal(player.state.has('runic.xpIssued:production:stateful'), false);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
});

test('production XP recovers after a lost host response; presentation failures cannot repeat inputs', () => {
  let unavailable = true, earned = 0;
  const totals = new Map<string, number>();
  const world = createFakeWorld({
    skills: { grantXpTotal: (_p: FakePlayer, _skill: number, total: number, context: { grantKey: string }) => {
      const previous = totals.get(context.grantKey) ?? 0;
      earned += Math.max(0, total - previous); totals.set(context.grantKey, Math.max(previous, total));
      if (unavailable) throw new Error('Response lost');
    } },
    animation: { playerSeq: () => { throw new Error('Client unavailable'); } },
    messages: { game: () => { throw new Error('Client unavailable'); } },
  });
  const player = world.player(1);
  fill(player, 2);
  const ctx = { player, services: world.host, tick: 0, data: { count: 2 } };
  const root = getRunicRoot(world.registry, world.host);
  try {
    assert.equal(lanterns.run(ctx).ok, true);
    assert.equal(lanterns.run({ ...ctx, data: { count: 1 } }).ok, true);
    assert.equal(player.inv.filter(e => e.itemId === 202).length, 2);
    assert.equal(earned, 5);
    assert.ok(player.state.has(PENDING_XP_GRANTS));
    unavailable = false;
    world.events.emit('player:login', { player });
    world.advance(10);
    assert.equal(player.state.has(PENDING_XP_GRANTS), false);
    assert.equal(earned, 5);
    assert.equal(totals.size, 1, 'bounded receipt stream per production kind and skill');
  } finally { root.unmount(); }
});

test('invalid count and timing reject before consuming materials or requesting actions', () => {
  const world = createFakeWorld(), player = world.player(1);
  fill(player, 1);
  for (const count of [0, -1, 1.5, 11, Infinity]) {
    assert.equal(lanterns.run({ player, services: world.host, tick: 0, data: { count } }).ok, false);
    lanterns.request(player, world.host, { count }, 1);
  }
  const invalid = recipeProduction({ kind: 'bad', skill: 4, delay: -1, recipe: (_: { count: number }) => recipe });
  assert.equal(invalid.run({ player, services: world.host, tick: 0, data: { count: 1 } }).ok, false);
  assert.equal(player.inv[0].itemId, 101);
  assert.equal(world.callsTo('actions.request').length, 0);
});

test('custom slot planners cannot overwrite an inventory changed while planning', () => {
  const world = createFakeWorld(), player = world.player(1);
  fill(player, 1);
  const loop = production({ kind: 'custom', skill: 4, delay: 1,
    recipe: (_: { count: number }) => true,
    unit: (): Unit => { player.inv[0].quantity = 2; return { writes: [[0, 202, 1]], xp: 3 }; },
    more: () => false,
  });
  assert.equal(loop.run({ player, services: world.host, tick: 0, data: { count: 1 } }).ok, false);
  assert.equal(player.inv[0].quantity, 2);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
});

test('slot helpers require distinct inputs and never add an output stack to itself', () => {
  assert.equal(combineSingles([{ slot: 0, itemId: 101, quantity: 1 }], 101, 101, 202), undefined);
  assert.deepEqual(combineSingles([{ slot: 0, itemId: 101, quantity: 1 }, { slot: 1, itemId: 101, quantity: 1 }], 101, 101, 202), [[0, 202, 1], [1, -1, 0]]);
  assert.deepEqual(intoStack([{ slot: 0, itemId: 101, quantity: 4 }], 0, 101, 2), [[0, 101, 2]]);
});

test('declared exchange frees capacity and initializes output instances independently', () => {
  const world = createFakeWorld(), player = world.player(1);
  for (let slot = 0; slot < player.inv.length; slot++) player.inv[slot] = { slot, itemId: 303, quantity: 1 };
  player.inv[0] = { slot: 0, itemId: 101, quantity: 1, state: { version: 1, charges: 6 } };
  const loop = recipeProduction({ kind: 'charged', skill: 4, delay: 1,
    recipe: (_: { count: number }) => ({ exchange: {
      take: [{ item: 101, quantity: 1 }], give: [{ item: 202, quantity: 1, metadata: { version: 1 as const, charges: 12 } }],
    } }),
  });
  assert.equal(loop.run({ player, services: world.host, tick: 0, data: { count: 1 } }).ok, true);
  assert.equal(player.inv[0].itemId, 202);
  assert.equal(player.inv[0].state?.charges, 12);
  assert.equal(player.state.has('runic.xpIssued:production:charged'), false, 'a no-XP recipe creates no XP stream');
});

test('requirements are rechecked for every scheduled unit', () => {
  const world = createFakeWorld(), player = world.player(1);
  fill(player, 2);
  let eligible = true;
  const loop = recipeProduction({ kind: 'gated', skill: 4, delay: 2,
    recipe: (_: { count: number }) => recipe, ready: () => eligible,
  });
  const ctx = { player, services: world.host, tick: 0, data: { count: 2 } };
  assert.equal(loop.run(ctx).ok, true);
  eligible = false;
  assert.equal(loop.run({ ...ctx, tick: 2, data: world.callsTo('actions.schedule')[0][1].data }).ok, false);
  assert.equal(player.inv[1].itemId, 101);
  assert.equal(world.callsTo('actions.schedule').length, 1);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 1);
});

test('multi-skill production journals all awards with inventory and compensates rejected journal writes', () => {
  const world = createFakeWorld(), player = world.player(1); fill(player, 1);
  let reject = true; const set = player.state.set;
  player.state.set = (key, value) => { if (reject && key === PENDING_XP_GRANTS) return; set(key, value); };
  const executor = recipeProduction({ kind: 'original.composite', skill: 4, delay: 0,
    recipe: (_: { count: number }) => ({ ...recipe, xp: [{ skill: 4, amount: 2.5 }, { skill: 9, amount: 7 }] }) });
  const ctx = { player, services: world.host, tick: 0, data: { count: 1 } };
  assert.equal(executor.run(ctx).ok, false); assert.equal(player.inv[0].itemId, 101);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
  assert.equal(player.state.has('runic.xpIssued:production:original.composite'), false);
  reject = false; assert.equal(executor.run(ctx).ok, true);
  assert.deepEqual(world.callsTo('skills.grantXpTotal').map(call => [call[1], call[2]]), [[4, 2.5], [9, 7]]);
});

for (const xp of [[{ skill: -1, amount: 2 }], [{ skill: 1.5, amount: 2 }], [{ skill: 4, amount: -1 }],
  [{ skill: 4, amount: Infinity }], [{ skill: 4, amount: Number.MAX_VALUE }]])
test(`production rejects invalid multi-skill XP ${JSON.stringify(xp)} before consuming materials`, () => {
  const world = createFakeWorld(), player = world.player(1); fill(player, 1);
  const executor = recipeProduction({ kind: 'original.invalid', skill: 4, delay: 0,
    recipe: (_: { count: number }) => ({ ...recipe, xp }) });
  assert.equal(executor.run({ player, services: world.host, tick: 0, data: { count: 1 } }).ok, false);
  assert.equal(player.inv[0].itemId, 101); assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
});

test('repeat presentation receives scheduling status and cannot undo a committed unit', () => {
  for (const accepted of [true, false]) {
    const world = createFakeWorld({ actions: { schedule: () => ({ ok: accepted }) } }), player = world.player(1);
    fill(player, 2); let reported: boolean | undefined;
    const executor = recipeProduction({ kind: 'original.feedback', skill: 4, delay: 2,
      recipe: (_: { count: number }) => recipe,
      onRepeat: (_p, _s, _r, _d, scheduled) => { reported = scheduled; throw Error('Presentation unavailable'); },
    });
    assert.equal(executor.run({ player, services: world.host, tick: 3, data: { count: 2 } }).ok, true);
    assert.equal(reported, accepted); assert.equal(player.inv[0].itemId, 202);
    assert.equal(world.callsTo('skills.grantXpTotal')[0][2], 2.5);
  }
});

test('incomplete inventory compensation throws and still restores other slots', () => {
  const world = createFakeWorld({ inventory: { setSlot: (p: FakePlayer, slot: number, itemId: number, quantity: number) => {
    if (slot === 1 && itemId === 101) return; // Refuse compensation silently.
    p.inv[slot] = { slot, itemId, quantity };
    if (slot === 1 && itemId === 202) throw Error('Lost output acknowledgement');
  } } });
  const player = world.player(1); fill(player, 2);
  const loop = recipeProduction({ kind: 'rollback.slots', skill: 4, delay: 0,
    recipe: (_: { count: number }) => ({ exchange: { take: [{ item: 101, quantity: 2 }], give: [{ item: 202, quantity: 2 }] } }),
  });
  assert.throws(() => loop.run({ player, services: world.host, tick: 0, data: { count: 1 } }), ProductionRollbackError);
  assert.equal(player.inv[0].itemId, 101); assert.equal(player.inv[1].itemId, 202);
});
test('participant rollback failure cannot mask compensation of state, vars, XP and inventory', () => {
  const world = createFakeWorld(); const player = world.player(1); fill(player, 1);
  player.state.set('a', 1); player.state.set('b', 2); player.vars.setVarbit(5, 1);
  const set = player.state.set;
  player.state.set = (key, value) => { if (key === 'b' && value === 2) return; set(key, value); };
  const loop = production({ kind: 'rollback.all', skill: 4, delay: 0, recipe: (_: { count: number }) => true, more: () => false,
    unit: () => ({ ...recipe, state: { a: 3, b: 4 }, vars: [{ kind: 'varbit' as const, id: 5, value: 2 }],
      transaction: { commit() { throw Error('Commit rejected'); }, rollback() { throw Error('Participant restoration rejected'); } } }),
  });
  assert.throws(() => loop.run({ player, services: world.host, tick: 0, data: { count: 1 } }), ProductionRollbackError);
  assert.equal(player.inv[0].itemId, 101); assert.equal(player.state.get('a'), 1); assert.equal(player.state.get('b'), 4);
  assert.equal(player.vars.getVarbit(5), 1); assert.equal(player.state.has(PENDING_XP_GRANTS), false);
  assert.equal(player.state.has('runic.xpIssued:production:rollback.all'), false);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
});

for (const changed of ['varp', 'varbit'] as const)
test(`declared ${changed} refuses stale preconditions after item writes without clobbering external state`, () => {
  const world = createFakeWorld({ inventory: { setSlot: (p: FakePlayer, slot: number, itemId: number, quantity: number) => {
    p.inv[slot] = { slot, itemId, quantity };
    if (itemId === 202) {
      if (changed === 'varp') p.vars.setVarp(5, 99); else p.vars.setVarbit(5, 99);
    }
  } } });
  const player = world.player(1); fill(player, 1);
  const loop = production({ kind: 'original.guarded', skill: 4, delay: 0,
    recipe: (_: {count:number}) => true, more: () => false,
    unit: () => ({ ...recipe, vars: [{kind: changed, id: 5, value: 2}] }),
  });
  assert.equal(loop.run({player, services: world.host, tick: 0, data:{count:1}}).ok, false);
  assert.equal(player.inv[0].itemId, 101);
  assert.equal(changed === 'varp' ? player.vars.getVarp(5) : player.vars.getVarbit(5), 99);
  assert.equal(player.state.has(PENDING_XP_GRANTS), false);
  assert.equal(world.callsTo('skills.grantXpTotal').length, 0);
});

for (const reject of ['before', 'after', 'none'] as const)
test(`read-only production guards validate both sides of an auxiliary transition: ${reject}`, () => {
  const world = createFakeWorld(), player = world.player(1); fill(player, 1);
  player.vars.setVarp(5, 1);
  const phases: number[] = [];
  const loop = production({ kind: 'original.transition', skill: 4, delay: 0,
    recipe: (_: {count:number}) => true, more: () => false,
    unit: () => ({ ...recipe, vars: [{kind: 'varp' as const, id: 5, value: 2}],
      transaction: productionGuard(
        () => { phases.push(player.vars.getVarp(5)); return reject !== 'before' && player.vars.getVarp(5) === 1; },
        () => { phases.push(player.vars.getVarp(5)); return reject !== 'after' && player.vars.getVarp(5) === 2; }),
    }),
  });
  assert.equal(loop.run({player, services:world.host,tick:0,data:{count:1}}).ok, reject === 'none');
  assert.deepEqual(phases, reject === 'before' ? [1] : [1,2]);
  assert.equal(player.inv[0].itemId, reject === 'none' ? 202 : 101);
  assert.equal(player.vars.getVarp(5), reject === 'none' ? 2 : 1);
  assert.equal(world.callsTo('skills.grantXpTotal').length, reject === 'none' ? 1 : 0);
  assert.equal(player.state.has(PENDING_XP_GRANTS), false);
});

for(const failure of ['none','refuse','lost'])test(`direct production synchronizes ${failure==='none'?'committed':'restored'} inventory without dropped or duplicate snapshot effects: ${failure}`,()=>{
 const w=createFakeWorld(),p=w.player(1);p.inv[0]={slot:0,itemId:101,quantity:1};const set=w.host.inventory.setSlot;let once=true;
 w.host.inventory.setSlot=(...a)=>{if(once&&failure!=='none'){once=false;if(failure==='lost'){set(...a);throw Error('lost write reply');}return;}set(...a);};
 const direct=production<true,{count:number}>({kind:'direct.fill',facade:immediateInventory,skill:4,delay:0,maxCount:1,recipe:()=>true,more:()=>false,unit:()=>({writes:[[0,202,1]]})});
 const result=direct.run({player:p,services:w.host,tick:1,data:{count:1}});
 assert.equal(result.ok,failure==='none');assert.equal(p.inv[0].itemId,failure==='none'?202:101);
 assert.equal(w.callsTo('inventory.syncNow').length,1);assert.ok(!result.effects?.some(e=>e.type==='inventorySnapshot'));
 assert.equal(w.callsTo('events.emit').filter(v=>v[0]==='production:commit').length,failure==='none'?1:0);
});
