// @test-environment: unit
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FX_UNIFORM_MEMBERS, fxPicoLayout, fxUniformLayout } from '../render/vfx/uniforms';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const glsl = readFileSync(path.join(root, 'render/shaders/includes/fx-uniforms.glsl'), 'utf8');

// parse `uniform FxUniforms { ... };`
const body = /uniform\s+FxUniforms\s*\{([\s\S]*?)\}\s*;/.exec(glsl)?.[1];
assert.ok(body, 'fx-uniforms.glsl declares uniform FxUniforms');
assert.match(glsl, /#ifdef VFX[\s\S]*#endif/, 'the block is only declared under #ifdef VFX');
const parsed = body!
    .replace(/\/\/[^\n]*/g, '')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((decl) => {
        const m = /^(float|vec2|vec3|vec4)\s+(\w+)(?:\[(\d+)\])?$/.exec(decl.replace(/\s+/g, ' '));
        assert.ok(m, `parsable member: ${decl}`);
        return { type: m![1], name: m![2], count: m![3] ? Number(m![3]) : 1 };
    });

// an independent std140 implementation (scalars 4, vec2 8, vec3/vec4 16; arrays of anything round up to a 16 stride)
const base = { float: [4, 4], vec2: [8, 8], vec3: [16, 12], vec4: [16, 16] } as Record<string, [number, number]>;
let at = 0;
const expected = parsed.map((m) => {
    const [align, size] = base[m.type];
    const a = m.count > 1 ? 16 : align;
    at = Math.ceil(at / a) * a;
    const offset = at;
    at += m.count > 1 ? m.count * Math.ceil(size / 16) * 16 : size;
    return { name: m.name, type: m.type, count: m.count, offset };
});
const total = Math.ceil(at / 16) * 16;

const layout = fxUniformLayout();
assert.deepEqual(
    layout.entries.map((e) => ({ name: e.name, type: e.type, count: e.count, offset: e.offset })),
    expected,
    'TS table names, order, types and std140 offsets match fx-uniforms.glsl',
);
assert.equal(layout.size, total);

// the PicoGL list has one item per vec4 (array elements individually) and matches the byte size
assert.equal(fxPicoLayout().length, FX_UNIFORM_MEMBERS.reduce((n, m) => n + m.count, 0));

// std140 sanity for the helper itself, with mixed types
const mixed = fxUniformLayout([
    { name: 'a', type: 'float', count: 1 },
    { name: 'b', type: 'vec2', count: 1 },
    { name: 'c', type: 'float', count: 1 },
    { name: 'd', type: 'vec4', count: 2 },
]);
assert.deepEqual(mixed.entries.map((e) => e.offset), [0, 8, 16, 32]);
assert.equal(mixed.size, 64);
assert.throws(() => fxUniformLayout([{ name: 'x', type: 'float', count: 4 }]), /array/);

console.log('FxUniforms: TS table matches fx-uniforms.glsl (names, order, std140 offsets)');
