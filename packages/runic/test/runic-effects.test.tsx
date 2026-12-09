// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { defineTimedEffect, getRunicRoot, useTimedEffect, type TimedEffectControls } from "../src/index";
import { createFakeWorld } from "@runic/kit/testing";
import { commitStates, prepareSnapshotChange } from "@runic/kit/stateTransactions";
import { composeProductionTransactions } from "@runic/kit/production";

test("save formats, death/teleport/hitpoint ends, varbit dedupe, end reasons", () => {
  const world = createFakeWorld();
  const player = world.player(3);
  const ends: string[] = [];
  const COOLDOWN = defineTimedEffect({
    key: "cooldown", duration: 500, varbit: { id: 100, unit: 10 }, clearOnTeleport: true,
    encode: (clock) => clock.remaining,
    decode: (saved) => (typeof saved === "number" ? { remaining: saved } : undefined),
    onEnd: (_p, _s, reason) => void ends.push(reason),
  });

  COOLDOWN.restore(player, { cooldown: 245 });
  assert.equal(COOLDOWN.remaining(player), 245);
  assert.deepEqual(COOLDOWN.serialize(player), { cooldown: 245 }, "custom save format round-trips");
  COOLDOWN.restore(player, { cooldown: 501 });
  assert.equal(COOLDOWN.remaining(player), 0, "out-of-range saves are rejected");

  COOLDOWN.restore(player, { cooldown: 100 });
  player.movement.teleportGeneration++;
  assert.equal(COOLDOWN.remaining(player), 0, "a teleport ends a clearOnTeleport effect");
  assert.deepEqual(COOLDOWN.serialize(player), {});
  player.movement.teleportGeneration = 0;

  COOLDOWN.restore(player, { cooldown: 100 });
  player.combat.generation++;
  assert.equal(COOLDOWN.remaining(player), 0, "death ends it");
  player.combat.generation = 0;

  COOLDOWN.restore(player, { cooldown: 100 });
  player.hp = 0;
  assert.equal(COOLDOWN.remaining(player), 0, "zero hitpoints ends it");
  player.hp = 10;

  COOLDOWN.sync(player, world.host, 95);
  COOLDOWN.sync(player, world.host, 91);
  COOLDOWN.sync(player, world.host, 90);
  assert.deepEqual(world.callsTo("vars.queueVarbit").map(([, id, v]) => [id, v]), [[100, 10], [100, 9]], "varbit sends only on change, rounded up");

  COOLDOWN.clear(player, world.host);
  COOLDOWN.clear(player, world.host);
  assert.deepEqual(ends, ["cleared"], "onEnd fires once, only when something was active");
});

test("the default save format keeps the pulse clock and rejects bad pulses", () => {
  const world = createFakeWorld();
  const player = world.player(1);
  const POISON = defineTimedEffect({ key: "poison", duration: 10, interval: 3 });
  POISON.restore(player, { poison: { remaining: 7, untilPulse: 2 } });
  assert.deepEqual(POISON.serialize(player), { poison: { remaining: 7, untilPulse: 2 } });
  POISON.restore(player, { poison: { remaining: 7, untilPulse: 4 } });
  assert.equal(POISON.read(player), undefined, "untilPulse beyond the interval is rejected");
});

test("useTimedEffect: pulses, catch-up after a jump, expiry, login resume and logout", () => {
  const world = createFakeWorld();
  const root = getRunicRoot(world.registry, world.host);
  const ends: string[] = [];
  const pulses: Array<[number, number, number]> = [];
  const POISON = defineTimedEffect({ key: "poison", duration: 10, interval: 3, varbit: { id: 5, unit: 1 }, onEnd: (p, _s, reason) => void ends.push(`${p.id}:${reason}`) });
  let controls!: TimedEffectControls;
  function Ticker() {
    controls = useTimedEffect(POISON, { onPulse: (p, tick, n) => void pulses.push([p.id, tick, n]) });
    return null;
  }
  root.mountWorld(<Ticker />);
  const p = world.player(1);

  controls.start(p, world.tick);
  assert.ok(controls.tracking(p));
  world.advance(3);
  assert.deepEqual(pulses, [[1, 3, 1]], "first pulse after one interval");
  assert.equal(POISON.remaining(p), 7);
  controls.advance(p, world.tick);
  assert.equal(POISON.remaining(p), 7, "a repeated tick is a no-op");
  assert.equal(p.vars.getVarbit(5), 7, "the client countdown follows");

  world.tick += 6;
  world.advance(1);
  assert.deepEqual(pulses.at(-1), [1, 10, 2], "a jump of seven ticks catches up two pulses");
  assert.deepEqual(ends, ["1:expired"]);
  assert.equal(controls.tracking(p), false);
  assert.equal(p.state.has("poison"), false);

  // A saved clock resumes from the current tick at login; offline time does not count.
  const q = world.player(2);
  POISON.restore(q, { poison: { remaining: 4, untilPulse: 1 } });
  world.tick += 100;
  world.events.emit("player:login", { player: q });
  assert.ok(controls.tracking(q));
  world.advance(1);
  assert.equal(POISON.remaining(q), 3);
  assert.deepEqual(pulses.at(-1), [2, world.tick, 1]);
  world.events.emit("player:logout", { playerId: 2, username: "p2" });
  assert.equal(controls.tracking(q), false, "logout stops the clock");
  world.advance(5);
  assert.equal(POISON.remaining(q), 3);

  // An effect ended outside the component (death) is cleared on the next tick.
  world.events.emit("player:login", { player: q });
  q.combat.generation++;
  world.advance(1);
  assert.equal(controls.tracking(q), false);
  root.unmount();
  assert.equal(world.registry.all("tick").length, 0, "unmount releases the tick handler");
});

function atomicEffect() {
  const world = createFakeWorld(), player = world.player(1);
  const root = getRunicRoot(world.registry, world.host);
  const effect = defineTimedEffect({ key: 'atomic', duration: 10, interval: 3, varbit: { id: 77, unit: 1 } });
  let controls!: TimedEffectControls, value = 0, failValue: 'refuse' | 'lost' | undefined;
  function Ticker() {
    controls = useTimedEffect(effect, { preparePulse: (_p, _t, pulses) => prepareSnapshotChange(() => value, next => {
      const failure = failValue; failValue = undefined;
      if (failure !== 'refuse') value = next;
      if (failure === 'lost') throw Error('lost pulse reply');
    }, value + pulses) });
    return null;
  }
  root.mountWorld(<Ticker />);
  return { world, player, root, effect, controls, value: () => value, fail: (mode: 'refuse' | 'lost') => { failValue = mode; } };
}

test('prepared effect startup is read-only and composes with a failing enclosing cost', () => {
  const f = atomicEffect();
  try {
    const plan = f.controls.prepareStart(f.player, 0);
    assert.equal(f.player.state.has('atomic'), false);
    assert.equal(f.player.vars.getVarbit(77), 0);
    assert.equal(f.controls.tracking(f.player), false);
    const joined = composeProductionTransactions(plan, { commit() { throw Error('cost refused'); }, rollback() {} });
    assert.equal(commitStates([joined]), false);
    assert.equal(f.player.state.has('atomic'), false);
    assert.equal(f.player.vars.getVarbit(77), 0);
    assert.equal(f.controls.tracking(f.player), false);
    assert.equal(f.world.callsTo('vars.queueVarbit').length, 0);
    const accepted = f.controls.prepareStart(f.player, 0);
    assert.equal(commitStates([accepted]), true);
    assert.equal(f.controls.tracking(f.player), false, 'derived tracking waits for the enclosing commit');
    accepted.afterCommit?.();
    f.controls.advance(f.player, 3);
    assert.equal(f.value(), 1);
  } finally { f.root.unmount(); }
});

for (const fault of ['pulse', 'clock', 'varbit'] as const) for (const mode of ['refuse', 'lost'] as const)
  test(`prepared pulse compensates ${fault} ${mode} and retries the original cursor once`, () => {
    const f = atomicEffect();
    try {
      f.controls.start(f.player, 0);
      const before = JSON.stringify(f.player.state.get('atomic'));
      if (fault === 'pulse') f.fail(mode);
      if (fault === 'clock') {
        const set = f.player.state.set.bind(f.player.state); let once = true;
        f.player.state.set = (key, value) => {
          if (once && key === 'atomic') { once = false; if (mode === 'lost') { set(key, value); throw Error('lost state reply'); } return; }
          set(key, value);
        };
      }
      if (fault === 'varbit') {
        const set = f.player.vars.setVarbit.bind(f.player.vars); let once = true;
        f.player.vars.setVarbit = (bit, value) => {
          if (once && bit === 77) { once = false; if (mode === 'lost') { set(bit, value); throw Error('lost countdown reply'); } return; }
          set(bit, value);
        };
      }
      assert.throws(() => f.controls.advance(f.player, 3));
      assert.equal(f.value(), 0);
      assert.equal(JSON.stringify(f.player.state.get('atomic')), before);
      assert.equal(f.player.vars.getVarbit(77), 10);
      f.controls.advance(f.player, 3);
      assert.equal(f.value(), 1);
      assert.equal(f.effect.remaining(f.player), 7);
      f.controls.advance(f.player, 3); assert.equal(f.value(), 1);
      f.controls.advance(f.player, 100); assert.equal(f.value(), 3, 'catch-up stops at the actual effect lifetime');
      assert.equal(f.effect.remaining(f.player), 0);
      assert.equal(f.player.vars.getVarbit(77), 0);
    } finally { f.root.unmount(); }
  });

for (const change of ['death', 'travel', 'unmount'] as const) test(`prepared startup refuses stale ${change}`, () => {
  const f = atomicEffect();
  try {
    const plan = f.controls.prepareStart(f.player, 0);
    if (change === 'death') f.player.combat.generation++;
    if (change === 'travel') f.player.movement.teleportGeneration++;
    if (change === 'unmount') f.root.unmount();
    assert.equal(commitStates([plan]), false);
    assert.equal(f.player.state.has('atomic'), false);
    assert.equal(f.player.vars.getVarbit(77), 0);
  } finally { f.root.unmount(); }
});

test('a rejected death clear retains tracking and retries both state and countdown', () => {
  const f = atomicEffect();
  try {
    f.controls.start(f.player, 0); f.player.combat.generation++;
    const set = f.player.vars.setVarbit.bind(f.player.vars); let once = true;
    f.player.vars.setVarbit = (bit, value) => { if (once && bit === 77 && value === 0) { once = false; return; } set(bit, value); };
    assert.throws(() => f.controls.advance(f.player, 1));
    assert.equal(f.controls.tracking(f.player), true);
    assert.equal(f.player.state.has('atomic'), true);
    assert.equal(f.player.vars.getVarbit(77), 10);
    f.controls.advance(f.player, 1);
    assert.equal(f.controls.tracking(f.player), false);
    assert.equal(f.player.state.has('atomic'), false);
    assert.equal(f.player.vars.getVarbit(77), 0);
    assert.equal(f.value(), 0);
  } finally { f.root.unmount(); }
});

test('a reused player ID adopts the new account clock and rejects the retired control handle', () => {
  const f = atomicEffect();
  try {
    f.controls.start(f.player, 0);
    const replacement = f.world.player(1);
    f.effect.restore(replacement, { atomic: { remaining: 6, untilPulse: 3 } });
    f.world.events.emit('player:login', { player: replacement });
    f.controls.advance(f.player, 3);
    assert.equal(f.effect.remaining(replacement), 6);
    f.world.advance(3);
    assert.equal(f.effect.remaining(replacement), 3);
    assert.equal(f.effect.remaining(f.player), 10, 'retired actor is never changed');
    assert.equal(f.value(), 1);
  } finally { f.root.unmount(); }
});
test('a retired tracked actor cannot publish a countdown to its reused connection ID', () => {
  const f = atomicEffect();
  try {
    f.controls.start(f.player, 0);
    const sends = f.world.callsTo('vars.queueVarbit').length;
    const replacement = f.world.player(1);
    f.world.advance(3);
    assert.equal(f.controls.tracking(replacement), false);
    assert.equal(f.effect.remaining(f.player), 10);
    assert.equal(f.value(), 0);
    assert.equal(f.world.callsTo('vars.queueVarbit').length, sends);
  } finally { f.root.unmount(); }
});
