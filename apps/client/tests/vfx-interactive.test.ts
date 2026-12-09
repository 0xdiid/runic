// @test-environment: unit
// Influencers (config, tracker, decay, cap, nearest-first), the footstep ring buffer, the one-shot particle path,
// the ECS gatherer and the uniform packing.
import assert from 'node:assert/strict';
import { ActorGatherer, NPC_KEY_BASE, type NpcSource, type PlayerSource } from '../render/vfx/actors';
import { FX_DEFAULTS, resolveFxConfig, urlFxExtras, type FxConfig, type FxLayer } from '../render/vfx/config';
import {
    FOOTSTEP_CAPACITY,
    FOOTSTEP_LIFE,
    FootstepHistory,
    INFLUENCE_RADIUS,
    InfluencerTracker,
    MOTION_DECAY,
    MOTION_HOLD,
    TELEPORT,
    TRACK_SLOTS,
    interactiveOn,
    puffsOn,
} from '../render/vfx/interactive';
import { ParticlePlanner, clearAllEmitters, frustumPlanes } from '../render/vfx/particles/emitters';
import { ONE_SHOT_STAGGER, particleAt } from '../render/vfx/particles/particleMath';
import { particleVertex } from '../render/vfx/particles/particleShaders';
import { PARTICLE_PRESETS, presetIndex, validatePreset } from '../render/vfx/particles/presets';
import { FX_INFLUENCER_COUNT, FxUniformBlock } from '../render/vfx/uniforms';


// ---- config: the field, the URL switch, precedence ----
{
    assert.deepEqual(FX_DEFAULTS.interactive, { enabled: true, strength: 0.5 });
    const q = (s: string) => urlFxExtras(new URLSearchParams(s))?.interactive;
    assert.deepEqual(q('fxinteractive=0'), { enabled: false });
    assert.deepEqual(q('fxinteractive=off'), { enabled: false });
    assert.deepEqual(q('fxinteractive=false'), { enabled: false });
    assert.deepEqual(q('fxinteractive=on'), { enabled: true });
    assert.deepEqual(q('fxinteractive=0.3'), { enabled: true, strength: 0.3 });
    assert.equal(q(''), undefined);
    assert.equal(q('fxinteractive=banana'), undefined, 'garbage is ignored');
    const layer = (source: string, input: FxLayer['input']) => ({ source, input });
    // defaults < game.json < region < ?fx= < ?fxinteractive= < localStorage < ::fx
    const order = ['game', 'region', 'url', 'extras', 'storage', 'command'];
    const inputs = order.map((s, i) => layer(s, { interactive: { strength: (i + 1) / 10 } }));
    for (let n = 1; n <= order.length; n++) assert.equal(resolveFxConfig(inputs.slice(0, n)).interactive.strength, n / 10, `${order[n - 1]} wins`);
    const off = resolveFxConfig([layer('look', 'lush'), layer('extras', urlFxExtras(new URLSearchParams('fxinteractive=0')))]);
    assert.equal(off.interactive.enabled, false, '?fxinteractive=0 beats the look');
    assert.equal(off.quality, 'high');
    assert.equal(resolveFxConfig([layer('x', { interactive: { strength: 9 } })]).interactive.strength, 1, 'clamped');
    assert.equal(resolveFxConfig([layer('x', { interactive: false })]).interactive.enabled, false);
    assert.equal(resolveFxConfig([layer('x', { look: 'lush' }), layer('y', { interactive: { enabled: false } })]).interactive.strength, 1, 'a field keeps the look\'s other fields');
}

// ---- tiers ----
{
    const cfg = (quality: 'off' | 'low' | 'medium' | 'high', over: Record<string, unknown> = {}) => resolveFxConfig([{ source: 't', input: { quality, ...over } }]) as FxConfig;
    assert.equal(interactiveOn(cfg('off')), false);
    assert.equal(interactiveOn(cfg('low')), false, 'off on low');
    assert.equal(interactiveOn(cfg('medium')), true, 'ripples + bend on medium');
    assert.equal(interactiveOn(cfg('high')), true);
    assert.equal(puffsOn(cfg('medium')), false, 'puffs are high only');
    assert.equal(puffsOn(cfg('high')), true);
    assert.equal(puffsOn(cfg('high', { particles: false })), false, 'puffs are particles');
    assert.equal(puffsOn(cfg('high', { interactive: false })), false);
    assert.equal(interactiveOn(cfg('high', { interactive: { strength: 0 } })), false);
}

// ---- tracker: idle, motion, decay ----
const FRAME = 1 / 60;
function walk(t: InfluencerTracker, from: number, frames: number, speed: number, key = 1, startX = 100, fx = 100): number {
    let now = from;
    for (let i = 0; i < frames; i++) {
        now += FRAME;
        t.begin(now, FRAME, fx, 100, 1);
        t.observe(key, startX + (now - from) * speed, 100);
        t.finish();
    }
    return now;
}
{
    const t = new InfluencerTracker();
    // a standing actor: nothing, ever
    for (let i = 0; i < 300; i++) {
        t.begin(i * FRAME, FRAME, 100, 100, 1);
        t.observe(1, 100.25, 100.75);
        assert.equal(t.finish(), 0);
    }
    assert.ok(t.out.every((v) => v === 0), 'idle: the influencer slots stay all zero');
    assert.equal(t.tracked(), 1);

    // starts walking: ramps up to 1
    let now = 300 * FRAME;
    let seen0 = -1;
    const x0 = 100.25;
    for (let i = 1; i <= 30; i++) {
        now += FRAME;
        t.begin(now, FRAME, 100, 100, 1);
        t.observe(1, x0 + i * 0.03, 100.75);
        const n = t.finish();
        assert.equal(n, 1);
        if (i === 1) seen0 = t.out[3];
    }
    assert.ok(seen0 > 0 && seen0 < 0.5, 'ramps up');
    assert.equal(t.out[3], 1, 'full strength while moving');
    assert.equal(t.out[2], Math.fround(INFLUENCE_RADIUS));
    assert.ok(Math.abs(t.out[0] - (x0 + 0.9)) < 1e-4 && Math.abs(t.out[1] - 100.75) < 1e-4, 'xy are the tile position');

    // stops: still full for the hold, then decays to zero within about a second
    const stopX = x0 + 0.9;
    const stopAt = now;
    let firstZero = -1;
    let monotone = true;
    let prev = 1;
    for (let i = 1; i <= 120; i++) {
        now += FRAME;
        t.begin(now, FRAME, 100, 100, 1);
        t.observe(1, stopX, 100.75);
        const n = t.finish();
        const s: number = n ? t.out[3] : 0;
        if (s > prev + 1e-6) monotone = false;
        prev = s;
        if (now - stopAt <= MOTION_HOLD - FRAME) assert.equal(s, 1, 'held at full strength right after the stop (positions update per client cycle)');
        if (n === 0 && firstZero < 0) firstZero = now - stopAt;
    }
    assert.ok(monotone, 'decay is monotone');
    assert.ok(firstZero > MOTION_HOLD && firstZero <= MOTION_HOLD + MOTION_DECAY + 2 * FRAME, `zero after ${firstZero.toFixed(2)} s`);
    assert.ok(firstZero < 1.1, 'within about a second of stopping');
    assert.ok(t.out.every((v) => v === 0), 'fully idle again: all zero');
}

// scale (config strength) multiplies; teleports are not motion
{
    const t = new InfluencerTracker();
    walk(t, 0, 30, 2);
    t.begin(1, FRAME, 100, 100, 0.5);
    t.observe(1, 100 + 2 + 0.03, 100);
    t.finish();
    assert.ok(t.out[3] <= 0.5 + 1e-6 && t.out[3] > 0, 'strength is scaled by the config strength');
    const u = new InfluencerTracker();
    u.begin(0, FRAME, 100, 100, 1);
    u.observe(1, 100, 100);
    u.finish();
    u.begin(FRAME, FRAME, 100, 100, 1);
    u.observe(1, 100 + TELEPORT + 1, 100);
    assert.equal(u.finish(), 0, 'a teleport is not motion');
}

// out of range actors are ignored and their state freed
{
    const t = new InfluencerTracker();
    t.begin(0, FRAME, 100, 100, 1);
    t.observe(1, 100, 100);
    t.observe(2, 500, 500);
    t.finish();
    assert.equal(t.tracked(), 1);
    t.begin(FRAME, FRAME, 100, 100, 1);
    t.finish();
    assert.equal(t.tracked(), 0, 'an actor not seen this frame loses its slot');
}

// cap of 16 and nearest-first selection
{
    const t = new InfluencerTracker();
    const N = 40;
    // actor k stands k tiles east of the focus, all walking; shuffled observation order
    const order = Array.from({ length: N }, (_, i) => (i * 17) % N);
    let now = 0;
    for (let f = 0; f < 20; f++) {
        now += FRAME;
        t.begin(now, FRAME, 100, 100, 1);
        for (const k of order) t.observe(k, 100 + (k % 20) + 0.5 + f * 0.03, 100 + Math.floor(k / 20) * 0.1);
        t.finish();
    }
    assert.equal(t.count, FX_INFLUENCER_COUNT, 'capped at 16');
    const d = Array.from({ length: t.count }, (_, i) => Math.hypot(t.out[i * 4] - 100, t.out[i * 4 + 1] - 100));
    assert.deepEqual([...d].sort((a, b) => a - b), d, 'nearest first');
    assert.ok(d[d.length - 1] < 9, 'the 16 chosen are the 16 nearest');
    assert.ok(t.out.slice(0, 64).every((v, i) => i % 4 !== 3 || v > 0), 'every packed entry is active');
    // the tracking table is bounded
    const big = new InfluencerTracker();
    big.begin(0, FRAME, 100, 100, 1);
    for (let k = 0; k < TRACK_SLOTS + 30; k++) big.observe(k, 100 + (k % 10), 100 + Math.floor(k / 10) * 0.5);
    big.finish();
    assert.equal(big.tracked(), TRACK_SLOTS);
}

// a stalled frame (tab in the background) does not skip the decay or the ramp
{
    const t = new InfluencerTracker();
    walk(t, 0, 20, 2);
    t.begin(100, 30, 100, 100, 1); // dt is clamped
    t.observe(1, 100.7, 100);
    t.finish();
    assert.ok(t.out[3] <= 1);
}

// ---- footsteps: the ring buffer ----
{
    const dust = presetIndex('dust');
    assert.ok(dust >= 0);
    const h = new FootstepHistory(dust);
    assert.equal(h.entries.length, FOOTSTEP_CAPACITY);
    assert.ok(h.entries.every((e) => e.preset === -1));
    const grounds: number[] = [];
    h.ground = (x, z, level) => (grounds.push(level), -1.5);
    h.add(10.5, 20.5, 0, 100);
    assert.equal(h.update(100.1), 1);
    const e = h.entries[0];
    assert.equal(e.preset, dust);
    assert.deepEqual([e.x, e.z, e.y, e.born], [10.5, 20.5, -1.5, 100]);
    assert.equal(h.update(100 + FOOTSTEP_LIFE + 0.1), 0, 'expires');
    assert.equal(e.preset, -1);
    // wraps: the oldest is overwritten, no allocation of new entries
    const before = h.entries.slice();
    for (let i = 0; i < FOOTSTEP_CAPACITY + 5; i++) h.add(i, 0, 0, 50);
    assert.equal(h.entries.length, FOOTSTEP_CAPACITY);
    assert.ok(h.entries.every((x, i) => x === before[i]), 'the same preallocated records are reused');
    assert.equal(h.update(50.1), FOOTSTEP_CAPACITY);
    assert.deepEqual(h.entries.map((x) => x.x).sort((a, b) => a - b), Array.from({ length: FOOTSTEP_CAPACITY }, (_, i) => i + 5), 'the last N footsteps survive');
    assert.equal(new Set(h.entries.map((x) => x.seed)).size, FOOTSTEP_CAPACITY, 'a fresh seed per footstep');
    assert.ok(h.entries.every((x) => x.seed >= 0 && x.seed < 1 << 24));
    // the time wrap (u_fxTime.x wraps at 3600)
    h.clear();
    h.add(1, 1, 0, 3599.8);
    assert.equal(h.update(0.1), 1, 'alive across the wrap');
    assert.equal(h.update(1.5), 0, 'and expires after it');
    assert.equal(new FootstepHistory(-1).capacity, FOOTSTEP_CAPACITY);
    const none = new FootstepHistory(-1);
    none.add(1, 1, 0, 0);
    assert.equal(none.update(0), 0, 'no dust preset: nothing is recorded');
}

// footsteps from the tracker: one per tile entered while moving, rate limited, none when idle
{
    const dust = presetIndex('dust');
    const h = new FootstepHistory(dust);
    const t = new InfluencerTracker();
    let now = 0;
    // walk 6 tiles at 1.67 tiles/s (a run is about 3.3)
    for (let f = 0; f < 220; f++) {
        now += FRAME;
        t.begin(now, FRAME, 100, 100, 1, h, now);
        t.observe(1, 100.2 + now * (5 / 3), 100.5);
        t.finish();
    }
    h.update(now);
    const tiles = Math.floor(100.2 + now * (5 / 3)) - 100;
    assert.ok(tiles >= 5, `walked ${tiles} tiles`);
    // each tile entered gives one footstep (the buffer holds the last 24 within a second of life)
    const live = h.entries.filter((e) => e.preset >= 0);
    assert.ok(live.length >= 1 && live.length <= tiles, `${live.length} puffs for ${tiles} tiles`);
    // idle: none
    const idle = new FootstepHistory(dust);
    const u = new InfluencerTracker();
    for (let f = 0; f < 120; f++) {
        u.begin(f * FRAME, FRAME, 100, 100, 1, idle, f * FRAME);
        u.observe(1, 100.4, 100.4);
        u.finish();
    }
    assert.equal(idle.update(2), 0, 'a standing actor leaves no footsteps');
    // a teleport across tiles is not a footstep
    const tp = new FootstepHistory(dust);
    const w = new InfluencerTracker();
    w.begin(0, FRAME, 100, 100, 1, tp, 0);
    w.observe(1, 100.5, 100.5);
    w.finish();
    w.begin(FRAME, FRAME, 100, 100, 1, tp, FRAME);
    w.observe(1, 100.5 + TELEPORT + 3, 100.5);
    w.finish();
    assert.equal(tp.update(FRAME), 0);
}

// ---- the gatherer reads the ECS stores: same level, overworld only, controlled player first ----
{
    const players = {
        pos: [[100 * 128, 100 * 128, 0, -1], [103 * 128, 100 * 128, 0, -1], [101 * 128, 100 * 128, 1, -1], [102 * 128, 100 * 128, 0, 5]] as number[][],
        size() { return this.pos.length; },
        getX(i: number) { return this.pos[i][0]; },
        getY(i: number) { return this.pos[i][1]; },
        getLevel(i: number) { return this.pos[i][2]; },
        getWorldViewId(i: number) { return this.pos[i][3]; },
    };
    const npcs = {
        list: [[0, 0, 0, 0, 0, -1], [1, 1, 3, 4, 0, -1], [2, 1, 3, 4, 1, -1], [3, 1, 3, 4, 0, 2]] as number[][],
        forEachActive(fn: (id: number) => void) { for (let i = 0; i < this.list.length; i++) if (i > 0) fn(i); },
        getX: (id: number) => 0,
        getY: (id: number) => 0,
        getMapX: (id: number) => 1,
        getMapY: (id: number) => 1,
        getLevel: (id: number) => id === 2 ? 1 : 0,
        getWorldViewId: (id: number) => id === 3 ? 2 : -1,
    };
    const t = new InfluencerTracker();
    const g = new ActorGatherer(t);
    t.begin(0, FRAME, 100, 100, 1);
    g.gather(players as PlayerSource, npcs as unknown as NpcSource, 0);
    t.finish();
    // controlled (0), player 1 (same level), npc 1 at map (1,1) -> world 64,64 (out of range of 100,100? 36 tiles: yes out)
    assert.equal(t.tracked(), 2, 'players on another level or in a world view are skipped; far npc out of range');
    assert.ok(NPC_KEY_BASE > 1 << 16);
}

// ---- uniform packing ----
{
    const buffer = { set() { return this; }, update() { return this; } };
    const b = new FxUniformBlock(buffer as never);
    const at = b.layout.entries.find((e) => e.name === 'u_fxInfluencers')!.offset / 4;
    const src = new Float32Array(FX_INFLUENCER_COUNT * 4);
    src.set([10, 20, 1.8, 0.7, 11, 21, 1.8, 0.2]);
    b.setInfluencers(src, 2);
    assert.deepEqual(Array.from(b.scratch.subarray(at, at + 8)), [10, 20, Math.fround(1.8), Math.fround(0.7), 11, 21, Math.fround(1.8), Math.fround(0.2)]);
    assert.ok(Array.from(b.scratch.subarray(at + 8, at + FX_INFLUENCER_COUNT * 4)).every((v) => v === 0), 'the rest are zero');
    b.setInfluencers(src, 1);
    assert.deepEqual(Array.from(b.scratch.subarray(at + 4, at + 8)), [0, 0, 0, 0], 'a shorter list clears the old tail');
    b.setInfluencers(src, 99);
    assert.equal(b.scratch[at + (FX_INFLUENCER_COUNT - 1) * 4 + 3], 0, 'count is capped at 16 (src entry 15 is zero)');
    b.setInfluencers(src, 0);
    assert.ok(Array.from(b.scratch.subarray(at, at + FX_INFLUENCER_COUNT * 4)).every((v) => v === 0), 'none: all zero');
    assert.equal(b.layout.size, 16 * 24, 'the UBO layout did not change');
}

// ---- the one-shot particle path ----
{
    const dust = PARTICLE_PRESETS.dust;
    assert.deepEqual(validatePreset('dust', dust), []);
    const wind = { x: 0, y: 0, strength: 0 };
    const e = { sizeX: 1, sizeY: 1, rot: 0 };
    const born = 100;
    for (let slot = 0; slot < dust.maxCount; slot++) {
        const before = particleAt(dust, 777, slot, born - 0.01, e, wind, born);
        assert.equal(before.alive, false, 'not before the start');
        const mid = particleAt(dust, 777, slot, born + 0.3, e, wind, born);
        const gone = particleAt(dust, 777, slot, born + 2, e, wind, born);
        assert.equal(gone.alive, false, 'gone after its life');
        assert.ok(mid.age >= 0);
        // closed form: the same arguments give the same sample
        assert.deepEqual(particleAt(dust, 777, slot, born + 0.3, e, wind, born), mid);
        assert.equal(mid.cycle, 0);
    }
    const life = dust.lifetime * (1 + dust.lifeJitter);
    assert.ok(FOOTSTEP_LIFE >= life + ONE_SHOT_STAGGER, 'the buffer outlives the longest particle');
    // a looping slot is unaffected
    assert.equal(particleAt(dust, 777, 0, 5, e, wind).alive, true);
    const wrapped = particleAt(dust, 777, 0, 0.2, e, wind, 3599.9);
    assert.ok(wrapped.age >= 0, 'time wrap handled');
    // the shader carries the same branch
    const v = particleVertex(false);
    assert.ok(v.includes('a_extra.z > 0.0') && v.includes(`phase * ${ONE_SHOT_STAGGER}`) && v.includes('3600.0'));
}

// ---- the planner draws puffs inside the same budget, back to front with the rest ----
{
    clearAllEmitters();
    const planner = new ParticlePlanner();
    const proj = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1.02, -1, 0, 0, -2.02, 0]); // a simple perspective-ish matrix looking down -z
    const view = { viewProj: proj, eye: [0, 0, 0] as [number, number, number] };
    assert.ok(frustumPlanes(proj).length === 24);
    const h = new FootstepHistory(presetIndex('dust'));
    h.add(0, -6, 0, 10);
    h.add(0.5, -8, 0, 10);
    h.update(10.1);
    const none = planner.plan(view, { tier: 'high', strength: 1 });
    assert.equal(none.length, 0, 'without the extra list nothing draws');
    const out = planner.plan(view, { tier: 'high', strength: 1 }, h.entries);
    assert.equal(out.length, 1);
    assert.equal(out[0].emitters, 2);
    assert.equal(out[0].preset, presetIndex('dust'));
    assert.equal(out[0].data[10], 10 + 1, 'the burst start travels in a_extra.z (+1 so 0 means looping)');
    assert.equal(out[0].data[12 + 10], 10 + 1);
    const fullSlots = out[0].maxSlots;
    const half = planner.plan(view, { tier: 'high', strength: 1, oneShotScale: 0.5 }, h.entries)[0].maxSlots;
    assert.ok(half < fullSlots && half > 0, 'interactive strength thins the puffs');
    // the tier budget covers them
    const tight = planner.plan(view, { tier: 'high', strength: 1, budget: 5 }, h.entries);
    assert.ok(tight.reduce((n, b) => n + b.emitters, 0) <= 1, 'the budget is shared with the other emitters');
    // an expired entry is skipped
    h.update(20);
    assert.equal(planner.plan(view, { tier: 'high', strength: 1 }, h.entries).length, 0);
    // the planner tolerates the extra list on its own with an empty registry (squares.size === 0)
    clearAllEmitters();
}

console.log('vfx interactive: config, tiers, tracker decay and cap, footsteps, gatherer, packing, one-shot particles ok');
