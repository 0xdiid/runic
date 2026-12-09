import fs from 'node:fs';
import promises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, resolve, sep } from 'node:path';
import { runtimeCacheRoot, runtimeDataRoot } from './runtime-paths.mjs';
const originalWrite = fs.writeFileSync;
let recorded = false;
// Every place a game cache can live: the stock caches root and authored game caches.
const root = fileURLToPath(new URL('..', import.meta.url));
const roots = [join(root, 'caches'), runtimeCacheRoot(root), join(runtimeDataRoot(root), 'caches')];
function inspect(filename) {
  if (recorded || !process.env.RUNIC_TEST_CACHE_AUDIT) return;
  if (filename instanceof URL) filename = fileURLToPath(filename);
  if (Buffer.isBuffer(filename)) filename = filename.toString();
  if (typeof filename !== 'string') return;
  const absolute = resolve(filename);
  if (!roots.some((caches) => absolute === caches || absolute.startsWith(caches + sep))) return;
  recorded = true;
  originalWrite(process.env.RUNIC_TEST_CACHE_AUDIT, absolute);
}
for (const name of ['readFileSync', 'readdirSync', 'openSync', 'statSync', 'existsSync', 'createReadStream']) {
  const original = fs[name];
  fs[name] = function(filename, ...args) { inspect(filename); return original.call(this, filename, ...args); };
}
for (const name of ['readFile', 'readdir', 'open', 'stat', 'access']) {
  const original = promises[name];
  promises[name] = function(filename, ...args) { inspect(filename); return original.call(this, filename, ...args); };
}
syncBuiltinESMExports();
