// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFxConfig, urlFxExtras } from '../render/vfx/config';
import { locFxFromParams, locFxWord, locParticleNames } from '../render/vfx/locFx';
import {
    EMITTER_FLOATS,
    PARTICLE_BUDGET,
    ParticlePlanner,
    clearAllEmitters,
    clearSquareEmitters,
    emitterSeed,
    emitterTotal,
    emitterVersion,
    eyeFromView,
    frustumPlanes,
    resolvePresetNames,
    setSquareEmitters,
    sphereInFrustum,
    type EmitterRecord,
} from '../render/vfx/particles/emitters';
import { cycleHash, hash32, offsetBounds, particleAt, rnd, rotateXZ, slotHash, slotLife } from '../render/vfx/particles/particleMath';
import { particleFragment, particleVertex, sceneBlock } from '../render/vfx/particles/particleShaders';
import {
    PARTICLE_PRESETS,
    PARTICLE_PRESET_NAMES,
    PRESET_VEC4S,
    emitterRadius,
    packPreset,
    presetIndex,
    slotCount,
    validatePreset,
    validatePresetTable,
    type ParticlePreset,
} from '../render/vfx/particles/presets';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NO_WIND = { x: 0, y: 0, strength: 0 };
const WIND = { x: Math.sin(1), y: -Math.cos(1), strength: 0.5 };

// ---- presets ----
assert.deepEqual(PARTICLE_PRESET_NAMES, ['fireflies', 'mist', 'spray', 'pollen', 'sparkle', 'dust'], 'the starter presets, in a stable order');
assert.deepEqual(validatePresetTable(PARTICLE_PRESETS), [], 'every built-in preset validates');
const fire = PARTICLE_PRESETS.fireflies;
assert.ok(validatePreset('x', { ...fire, blend: 'multiply' }).some((p) => /blend/.test(p)));
assert.ok(validatePreset('x', { ...fire, lifetime: 0 }).some((p) => /lifetime/.test(p)));
assert.ok(validatePreset('x', { ...fire, rate: NaN }).some((p) => /rate/.test(p)));
assert.ok(validatePreset('x', { ...fire, velocity: [1, 2] }).some((p) => /velocity/.test(p)));
assert.ok(validatePreset('x', { ...fire, alpha: { peak: 1, fadeIn: 0.7, fadeOut: 0.7 } }).some((p) => /fadeIn \+ fadeOut/.test(p)));
assert.ok(validatePreset('x', { ...fire, color: [0x1000000, 0] }).some((p) => /color/.test(p)));
assert.ok(validatePreset('bad name!', fire).some((p) => /name/.test(p)));
assert.ok(validatePreset('x', null).length > 0 && validatePreset('x', []).length > 0);
assert.ok(validatePreset('x', { ...fire, spawn: undefined }).some((p) => /spawn/.test(p)));
assert.ok(validatePreset('x', { ...fire, blink: { rate: 1, depth: 3 } }).some((p) => /blink/.test(p)));
assert.equal(presetIndex('mist'), 1);
assert.equal(presetIndex('toString'), -1, 'inherited keys are not presets');
assert.equal(presetIndex('nope'), -1);
assert.deepEqual(resolvePresetNames('mist, spray,mist,nope,bad name'), [1, 2], 'comma lists dedupe and drop unknown / malformed names');
assert.deepEqual(resolvePresetNames(undefined), []);
const packed = packPreset(fire);
assert.equal(packed.length, PRESET_VEC4S * 4);
assert.equal(packed[0], fire.lifetime);
assert.ok(Math.abs(packed[28] - 0xd9 / 255) < 1e-6 && packed[31] === 0, 'start colour and shape code');
assert.equal(slotCount(fire, 1, 1, 1), Math.round(fire.rate * fire.lifetime), 'rate x lifetime');
assert.equal(slotCount(fire, 1, 1, 0), 0);
assert.equal(slotCount(fire, 1, 1, 0.5), Math.round(fire.rate * fire.lifetime * 0.5));
assert.equal(slotCount({ ...fire, rate: 1000 }, 1, 1, 1), fire.maxCount, 'capped at maxCount');
assert.ok(slotCount(PARTICLE_PRESETS.mist, 4, 2, 1) > slotCount(PARTICLE_PRESETS.mist, 1, 1, 1), 'a big loc runs more of a scaled preset');

// ---- the hash ----
assert.equal(hash32(0), 0);
assert.equal(hash32(1), 1753845952, "hash of 1 is pinned: the GLSL twin must give the same");
assert.equal(hash32(0x12345678), hash32(0x12345678));
assert.notEqual(hash32(1), hash32(2));
for (const k of [0, 1, 2, 7, 1000]) {
    const v = rnd(slotHash(12345, 3), k);
    assert.ok(v >= 0 && v < 1, 'rnd is in [0, 1)');
    assert.equal(v * 16777216, Math.floor(v * 16777216), '24 bits, exact in float32');
}
// roughly uniform
let sum = 0;
for (let i = 0; i < 4000; i++) sum += rnd(slotHash(99, i), 0);
assert.ok(Math.abs(sum / 4000 - 0.5) < 0.03, `mean of rnd is near 0.5 (${sum / 4000})`);
assert.notEqual(cycleHash(5, 1), cycleHash(5, 2));

// ---- closed-form particle: determinism and not Math.random ----
const realRandom = Math.random;
Math.random = () => {
    throw new Error('particles must not use Math.random');
};
try {
    const e = { sizeX: 2, sizeY: 1, rot: 1 };
    for (const name of PARTICLE_PRESET_NAMES) {
        const p = PARTICLE_PRESETS[name];
        const a = particleAt(p, 777, 5, 123.456, e, WIND);
        const b = particleAt(p, 777, 5, 123.456, e, WIND);
        assert.deepEqual(a, b, `${name}: same inputs, same particle`);
        assert.notDeepEqual(a, particleAt(p, 778, 5, 123.456, e, WIND), `${name}: another seed gives another particle`);
        assert.notDeepEqual(a, particleAt(p, 777, 6, 123.456, e, WIND), `${name}: another slot gives another particle`);
    }
} finally {
    Math.random = realRandom;
}

// ---- lifetime wrap ----
{
    const p = PARTICLE_PRESETS.mist;
    const e = { sizeX: 4, sizeY: 2, rot: 0 };
    const life = slotLife(p, 42, 3);
    assert.ok(life >= p.lifetime * (1 - p.lifeJitter) - 1e-9 && life <= p.lifetime * (1 + p.lifeJitter) + 1e-9);
    // find a time where the slot is mid-life, then step exactly one life: same age, new cycle, new random spawn
    const t0 = 100;
    const s0 = particleAt(p, 42, 3, t0, e, NO_WIND);
    const s1 = particleAt(p, 42, 3, t0 + life, e, NO_WIND);
    assert.ok(Math.abs(s0.age01 - s1.age01) < 1e-6, 'one lifetime later the particle is at the same point of its life');
    assert.equal(s1.cycle, s0.cycle + 1, 'and has respawned');
    assert.notEqual(s0.x, s1.x, 'respawned elsewhere');
    // age01 stays in [0, 1) across a long sweep, and the cycle count only goes up
    let last = -1;
    for (let t = 0; t < 60; t += 0.137) {
        const s = particleAt(p, 42, 3, t, e, NO_WIND);
        assert.ok(s.age01 >= 0 && s.age01 < 1, `age01 in range at ${t}`);
        assert.ok(s.age >= 0 && s.age < life + 1e-9);
        assert.ok(s.cycle >= last, 'cycle never decreases');
        last = s.cycle;
    }
    // it fades in from zero at birth and out to zero at death
    const born = particleAt(p, 42, 3, t0 - s0.age + 1e-4, e, NO_WIND);
    assert.ok(born.alpha < 0.01, 'invisible at birth');
    const dying = particleAt(p, 42, 3, t0 - s0.age + life - 1e-4, e, NO_WIND);
    assert.ok(dying.alpha < 0.01, 'invisible at death');
}

// ---- bounds of position over life, size and alpha ----
for (const name of PARTICLE_PRESET_NAMES) {
    const p = PARTICLE_PRESETS[name];
    for (const e of [{ sizeX: 1, sizeY: 1, rot: 0 }, { sizeX: 4, sizeY: 2, rot: 1 }, { sizeX: 2, sizeY: 3, rot: 3 }]) {
        for (const w of [NO_WIND, WIND]) {
            const b = offsetBounds(p, e, w);
            const radius = emitterRadius(p, e.sizeX, e.sizeY);
            for (let slot = 0; slot < 24; slot++) {
                for (let t = 0; t < 40; t += 0.31) {
                    const s = particleAt(p, 9001 + slot, slot, t, e, w);
                    const tag = `${name} slot ${slot} t ${t}`;
                    assert.ok(Math.abs(s.x) <= b.x + 1e-9 && Math.abs(s.z) <= b.z + 1e-9, `${tag}: horizontal ${s.x},${s.z} within ${b.x}`);
                    assert.ok(s.y >= b.yMin - 1e-9 && s.y <= b.yMax + 1e-9, `${tag}: height ${s.y} within ${b.yMin}..${b.yMax}`);
                    assert.ok(Math.hypot(s.x, s.y, s.z) <= radius + 1e-9, `${tag}: inside the culling radius ${radius}`);
                    assert.ok(s.alpha >= 0 && s.alpha <= p.alpha.peak + 1e-9, `${tag}: alpha in 0..peak`);
                    const maxSize = Math.max(p.size[0], p.size[1]) * (1 + p.sizeJitter);
                    assert.ok(s.size >= 0 && s.size <= maxSize + 1e-9, `${tag}: size ${s.size} within 0..${maxSize}`);
                    assert.ok(s.r >= 0 && s.g >= 0 && s.b >= 0 && Number.isFinite(s.r + s.g + s.b));
                }
            }
        }
    }
}
// rotation turns the horizontal offsets by quarter turns and leaves height alone
{
    assert.deepEqual(rotateXZ(1, 2, 0), [1, 2]);
    assert.deepEqual(rotateXZ(1, 2, 1), [-2, 1]);
    assert.deepEqual(rotateXZ(1, 2, 2), [-1, -2]);
    assert.deepEqual(rotateXZ(1, 2, 3), [2, -1]);
    assert.deepEqual(rotateXZ(1, 2, 4), [1, 2]);
    const p = PARTICLE_PRESETS.spray;
    const a = particleAt(p, 5, 2, 10.3, { sizeX: 1, sizeY: 1, rot: 0 }, NO_WIND);
    const b = particleAt(p, 5, 2, 10.3, { sizeX: 1, sizeY: 1, rot: 1 }, NO_WIND);
    assert.ok(Math.abs(b.x - -a.z) < 1e-9 && Math.abs(b.z - a.x) < 1e-9 && b.y === a.y, 'rot 1 turns x,z a quarter');
}
// gravity: a droplet launched near the lip comes down over its life; a firefly (no gravity) does not
{
    const e = { sizeX: 1, sizeY: 1, rot: 0 };
    const at = (p: ParticlePreset, seed: number, slot: number, age01: number) => {
        const L = slotLife(p, seed, slot);
        const phase = rnd(slotHash(seed, slot), 0);
        return particleAt(p, seed, slot, (5 + age01 - phase) * L, e, NO_WIND); // cycle 5 (or 4) at age01
    };
    const sp = PARTICLE_PRESETS.spray;
    const a = at(sp, 3, 0, 0.1);
    const b = at(sp, 3, 0, 0.9);
    assert.ok(Math.abs(a.age01 - 0.1) < 1e-6 && Math.abs(b.age01 - 0.9) < 1e-6 && a.cycle === b.cycle);
    assert.ok(b.y < a.y, 'spray falls');
}

// ---- stateless: time is the only input, so a paused clock repeats exactly ----
{
    const p = PARTICLE_PRESETS.fireflies;
    const e = { sizeX: 1, sizeY: 1, rot: 0 };
    const frames = [10, 10.016, 10.033, 10];
    const seen = frames.map((t) => particleAt(p, 4, 1, t, e, WIND));
    assert.deepEqual(seen[0], seen[3], 'jumping back in time gives the same particle (no hidden state)');
    assert.notDeepEqual(seen[0], seen[1]);
}

// ---- emitters: registry, seeds, caps ----
clearAllEmitters();
const rec = (over: Partial<EmitterRecord> = {}): EmitterRecord => ({ preset: 0, x: 10, y: -1, z: 10, sizeX: 1, sizeY: 1, rot: 0, seed: 1, ...over });
const v0 = emitterVersion();
setSquareEmitters(100, [rec(), rec({ seed: 2 })], 64, 64);
assert.equal(emitterTotal(), 2);
assert.ok(emitterVersion() > v0);
setSquareEmitters(101, [rec({ preset: 1 })], 128, 0);
assert.equal(emitterTotal(), 3);
setSquareEmitters(100, [rec()], 64, 64);
assert.equal(emitterTotal(), 2, 'a reload replaces the square\'s emitters');
setSquareEmitters(100, [], 64, 64);
assert.equal(emitterTotal(), 1, 'an empty reload clears them');
clearSquareEmitters(101);
assert.equal(emitterTotal(), 0, 'unloading frees them');
clearSquareEmitters(101); // idempotent
assert.equal(emitterSeed(61125, 10, 20, 0, 0), emitterSeed(61125, 10, 20, 0, 0));
assert.notEqual(emitterSeed(61125, 10, 20, 0, 0), emitterSeed(61125, 11, 20, 0, 0));
assert.notEqual(emitterSeed(61125, 10, 20, 0, 0), emitterSeed(61125, 10, 20, 0, 1));
assert.ok(emitterSeed(61125, 10, 20, 0, 0) < 1 << 24, 'seeds fit a float32 exactly');

// view: a camera at (0, -10, 0) looking down -z, perspective-ish. Build column-major matrices by hand.
function perspective(fovY: number, aspect: number, near: number, far: number): number[] {
    const f = 1 / Math.tan(fovY / 2);
    return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
}
function mul(a: number[], b: number[]): number[] {
    const o = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return o;
}
const translate = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const view = translate(0, 10, 0); // eye at (0, -10, 0)
const eye = eyeFromView(view);
assert.deepEqual(eye.map((v) => Math.round(v) + 0), [0, -10, 0]);
const proj = perspective(1, 1, 0.1, 200);
const vp = mul(proj, view);
const planes = frustumPlanes(vp);
assert.ok(sphereInFrustum(planes, 0, -10, -20, 1), 'in front is visible');
assert.ok(!sphereInFrustum(planes, 0, -10, 20, 1), 'behind the camera is culled');
assert.ok(!sphereInFrustum(planes, 500, -10, -20, 1), 'far to the side is culled');
assert.ok(sphereInFrustum(planes, 500, -10, -20, 600), 'a big enough sphere still touches');

const planner = new ParticlePlanner();
const frame = { viewProj: vp, eye };
const opts = { tier: 'high' as const, strength: 1 };
clearAllEmitters();
assert.equal(planner.plan(frame, opts).length, 0, 'nothing registered, nothing planned');

// distance and frustum cull
setSquareEmitters(1, [
    rec({ x: 0, y: 0, z: -15, seed: 1 }), // in front, near
    rec({ x: 0, y: 0, z: 15, seed: 2 }), // behind
    rec({ x: 0, y: 0, z: -400, seed: 3 }), // far past the range
    rec({ x: 300, y: 0, z: -15, seed: 4 }), // far to the side
], 0, 0);
{
    const out = planner.plan(frame, opts);
    assert.equal(out.length, 1);
    assert.equal(out[0].emitters, 1, 'only the visible, near emitter survives');
    assert.equal(planner.stats.considered, 4);
    assert.equal(out[0].data[3], 1, 'and it is the right one (seed 1)');
    assert.equal(out[0].maxSlots, slotCount(fire, 1, 1, 1));
}
// tiers
assert.equal(planner.plan(frame, { tier: 'off', strength: 1 }).length, 0, 'tier off draws nothing');
assert.equal(planner.plan(frame, { tier: 'high', strength: 0 }).length, 0, 'strength 0 draws nothing');
// caps: 200 fireflies emitters in view, each wanting 18 slots
{
    const many: EmitterRecord[] = [];
    for (let i = 0; i < 200; i++) many.push(rec({ x: (i % 20) - 10, y: 0, z: -12 - Math.floor(i / 20) * 1.5, seed: 100 + i }));
    setSquareEmitters(2, many, 0, 0);
    for (const tier of ['low', 'medium', 'high'] as const) {
        planner.plan(frame, { tier, strength: 1 });
        assert.ok(planner.stats.slots <= PARTICLE_BUDGET[tier], `${tier}: ${planner.stats.slots} slots within ${PARTICLE_BUDGET[tier]}`);
        assert.ok(tier === 'high' ? planner.stats.slots > 0 : planner.stats.slots > PARTICLE_BUDGET[tier] - 20, `${tier}: the budget is spent (or all of the demand drawn)`);
    }
    const out = planner.plan(frame, { tier: 'low', strength: 1 });
    const nearest = out[0].data;
    let emitted = 0;
    let maxZ = -Infinity;
    for (let i = 0; i < out[0].emitters; i++) {
        maxZ = Math.max(maxZ, nearest[i * EMITTER_FLOATS + 2]);
        emitted++;
    }
    assert.ok(emitted < 205 && emitted > 1);
    assert.ok(maxZ > -25, 'the budget went to the nearest emitters');
    // explicit budget override and per-batch emitter cap
    planner.plan(frame, { tier: 'high', strength: 1, budget: 40 });
    assert.ok(planner.stats.slots <= 40);
    planner.plan(frame, { tier: 'high', strength: 1, budget: 1e9 });
    assert.ok(planner.stats.emitters <= 128, 'a batch holds at most 128 emitters');
}
// back to front: within a batch the farthest emitter comes first
{
    clearAllEmitters();
    setSquareEmitters(3, [rec({ preset: 1, x: 0, y: 0, z: -12, seed: 1 }), rec({ preset: 1, x: 0, y: 0, z: -30, seed: 2 }), rec({ preset: 1, x: 0, y: 0, z: -20, seed: 3 })], 0, 0);
    const out = planner.plan(frame, opts);
    assert.equal(out.length, 1);
    const zs = [0, 1, 2].map((i) => out[0].data[i * EMITTER_FLOATS + 2]);
    assert.deepEqual(zs, [-30, -20, -12], 'sorted far to near for alpha blending');
}
// alpha-blended batches come before additive ones
{
    clearAllEmitters();
    setSquareEmitters(4, [rec({ preset: 0, x: 0, y: 0, z: -12 }), rec({ preset: 1, x: 0, y: 0, z: -14 }), rec({ preset: 2, x: 0, y: 0, z: -16 })], 0, 0);
    const out = planner.plan(frame, opts);
    assert.deepEqual(out.map((b) => PARTICLE_PRESETS[PARTICLE_PRESET_NAMES[b.preset]].blend), ['alpha', 'add', 'add']);
}
// strength thins every emitter, never adds
{
    clearAllEmitters();
    setSquareEmitters(5, [rec({ x: 0, y: 0, z: -12 })], 0, 0);
    const full = planner.plan(frame, { tier: 'high', strength: 1 })[0].maxSlots;
    const half = planner.plan(frame, { tier: 'high', strength: 0.5 })[0].maxSlots;
    assert.ok(half < full && half > 0);
}
clearAllEmitters();

// ---- loc params and the dev override ----
{
    const params = new Map<number, number | string>([[0xf00004, 'fireflies']]);
    assert.equal(locParticleNames(params), 'fireflies');
    assert.equal(locParticleNames(new Map([[0xf00004, '']])), undefined);
    assert.equal(locParticleNames(new Map<number, number | string>([[0xf00004, 5]])), undefined, 'a number under the key is not a preset');
    assert.equal(locParticleNames(undefined), undefined);
    assert.deepEqual(locFxFromParams(params), { particles: 'fireflies', emissive: undefined, glow: undefined, effect: undefined, period: undefined });
    assert.equal(locFxWord(params), 0, 'particles alone leave the per-draw word 0');
}

// ---- the off switch ----
{
    const on = (q: string) => resolveFxConfig([{ source: 't', input: { quality: 'high' } }, { source: 'u', input: urlFxExtras(new URLSearchParams(q)) }]);
    assert.equal(on('fxparticles=0').particles.enabled, false);
    assert.equal(on('fxparticles=off').particles.enabled, false);
    assert.equal(on('fxparticles=on').particles.enabled, true);
    assert.deepEqual(on('fxparticles=0.4').particles, { enabled: true, strength: 0.4 });
    assert.equal(on('').particles.enabled, true);
    assert.equal(urlFxExtras(new URLSearchParams('fxparticles=0'))?.particles && true, true);
}

// ---- shaders: the SceneUniforms copy matches the real block; the sources are well formed ----
{
    const glsl = readFileSync(path.join(root, 'render/shaders/includes/scene-uniforms.glsl'), 'utf8');
    const members = (src: string) =>
        (/uniform\s+SceneUniforms\s*\{([\s\S]*?)\}\s*;/.exec(src)?.[1] ?? '')
            .replace(/\/\/[^\n]*/g, '')
            .replace(/#ifdef PSX|#endif/g, '')
            .split(';')
            .map((s) => s.trim().replace(/\s+/g, ' '))
            .filter(Boolean);
    assert.deepEqual(members(sceneBlock()), members(glsl), 'same members, same order as scene-uniforms.glsl (the PSX tail under #ifdef PSX)');
    for (const psx of [false, true]) {
        const v = particleVertex(psx);
        const f = particleFragment(psx);
        assert.ok(v.startsWith('#version 300 es') && f.startsWith('#version 300 es'));
        assert.equal(/#define PSX/.test(v), psx);
        assert.ok(v.includes('uniform FxUniforms') && v.includes('vec4 u_fxTime;'), 'FxUniforms is generated from the TS table');
        assert.ok(!/Math\.random|rand\(/.test(v), 'no rand() in the shader: a hash only');
        assert.ok(v.includes(`u_p[${PRESET_VEC4S}]`));
    }
    // the GLSL hash is the TS hash (same constants)
    const v = particleVertex(false);
    for (const c of ['0x7feb352du', '0x846ca68bu', '0x9e3779b9u', '0x85ebca6bu', '0xc2b2ae35u']) assert.ok(v.includes(c), `shader uses ${c}`);
}

console.log('particles: presets, closed-form math, emitters, planner caps, shaders ok');
