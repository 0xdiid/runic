import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '../..');

// A second game builds from its own game.json with no edit to packages/kit/scripts.
test('build-pack --game builds a game that is not the OSRS clone', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'hello-pack-'));
  try {
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'packages/kit/scripts/pack.ts', '--game', 'games/hello', '--out', out], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const manifest = JSON.parse(fs.readFileSync(path.join(out, 'pack.manifest.json'), 'utf8'));
    assert.equal(manifest.game, 'hello');
    assert.equal(manifest.ruleset, 'default');
    assert.deepEqual(manifest.gamemodes, ['hello']);
    assert.match(manifest.dataHash, /^[0-9a-f]{64}$/);
    const data = JSON.parse(fs.readFileSync(path.join(out, 'pack-data.json'), 'utf8'));
    // The Greeter, from the game's own spawn tables.
    assert.deepEqual(data.npcs.map((n) => [n.typeId, n.x, n.y]), [[0, 3224, 3221]]);
    assert.deepEqual(data.npcSpawnTypes, JSON.parse(fs.readFileSync(path.join(ROOT, 'games/hello/data/npc-spawn-types.json'), 'utf8')), 'scripted spawns retain the same authored defaults as map spawns');
    // Hello sets every rules block the engine would otherwise default.
    assert.doesNotMatch(r.stdout, /rules left at the engine's defaults/, r.stdout);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

// A pack that imports a file outside its roots fails to build.
test('build-pack refuses a file outside the game\'s roots', () => {
  const hello = path.join(ROOT, 'games/hello');
  // Siblings of hello so the tsconfig paths resolve the same way.
  const dir = fs.mkdtempSync(path.join(ROOT, 'games/unlisted-'));
  const other = fs.mkdtempSync(path.join(ROOT, 'games/outside-'));
  try {
    fs.copyFileSync(path.join(hello, 'tsconfig.json'), path.join(dir, 'tsconfig.json'));
    fs.writeFileSync(path.join(dir, 'game.json'), JSON.stringify({ name: 'unlisted', entry: 'pack.ts' }));
    fs.writeFileSync(path.join(other, 'lib.ts'), 'export const tab = 1;\n');
    fs.writeFileSync(path.join(dir, 'pack.ts'), `export { tab } from "../${path.basename(other)}/lib";\n`);
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'packages/kit/scripts/pack.ts', '--game', dir, '--out', path.join(dir, 'dist'), '--no-data'], { cwd: ROOT, encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`outside the game's roots[\\s\\S]*games/${path.basename(other)}/lib\\.ts`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
  }
});

for (const broken of [false, true]) test(`pack registration models an empty world and rejects swallowed render errors broken=${broken}`, () => {
  const dir = fs.mkdtempSync(path.join(ROOT, 'games/render-gate-'));
  try {
    const config = JSON.parse(fs.readFileSync(path.join(ROOT, 'games/hello/tsconfig.json'), 'utf8'));
    config.compilerOptions.jsx = 'react-jsx';
    config.compilerOptions.paths['@runic/runic'] = ['../../../runic/src/index.ts'];
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify(config));
    fs.writeFileSync(path.join(dir, 'game.json'), JSON.stringify({ name: 'render-gate', entry: 'pack.ts' }));
    fs.writeFileSync(path.join(dir, 'pack.ts'), `
      import { createKit, type Kit } from '@runic/kit';
      import { createElement } from 'react';
      import { getRunicRoot, useEngine, useServices } from '@runic/runic';
      export { createKit };
      function Scene() {
        const host = useServices();
        useEngine(() => {
          if (host.world.players().length !== 0) throw Error('validation world must be empty');
          ${broken ? "throw Error('intentional render gate failure');" : ''}
        });
        return null;
      }
      export function register(kit: Kit) { getRunicRoot(kit.registry, kit.host).mountWorld(createElement(Scene)); }
      export const customItems = () => [];
      export const customWidgets = () => [];
      export const customIntents = () => [];
      export const clientData = () => ({});
    `);
    const out = path.join(dir, 'dist');
    const r = spawnSync(process.execPath, ['--import', 'tsx', 'packages/kit/scripts/pack.ts', '--game', dir, '--out', out, '--no-data'], { cwd: ROOT, encoding: 'utf8' });
    if (broken) {
      assert.notEqual(r.status, 0, r.stdout);
      assert.match(r.stderr, /intentional render gate failure/);
      assert.match(r.stderr, /refusing incomplete bindings/);
      assert.equal(fs.existsSync(path.join(out, 'pack.manifest.json')), false);
    } else {
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.equal(fs.existsSync(path.join(out, 'pack.manifest.json')), true);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
