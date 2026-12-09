import { availableParallelism, tmpdir } from 'node:os';
import { access, readdir, readFile, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, dirname, resolve, relative, sep } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { gameDirs, readManifest } from './game.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const groups = ['unit', 'cache'];
const defaultTimeoutMs = Number(process.env.RUNIC_TEST_TIMEOUT_MS ?? 120_000);
// Files run in separate processes, so they can run side by side; 1 restores the sequential order.
const concurrency = Math.max(1, Number(process.env.RUNIC_TEST_CONCURRENCY ?? availableParallelism() - 2));
const exists = (path) => access(path).then(() => true, (error) => { if (error.code === 'ENOENT') return false; throw error; });
async function discover(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue; // scratch and editor directories are not tests
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) files.push(...await discover(path));
    else if (/\.test\.(?:tsx?|js|mjs)$/.test(entry.name)) files.push(path);
  }
  return files.sort();
}
// Framework test folders by suite name. Game suites are found by game.json.
const frameworkSuites = { client: 'apps/client/tests', runic: 'packages/runic/test', kit: 'packages/kit/test' };
// Test programs outside a test folder: [suite, file, cwd, tsconfig].
const scripts = [['kit', 'packages/kit/scripts/runtime-check.ts', 'packages/kit', 'packages/kit/tsconfig.scripts.json']];
const skipDirs = new Set(['node_modules', 'dist', 'build', 'target']);
/** A folder's tsconfig is its own, else its parent's. */
async function suite(app, dir) {
  const cwd = dirname(dir);
  const tsconfig = await exists(resolve(dir, 'tsconfig.json')) ? resolve(dir, 'tsconfig.json') : resolve(cwd, 'tsconfig.json');
  return { app, dir, cwd, tsconfig };
}
async function testDirs(directory, out = []) {
  for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || skipDirs.has(entry.name)) continue;
    const path = resolve(directory, entry.name);
    if (entry.name === 'test' || entry.name === 'tests') out.push(path);
    else await testDirs(path, out);
  }
  return out;
}
/** Every game (a directory under games/ with game.json) contributes its test/ and tests/ folders, named by the game. */
export async function gameTestSuites(repo = root) {
  const found = [];
  for (const dir of gameDirs(repo)) {
    const name = readManifest(dir).name ?? basename(dir);
    for (const tests of await testDirs(dir)) found.push({ ...await suite(name, tests), game: dir });
  }
  return found;
}
/** Workspace packages from the root package.json, with their manifests. */
async function workspaces(repo = root) {
  const patterns = JSON.parse(await readFile(resolve(repo, 'package.json'), 'utf8')).workspaces;
  const dirs = [];
  for (const pattern of patterns) {
    if (!pattern.endsWith('/*')) { dirs.push(resolve(repo, pattern)); continue; }
    const parent = resolve(repo, pattern.slice(0, -2));
    for (const entry of await readdir(parent, { withFileTypes: true })) if (entry.isDirectory()) dirs.push(resolve(parent, entry.name));
  }
  const found = [];
  for (const dir of dirs.sort()) {
    const manifest = resolve(dir, 'package.json');
    if (await exists(manifest)) found.push({ dir, pkg: JSON.parse(await readFile(manifest, 'utf8')) });
  }
  return found;
}
/** Packages that run their own tests (a `test` script) join the inventory as one entry each. */
async function packageSuites() {
  return (await workspaces()).filter(({ pkg }) => pkg.scripts?.test).map(({ dir, pkg }) => ({
    path: dir, app: pkg.name.replace(/^@[^/]+\//, ''), cwd: dir, environment: 'unit', command: ['corepack', 'yarn', 'run', 'test'],
  }));
}
export async function testInventory() {
  const tests = [];
  const folders = await Promise.all(Object.entries(frameworkSuites).map(([app, folder]) => suite(app, resolve(root, folder))));
  for (const { app, dir, cwd, tsconfig, game } of folders.concat(await gameTestSuites())) {
    for (const path of await discover(dir)) {
      const source = await readFile(path, 'utf8');
      const environment = source.match(/^\/\/ @test-environment: (unit|cache)\s*$/m)?.[1];
      if (!environment) throw new Error(`Missing @test-environment: unit|cache in ${relative(root, path)}`);
      // `// @test-timeout: <seconds>` raises the per-file limit for a file that needs longer.
      const timeoutMs = Number(source.match(/^\/\/ @test-timeout: (\d+)\s*$/m)?.[1] ?? 0) * 1000;
      tests.push({ path, app, cwd, tsconfig, environment, ...(game ? { game } : {}), ...(timeoutMs ? { timeoutMs } : {}) });
    }
  }
  for (const [app, file, cwd, tsconfig] of scripts) {
    tests.push({ path: resolve(root, file), app, cwd: resolve(root, cwd), tsconfig: resolve(root, tsconfig), environment: 'unit' });
  }
  // Whole packages first, so their long runs overlap the per-file tests.
  return (await packageSuites()).concat(tests);
}
export function selectTests(all, environment = 'all', app, files = []) {
  if (app && !all.some((test) => test.app === app)) throw new Error(`Unknown app: ${app}`);
  if (!['all', ...groups].includes(environment)) throw new Error(`Unknown test environment: ${environment}`);
  const requested = new Set(files.map(file => resolve(root, file)));
  for (const path of requested) {
    if (!all.some(test => test.path === path)) throw new Error(`Unknown test file: ${relative(root, path)}`);
  }
  const tests = all.filter((test) => (environment === 'all' || test.environment === environment) && (!app || test.app === app) && (!requested.size || requested.has(test.path)));
  if (requested.size && tests.length !== requested.size) throw new Error('Requested test files conflict with environment or app filters');
  if (!tests.length) throw new Error('No matching test files');
  return tests;
}
const sourceExtensions = ['.ts', '.tsx', '.js', '.mjs'];
async function listSources(directory, out = []) {
  for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
    if (entry.name.startsWith('.') || skipDirs.has(entry.name)) continue;
    const path = resolve(directory, entry.name);
    if (entry.isDirectory()) await listSources(path, out);
    else if (sourceExtensions.some((ext) => entry.name.endsWith(ext)) || /^tsconfig.*\.json$/.test(entry.name)) out.push(path);
  }
  return out;
}
/** Bare-specifier aliases as [pattern, absolute target] pairs: tsconfig `paths` and workspace package `exports`. */
async function aliases(files) {
  const pairs = [];
  for (const file of files.filter((f) => /tsconfig.*\.json$/.test(f))) {
    const options = JSON.parse(await readFile(file, 'utf8')).compilerOptions ?? {};
    const base = resolve(dirname(file), options.baseUrl ?? '.');
    for (const [pattern, targets] of Object.entries(options.paths ?? {})) for (const target of targets) pairs.push([pattern, resolve(base, target)]);
  }
  for (const { dir, pkg } of await workspaces()) {
    const exports = pkg.exports ?? { '.': '.', './*': './*' };
    for (const [subpath, target] of Object.entries(exports)) {
      const file = typeof target === 'string' ? target : target.import ?? target.default;
      if (typeof file === 'string') pairs.push([pkg.name + subpath.slice(1), resolve(dir, file)]);
    }
  }
  return pairs;
}
function resolveImport(from, specifier, known, aliasPairs) {
  const bases = [];
  if (specifier.startsWith('.')) bases.push(resolve(dirname(from), specifier));
  else for (const [pattern, target] of aliasPairs) {
    const star = pattern.indexOf('*');
    if (star < 0 ? specifier === pattern : specifier.startsWith(pattern.slice(0, star)) && specifier.endsWith(pattern.slice(star + 1))) {
      bases.push(star < 0 ? target : target.replace('*', specifier.slice(star, specifier.length - (pattern.length - star - 1))));
    }
  }
  for (const base of bases) {
    const stem = base.replace(/\.(?:ts|tsx|js|mjs)$/, '');
    for (const candidate of [base, ...sourceExtensions.map((ext) => stem + ext), ...sourceExtensions.map((ext) => resolve(base, 'index' + ext))]) {
      if (known.has(candidate)) return candidate;
    }
  }
  return undefined;
}
/** Tests whose static import graph (relative imports and aliases) reaches a file changed against `base` (default HEAD), plus changed tests. */
export async function affectedTests(base = 'HEAD') {
  const changed = execFileSync('git', ['diff', '--name-only', base, '--', 'apps', 'packages', 'games'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean).map((file) => resolve(root, file));
  const untracked = execFileSync('git', ['ls-files', '--others', '--exclude-standard', '--', 'apps', 'packages', 'games'], { cwd: root, encoding: 'utf8' })
    .split('\n').filter(Boolean).map((file) => resolve(root, file));
  const files = [];
  for (const dir of ['apps', 'packages', 'games']) await listSources(resolve(root, dir), files);
  const aliasPairs = await aliases(files);
  const sources = files.filter((file) => !file.endsWith('.json'));
  const known = new Set(sources);
  const importers = new Map();
  for (const file of sources) {
    const text = await readFile(file, 'utf8');
    for (const match of text.matchAll(/(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)) {
      const target = resolveImport(file, match[1], known, aliasPairs);
      if (target) (importers.get(target) ?? importers.set(target, []).get(target)).push(file);
    }
  }
  const reached = new Set([...changed, ...untracked]);
  const queue = [...reached];
  while (queue.length) for (const importer of importers.get(queue.pop()) ?? []) if (!reached.has(importer)) { reached.add(importer); queue.push(importer); }
  // A package that runs its own tests is affected when anything inside it is reached.
  const inside = (dir) => [...reached].some((file) => file.startsWith(dir + sep));
  return (await testInventory()).filter((test) => test.command ? inside(test.path) : reached.has(test.path)).map((test) => relative(root, test.path));
}
export async function runTests(environment = 'all', app, files = []) {
  const tests = selectTests(await testInventory(), environment, app, files);
  // Each game whose cache tests run, whatever RUNIC_GAME names.
  const cacheGames = new Set(tests.filter((test) => test.environment === 'cache' && test.game).map((test) => test.game));
  for (const game of cacheGames) {
    const code = await new Promise((done, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'tools/ensure-cache.ts', '--verify'], {
        cwd: root, stdio: 'inherit', env: { ...process.env, RUNIC_GAME: game },
      });
      child.once('error', reject);
      child.once('exit', done);
    });
    if (code !== 0) throw new Error(`Cache tests require the verified cache of ${relative(root, game)}. Run RUNIC_GAME=${relative(root, game)} corepack yarn ensure-cache.`);
  }
  const failures = [];
  let next = 0, done = 0;
  const auditImport = resolve(root, 'tools/test-cache-audit.mjs');
  async function runOne(test) {
    const auditDir = await mkdtemp(resolve(tmpdir(), 'runic-test-audit-'));
    const audit = resolve(auditDir, 'cache-access');
    let timedOut = false;
    const limitMs = Math.max(test.timeoutMs ?? 0, defaultTimeoutMs);
    const output = [];
    const env = { ...process.env, RUNIC_TEST_CACHE_AUDIT: audit };
    let cmd = process.execPath, args = ['--import', auditImport, '--import', 'tsx', test.path];
    if (test.command) {
      // A package runner's own node processes load the audit through NODE_OPTIONS.
      [cmd, ...args] = test.command;
      env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import ${auditImport}`.trim();
    } else env.TSX_TSCONFIG_PATH = test.tsconfig;
    const code = await new Promise((resolveCode, reject) => {
      const child = spawn(cmd, args, { cwd: test.cwd, stdio: ['ignore', 'pipe', 'pipe'], env });
      child.stdout.on('data', (chunk) => output.push(chunk));
      child.stderr.on('data', (chunk) => output.push(chunk));
      // ponytail: a package runner times its own tests, so a whole package gets no limit here; a hung one hangs the run.
      const timer = !test.command && setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, limitMs);
      child.once('error', reject);
      child.once('close', (code) => { clearTimeout(timer); resolveCode(code ?? 1); });
    });
    // Each file's output is printed in one block when it finishes, so parallel runs stay readable.
    console.log(`[${++done}/${tests.length}] [${test.environment}] ${relative(root, test.path)}`);
    process.stdout.write(Buffer.concat(output));
    if (timedOut) console.error(`TIMED OUT after ${limitMs} ms: ${relative(root, test.path)}`);
    const access = await readFile(audit, 'utf8').catch(() => undefined);
    await rm(auditDir, { recursive: true, force: true });
    const wrongEnvironment = test.environment === 'unit' && access;
    if (wrongEnvironment) console.error(`CACHE CLASSIFICATION ERROR: ${relative(root, test.path)} accessed ${access}`);
    if (code !== 0 || wrongEnvironment) failures.push(relative(root, test.path) + (timedOut ? ' (timed out)' : ''));
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tests.length) }, async () => {
    while (next < tests.length) await runOne(tests[next++]);
  }));
  failures.sort();
  if (failures.length) throw new Error(`${failures.length} test files failed:\n${failures.join('\n')}`);
  console.log(`Passed ${tests.length} discovered test files (${environment}).`);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--list') console.log(JSON.stringify(await testInventory(), null, 2));
    else if (args[0] === '--affected') {
      // Usage: --affected [git base]: the tests a change can break, by import graph.
      const files = await affectedTests(args[1]);
      if (!files.length) console.log('No affected test files.');
      else { console.log(`Running ${files.length} affected test files.`); await runTests('all', undefined, files); }
    } else if (args[0] === '--files') {
      if (args.length < 2) throw new Error('Usage: node tools/test-suite.mjs --files <repository-relative test paths...>');
      await runTests('all', undefined, args.slice(1));
    } else {
      if (args.length > 2) throw new Error('Usage: node tools/test-suite.mjs [all|unit|cache] [suite: client|runic|kit|<game name>|<package with a test script>]');
      await runTests(args[0] ?? 'all', args[1]);
    }
  } catch (error) { console.error(error); process.exitCode = 1; }
}
