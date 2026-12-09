// @test-environment: unit
// The auto quality tier (config + state machine), HDR config and tone curve, the Effects setting and the per-pass GPU timer.
import assert from 'node:assert/strict';
import { AUTO_PRESET, AutoTier, budgetMs, percentile, startTierFor } from '../render/vfx/autoTier';
import {
  FX_HDR_MODES,
  FX_QUALITY_SETTINGS,
  fxAvailable,
  fxCommand,
  getAutoTier,
  getFx,
  getFxSettings,
  onFxChange,
  resetFxForTests,
  resolveFxConfig,
  setAutoTier,
  setEffectsOption,
  setFx,
  urlFxExtras,
  urlFxInput,
  type FxLayer,
} from '../render/vfx/config';
import { GpuSegmentTimer, MAX_PENDING_QUERIES, type TimerGl } from '../render/vfx/gpuTimer';
import { HDR_KNEE, hdrShoulder } from '../render/vfx/post/hdrResolve';

const layer = (source: string, input: FxLayer['input']) => ({ source, input });
const warnings: string[] = [];
const realWarn = console.warn;
console.warn = (...a: unknown[]) => void warnings.push(a.join(' '));

// ---- config: quality auto and hdr ----
assert.deepEqual([...FX_QUALITY_SETTINGS], ['off', 'low', 'medium', 'high', 'auto']);
assert.deepEqual([...FX_HDR_MODES], ['off', 'on', 'auto']);
assert.equal(resolveFxConfig([]).hdr, 'off', 'hdr is off by default');
assert.equal(resolveFxConfig([]).autoCeiling, 'high');
assert.equal(resolveFxConfig([layer('game', { quality: 'auto' })]).quality, 'auto');
assert.equal(resolveFxConfig([layer('game', 'lush'), layer('url', { quality: 'auto' })]).quality, 'auto', 'a later layer may ask for auto');
assert.equal(resolveFxConfig([layer('game', { quality: 'auto' }), layer('url', 'lush')]).quality, 'high', 'a later look pins the tier again');
assert.equal(resolveFxConfig([layer('game', { quality: 'auto' }), layer('url', 'on')]).quality, 'auto', 'on never lowers or replaces a quality');
assert.equal(resolveFxConfig([layer('game', { quality: 'auto' }), layer('url', 'off')]).quality, 'off');
assert.equal(resolveFxConfig([layer('x', { hdr: 'on' })]).hdr, 'on');
assert.equal(resolveFxConfig([layer('x', { hdr: true } as never)]).hdr, 'on', 'a boolean is accepted');
assert.equal(resolveFxConfig([layer('x', { hdr: 'on' }), layer('y', { hdr: 'off' })]).hdr, 'off', 'later layers win');
assert.equal(resolveFxConfig([layer('x', { autoCeiling: 'medium' })]).autoCeiling, 'medium');
assert.equal(warnings.length, 0, warnings.join('\n'));
resolveFxConfig([layer('x', { quality: 'ultra', hdr: 'maybe', autoCeiling: 'off' } as never)]);
assert.equal(warnings.length, 1);
assert.match(warnings[0], /quality "ultra" is not one of off, low, medium, high, auto/);
assert.match(warnings[0], /hdr "maybe"/);
assert.match(warnings[0], /autoCeiling "off"/);
warnings.length = 0;

// URL
const q = (s: string) => urlFxExtras(new URLSearchParams(s));
assert.equal(q('fxquality=auto')?.quality, 'auto');
assert.equal(q('fxquality=AUTO')?.quality, 'auto');
assert.equal(q('fxquality=turbo')?.quality, undefined);
assert.equal(q('fxhdr=on')?.hdr, 'on');
assert.equal(q('fxhdr=1')?.hdr, 'on');
assert.equal(q('fxhdr=0')?.hdr, 'off');
assert.equal(q('fxhdr=auto')?.hdr, 'auto');
assert.equal(q('fxhdr=bogus'), undefined);
assert.equal(q('fxceiling=medium')?.autoCeiling, 'medium');
assert.equal(q('fxceiling=off'), undefined);
const pinned = (s: string) => resolveFxConfig([layer('?fx=', urlFxInput(new URLSearchParams(s))), layer('extras', q(s))]);
assert.equal(pinned('fx=lush').quality, 'high', 'the harness look pins high');
assert.equal(pinned('fx=lush&fxhdr=on').quality, 'high');
assert.equal(pinned('fx=lush&fxhdr=on').hdr, 'on');
assert.equal(pinned('fx=on&fxquality=auto').quality, 'auto');
assert.equal(pinned('fx=lush&fxquality=low').quality, 'low');

// live config: auto resolves to the controller's tier; an explicit tier ignores it
resetFxForTests();
setFx({ quality: 'auto' });
assert.equal(getFxSettings().quality, 'auto');
setAutoTier('low');
assert.equal(getFx().quality, 'low');
const seen: string[] = [];
const off = onFxChange(() => seen.push(getFx().quality));
const before = getFx();
setAutoTier('high');
assert.equal(getFx().quality, 'high');
assert.notEqual(getFx(), before, 'a tier change gives a new frozen config object');
assert.deepEqual(seen, ['high'], 'listeners hear the change');
setAutoTier('high');
assert.deepEqual(seen, ['high'], 'no change, no notification');
setFx({ autoCeiling: 'medium' });
assert.equal(getFx().quality, 'medium', 'the ceiling clamps the live tier');
assert.equal(getAutoTier(), 'high', 'the controller keeps its own value');
setFx({ quality: 'low' });
assert.equal(getFx().quality, 'low', 'an explicit tier disables auto');
setAutoTier('medium');
assert.equal(getFx().quality, 'low', 'and is no longer moved by it');
assert.equal(seen.length, 3, 'auto reports under an explicit tier do not notify');
setFx({ quality: 'off' });
setAutoTier('high');
assert.equal(getFx().quality, 'off', 'auto never turns an explicit off on');
off();

// ::fx
resetFxForTests();
assert.match(fxCommand('quality auto').join('\n'), /loading the effect shaders/, 'this process did not load fx: the command reloads the page');
assert.match(fxCommand('').join('\n'), /FX: auto \(now medium, up to high\)/);
assert.match(fxCommand('quality turbo').join('\n'), /Usage/);
fxCommand('ceiling low');
assert.equal(getFx().quality, 'low');
assert.match(fxCommand('ceiling extreme').join('\n'), /Usage/);
fxCommand('hdr on');
assert.equal(getFxSettings().hdr, 'on');
assert.match(fxCommand('').join('\n'), /hdr on/);
fxCommand('hdr off');
assert.equal(getFxSettings().hdr, 'off');
assert.match(fxCommand('hdr sideways').join('\n'), /Usage/);
fxCommand('reset');
assert.equal(getFxSettings().quality, 'off');

// the Effects setting writes through the same layer as ::fx (no window here: nothing to persist or reload)
resetFxForTests();
assert.equal(fxAvailable(), false);
assert.equal(setEffectsOption('off'), false);
resetFxForTests();
assert.equal(setEffectsOption('auto'), true, 'turning effects on from a page that did not load them asks for a reload');
assert.equal(getFxSettings().quality, 'auto');
assert.equal(setEffectsOption('high'), true, 'availability is decided at boot: until the reload it still asks for one');
assert.equal(getFx().quality, 'high');

// ---- auto tier: start ----
assert.equal(startTierFor({}), 'medium');
assert.equal(startTierFor({ maxTextureSize: 16384, canvasPixels: 2_000_000 }), 'medium');
assert.equal(startTierFor({ maxTextureSize: 4096 }), 'low', 'small texture limit: low');
assert.equal(startTierFor({ canvasPixels: 12_000_000 }), 'low', 'a very large canvas: low');
assert.equal(startTierFor({}, 'low'), 'low', 'never above the ceiling');
assert.equal(budgetMs(60), 12, '12 ms at 60 Hz');
assert.ok(Math.abs(budgetMs(75) - 9.6) < 1e-9, '75 Hz');
assert.equal(budgetMs(120), 8, '120 Hz hits the floor');
assert.equal(budgetMs(240), AUTO_PRESET.minBudgetMs, 'clamped low');
assert.equal(budgetMs(30), AUTO_PRESET.maxBudgetMs, 'clamped high');
assert.equal(budgetMs(undefined), 12, 'unknown refresh: 60 Hz');
assert.equal(percentile([], 0.95), 0);
assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 9);

// ---- auto tier: the state machine ----
/** Feeds a constant frame time every `step` ms from t0 to t1; returns the tiers seen with the time of each change. */
function run(a: AutoTier, t0: number, t1: number, ms: number, step = 50, source: 'gpu' | 'cpu' = 'gpu', hz = 60) {
  const changes: [number, string][] = [];
  let last = a.tier;
  for (let t = t0; t <= t1; t += step) {
    const now = a.feed(t, ms, source, hz);
    if (now !== last) changes.push([t, now]);
    last = now;
  }
  return changes;
}
// steady and cheap: starts at medium, climbs to the ceiling one step at a time, never past it
let a = new AutoTier({ start: 'medium', ceiling: 'high' });
a.reset('medium', 0);
let ch = run(a, 0, 40_000, 5);
assert.deepEqual(ch.map((c) => c[1]), ['high'], 'cheap frames: medium -> high, then it stays');
assert.ok(ch[0][0] >= AUTO_PRESET.upWindowMs, `no climb before a full up window (${ch[0][0]})`);
// ceiling respected
a = new AutoTier({ start: 'medium', ceiling: 'medium' });
a.reset('medium', 0);
assert.deepEqual(run(a, 0, 120_000, 2), [], 'at the ceiling it never climbs');
a = new AutoTier({ start: 'high', ceiling: 'medium' });
assert.equal(a.tier, 'medium', 'the start tier is clamped to the ceiling');
// overload: steps down once per dwell, to the floor, never off
a = new AutoTier({ start: 'high', ceiling: 'high' });
a.reset('high', 0);
ch = run(a, 0, 60_000, 20);
assert.deepEqual(ch.map((c) => c[1]), ['medium', 'low'], 'heavy frames: high -> medium -> low');
assert.ok(ch[0][0] >= AUTO_PRESET.minDwellMs && ch[0][0] <= AUTO_PRESET.minDwellMs + 1000, `the start counts as a change: the first step down comes after the dwell, not before (${ch[0][0]})`);
assert.ok(ch[1][0] - ch[0][0] >= AUTO_PRESET.minDwellMs, `a second change waits out the dwell (${ch[1][0] - ch[0][0]})`);
assert.equal(a.tier, 'low');
assert.deepEqual(run(a, 60_000, 200_000, 40), [], 'at the floor it stays, even when still too slow');
// borderline (between up margin and budget): holds
a = new AutoTier({ start: 'medium' });
a.reset('medium', 0);
assert.deepEqual(run(a, 0, 120_000, 10), [], '10 ms is under budget but not comfortably: no change either way');
// a single spike does not move it (p95 over the window)
a = new AutoTier({ start: 'medium' });
a.reset('medium', 0);
for (let t = 0; t <= 30_000; t += 50) a.feed(t, t % 2000 === 0 ? 40 : 5, 'gpu', 60);
assert.equal(a.tier, 'high', 'rare spikes are ignored (it climbs on the cheap frames)');
// a one-second hitch inside otherwise cheap frames (p95 over budget, median fine) is not sustained load
a = new AutoTier({ start: 'medium', ceiling: 'medium' });
a.reset('medium', 0);
for (let t = 0; t <= 60_000; t += 50) a.feed(t, t % 10_000 < 1000 ? 25 : 6, 'gpu', 60);
assert.equal(a.tier, 'medium', 'periodic one-second hitches do not step down');
// sparse samples (4 per second: heavy load starves the timer): still steps down, never climbs
a = new AutoTier({ start: 'medium' });
a.reset('medium', 0);
assert.equal(run(a, 0, 20_000, 40, 250)[0]?.[1], 'low', 'a handful of heavy samples is enough to step down');
a = new AutoTier({ start: 'medium' });
a.reset('medium', 0);
assert.deepEqual(run(a, 0, 60_000, 3, 500), [], 'a handful of cheap samples (2 per second) is not enough to step up');
// no oscillation faster than the dwell, whatever the signal does
a = new AutoTier({ start: 'medium' });
a.reset('medium', 0);
const hist: number[] = [];
let prev = a.tier;
for (let t = 0; t <= 300_000; t += 25) {
  const phase = Math.floor(t / 4000) % 2; // 4 s cheap, 4 s heavy, repeating
  const now = a.feed(t, phase ? 30 : 3, 'gpu', 60);
  if (now !== prev) hist.push(t);
  prev = now;
}
for (let i = 1; i < hist.length; i++) assert.ok(hist[i] - hist[i - 1] >= AUTO_PRESET.minDwellMs, `changes at ${hist[i - 1]} and ${hist[i]} are closer than the dwell`);
// regret backoff: stepping down soon after a step up lengthens the next up window
a = new AutoTier({ start: 'medium', ceiling: 'high' });
a.reset('medium', 0);
ch = run(a, 0, 13_000, 5);
assert.equal(a.tier, 'high');
run(a, 13_000, 30_000, 30);
assert.equal(a.tier, 'medium', 'the higher tier did not hold');
assert.equal(a.backoff, 2, 'the up window doubled');
// the explicit ceiling change applies at once
a = new AutoTier({ start: 'high' });
a.reset('high', 0);
assert.equal(a.setCeiling('low', 100), 'low');
assert.equal(a.history.at(-1)?.reason, 'ceiling');
// bad samples are ignored
a = new AutoTier({ start: 'medium' });
a.feed(0, NaN);
a.feed(1, -5);
assert.equal(a.tier, 'medium');
// refresh rate: 120 Hz has a tighter budget
a = new AutoTier({ start: 'high' });
a.reset('high', 0);
assert.deepEqual(run(a, 0, 15_000, 10, 50, 'gpu', 60), [], '10 ms is fine at 60 Hz');
a = new AutoTier({ start: 'high' });
a.reset('high', 0);
assert.equal(run(a, 0, 15_000, 10, 50, 'gpu', 120)[0]?.[1], 'medium', 'but over budget at 120 Hz');
// CPU fallback: frame deltas capped by the refresh rate. 16.7 ms at 60 Hz is healthy and must NOT step down.
a = new AutoTier({ start: 'medium' });
a.reset('medium', 0);
assert.deepEqual(run(a, 0, 20_000, 16.7, 16, 'cpu'), [], 'a steady 60 fps frame delta does not trigger a step down');
assert.equal(run(a, 20_000, 40_000, 28, 28, 'cpu')[0]?.[1], 'low', 'missed refreshes (28 ms deltas) do');
a = new AutoTier({ start: 'medium', ceiling: 'high' });
a.reset('medium', 0);
assert.deepEqual(run(a, 0, 25_000, 16.6, 16, 'cpu'), [], 'the cpu fallback needs a longer window to climb');
assert.equal(run(a, 25_000, 40_000, 16.6, 16, 'cpu')[0]?.[1], 'high');
// reset
a = new AutoTier({ start: 'medium' });
a.reset('low', 5000);
assert.equal(a.tier, 'low');

// ---- HDR tone curve ----
assert.equal(hdrShoulder(0), 0);
assert.equal(hdrShoulder(0.5), 0.5, 'identity below the knee');
assert.equal(hdrShoulder(HDR_KNEE), HDR_KNEE, 'continuous at the knee');
let prevV = 0;
for (let x = 0; x <= 8; x += 0.05) {
  const v = hdrShoulder(x);
  assert.ok(v >= prevV - 1e-12 && v <= 1, `monotone and bounded at ${x}`);
  prevV = v;
}
assert.ok(hdrShoulder(2.5) > 0.98 && hdrShoulder(2.5) < 1, 'the brightest glow rolls off just under 1');
assert.ok(Math.abs((hdrShoulder(HDR_KNEE + 1e-4) - hdrShoulder(HDR_KNEE)) / 1e-4 - 1) < 1e-3, 'the slope is 1 at the knee: no visible kink');

// ---- per-pass GPU timer (fake context) ----
class FakeGl implements TimerGl {
  active: object | null = null;
  created = 0;
  deleted = 0;
  errors: string[] = [];
  results = new Map<object, { ns: number; ready: boolean }>();
  disjoint = false;
  order: string[] = [];
  createQuery() {
    this.created++;
    return {};
  }
  deleteQuery() {
    this.deleted++;
  }
  beginQuery(_t: number, q: unknown) {
    if (this.active) this.errors.push('nested');
    this.active = q as object;
    this.order.push('b');
  }
  endQuery() {
    if (!this.active) this.errors.push('end without begin');
    this.results.set(this.active!, { ns: 1_000_000, ready: false });
    this.active = null;
    this.order.push('e');
  }
  getQueryParameter(q: unknown, p: number) {
    const r = this.results.get(q as object)!;
    return p === 0x8867 ? r.ready : r.ns;
  }
  getParameter() {
    return this.disjoint;
  }
  getExtension() {
    return {};
  }
  finishAll(ns?: number) {
    for (const r of this.results.values()) {
      r.ready = true;
      if (ns !== undefined) r.ns = ns;
    }
  }
}
const gl = new FakeGl();
const timer = new GpuSegmentTimer(gl);
const got: { total: number; segments: Record<string, number> }[] = [];
timer.beginFrame('scene');
timer.segment('vfx:particles');
timer.segment('blit');
timer.segment('post:bloom');
timer.segment('rest');
assert.equal(timer.poll((f) => got.push(f)), 0, 'a frame still being recorded is not reported');
timer.endFrame();
assert.equal(timer.poll((f) => got.push(f)), 0, 'results not ready: nothing reported, nothing blocked');
assert.deepEqual(gl.errors, [], 'segments are sequential, never nested');
gl.finishAll(2_000_000);
assert.equal(timer.poll((f) => got.push(f)), 1);
assert.equal(got[0].total, 10, 'five 2 ms segments');
assert.deepEqual(Object.keys(got[0].segments), ['scene', 'vfx:particles', 'blit', 'post:bloom', 'rest']);
assert.equal(gl.created, 5);
// pooled: the next frame reuses the five queries
gl.results.clear();
timer.beginFrame('scene');
timer.segment('rest');
timer.endFrame();
assert.equal(gl.created, 5, 'queries are pooled');
// a disjoint event drops the frame
gl.finishAll();
gl.disjoint = true;
got.length = 0;
assert.equal(timer.poll((f) => got.push(f)), 0);
assert.equal(got.length, 0);
gl.disjoint = false;
// a repeated name does not restart the query
timer.beginFrame('a');
timer.segment('a');
timer.endFrame();
assert.equal(gl.errors.length, 0);
// a flood of unread frames is bounded
const g2 = new FakeGl();
const t2 = new GpuSegmentTimer(g2);
for (let i = 0; i < 400; i++) {
  t2.beginFrame('scene');
  t2.segment('rest');
  t2.endFrame();
}
assert.ok(t2.inFlight <= MAX_PENDING_QUERIES + 1, `in flight ${t2.inFlight}`);
assert.ok(g2.created <= MAX_PENDING_QUERIES + 2, 'the pool bounds the allocations');
assert.deepEqual(g2.errors, []);
t2.dispose();
assert.equal(g2.deleted, g2.created, 'dispose frees every query');
assert.equal(t2.inFlight, 0);
timer.dispose();

console.warn = realWarn;
console.log('vfx tiers: auto quality config and state machine, hdr config and curve, Effects setting, per-pass GPU timer pass');
