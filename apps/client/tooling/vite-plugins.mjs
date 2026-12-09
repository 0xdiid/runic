import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import serveStatic from 'serve-static';
/** @typedef {import('../../../tools/game.mjs').GameManifest} GameManifest */
// No COOP/COEP, matching production (deploy/Caddyfile).
export const resourceHeaders = {
  'Cross-Origin-Resource-Policy': 'same-origin',
};
export function expandShader(filename, watch = () => {}, parents = []) {
  if (parents.includes(filename)) throw new Error(`Circular shader include: ${[...parents, filename].join(' -> ')}`);
  watch(filename);
  return readFileSync(filename, 'utf8').replace(/^#include "([./\w_-]+)";?/gim, (_, include) =>
    expandShader(path.resolve(path.dirname(filename), include), watch, [...parents, filename]));
}
export function shaderPlugin() {
  return {
    name: 'runic-shaders', enforce: 'pre',
    load(id) {
      if (id.endsWith('?source')) return `export default ${JSON.stringify(readFileSync(id.slice(0, -7), 'utf8'))};`;
      if (/\.(glsl|vs|fs)$/.test(id)) return `export default ${JSON.stringify(expandShader(id, (file) => this.addWatchFile(file)))};`;
    },
  };
}
/** Serves `directory` read-only under `prefix` (the OSRS caches, the built content pack). */
export function cachePlugin(directory, prefix = '/caches') {
  function mount(server) {
    const serve = serveStatic(directory, { fallthrough: false, index: false,
      setHeaders(response) { for (const [name, value] of Object.entries(resourceHeaders)) response.setHeader(name, value); },
    });
    server.middlewares.use(prefix, (request, response) => serve(request, response, (error) => {
      // Vite's generic error handler maps static-file errors to 500.
      response.statusCode = error?.statusCode ?? 404;
      for (const [name, value] of Object.entries(error?.headers ?? {})) response.setHeader(name, value);
      response.end(response.statusCode === 416 ? 'Range not satisfiable' : 'Not found');
    }));
  }
  return { name: `runic-static${prefix}`, configureServer: mount, configurePreviewServer: mount };
}

/** `@runic/game-client` and `@runic/game-client/data`: the game's client module directory (game.json
 * `client.module`, its index.ts and optional data.ts), else the core's no-game stub.
 * @param {string} dir
 * @param {GameManifest} manifest
 * @param {string} clientDir */
export function gameClientAliases(dir, manifest, clientDir) {
  const stub = path.join(clientDir, 'game/modules/noGame.ts');
  const module = manifest.client?.module && path.join(dir, manifest.client.module);
  const data = module && existsSync(path.join(module, 'data.ts')) ? path.join(module, 'data.ts') : stub;
  return [
    { find: /^@runic\/game-client\/data$/, replacement: data },
    { find: /^@runic\/game-client$/, replacement: module ? path.join(module, 'index.ts') : stub },
  ];
}

/** The game.json `client` fields that name a file in the game dir: served at /game/<path>, and that URL in what the
 * client sees (clientGame). */
const CLIENT_FILES = [['login', 'background'], ['login', 'logo'], ['adventureHud', 'portrait'], ['adventureHud', 'creatorPortraits', 'src'], ['share', 'icon'], ['share', 'image']];
const parentOf = (client, keys) => keys.slice(0, -1).reduce((o, k) => o?.[k], client);

/** Serves the files game.json names for the client (CLIENT_FILES and `client.files`; paths in the game dir `dir`)
 * at /game/<path> and emits them into the build.
 * @param {string} dir
 * @param {GameManifest} manifest */
export function gameFilesPlugin(dir, manifest) {
  const files = [...CLIENT_FILES.map((keys) => parentOf(manifest.client, keys)?.[keys.at(-1)]), ...(manifest.client?.files ?? [])].filter(Boolean);
  const serve = serveStatic(dir, { index: false, setHeaders(response) {
    for (const [name, value] of Object.entries(resourceHeaders)) response.setHeader(name, value);
  } });
  const mount = (server) => {
    server.middlewares.use('/game', (request, response, next) =>
      files.includes(decodeURIComponent(request.url.split('?')[0]).slice(1)) ? serve(request, response, next) : next());
  };
  return {
    name: 'runic-game-files', configureServer: mount,
    generateBundle() {
      for (const file of files) this.emitFile({ type: 'asset', fileName: `game/${file}`, source: readFileSync(path.join(dir, file)) });
    },
  };
}

/** The renderer's water maps (apps/client/render/water/maps, BSD 2-Clause from 117HD): served at /images/water in dev and
 * emitted into the build. */
export function waterMapsPlugin(clientDir) {
  const dir = path.join(clientDir, 'render/water/maps');
  const serve = serveStatic(dir, { index: false, setHeaders(response) {
    for (const [name, value] of Object.entries(resourceHeaders)) response.setHeader(name, value);
  } });
  return {
    name: 'runic-water-maps',
    configureServer(server) { server.middlewares.use('/images/water', serve); },
    generateBundle() {
      for (const file of readdirSync(dir)) if (/\.(png|jpe?g)$/i.test(file)) this.emitFile({ type: 'asset', fileName: `images/water/${file}`, source: readFileSync(path.join(dir, file)) });
    },
  };
}

/** The game identity the client sees (`__RUNIC_GAME__`); the files CLIENT_FILES names become /game/ URLs.
 * @param {GameManifest} manifest */
export function clientGame(manifest) {
  const client = structuredClone(manifest.client ?? { title: manifest.title, loadingText: `${manifest.title} is loading - please wait...` });
  for (const keys of CLIENT_FILES) {
    const parent = parentOf(client, keys), key = keys.at(-1);
    if (parent?.[key]) parent[key] = `/game/${parent[key]}`;
  }
  return { name: manifest.name, title: manifest.title, cache: manifest.cache, signIn: manifest.signIn, client };
}

/** The page head for the game: its title, and for a game without a public folder (game.json `client.public`, where the
 * favicons index.html links live) its own name, icon and link preview.
 * @param {GameManifest} manifest */
export function gameHtmlPlugin(manifest) {
  const escape = (text) => String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const client = clientGame(manifest).client;
  return {
    name: 'runic-game-html',
    transformIndexHtml(html) {
      html = html.replace(/<title>.*<\/title>/, `<title>${escape(client.documentTitle ?? client.title)}</title>`);
      if (manifest.client?.public) return html;
      const title = escape(manifest.title ?? manifest.name);
      html = html.replace(/\s*<link[^>]*href="\/favicon\/[^>]*>/g, '')
        .replace(/content="Runic"/g, `content="${title}"`);
      const share = client.share;
      if (!share) return html;
      // Link previews need absolute URLs; PLAY_DOMAIN is set for production builds (deploy/build.sh).
      const origin = process.env.PLAY_DOMAIN ? `https://${process.env.PLAY_DOMAIN}` : '';
      const tags = [
        share.icon && `<link rel="icon" type="image/png" href="${escape(share.icon)}" />`,
        share.icon && `<link rel="apple-touch-icon" href="${escape(share.icon)}" />`,
        `<meta property="og:type" content="website" />`,
        `<meta property="og:title" content="${title}" />`,
        share.description && `<meta property="og:description" content="${escape(share.description)}" />`,
        origin && `<meta property="og:url" content="${origin}/" />`,
        share.image && `<meta property="og:image" content="${origin}${escape(share.image)}" />`,
        share.image && `<meta name="twitter:card" content="summary_large_image" />`,
      ].filter(Boolean);
      if (share.description) html = html.replace(/(<meta\s+name="description"\s+content=)"[^"]*"/, `$1"${escape(share.description)}"`);
      return html.replace('</head>', `  ${tags.join('\n    ')}\n  </head>`);
    },
  };
}

export function emscriptenUrlPlugin() {
  return {
    name: 'runic-emscripten-url', enforce: 'pre',
    transform(code, id) {
      if (id.replaceAll('\\', '/').endsWith('/@foxglove/wasm-bz2/wasm/module.js')) {
        return code.replace('require("./module.wasm")', 'require("./module.wasm?url").default');
      }
    },
  };
}
