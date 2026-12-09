// Every check, at one of two levels:
//   node tools/check.mjs [quick]   no game cache, no browser: the pre-push hook (.githooks/pre-push;
//                                  enable with `git config core.hooksPath .githooks`)
//   node tools/check.mjs full      everything: `corepack yarn test` and the CI workflow
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gameDirs } from './game.mjs';

const level = process.argv[2] ?? 'quick';
if (!['quick', 'full'].includes(level)) {
  console.error('usage: node tools/check.mjs [quick|full]');
  process.exit(2);
}
const full = level === 'full';
const root = fileURLToPath(new URL('..', import.meta.url));
const cargo = (sub, ...args) => ['cargo', [sub, ...args]];
const clippy = (...args) => cargo('clippy', ...args, '--', '-D', 'warnings');
const yarn = (...args) => ['corepack', ['yarn', ...args]];

const steps = [
  // The tools tests include the engine consts guard (tools/test/sim-consts.test.js).
  ['node', ['--test', 'tools/test/*.test.js']],
  ...(full ? [...gameDirs(root).map((dir) => ['env', [`RUNIC_GAME=${dir}`, 'node', '--import', 'tsx', 'tools/ensure-cache.ts']]), yarn('typecheck')] : [yarn('typecheck:content')]),
  ['node', ['tools/test-suite.mjs', full ? 'all' : 'unit']],
  cargo('fmt', '--all', '--check'),
  clippy('--workspace', '--all-targets'),
  // Without the default `chain` feature (no anchor poster or on-chain characters).
  clippy('-p', 'kit-server', '-p', 'hello-engine', '--no-default-features', '--lib', '--tests'),
];
if (full) {
  steps.push(
    // Each game's engine tests read its built pack.
    ...gameDirs(root).filter((dir) => fs.existsSync(path.join(dir, 'engine', 'Cargo.toml')))
      .map((dir) => yarn('workspace', '@runic/kit', 'build-pack', '--game', dir)),
    cargo('test', '--workspace'),
    ['node', ['tools/check-wasm.mjs']],
    yarn('build'),
  );
}

// The game data tools' Python tests (games/*/tools), when python3 is on PATH.
if (spawnSync('python3', ['--version']).status === 0) {
  const dirs = new Set(fs.globSync('games/*/tools/**/test_*.py', { cwd: root }).map((f) => path.dirname(f)));
  for (const dir of dirs) steps.push(['python3', ['-B', '-I', '-m', 'unittest', 'discover', '-s', dir, '-p', 'test_*.py']]);
} else {
  console.warn('warning: python3 not on PATH; skipping the game data tools\' tests');
}

// The contracts (contracts/) need Foundry. Without it they are skipped with a warning, except under
// CI. Their fork tests, the only ones against the real Tokenbound proxy and USDC, run when
// BASE_SEPOLIA_RPC_URL is set (https://sepolia.base.org works).
const contracts = `${root}contracts`;
if (spawnSync('forge', ['--version']).status === 0) {
  const forge = (...args) => ['forge', args, contracts];
  const fork = !!process.env.BASE_SEPOLIA_RPC_URL;
  if (!fork) console.warn('warning: BASE_SEPOLIA_RPC_URL not set; skipping the contracts\' fork tests');
  steps.push(
    forge('soldeer', 'install'),
    forge('fmt', '--check'),
    forge('build', '--sizes'),
    fork ? forge('test') : forge('test', '--no-match-path', 'test/fork/*'),
    // Needs forge and the contracts' dependencies, so it runs here, after both.
    cargo('test', '-p', 'kit-server', '--lib', '--test', 'anchor', '--test', 'character'),
  );
} else if (process.env.CI) {
  console.error('check failed: forge not on PATH under CI');
  process.exit(1);
} else {
  console.warn('warning: forge not on PATH; skipping contracts/ (https://getfoundry.sh)');
}

// A step is [command, args] or [command, args, cwd].
for (const [cmd, args, cwd = root] of steps) {
  console.log(`\n$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`\ncheck failed: ${cmd} ${args.join(' ')}`);
    process.exit(r.status ?? 1);
  }
}
// The engine's server names no game.
const tree = spawnSync('cargo', ['tree', '-p', 'kit-server', '-e', 'normal'], { cwd: root, encoding: 'utf8' });
if (tree.status !== 0 || /kit-rules-/.test(tree.stdout)) {
  console.error('\ncheck failed: kit-server links a ruleset crate');
  process.exit(1);
}
console.log(`\ncheck passed (${level})`);
