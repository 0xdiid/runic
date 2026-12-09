// @test-environment: unit
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer, preview } from 'vite';
import { cachePlugin, clientGame, expandShader, gameFilesPlugin, resourceHeaders, emscriptenUrlPlugin, gameHtmlPlugin } from '../tooling/vite-plugins.mjs';
const root = await mkdtemp(path.join(tmpdir(), 'runecopy-vite-'));
// Outside the vite root, as a game dir is.
const gameDir = await mkdtemp(path.join(tmpdir(), 'runecopy-game-'));
try {
  const assets = path.join(root, 'cache-fixture');
  await mkdir(assets);
  await mkdir(path.join(root, 'build'));
  await writeFile(path.join(root, 'build/index.html'), '<!doctype html><title>Serving test</title>');
  await writeFile(path.join(root, 'index.html'), '<!doctype html><title>Serving test</title>');
  await writeFile(path.join(assets, 'data.dat'), '0123456789');
  await writeFile(path.join(assets, '.private'), 'hidden');
  await mkdir(path.join(gameDir, 'login'));
  await mkdir(path.join(gameDir, 'ui'));
  await writeFile(path.join(gameDir, 'ui/portrait.png'), 'portrait');
  await writeFile(path.join(gameDir, 'ui/creator.png'), 'creator');
  await writeFile(path.join(gameDir, 'ui/private.txt'), 'not public');
  await writeFile(path.join(gameDir, 'login/bg.png'), 'png');
  await writeFile(path.join(gameDir, 'game.json'), '{}');
  await writeFile(path.join(gameDir, 'audio.json'), '{"seqs":{}}');
  const manifest = { name: 'g', title: 'G', client: { title: 'G', loadingText: '', adventureHud: { groups: [930, 932], portrait: 'ui/portrait.png', creatorPortraits: { src: 'ui/creator.png', columns: 2, rows: 3 } }, files: ['audio.json'], login: { background: 'login/bg.png' } } };
  assert.equal(clientGame(manifest).client.login.background, '/game/login/bg.png');
  assert.equal(manifest.client.login.background, 'login/bg.png', 'the manifest is not changed');
  assert.equal(clientGame(manifest).client.adventureHud.portrait, '/game/ui/portrait.png');
  assert.equal(manifest.client.adventureHud.portrait, 'ui/portrait.png');
  assert.equal(clientGame(manifest).client.adventureHud.creatorPortraits.src, '/game/ui/creator.png');
  const emitted = [];
  gameFilesPlugin(gameDir, manifest).generateBundle.call({ emitFile: (f) => emitted.push([f.fileName, String(f.source)]) });
  assert.deepEqual(emitted, [['game/login/bg.png', 'png'], ['game/ui/portrait.png', 'portrait'], ['game/ui/creator.png', 'creator'], ['game/audio.json', '{"seqs":{}}']]);
  const shared = { name: 's', title: 'S & L', client: { share: { description: 'A "game"', icon: 'site/icon.png', image: 'site/og.png' } } };
  process.env.PLAY_DOMAIN = 'play.test';
  const head = gameHtmlPlugin(shared).transformIndexHtml('<head><link rel="icon" href="/favicon/x.png" /><meta name="description" content="Runic" /></head>');
  delete process.env.PLAY_DOMAIN;
  assert.doesNotMatch(head, /\/favicon\//);
  assert.match(head, /<meta name="description" content="A &quot;game&quot;" \/>/);
  assert.match(head, /<link rel="icon" type="image\/png" href="\/game\/site\/icon.png" \/>/);
  assert.match(head, /<meta property="og:title" content="S &amp; L" \/>/);
  assert.match(head, /<meta property="og:image" content="https:\/\/play.test\/game\/site\/og.png" \/>/);
  assert.equal(gameHtmlPlugin({ title: 'T' }).transformIndexHtml('<head><title>x</title></head>'), '<head><title>T</title></head>');
  assert.match(gameHtmlPlugin({ title: 'T', client: { title: 'T', public: 'public' } }).transformIndexHtml('<head><link href="/favicon/x.png" /></head>'), /favicon/);
  await writeFile(path.join(root, 'main.glsl'), '#include "./nested.glsl";\nvoid main() {}');
  await writeFile(path.join(root, 'nested.glsl'), 'uniform float time;');
  const watched = [];
  assert.match(expandShader(path.join(root, 'main.glsl'), (file) => watched.push(file)), /uniform float time;/);
  assert.equal(watched.length, 2);
  await writeFile(path.join(root, 'nested.glsl'), '#include "./main.glsl";');
  assert.throws(() => expandShader(path.join(root, 'main.glsl')), /Circular shader include/);
  assert.equal(emscriptenUrlPlugin().transform('require("./module.wasm")', '/node_modules/@foxglove/wasm-bz2/wasm/module.js'), 'require("./module.wasm?url").default');
  for (const mode of ['dev', 'preview']) {
    const config = { configFile: false, root, logLevel: 'silent', plugins: [cachePlugin(assets), gameFilesPlugin(gameDir, manifest)],
      optimizeDeps: { noDiscovery: true },
      server: { host: '127.0.0.1', port: 0, headers: resourceHeaders },
      preview: { host: '127.0.0.1', port: 0, headers: resourceHeaders }, build: { outDir: 'build' } };
    const server = mode === 'dev' ? await createServer(config) : await preview(config);
    if (mode === 'dev') await server.listen();
    try {
      const base = `http://127.0.0.1:${server.httpServer.address().port}`;
      const page = await fetch(base);
      assert.equal(page.status, 200);
      for (const [name, value] of Object.entries(resourceHeaders)) assert.equal(page.headers.get(name), value, `${mode}: ${name}`);
      const range = await fetch(base + '/caches/data.dat', { headers: { Range: 'bytes=2-5' } });
      assert.equal(range.status, 206);
      assert.equal(range.headers.get('content-range'), 'bytes 2-5/10');
      assert.equal(range.headers.get('accept-ranges'), 'bytes');
      assert.equal(await range.text(), '2345');
      for (const [name, value] of Object.entries(resourceHeaders)) assert.equal(range.headers.get(name), value);
      const suffix = await fetch(base + '/caches/data.dat', { headers: { Range: 'bytes=-2' } });
      assert.equal(await suffix.text(), '89');
      const invalid = await fetch(base + '/caches/data.dat', { headers: { Range: 'bytes=100-200' } });
      assert.equal(invalid.status, 416);
      assert.equal((await fetch(base + '/caches/missing.dat')).status, 404);
      assert.equal((await fetch(base + '/caches/.private')).status, 404);
      if (mode === 'dev') {
        const art = await fetch(base + '/game/login/bg.png');
        assert.equal(await art.text(), 'png');
        assert.equal(await (await fetch(base + '/game/ui/portrait.png')).text(), 'portrait');
        assert.notEqual(await (await fetch(base + '/game/ui/private.txt')).text(), 'not public');
        for (const [name, value] of Object.entries(resourceHeaders)) assert.equal(art.headers.get(name), value);
        assert.notEqual(await (await fetch(base + '/game/game.json')).text(), '{}', 'only the named files');
      }
      const head = await fetch(base + '/caches/data.dat', { method: 'HEAD' });
      assert.equal(head.headers.get('content-length'), '10');
      assert.equal(await head.text(), '');
    } finally { await server.close(); }
  }
  console.log('Vite dev and preview preserve cache ranges, resource headers, HEAD/404 behavior and recursive shaders');
} finally {
  await rm(root, { recursive: true, force: true });
  await rm(gameDir, { recursive: true, force: true });
}
