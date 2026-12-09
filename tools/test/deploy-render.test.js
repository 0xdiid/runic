import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('the deploy config renders the server, cache, site and backup paths from game.json', async () => {
  Object.assign(process.env, { RUNIC_GAME: 'tools/test/fixtures/game', RUNIC_DATA_DIR: '/var/lib/runic', SITE_DOMAIN: 'example.test', PLAY_DOMAIN: 'play.example.test' });
  const { render } = await import('../../deploy/render.mjs');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const out = Object.fromEntries(Object.entries(render(root)).map(([file, text]) => [file, text.replaceAll(root, '/srv/runic/')]));
  for (const [file, text] of Object.entries(out)) assert.doesNotMatch(text, /\{\{/, file);
  assert.match(out['systemd/kit-server.service'], /--pack \/srv\/runic\/tools\/test\/fixtures\/game\/dist\/pack\.js --gamemode life --cache \/var\/lib\/runic\/caches\/example\n/);
  assert.match(out['litestream.yml'], /path: \/var\/lib\/runic\/gamemodes\/life\/game\.sqlite\n[\s\S]*path: runic\/life\n/);
  assert.match(out.Caddyfile, /root \* \/srv\/runic\/tools\/test\/fixtures\/game\/site\n[\s\S]*@art path \/characters\/\*\n[\s\S]*root \* \/var\/lib\/runic\/caches\/example\n/);
  assert.match(out['systemd/runic-studio.service'], /BUILDER_GAME_ORIGINS=https:\/\/play\.example\.test\n[\s\S]*RUNIC_PREVIEW_URL=https:\/\/preview\.example\.test\/\n/);
});
