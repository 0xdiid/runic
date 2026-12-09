// @test-environment: unit
// The per-actor glow registry: set/update/clear, kinds, phase, mute, and the zero-allocation read.
import assert from 'node:assert/strict';
import { actorGlowCount, actorGlowPhase, clearActorGlows, muteActorGlows, readActorGlow, setActorGlow } from '../render/vfx/actorFx';

const out = new Float32Array(8);
clearActorGlows();
assert.equal(readActorGlow('player', 7, out), false);
assert.deepEqual(Array.from(out), [0, 0, 0, 0, 0, 0, 0, 0]);

setActorGlow('player', 7, 0xff8000);
assert.equal(actorGlowCount(), 1);
assert.equal(readActorGlow('player', 7, out), true);
assert.ok(Math.abs(out[0] - 1) < 1e-6 && Math.abs(out[1] - 128 / 255) < 1e-6 && out[2] === 0);
assert.equal(out[3], 1);
assert.equal(out[4], 3);
assert.equal(out[5], Math.fround(actorGlowPhase(7)));

// update in place keeps the phase
const phase = out[5];
setActorGlow('player', 7, 0x0000ff, 0.5, 4);
readActorGlow('player', 7, out);
assert.deepEqual([out[2], out[3], out[4], out[5]], [1, 0.5, 4, phase]);
assert.equal(actorGlowCount(), 1);

// kinds do not collide
assert.equal(readActorGlow('npc', 7, out), false);
setActorGlow('npc', 7, 0x00ff00);
assert.equal(actorGlowCount(), 2);
setActorGlow('npc', 7, undefined);
assert.equal(actorGlowCount(), 1);

// amount <= 0 ends it; amount clamps to 1
setActorGlow('player', 7, 0xffffff, 3);
readActorGlow('player', 7, out);
assert.equal(out[3], 1);
setActorGlow('player', 7, 0xffffff, 0);
assert.equal(actorGlowCount(), 0);

// phase is within [0, 1) and differs between ids
for (const id of [0, 1, 2, 99, 65535, -3]) {
    const p = actorGlowPhase(id);
    assert.ok(p >= 0 && p < 1, String(id));
}
assert.notEqual(actorGlowPhase(1), actorGlowPhase(2));

// mute clears and ignores
setActorGlow('player', 1, 0x123456);
muteActorGlows(true);
assert.equal(actorGlowCount(), 0);
setActorGlow('player', 1, 0x123456);
assert.equal(actorGlowCount(), 0);
muteActorGlows(false);
setActorGlow('player', 1, 0x123456);
assert.equal(actorGlowCount(), 1);
clearActorGlows();
assert.equal(actorGlowCount(), 0);
console.log('vfx-actorfx ok');
