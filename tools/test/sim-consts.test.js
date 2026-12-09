import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, constsIn, crates, literalsIn, numericConsts, wordsIn } from '../check-sim-consts.mjs';

test('the engine has no new numeric consts or inline literals', () => {
  assert.deepEqual(check(), []);
});

test('an inline game id is caught; formats, marked lines and tests are not', () => {
  const src = [
    'let anim = 588;',
    'let rot = r & 2047;',
    'let pin = 4321; // id: the bank PIN interface',
    '#[cfg(test)]',
    'const X: i32 = 999;',
  ].join('\n');
  assert.deepEqual(literalsIn('kit-sim/src/x.rs', src).map((f) => f.at), ['kit-sim/src/x.rs:1: 588']);
});

test('string consts are checked, and kit-core is scanned', () => {
  const src = [
    'pub const NAME: &str = "Lumbridge";',
    "const ALL: &'static str = \"x\";",
    'const ITEMS: [&str; 2] = ["a", "b"];',
    'const FLAG: bool = true;',
    '#[cfg(test)]',
    'const T: &str = "t";',
  ].join('\n');
  assert.deepEqual(constsIn('x.rs', src), ['x.rs:NAME', 'x.rs:ALL', 'x.rs:ITEMS']);
  assert.ok(numericConsts().includes('kit-core/tick.rs:DEFAULT_TICK_MS'));
});

test('an OSRS word in code or a string is caught; comments and tests are not', () => {
  const src = [
    'let lvl = e["wildernessLevel"];',
    '// Lumbridge spawn',
    'fn runescape() {} // osrs',
    '#[cfg(test)]',
    'const T: &str = "gielinor";',
  ].join('\n');
  assert.deepEqual(wordsIn('kit-sim/src/x.rs', src).map((f) => f.at), ['kit-sim/src/x.rs:1: wilderness', 'kit-sim/src/x.rs:3: runescape']);
  for (const c of ['kit-tasks', 'kit-content', 'kit-session']) assert.ok(crates.includes(c), c);
});
