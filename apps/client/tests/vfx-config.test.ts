// @test-environment: unit
import assert from 'node:assert/strict';
import { FX_DEFAULTS, FX_LOOKS, FX_RANGES, fxAvailable, fxCommand, getFx, onFxChange, resetFxForTests, resolveFxConfig, setFx, setFxRegion, urlFxInput, type FxLayer } from '../render/vfx/config';

const layer = (source: string, input: FxLayer['input']) => ({ source, input });
const warnings: string[] = [];
const realWarn = console.warn;
console.warn = (...a: unknown[]) => void warnings.push(a.join(' '));

// defaults: off, and nothing is mutated
assert.equal(resolveFxConfig([]).quality, 'off');
assert.deepEqual(resolveFxConfig([]), FX_DEFAULTS);
assert.equal(warnings.length, 0);
resolveFxConfig([layer('x', { bloom: { intensity: 3 } })]).bloom.intensity = 0;
assert.equal(FX_DEFAULTS.bloom.intensity, 0.35, 'resolving does not mutate the defaults');

// looks
assert.equal(resolveFxConfig([layer('game', 'lush')]).quality, 'high');
assert.equal(resolveFxConfig([layer('game', 'subtle')]).quality, 'medium');
assert.equal(resolveFxConfig([layer('game', { look: 'lush', bloom: { intensity: 1.5 } })]).bloom.intensity, 1.5, 'fields override the look of the same input');
assert.equal(resolveFxConfig([layer('game', { look: 'lush', bloom: { intensity: 1.5 } })]).bloom.radius, FX_LOOKS.lush.bloom && (FX_LOOKS.lush.bloom as { radius: number }).radius);
assert.equal(warnings.length, 0);

// precedence: defaults < game < region < url < localStorage < ::fx
const order = ['game', 'region', 'url', 'storage', 'command'];
const layers = order.map((s, i) => layer(s, { bloom: { intensity: (i + 1) / 10 } }));
for (let n = 1; n <= order.length; n++) assert.equal(resolveFxConfig(layers.slice(0, n)).bloom.intensity, n / 10, `${order[n - 1]} beats ${order[n - 2] ?? 'defaults'}`);
// a higher layer overrides only what it sets
const mixed = resolveFxConfig([layer('game', { quality: 'high', water: { strength: 0.9 } }), layer('url', { water: { enabled: false } })]);
assert.equal(mixed.quality, 'high');
assert.equal(mixed.water.strength, 0.9);
assert.equal(mixed.water.enabled, false);

// on / off semantics
assert.equal(resolveFxConfig([layer('game', 'on')]).quality, 'medium');
assert.equal(resolveFxConfig([layer('game', 'lush'), layer('url', 'on')]).quality, 'high', 'on never lowers a quality');
assert.equal(resolveFxConfig([layer('game', 'lush'), layer('url', 'off')]).quality, 'off');
assert.equal(resolveFxConfig([layer('game', 'off'), layer('url', 'on')]).quality, 'medium');
assert.equal(resolveFxConfig([layer('game', { bloom: false })]).bloom.enabled, false, 'a boolean group toggles enabled');

// clamping
const clamped = resolveFxConfig([layer('x', { bloom: { threshold: 9, intensity: -2, radius: 0.25 }, emissive: { strength: 50 }, water: { strength: -1 }, wind: { strength: 99, dir: -90 } })]);
assert.equal(clamped.bloom.threshold, FX_RANGES['bloom.threshold'][1]);
assert.equal(clamped.bloom.intensity, FX_RANGES['bloom.intensity'][0]);
assert.equal(clamped.bloom.radius, 0.25);
assert.equal(clamped.emissive.strength, FX_RANGES['emissive.strength'][1]);
assert.equal(clamped.water.strength, 0);
assert.equal(clamped.wind.strength, FX_RANGES['wind.strength'][1]);
assert.equal(clamped.wind.dir, 270, 'wind direction wraps instead of clamping');
assert.equal(warnings.length, 0, 'clamping is silent');

// unknown keys and bad values: ignored, with exactly one warning for the whole call
const before = resolveFxConfig([]);
const dirty = resolveFxConfig([
    layer('game.json client.fx', { bogus: 1, bloom: { intensity: 2, sparkle: true }, quality: 'ultra', water: { strength: 'lots' }, look: 'nope' } as never),
    layer('?fx=', { wind: { strength: NaN } }),
]);
assert.equal(warnings.length, 1, 'one console warning per resolve');
assert.match(warnings[0], /bogus/);
assert.match(warnings[0], /bloom\.sparkle/);
assert.match(warnings[0], /game\.json client\.fx/);
assert.equal(dirty.bloom.intensity, 2, 'valid siblings of an unknown key still apply');
assert.equal(dirty.quality, before.quality, 'invalid quality ignored');
assert.equal(dirty.water.strength, before.water.strength);
assert.equal(dirty.wind.strength, before.wind.strength);
warnings.length = 0;
resolveFxConfig([layer('x', 'lush')]);
assert.equal(warnings.length, 0, 'clean input does not warn');
resolveFxConfig([layer('x', 'bogus-look')]);
assert.equal(warnings.length, 1);
warnings.length = 0;

// the URL layer
assert.equal(urlFxInput(new URLSearchParams('')), undefined);
assert.equal(urlFxInput(new URLSearchParams('fx=lush')), 'lush');
assert.equal(urlFxInput(new URLSearchParams('fx=ON')), 'on');
assert.equal(urlFxInput(new URLSearchParams('fx=1')), 'on');
assert.equal(urlFxInput(new URLSearchParams('fx=0')), 'off');

// live state: availability, region layer and the ::fx command (no window here, so no URL or storage layers)
resetFxForTests();
assert.equal(fxAvailable(), false, 'off by default');
assert.equal(getFx().quality, 'off');
let changes = 0;
const off = onFxChange(() => changes++);
setFxRegion({ look: 'lush' } as never);
assert.equal(getFx().quality, 'high', 'the region layer applies');
assert.equal(changes, 1);
setFxRegion(getFx() && { look: 'lush' } as never);
const first = getFx();
setFxRegion(undefined);
assert.equal(getFx().quality, 'off', 'leaving the region restores the lower layers');
assert.notEqual(getFx(), first, 'a change gives a new object');
setFxRegion({ bloom: { intensity: 1 } });
setFx({ bloom: { intensity: 2 } });
assert.equal(getFx().bloom.intensity, 2, '::fx beats the region');
setFx('lush');
assert.equal(getFx().bloom.intensity, (FX_LOOKS.lush.bloom as { intensity: number }).intensity, 'a look command replaces earlier ::fx fields');

// ::fx command forms
resetFxForTests();
const text = (args: string) => fxCommand(args).join('\n');
assert.match(text(''), /FX: off/);
assert.match(text(''), /Usage: ::fx/);
fxCommand('off');
assert.equal(getFx().quality, 'off');
// fx unavailable in this process: ::fx on would reload the page, so only test the forms that do not
resetFxForTests();
assert.match(text('bloom.intensity 3'), /bloom/);
assert.equal(getFx().bloom.intensity, 3);
fxCommand('bloom.intensity 99');
assert.equal(getFx().bloom.intensity, FX_RANGES['bloom.intensity'][1]);
fxCommand('bloom off');
assert.equal(getFx().bloom.enabled, false);
fxCommand('water 0.2');
assert.equal(getFx().water.strength, 0.2);
fxCommand('wind.dir 450');
assert.equal(getFx().wind.dir, 90);
assert.match(text('bloom.bogus 1'), /Usage/);
assert.match(text('nonsense'), /Usage/);
fxCommand('reset');
assert.deepEqual(getFx(), FX_DEFAULTS);
off();
assert.equal(warnings.length, 0, warnings.join('\n'));

console.warn = realWarn;
console.log('Renderer fx config: defaults, looks, precedence, clamping, unknown keys, region layer and ::fx pass');
