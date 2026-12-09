// Writes the deploy config files into <out dir> with each {{name}} filled in for the game RUNIC_GAME names
// (its game.json) and the domains in runic.env. install-config.sh runs it.
//   node deploy/render.mjs <out dir>
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gameCacheRoot, gamePack, gameServer, readGame } from "../tools/game.mjs";

export const templates = ["Caddyfile", "litestream.yml", "systemd/kit-server.service", "systemd/kit-server-failed.service", "systemd/runic-studio.service"];

export function render(root) {
  const env = process.env;
  for (const key of ["RUNIC_GAME", "RUNIC_DATA_DIR", "SITE_DOMAIN", "PLAY_DOMAIN"]) {
    if (!env[key]) throw new Error(`deploy/render.mjs: set ${key}`);
  }
  const { dir, game } = readGame(root);
  const site = game.deploy?.site;
  const art = site && game.deploy.art;
  const values = {
    title: game.title,
    landing: site ? `root * ${path.join(dir, site)}` : "redir https://{$PLAY_DOMAIN}{uri}",
    tokenArt: art ? `@art path /${art}/*\n\theader @art Access-Control-Allow-Origin *` : "# none: game.json has no deploy.art",
    // cargo builds into target-server (.cargo/config.toml)
    serverPath: path.join(root, "target-server/release", gameServer(dir, game).bin),
    pack: gamePack(dir, game),
    gamemode: game.defaultGamemode,
    cache: gameCacheRoot(root, game),
    siteDomain: env.SITE_DOMAIN,
    playDomain: env.PLAY_DOMAIN,
    dataDir: env.RUNIC_DATA_DIR,
    // Caddy proxies to these local ports; the studio starts the preview on the preview ones.
    serverPort: 43594,
    studioPort: 3181,
    previewServerPort: 43714,
    previewClientPort: 3714,
  };
  return Object.fromEntries(templates.map((file) => {
    const text = fs.readFileSync(path.join(root, "deploy", file), "utf8").replace(/\{\{(\w+)\}\}/g, (_, key) => {
      if (!values[key]) throw new Error(`deploy/${file}: nothing for {{${key}}}`);
      return values[key];
    });
    return [file, text];
  }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  if (!out) throw new Error("usage: node deploy/render.mjs <out dir>");
  for (const [file, text] of Object.entries(render(fileURLToPath(new URL("..", import.meta.url))))) {
    fs.mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    fs.writeFileSync(path.join(out, file), text);
  }
}
