// @test-environment: unit
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// SceneUniforms is declared in render/shaders/includes/scene-uniforms.glsl and hand-copied (as shorter prefixes) into
// inline shaders. Any copy must stay a prefix of the stock members of the .glsl, or the other programs read garbage
// from the shared UBO. New members must only be appended (and the PSX tail stays under #ifdef PSX).
const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP = new Set(['node_modules', 'build', 'dist', 'tests', 'coverage']);

function* walk(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
        if (SKIP.has(name) || name.startsWith('.')) continue;
        const file = path.join(dir, name);
        if (statSync(file).isDirectory()) yield* walk(file);
        else if (/\.(ts|tsx|glsl|mjs|js)$/.test(name)) yield file;
    }
}

/** The member declarations of every `uniform SceneUniforms { ... }` in the text, as normalised strings. */
function blocks(text: string): string[][] {
    // inline copies live in JS strings: turn the escaped newlines back into newlines first
    const src = text.replace(/\\n/g, '\n');
    const out: string[][] = [];
    for (const m of src.matchAll(/uniform\s+SceneUniforms\s*\{([\s\S]*?)\}\s*;/g)) {
        const body = m[1].replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
        // stock members only: drop #ifdef/#endif regions (the PSX tail)
        let depth = 0;
        const kept: string[] = [];
        for (const line of body.split('\n')) {
            const t = line.trim();
            if (/^#\s*if/.test(t)) depth++;
            else if (/^#\s*endif/.test(t)) depth--;
            else if (depth === 0 && t) kept.push(t);
        }
        out.push(kept.join(' ').split(';').map((s) => s.trim().replace(/\s+/g, ' ')).filter(Boolean));
    }
    return out;
}

const canonicalFile = path.join(clientRoot, 'render/shaders/includes/scene-uniforms.glsl');
const [canonical] = blocks(readFileSync(canonicalFile, 'utf8'));
assert.ok(canonical && canonical.length >= 15, 'scene-uniforms.glsl declares the stock members');
assert.equal(canonical[0], 'mat4 u_viewProjMatrix');
assert.equal(canonical.at(-1), 'vec4 u_environmentTint');

let copies = 0;
const files: string[] = [];
for (const file of walk(clientRoot)) {
    if (file === canonicalFile) continue;
    const text = readFileSync(file, 'utf8');
    if (!text.includes('SceneUniforms')) continue;
    for (const block of blocks(text)) {
        copies++;
        files.push(path.relative(clientRoot, file));
        assert.ok(block.length <= canonical.length, `${path.relative(clientRoot, file)}: SceneUniforms copy has more members than scene-uniforms.glsl`);
        assert.deepEqual(block, canonical.slice(0, block.length), `${path.relative(clientRoot, file)}: SceneUniforms copy is not a prefix of scene-uniforms.glsl`);
    }
}
assert.ok(copies >= 3, `expected the inline SceneUniforms copies (init/shaders.ts, InteractHighlightOverlay.ts), found ${copies}`);
assert.ok(files.some((f) => f.endsWith('init/shaders.ts')) && files.some((f) => f.endsWith('InteractHighlightOverlay.ts')));

// the TS list in render/render/init/core.ts creates the buffer with the same stock members, in order
const core = readFileSync(path.join(clientRoot, 'render/render/init/core.ts'), 'utf8');
const items = [...core.matchAll(/PicoGL\.(FLOAT_MAT4|FLOAT_VEC4|FLOAT_VEC2|FLOAT),\s*\/\/\s*(\w+)\s+(\w+);/g)].map((m) => `${m[2]} ${m[3]}`);
assert.deepEqual(items.slice(0, canonical.length), canonical, 'core.ts createUniformBuffer list matches scene-uniforms.glsl');

console.log(`SceneUniforms: ${copies} inline copies are prefixes of scene-uniforms.glsl, and core.ts matches it`);
