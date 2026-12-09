import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../..');
const CLIENT = path.join(ROOT, 'apps/client');

// Not core: the presenters, the 3D renderer and its overlays, tests, tools.
// widgets/gl, the widget renderer every game draws through, is core.
const NOT_CORE = ['game/presenter/', 'render/', 'ui/devoverlay/', 'tests/', 'scripts/'];

function sources(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      // Vite writes its bundled client to build/, while packages use dist/.
      // Bundles deliberately combine core and renderer code; inspect source only.
      if (!['node_modules', 'dist', 'build'].includes(e.name)) out.push(...sources(p));
    } else if (/\.(ts|tsx|js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const core = sources(CLIENT)
  .map((f) => path.relative(CLIENT, f).split(path.sep).join('/'))
  .filter((f) => !NOT_CORE.some((d) => f.startsWith(d)));

function imports(file) {
  const src = fs.readFileSync(path.join(CLIENT, file), 'utf8');
  return [...src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => {
    const spec = m[1];
    return spec.startsWith('.')
      ? path.relative(CLIENT, path.resolve(path.dirname(path.join(CLIENT, file)), spec)).split(path.sep).join('/')
      : spec;
  });
}

// registry.ts builds the game's client module; ClientIds.ts reads its static data (ids, tables) at load.
const MODULE_SEAMS = new Set(['game/modules/registry.ts', 'common/gamemode/ClientIds.ts']);

test('the client core reaches the game client module only through its seams', () => {
  const bad = [];
  for (const f of core)
    for (const spec of imports(f))
      if (spec.startsWith('@runic/game-client') && !MODULE_SEAMS.has(f)) bad.push(`${f}: ${spec}`);
  assert.deepEqual(bad, []);
});

test('the client core imports the OSRS presenter only to create it or for the 3D tools', () => {
  const allowed = new Set(['game/OsrsClient.ts', 'game/DebugControls.tsx']);
  const bad = [];
  for (const f of core)
    for (const spec of imports(f))
      if (spec === 'game/presenter/OsrsPresenter' && !allowed.has(f)) bad.push(`${f}: ${spec}`);
  assert.deepEqual(bad, []);
});

// A game's ids and tables reach the core through common/gamemode/ClientIds.ts.
test('the client core does not import a game kit', () => {
  const bad = core.filter((f) => imports(f).some((s) => s.startsWith('@runic/kit-')));
  assert.deepEqual(bad, []);
});

// Overlays and the renderer draw in the game's fonts, from ClientIds (CLI-30).
test('the client does not import game kit font ids', () => {
  const bad = sources(CLIENT)
    .map((f) => path.relative(CLIENT, f).split(path.sep).join('/'))
    .filter((f) => imports(f).some((s) => /^@runic\/kit-[^/]+\/fonts$/.test(s)));
  assert.deepEqual(bad, []);
});

// Core code talks to the presenter, not the 3D renderer (apps/client/game/presenter/README.md).
test('the client core does not reach the 3D renderer', () => {
  const allowed = new Set(['game/OsrsClient.ts', 'game/DebugControls.tsx', 'ui/UiScaleDiagnostic.ts']);
  const bad = [];
  for (const f of core) {
    // The widget renderer draws the minimap from the 3D renderer's world view.
    if (allowed.has(f) || f.startsWith('widgets/gl/')) continue;
    const src = fs.readFileSync(path.join(CLIENT, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    if (/\.renderer\b/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, []);
});
