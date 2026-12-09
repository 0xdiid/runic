// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveFxConfig, urlFxExtras } from '../render/vfx/config';
import { FX_EFFECT, FX_PALETTE, FX_PERIODS, fxPaletteIndex, fxPeriodIndex } from '../render/vfx/fxcodes';
import { locFxFromParams, locFxWord, packLocFx, unpackLocFx, fxWordSways } from '../render/vfx/locFx';
import { packFxMaterial } from '../render/vfx/materials';
import { OBJECT_FX_EFFECTS, objectFxParams } from '../../../packages/world-authoring/src/fx';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const material = readFileSync(path.join(root, 'render/shaders/includes/fx-material.glsl'), 'utf8');

// ---- the GLSL twin ----
for (const [name, id] of Object.entries(FX_EFFECT)) {
    const m = new RegExp(`const int FX_EFFECT_${name.toUpperCase()} = (\\d+);`).exec(material);
    assert.ok(m, `fx-material.glsl declares FX_EFFECT_${name.toUpperCase()}`);
    assert.equal(Number(m![1]), id, `FX_EFFECT_${name}`);
}
const periods = /FX_PERIODS\[8\] = float\[8\]\(([^)]*)\)/.exec(material)![1].split(',').map(Number);
assert.deepEqual(periods, [...FX_PERIODS], 'FX_PERIODS');
for (const p of FX_PERIODS) assert.equal(3600 % p, 0, `period ${p} divides the 3600 s clock wrap`);
const pal = [...(/FX_PALETTE\[16\] = vec3\[16\]\(([\s\S]*?)\);/.exec(material)![1].matchAll(/vec3\(([^)]*)\)/g))].map((m) => m[1].split(',').map(Number));
assert.equal(pal.length, 16);
for (let i = 1; i < 16; i++) {
    const rgb = [(FX_PALETTE[i] >> 16) & 255, (FX_PALETTE[i] >> 8) & 255, FX_PALETTE[i] & 255];
    pal[i].forEach((v, c) => assert.ok(Math.abs(v * 255 - rgb[c]) < 0.6, `palette ${i} channel ${c}`));
}

// ---- per-draw word (E3) ----
assert.equal(packLocFx({}), 0, 'no fx packs to 0');
assert.equal(packLocFx({ effect: 0, emissive: 0 }), 0);
assert.equal(packLocFx({ glow: 0x2ee6c8 }), 0, 'a glow colour without emissive changes nothing');
assert.equal(locFxWord(undefined), 0);
// the cache writer's params read back: every effect, the milli units and lit
for (const effect of OBJECT_FX_EFFECTS) {
    const read = locFxFromParams(new Map(objectFxParams({ emissive: 0.25, glow: '#2ee6c8', effect, period: 1.5, particles: 'mist,spray', lit: 'glow' })));
    assert.deepEqual(read, { emissive: 0.25, glow: 0x2ee6c8, effect: FX_EFFECT[effect], period: 1.5, particles: 'mist,spray', lit: 1 }, effect);
}
assert.equal(locFxWord(new Map<number, number | string>([[10, 5], [11, 'x']])), 0, 'unrelated params leave the word 0');
const w = packLocFx({ emissive: 0.8, glow: 0x2ee6c8, effect: FX_EFFECT.pulse, period: 2.5 });
const u = unpackLocFx(w);
assert.equal(u.emissive, 12);
assert.equal(u.glow, fxPaletteIndex(0x2ee6c8));
assert.equal(u.effect, FX_EFFECT.pulse);
assert.equal(FX_PERIODS[u.period], 3, '2.5 s snaps to the nearest class (log space)');
assert.ok(w > 0 && w <= 0xffff, 'fits 16 bits');
assert.equal(w >> 14, 0, 'reserved bits stay 0 without lit');
const wl = packLocFx({ emissive: 0.8, glow: 0x2ee6c8, lit: 1 });
assert.equal(wl >> 14, 1, 'lit glow sets bit 14 only');
assert.equal(unpackLocFx(wl).lit, 1);
assert.equal(unpackLocFx(w).lit, 0);
assert.equal(wl & 0x3fff, packLocFx({ emissive: 0.8, glow: 0x2ee6c8 }), 'bit 14 leaves the other fields alone');
assert.equal(packLocFx({ emissive: 0.8, lit: 1 }) >> 14, 0, 'lit glow without a glow colour is ignored');
assert.equal(locFxFromParams(new Map<number, number | string>([[0xf00000, 900], [0xf00001, 0xfff08a], [0xf00005, 1]]))?.lit, 1);
assert.equal(locFxWord(new Map<number, number | string>([[0xf00000, 900], [0xf00001, 0xfff08a], [0xf00005, 1]])) >> 14, 1);
assert.equal(packLocFx({ effect: 9 }), 0, 'unknown effect ignored');
assert.ok(fxWordSways(packLocFx({ effect: FX_EFFECT.sway })));
assert.ok(!fxWordSways(packLocFx({ effect: FX_EFFECT.pulse, emissive: 1 })));
assert.ok(!fxWordSways(0) && !fxWordSways(undefined));
// params as the cache loader gives them
const params = new Map<number, number | string>([[0xf00000, 800], [0xf00001, 0xff7ad9], [0xf00002, 4], [0xf00003, 3000], [0xf00004, 'embers']]);
assert.deepEqual(locFxFromParams(params), { emissive: 0.8, glow: 0xff7ad9, effect: 4, period: 3, particles: 'embers' });
assert.equal(locFxWord(params), packLocFx({ emissive: 0.8, glow: 0xff7ad9, effect: 4, period: 3 }));
assert.equal(locFxWord(undefined), 0);
assert.equal(locFxWord(new Map<number, number | string>([[1, 2]])), 0, 'unrelated params are not fx');

// period / palette snapping
assert.equal(fxPeriodIndex(0), 4);
assert.equal(fxPeriodIndex(undefined), 4);
assert.equal(FX_PERIODS[fxPeriodIndex(600)], 12);
assert.equal(fxPaletteIndex(0xffffff), 1);

// ---- material table (E2) ----
const p = packFxMaterial({ effect: 'pulse', emissive: 0.6, p0: 1, p1: 0.5, p2: 1, period: 6 });
assert.equal(p.row1a & 7, FX_EFFECT.pulse);
assert.equal(FX_PERIODS[(p.row1a >> 3) & 7], 6);
assert.equal(p.row5a & 15, 9, 'emissive 0.6 -> 9/15');
assert.equal(p.row5a >> 4, 15, 'p0 1 -> 15');
assert.equal((p.row1gBits >> 1) & 7, 4, 'p1 0.5 -> 4/7');
assert.equal((p.row1gBits >> 4) & 7, 7, 'p2 1 -> 7/7');
assert.equal(p.row1gBits & 1, 0, 'bit 0 (the water flag) is never touched');

// ---- URL switches ----
const ex = (qs: string) => urlFxExtras(new URLSearchParams(qs));
assert.deepEqual(ex('fxemissive=0'), { emissive: { enabled: false } });
assert.deepEqual(ex('fxemissive=off'), { emissive: { enabled: false } });
assert.deepEqual(ex('fxemissive=0.4'), { emissive: { enabled: true, strength: 0.4 } });
// ?fxanim= switches the colour animation (shimmer, flow, pulse) off or back on; it takes no strength
assert.deepEqual(ex('fxanim=0'), { anim: { enabled: false } });
assert.deepEqual(ex('fxanim=off'), { anim: { enabled: false } });
assert.deepEqual(ex('fxanim=on'), { anim: { enabled: true } });
assert.equal(ex('fxanim=0.5'), undefined, 'anim has no strength');
assert.equal(resolveFxConfig([]).anim.enabled, true, 'anim defaults on');
assert.equal(resolveFxConfig([{ source: 't', input: { anim: false } }]).anim.enabled, false);
assert.equal(resolveFxConfig([{ source: 't', input: { anim: { enabled: false } } }, { source: 'u', input: { anim: true } }]).anim.enabled, true, 'a later layer wins');
assert.deepEqual(ex('fxwind=0'), { wind: { strength: 0 } });
console.log('vfx-materials ok');
