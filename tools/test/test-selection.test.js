import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { selectTests, gameTestSuites, testInventory } from '../test-suite.mjs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const path = file => fileURLToPath(new URL('../../' + file, import.meta.url));
const inventory = [
  { path: path('apps/client/tests/a.test.ts'), app: 'client', cwd: path('apps/client'), environment: 'unit' },
  { path: path('apps/client/tests/b.test.ts'), app: 'client', cwd: path('apps/client'), environment: 'cache' },
  { path: path('apps/client/tests/c.test.ts'), app: 'client', cwd: path('apps/client'), environment: 'unit' },
];
test('explicit paths select only requested tests and preserve their classifications', () => {
  assert.deepEqual(selectTests(inventory, 'all', undefined, [
    'apps/client/tests/b.test.ts', 'apps/client/tests/c.test.ts', 'apps/client/tests/b.test.ts',
  ]), inventory.slice(1));
  assert.deepEqual(selectTests(inventory, 'unit', 'client'), [inventory[0], inventory[2]]);
});
test('typos, empty selections and conflicting filters fail instead of reporting success', () => {
  assert.throws(() => selectTests(inventory, 'all', undefined, ['apps/client/tests/missing.test.ts']), /Unknown test/);
  assert.throws(() => selectTests(inventory, 'unit', undefined, ['apps/client/tests/b.test.ts']), /conflict/);
  assert.throws(() => selectTests(inventory.slice(0, 1), 'cache', 'client'), /No matching/);
  assert.throws(() => selectTests(inventory, 'all', 'server'), /Unknown app/);
});

test('standalone games are discovered by manifest and use their own TypeScript configuration', async () => {
  const repo=await mkdtemp(join(tmpdir(),'runic-test-discovery-'));
  try {
    assert.deepEqual(await gameTestSuites(repo),[],'repositories without standalone games remain valid');
    for(const name of ['example','no-tests','not-a-game','.scratch']){
      await mkdir(join(repo,'games',name),{recursive:true});
      if(name!=='no-tests')await mkdir(join(repo,'games',name,'test'));
      if(name!=='not-a-game')await writeFile(join(repo,'games',name,'game.json'),'{}');
    }
    assert.deepEqual(await gameTestSuites(repo),[{
      app:'example',cwd:join(repo,'games/example'),dir:join(repo,'games/example/test'),tsconfig:join(repo,'games/example/tsconfig.json'),game:join(repo,'games/example'),
    }]);
    await mkdir(join(repo,'games/example/tests'));
    await writeFile(join(repo,'games/example/tests/tsconfig.json'),'{}');
    assert.deepEqual((await gameTestSuites(repo)).map(s=>[s.dir,s.tsconfig]),[
      [join(repo,'games/example/test'),join(repo,'games/example/tsconfig.json')],
      [join(repo,'games/example/tests'),join(repo,'games/example/tests/tsconfig.json')],
    ],'both supported directory names participate, each with its own tsconfig if it has one');
  } finally { await rm(repo,{recursive:true,force:true}); }
});

test('framework test folders join the default unit inventory with their own TypeScript configuration', async () => {
  const all = await testInventory();
  for (const [app, dir] of [['kit', 'packages/kit/test'], ['runic', 'packages/runic/test']]) {
    const tests = selectTests(all, 'unit', app).filter(t => t.path.startsWith(path(dir)));
    assert.ok(tests.length, `${dir} has unit tests in the inventory`);
    for (const t of tests) assert.equal(t.tsconfig, path(`${dir}/tsconfig.json`), t.path);
  }
});
