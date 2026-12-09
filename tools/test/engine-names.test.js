import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const grep = (pattern) => spawnSync('git', ['grep', '-InoE', pattern, '--', '.', ':!games', ':!yarn.lock', ':!Cargo.lock'], { cwd: root, encoding: 'utf8' }).stdout;

// Everything outside games/ reaches a game through RUNIC_GAME and game.json. Only hello, the example, is named.
test('nothing outside games/ names a game directory, kit or ruleset crate', () => {
  const games = fs.readdirSync(`${root}games`).filter((name) => name !== 'hello');
  const paths = grep('games/[a-z][a-z0-9-]*').split('\n').filter((hit) => games.includes(hit.split('games/').pop()));
  assert.deepEqual(paths, []);
  if (games.length) assert.equal(grep(`(@runic/kit|kit-rules)-(${games.join('|')})`), '');
});
