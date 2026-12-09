// Builds the engine's no_std crates for wasm32-unknown-unknown (installing the target with
// rustup when it is missing), then loads kit-session's runner module the way a browser client
// would: it plays a run locally, checks the log as the server does, and refuses a forged score.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = 'wasm32-unknown-unknown';
const crates = ['kit-core', 'kit-session', 'kit-world', 'kit-items', 'kit-ground', 'kit-tasks', 'kit-combat'];
// Same seed and length as kit-session's the_wasm_demo_log_scores_as_native.
const DEMO = { seed: 12345, frames: 600, score: 1000 };

const run = (cmd, args, env) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
const which = (tool) => execFileSync('rustup', ['which', tool], { encoding: 'utf8' }).trim();

if (!execFileSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' }).split('\n').includes(target)) {
  run('rustup', ['target', 'add', target]);
}
// rustup's own rustc: a system rustc on PATH has no wasm32 sysroot.
const env = { RUSTC: which('rustc'), CARGO_TARGET_DIR: `${root}target-wasm` };
const cargo = which('cargo');
for (const c of crates) run(cargo, ['build', '-q', '-p', c, '--no-default-features', '--target', target], env);
run(cargo, ['build', '-q', '-p', 'kit-session', '--example', 'session_wasm', '--release', '--target', target], env);

const bytes = readFileSync(`${env.CARGO_TARGET_DIR}/${target}/release/examples/session_wasm.wasm`);
const { instance: { exports: w } } = await WebAssembly.instantiate(bytes);
const log = w.alloc(DEMO.frames);
const played = w.play(DEMO.seed, DEMO.frames, log);
const score = Number(w.verify(DEMO.seed, log, played, DEMO.score));
const forged = Number(w.verify(DEMO.seed, log, played, DEMO.score + 1));
if (played !== DEMO.frames || score !== DEMO.score || forged !== -1) {
  throw new Error(`wasm runner: played ${played}, score ${score}, forged ${forged}; native says ${DEMO.frames} frames, ${DEMO.score}`);
}
console.log(`wasm32: ${crates.join(', ')} build; the runner replays ${played} frames to ${score} as native, and refuses a forged score`);
