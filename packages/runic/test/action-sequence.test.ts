// @test-environment: unit
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actionSequence, type ActionSequenceDefinition, type SequenceEnd } from '@runic/kit/actionSequence';
import { createFakeWorld } from '@runic/kit/testing';
import type { ActionRequest, LockState } from '@runic/kit';
import { createElement } from 'react';
import { getRunicRoot, useActionSequence } from '../src/index';

function fixture() {
  let serial = 0, actionSerial = 0, owner: number | undefined, name: string | undefined, state: LockState = 'none';
  let reject = false, lost = false, due = 3, stepThrows = false, cancelThrows = false, releaseThrows = false;
  const queue = new Map<string, ActionRequest>(), steps: string[] = [], ended: SequenceEnd[] = [];
  const world = createFakeWorld({ actions: {
    schedule: (_id: number, request: ActionRequest, tick: number) => {
      if (reject) return { ok: false, reason: 'full' };
      const actionId = String(++actionSerial); queue.set(actionId, request);
      if (lost) throw Error('Lost schedule reply');
      return { ok: true, actionId, executeTick: Math.max(tick + request.delayTicks!, due) };
    },
    cancelSequence: (p: { locks: { owned(key: string): number | undefined } }, kind: string, token: number) => {
      if (cancelThrows) throw Error('Cancel failed');
      if (p.locks.owned(kind) !== token) return 0;
      let count = 0; for (const [id, entry] of queue) if (entry.kind === kind && (entry.data as { token?: number }).token === token) { queue.delete(id); count++; }
      return count;
    },
    pending: (_p: unknown, id: string) => queue.has(id),
    cancel: (_p: unknown, id: string) => { if (cancelThrows) throw Error('Cancel failed'); return queue.delete(id); },
  } });
  const player = world.player(1);
  Object.defineProperty(player, 'locks', { value: {
    get state() { return state; }, set state(value: LockState) { state = value; owner = undefined; name = undefined; },
    acquire(value: LockState, key?: string) { if (state !== 'none') return undefined; state = value; name = key; return owner = ++serial; },
    owned(key: string) { return name === key ? owner : undefined; },
    owns(token: number) { return owner === token; },
    release(token: number) { if (releaseThrows) throw Error('Release failed'); if (token !== owner) return false; owner = undefined; name = undefined; state = 'none'; return true; },
  } });
  const definition: ActionSequenceDefinition<{ value: string }> = { kind: 'original.ritual', lock: 'full', cooldown: 1,
    steps: {
      begin: (_ctx, data) => { steps.push(`begin:${data.value}`); return { result: { ok: true }, next: { step: 'finish', delay: 1, data } }; },
      finish: (_ctx, data) => { steps.push(`finish:${data.value}`); if (stepThrows) throw Error('Step failed'); return { result: { ok: true } }; },
    },
    cleanup: (_p, _h, reason) => { ended.push(reason); },
  };
  const sequence = actionSequence(definition);
  const start = (data = { value: 'seed' }) => sequence.start({ player, services: world.host, tick: 0 }, 'begin', data);
  const payload = () => [...queue.values()].at(-1)!.data as any;
  const run = (data = payload(), tick = 3) => sequence.run({ player, services: world.host, tick, data });
  return { world, player, queue, steps, ended, sequence, definition, start, run, payload,
    reject: () => { reject = true; }, lost: () => { lost = true; }, throws: () => { stepThrows = true; },
    failCleanup: () => { cancelThrows = releaseThrows = true; }, repair: () => { cancelThrows = releaseThrows = false; },
    due: (value: number) => { due = value; } };
}
test('sequence uses actual due tick, snapshots private data and consumes one phase once', () => {
  const f = fixture(), data = { value: 'original' }; f.due(7); f.start(data); data.value = 'edited';
  const payload = f.payload(); assert.deepEqual(Object.keys(payload).sort(), ['sequence', 'token']);
  f.sequence.sweep(); assert.equal(f.player.locks.state, 'full');
  assert.equal(f.run(payload, 6).ok, false); assert.deepEqual(f.steps, ['begin:original']);
  assert.equal(f.run({ ...payload, value: 'forged' }, 7).ok, true);
  assert.equal(f.run(payload, 7).ok, false); assert.deepEqual(f.steps, ['begin:original', 'finish:original']);
  assert.equal(f.player.locks.state, 'none'); assert.deepEqual(f.ended, ['complete']);
});
for (const mode of ['refuse', 'lost'] as const) test(`sequence cleans up after ${mode} schedule response without replaying committed step`, () => {
  const f = fixture(); if (mode === 'refuse') f.reject(); else f.lost();
  assert.equal(f.start().ok, true); assert.deepEqual(f.steps, ['begin:seed']);
  assert.equal(f.player.locks.state, 'none'); assert.deepEqual(f.ended, ['failed']);
  for (const entry of f.queue.values()) assert.equal(f.run(entry.data, 10).ok, false);
});
for (const mode of ['cancel', 'abandon', 'dispose', 'replace'] as const) test(`sequence rejects old delivery after ${mode}`, () => {
  const f = fixture(); f.start(); const payload = f.payload();
  if (mode === 'cancel') f.sequence.cancel(f.player);
  if (mode === 'abandon') { f.queue.clear(); f.sequence.sweep(); }
  if (mode === 'dispose') f.sequence.dispose();
  if (mode === 'replace') { f.player.locks.state = 'full'; f.sequence.sweep(); }
  assert.equal(f.run(payload).ok, false); assert.deepEqual(f.steps, ['begin:seed']);
  assert.equal(f.player.locks.state, mode === 'replace' ? 'full' : 'none');
  assert.equal(f.ended.length, mode === 'replace' ? 0 : 1);
});
test('old token cannot consume a newer sequence or clear its lock', () => {
  const f = fixture(); f.start(); const old = f.payload(); f.sequence.cancel(f.player); f.start();
  assert.equal(f.run(old).ok, false); assert.equal(f.player.locks.state, 'full');
  assert.equal(f.run().ok, true); assert.equal(f.steps.length, 3);
});
test('throwing phase is consumed and releases only its own lock', () => {
  const f = fixture(); f.start(); const data = f.payload(); f.throws();
  assert.equal(f.run(data).ok, false); assert.equal(f.run(data).ok, false);
  assert.equal(f.player.locks.state, 'none'); assert.deepEqual(f.ended, ['failed']);
});
test('cleanup failures retry inert cleanup without running the phase', () => {
  const f = fixture(); f.start(); const data = f.payload(); f.failCleanup(); f.sequence.cancel(f.player);
  assert.equal(f.run(data).ok, false); assert.equal(f.player.locks.state, 'full');
  f.repair(); f.sequence.sweep(); assert.equal(f.player.locks.state, 'none'); assert.equal(f.queue.size, 0);
  assert.deepEqual(f.ended, ['cancelled']); assert.deepEqual(f.steps, ['begin:seed']);
});
test('active or foreign locks reject new starts and unknown step names do not acquire', () => {
  const f = fixture(); assert.equal(f.sequence.start({ player: f.player, services: f.world.host, tick: 0 }, 'toString', { value: 'x' }).ok, false);
  f.player.locks.state = 'full'; assert.equal(f.start().ok, false); f.player.locks.state = 'none';
  f.start(); assert.equal(f.start().ok, false); assert.deepEqual(f.steps, ['begin:seed']);
});

test('Runic sequence lifecycle sweeps abandoned work and disposes the queued action on unmount', () => {
  const f = fixture(); let controller!: ReturnType<typeof actionSequence<{ value: string }>>;
  function Harness() { controller = useActionSequence(f.definition); return null; }
  const root = getRunicRoot(f.world.registry, f.world.host); root.mountWorld(createElement(Harness));
  controller.start({ player: f.player, services: f.world.host, tick: 0 }, 'begin', { value: 'first' });
  f.queue.clear(); f.world.advance(1); assert.equal(f.player.locks.state, 'none'); assert.deepEqual(f.ended, ['abandoned']);
  controller.start({ player: f.player, services: f.world.host, tick: 1 }, 'begin', { value: 'second' });
  const data = f.payload(); root.unmount(); assert.equal(f.queue.size, 0); assert.equal(f.player.locks.state, 'none');
  assert.equal(controller.run({ player: f.player, services: f.world.host, tick: 10, data }).ok, false);
  assert.deepEqual(f.ended, ['abandoned', 'disposed']);
});

test('reentrant phase delivery is rejected and a lock transferred during the step survives cleanup', () => {
  const f = fixture(); f.start(); const data = f.payload();
  f.definition.steps.finish = () => {
    assert.equal(f.run(data).ok, false);
    f.player.locks.state = 'full';
    return { result: { ok: true } };
  };
  assert.equal(f.run(data).ok, true); assert.equal(f.player.locks.state, 'full'); assert.deepEqual(f.ended, []);
  assert.equal(f.run(data).ok, false);
});
test('invalid continuation retains the completed outcome and releases its lock', () => {
  const f = fixture();
  f.definition.steps.begin = (_ctx, data) => ({ result: { ok: true }, next: { step: 'finish', delay: 0, data } });
  assert.equal(f.start().ok, true); assert.equal(f.queue.size, 0); assert.equal(f.player.locks.state, 'none');
  assert.deepEqual(f.ended, ['failed']);
});

for (const lost of [false, true]) test(`declared terminal fallback resolves earned effects on scheduling failure lost=${lost}`, () => {
  const f = fixture(); if (lost) f.lost(); else f.reject();
  f.definition.steps.begin = (_ctx, data) => ({ result: { ok: true, effects: [{ type: 'earned', playerId: 1 }] },
    next: { step: 'finish', delay: 1, data, onScheduleFailure: 'finish' } });
  f.definition.steps.finish = () => { f.steps.push('consequence'); return { result: { ok: true, effects: [{ type: 'consequence', playerId: 1 }] } }; };
  const result = f.start(); assert.deepEqual(result.effects?.map(e => e.type), ['earned', 'consequence']);
  assert.deepEqual(f.steps, ['consequence']); assert.equal(f.player.locks.state, 'none');
  for (const entry of f.queue.values()) assert.equal(f.run(entry.data, 10).ok, false);
  assert.deepEqual(f.steps, ['consequence']);
});

for (const entry of ['explicit', 'delivery', 'start'] as const) test(`fresh sequence retires native orphan through ${entry}`, () => {
  const f = fixture(); f.start(); const old = f.payload(); const before = [...f.steps];
  const restored = actionSequence(f.definition);
  if (entry === 'explicit') restored.recover(f.player, f.world.host);
  if (entry === 'delivery') assert.equal(restored.run({ player: f.player, services: f.world.host, tick: 3, data: old }).ok, false);
  if (entry === 'start') restored.start({ player: f.player, services: f.world.host, tick: 3 }, 'begin', { value: 'new' });
  assert.deepEqual(f.ended, ['abandoned']);
  assert.equal(restored.run({ player: f.player, services: f.world.host, tick: 9, data: old }).ok, false);
  assert.deepEqual(f.steps, entry === 'start' ? [...before, 'begin:new'] : before);
  assert.equal(f.queue.size, entry === 'start' ? 1 : 0);
  assert.equal(f.player.locks.state, entry === 'start' ? 'full' : 'none');
  restored.dispose();
});
test('orphan cleanup retries failed transport and does not release a newer named owner', () => {
  const f = fixture(); f.start(); const restored = actionSequence(f.definition); f.failCleanup();
  restored.recover(f.player, f.world.host); assert.equal(f.player.locks.state, 'full'); assert.equal(f.queue.size, 1);
  f.repair(); f.player.locks.state = 'none'; const token = f.player.locks.acquire('full', 'another.declaration');
  restored.recover(f.player, f.world.host); assert.equal(f.player.locks.owns(token!), true); assert.equal(f.queue.size, 1);
  assert.deepEqual(f.ended, []);
});
test('recovery leaves live sessions and unnamed legacy locks alone', () => {
  const f = fixture(); f.start(); f.sequence.recover(f.player, f.world.host);
  assert.equal(f.queue.size, 1); assert.equal(f.player.locks.state, 'full'); assert.deepEqual(f.ended, []);
  f.sequence.cancel(f.player); const token = f.player.locks.acquire('full');
  actionSequence(f.definition).recover(f.player, f.world.host); assert.equal(f.player.locks.owns(token!), true);
});
test('Runic mount recovers native ownership without resuming old game steps', () => {
  const f = fixture(); f.start();
  function Restored() { useActionSequence(f.definition); return null; }
  const root = getRunicRoot(f.world.registry, f.world.host); root.mountWorld(createElement(Restored));
  assert.equal(f.player.locks.state, 'none'); assert.equal(f.queue.size, 0); assert.deepEqual(f.steps, ['begin:seed']);
  assert.deepEqual(f.ended, ['abandoned']); root.unmount();
});
test('orphan recovery retries cancellation before releasing its named lock', () => {
  const f = fixture(); f.start(); const restored = actionSequence(f.definition);
  f.failCleanup(); restored.recover(f.player, f.world.host);
  assert.equal(f.player.locks.state, 'full'); assert.equal(f.queue.size, 1);
  f.repair(); restored.recover(f.player, f.world.host); restored.recover(f.player, f.world.host);
  assert.equal(f.player.locks.state, 'none'); assert.equal(f.queue.size, 0);
  assert.deepEqual(f.ended, ['abandoned']); assert.deepEqual(f.steps, ['begin:seed']);
});
