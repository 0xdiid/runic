// @test-environment: unit
// packages/world-authoring/src/fx.ts validates room fx for `room check` with a copy of the client's rules (a package
// cannot import the client config). This keeps the copy honest: the same messages.
import assert from 'node:assert/strict';
import { resolveFxConfig } from '../render/vfx/config';
import { roomFxProblems } from '../../../packages/world-authoring/src/fx';

const warnings: string[] = [];
const realWarn = console.warn;
console.warn = (...a: unknown[]) => void warnings.push(a.join(' '));
const cases: unknown[] = [
  undefined, 'lush', 'subtle', 'off', 'on', 'nope', 5, [], { look: 'lush' }, { look: 'x' }, { look: 7 }, { enable: true }, { quality: 'high' }, { quality: 'ultra' },
  { bogus: 1 }, { bloom: true }, { bloom: 3 }, { wind: true }, { wind: { dir: 1, strength: 1 } }, { wind: { nope: 1 } },
  { bloom: { intensity: 3, sparkle: true }, water: { strength: 'lots' }, emissive: { enabled: 1 } }, { particles: { strength: NaN } }, { anim: { enabled: false } }, { anim: { strength: 1 } }, { anim: 'no' }, { interactive: { enabled: true, strength: 99 } },
];
for (const input of cases) {
  warnings.length = 0;
  resolveFxConfig([{ source: 'S', input: input as never }]);
  const client = warnings.length ? warnings[0].replace(/^\[fx\] ignored \d+ invalid settings?: /, '').split('; ') : [];
  assert.deepEqual(roomFxProblems(input, 'S'), client, JSON.stringify(input));
}
console.warn = realWarn;
