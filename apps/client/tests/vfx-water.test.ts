// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { urlFxExtras } from '../render/vfx/config';
import { FxUniformBlock, fxUniformLayout } from '../render/vfx/uniforms';
import {
    AUTHORED_WATER_ALPHA_STEP,
    AUTHORED_WATER_MAX_LEVEL,
    authoredWaterAlpha,
    authoredWaterLevel,
    tagAuthoredWater,
    waterEdgeLevels,
} from '../render/vfx/waterFloors';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const glsl = readFileSync(path.join(root, 'render/shaders/includes/fx-water.glsl'), 'utf8');
const frag = readFileSync(path.join(root, 'render/shaders/main.frag.glsl'), 'utf8');

// ---- the mask encoding is invisible to the stock shader ----
// stock: waterMaskWaterBit = step(0.5, a/255) and waterMaskDepth = max(a - 128, 0) / 127; both must be 0 for every authored value
assert.match(frag, /float waterMaskWaterBit\(vec4 texel\) \{\s*return step\(0\.5, texel\.a\);/, 'stock water bit test unchanged');
assert.match(frag, /max\(texel\.a \* 255\.0 - 128\.0, 0\.0\) \/ 127\.0/, 'stock depth decode unchanged');
for (let level = 1; level <= AUTHORED_WATER_MAX_LEVEL; level++) {
    const a = authoredWaterAlpha(level);
    assert.ok(a >= 1 && a < 128, `alpha ${a} stays below the stock water bit`);
    assert.equal(a / 255 < 0.5, true);
    assert.equal(Math.max(a - 128, 0), 0, 'stock depth reads 0');
    assert.equal(authoredWaterLevel(a), level, 'round trip');
}
assert.equal(authoredWaterLevel(0), 0);
assert.equal(authoredWaterLevel(0x80 | 14), 0, 'stock water is not authored water');
// the GLSL twin decodes with the same step
assert.match(glsl, new RegExp(`floor\\(\\(a - 1\\.0\\) / ${AUTHORED_WATER_ALPHA_STEP}\\.0\\)`), 'fx-water.glsl decodes (alpha - 1) / step');
assert.match(glsl, /a >= 1\.0 && a < 128\.0/);

// ---- edge levels ----
// a 6 wide, 5 tall pool in an 8 x 7 grid: levels grow toward the middle
const W = 8, H = 7;
const pool = new Uint8Array(W * H);
for (let y = 1; y <= 5; y++) for (let x = 1; x <= 6; x++) pool[y * W + x] = 1;
const lv = waterEdgeLevels(pool, W, H);
assert.equal(lv[0], 0, 'land is 0');
assert.equal(lv[1 * W + 1], 1);
assert.equal(lv[2 * W + 2], 2);
assert.equal(lv[3 * W + 3], 3);
assert.equal(lv[3 * W + 6], 1);
// outside the grid counts as land
const edge = waterEdgeLevels(new Uint8Array([1, 1, 1, 1, 1, 1, 1, 1, 1]), 3, 3);
assert.deepEqual([...edge], [1, 1, 1, 1, 2, 1, 1, 1, 1]);
// a huge pool is capped, never left 0
const big = new Uint8Array(64 * 64).fill(1);
assert.ok(waterEdgeLevels(big, 64, 64).every((v) => v >= 1 && v <= AUTHORED_WATER_MAX_LEVEL));

// ---- tagging touches only alpha bytes that are 0 ----
const mask = new Uint8Array(2 * W * H * 4);
for (let i = 0; i < mask.length; i++) mask[i] = i % 4 === 3 ? 0 : 200 + (i % 7); // bed colour in rgb
const stockWater = (1 * W + 1) * 4 + 3; // a stock water texel on layer 0 inside the pool
mask[stockWater] = 0x80 | 20;
const before = mask.slice();
const both = new Uint8Array(2 * W * H);
both.set(pool, 0);
assert.equal(tagAuthoredWater(mask, both, W, H, 2), pool.reduce((n, v) => n + v, 0) - 1, 'every pool tile but the stock water one');
for (let i = 0; i < mask.length; i++) {
    if (i % 4 !== 3) assert.equal(mask[i], before[i], 'rgb untouched');
    else if (before[i] !== 0) assert.equal(mask[i], before[i], 'a stock alpha is never rewritten');
    else assert.ok(mask[i] === 0 || mask[i] < 128, 'a tagged alpha is below the stock water bit');
}
assert.equal(mask[(3 * W + 3) * 4 + 3], authoredWaterAlpha(3));
assert.equal(mask[(W * H + 3 * W + 3) * 4 + 3], 0, 'layer 1 had no water');

// ---- ?fxwater= ----
assert.deepEqual(urlFxExtras(new URLSearchParams('fxwater=0')), { water: { enabled: false } });
assert.deepEqual(urlFxExtras(new URLSearchParams('fxwater=off')), { water: { enabled: false } });
assert.deepEqual(urlFxExtras(new URLSearchParams('fxwater=on')), { water: { enabled: true } });
assert.deepEqual(urlFxExtras(new URLSearchParams('fxwater=0.3')), { water: { enabled: true, strength: 0.3 } });

// ---- ripple sources in the uniform block ----
const layout = fxUniformLayout();
const rip = layout.entries.find((e) => e.name === 'u_fxRipples')!;
assert.equal(rip.count, 4);
const items: number[] = [];
const block = new FxUniformBlock({ set: (i: number) => items.push(i), update: () => undefined } as never);
block.setRipples([[10, 20, 2, 0.5], [1, 2, 3, 4]]);
const at = rip.offset / 4;
assert.deepEqual([...block.scratch.subarray(at, at + 16)], [10, 20, 2, 0.5, 1, 2, 3, 4, 0, 0, 0, 0, 0, 0, 0, 0]);
block.setRipples([]);
assert.ok(block.scratch.subarray(at, at + 16).every((v) => v === 0), 'cleared');

console.log('vfx water: mask encoding invisible to the stock shader, edge levels, tagging, ?fxwater=, ripples');
