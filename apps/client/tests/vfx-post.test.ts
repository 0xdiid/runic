// @test-environment: unit
import assert from 'node:assert/strict';
import { FX_DEFAULTS, fxCommand, getFx, resetFxForTests, urlFxExtras, resolveFxConfig, type FxConfig } from '../render/vfx/config';
import { PostChain, type PostPass } from '../render/vfx/post/PostChain';
import { BLOOM_KNEE, bloomMipCount, bloomMipSizes, bloomNorm, kneeCurve, upsampleWeight } from '../render/vfx/post/bloomMath';

const cfg = (over: Record<string, unknown> = {}): FxConfig => resolveFxConfig([{ source: 't', input: { quality: 'high', ...over } as never }]) as FxConfig;

// ---- PostChain ----
const log: string[] = [];
function pass(name: string, on: (c: FxConfig) => boolean): PostPass<string> & { releases: number } {
    return {
        name,
        releases: 0,
        enabled: on,
        run(input) {
            log.push(`run ${name}(${input})`);
            return `${name}(${input})`;
        },
        release() {
            this.releases++;
        },
    };
}
const a = pass('a', (c) => c.bloom.enabled);
const b = pass('b', (c) => c.water.enabled);
const phases: string[] = [];
const chain = new PostChain<string>([a, b], { start: (n) => phases.push(`+${n}`), end: () => phases.push('-') });

// order: a then b, b sees a's output
assert.equal(chain.run('in', cfg(), 10, 10, undefined), 'b(a(in))');
assert.deepEqual(log, ['run a(in)', 'run b(a(in))']);
assert.deepEqual(phases, ['+vfx:post:a', '-', '+vfx:post:b', '-']);

// disabling a pass releases it once, then the rest still run
log.length = 0;
assert.equal(chain.run('in', cfg({ bloom: false }), 10, 10, undefined), 'b(in)');
assert.equal(a.releases, 1);
chain.run('in', cfg({ bloom: false }), 10, 10, undefined);
assert.equal(a.releases, 1, 'released once, not every frame');

// nothing enabled: the input comes back untouched with no pass run and no profiler phase
log.length = 0;
phases.length = 0;
const off = cfg({ bloom: false, water: false });
assert.equal(chain.active(off), false);
assert.equal(chain.run('in', off, 10, 10, undefined), 'in');
assert.deepEqual(log, []);
assert.equal(phases.length, 0);
assert.equal(b.releases, 1);

// resize / dispose release every pass (targets are lazily re-created by the next run)
chain.resize();
assert.equal(a.releases, 2);
assert.equal(b.releases, 2);
chain.dispose();
assert.equal(a.releases, 3);

// a throwing pass still closes its profiler phase
phases.length = 0;
const bad: PostPass<string> = { name: 'bad', enabled: () => true, run() { throw new Error('x'); }, release() {} };
assert.throws(() => new PostChain<string>([bad], { start: (n) => phases.push(`+${n}`), end: () => phases.push('-') }).run('i', cfg(), 1, 1, undefined));
assert.deepEqual(phases, ['+vfx:post:bad', '-']);

// ---- bloom math ----
assert.equal(bloomMipCount('off', 1920, 1080), 0);
assert.equal(bloomMipCount('high', 1920, 1080), 5);
assert.equal(bloomMipCount('medium', 1920, 1080), 4);
assert.equal(bloomMipCount('low', 1920, 1080), 3);
assert.ok(bloomMipCount('high', 64, 64) < 5 && bloomMipCount('high', 64, 64) >= 1, 'tiny frames get fewer mips');
assert.equal(bloomMipCount('high', 1, 1), 1);
const sizes = bloomMipSizes('high', 1920, 1080);
assert.deepEqual(sizes[0], { w: 960, h: 540 });
assert.deepEqual(sizes[4], { w: 60, h: 34 });
assert.deepEqual(bloomMipSizes('low', 1920, 1080)[0], { w: 480, h: 270 });
assert.equal(bloomMipSizes('low', 1920, 1080).length, 3);
assert.equal(bloomMipSizes('off', 1920, 1080).length, 0);

// knee: zero well below, continuous, monotonic, 1 for white far above the threshold
assert.equal(kneeCurve(0.1, 0.8), 0);
assert.ok(Math.abs(kneeCurve(0.8 - BLOOM_KNEE, 0.8)) < 1e-6, 'starts at threshold - knee');
let prev = 0;
for (let v = 0; v <= 1; v += 0.01) {
    const k = kneeCurve(v, 0.8);
    assert.ok(k >= prev - 1e-9, 'monotonic in brightness');
    assert.ok(k >= 0 && k <= 1);
    prev = k;
}
assert.ok(Math.abs(kneeCurve(1, 0.5) - 0.5 / 1) < 1e-6, 'hard region: (b - t) / b');
// continuity at the knee's upper edge
assert.ok(Math.abs(kneeCurve(0.8 + BLOOM_KNEE - 1e-6, 0.8) - kneeCurve(0.8 + BLOOM_KNEE + 1e-6, 0.8)) < 1e-3);

assert.ok(upsampleWeight(0) < upsampleWeight(1));
assert.ok(upsampleWeight(1) < 1, 'the chain converges');
assert.ok(Math.abs(bloomNorm(0.5, 3) - 1 / 1.75) < 1e-9);
assert.equal(bloomNorm(0.9, 1), 1);

// ---- ::fx bloom <n> and the URL extras ----
resetFxForTests();
assert.deepEqual(fxCommand('bloom 0.8').length, 1);
assert.equal(getFx().bloom.intensity, 0.8, '::fx bloom 0.8 sets the intensity');
fxCommand('bloom off');
assert.equal(getFx().bloom.enabled, false);
fxCommand('bloom.radius 0.2');
assert.equal(getFx().bloom.radius, 0.2);
fxCommand('bloom 99');
assert.equal(getFx().bloom.intensity, 4, 'clamped');
resetFxForTests();

assert.deepEqual(urlFxExtras(new URLSearchParams('fxbloom=0')), { bloom: { enabled: false } });
assert.deepEqual(urlFxExtras(new URLSearchParams('fxbloom=0.5&fxquality=low')), { bloom: { enabled: true, intensity: 0.5 }, quality: 'low' });
assert.equal(urlFxExtras(new URLSearchParams('fx=on')), undefined);
assert.equal(FX_DEFAULTS.quality, 'off');
console.log('vfx-post tests passed');
