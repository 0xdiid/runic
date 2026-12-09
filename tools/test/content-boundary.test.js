import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { gameDirs, readManifest } from '../game.mjs';

const ROOT = path.resolve(import.meta.dirname, '../..');

function sources(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== 'node_modules' && e.name !== 'dist') out.push(...sources(p));
    } else if (/\.(ts|tsx|js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const imports = (f) => [...fs.readFileSync(f, 'utf8').matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
const target = (f, spec) => path.relative(ROOT, path.resolve(path.dirname(f), spec));

// Content and the kit packages may not depend on the client; the client imports from them.
// A game's client module (game.json `client.module`) is client code, and so are its cache tools (`tools/cache`),
// which read the cache through the client's loaders.
test('content and the kit packages never import apps/client', () => {
  const clientCode = (dir) => {
    const module = readManifest(dir).client?.module;
    return [path.join(dir, 'tools/cache'), ...(module ? [path.join(dir, module)] : [])].map((d) => d + path.sep);
  };
  const files = [
    ...gameDirs(ROOT).flatMap((dir) => sources(dir).filter((f) => !clientCode(dir).some((c) => f.startsWith(c)))),
    ...['packages/kit/src', 'packages/kit/scripts', 'packages/runic/src'].flatMap((d) => sources(path.join(ROOT, d))),
  ];
  const bad = [];
  for (const f of files)
    for (const spec of imports(f)) {
      const hit = spec.startsWith('.') ? target(f, spec).startsWith(path.join('apps', 'client') + path.sep) : spec.startsWith('@xrsps/');
      if (hit) bad.push(`${path.relative(ROOT, f)}: ${spec}`);
    }
  assert.deepEqual(bad, []);
});

// The framework packages and the studio (UI, service, scripts) name no game: games plug in through game.json.
test('packages and the studio never import a game', () => {
  const dirs = [...fs.readdirSync(path.join(ROOT, 'packages')).map((p) => `packages/${p}`), 'apps/studio/src', 'apps/studio/service/src', 'apps/studio/scripts'];
  const bad = [];
  for (const d of dirs)
    for (const f of sources(path.join(ROOT, d)))
      for (const spec of imports(f)) {
        const hit = spec.startsWith('.') ? target(f, spec).startsWith(`games${path.sep}`) : /^@runic\/(kit-[^/]+|game-client)(\/|$)/.test(spec);
        if (hit) bad.push(`${path.relative(ROOT, f)}: ${spec}`);
      }
  assert.deepEqual(bad, []);
});
