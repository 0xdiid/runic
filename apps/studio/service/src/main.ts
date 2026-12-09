// The studio service: wires config, the admin list, sessions, the room store, the live hub, the game world and
// the HTTP/WS server.
//
//   node --disable-warning=ExperimentalWarning src/main.ts [--no-auth]

import http from "node:http";
import path from "node:path";

import { AdminList } from "./admins.ts";
import { keyHint, loadAiConfig } from "./ai/config.ts";
import { AiService } from "./ai/service.ts";
import { SessionStore } from "./auth.ts";
import { checkRoom } from "./authoring-cli.ts";
import { GameCatalog } from "./catalog.ts";
import { loadConfig } from "./config.ts";
import { loadStudioGame } from "./game.ts";
import { makeHandler, whoIs, type Deps } from "./http.ts";
import { loadLibrary } from "./library.ts";
import { LiveWorld } from "./live.ts";
import { jsonLogger, type LogLine } from "./log.ts";
import { RoomStore } from "./rooms.ts";
import { RunicUpdates } from "./runic-updates.ts";
import { runicPreviews } from "./runic.ts";
import { LiveHub } from "./ws.ts";
import { GameWorlds, kitServerOperator } from "./admin.ts";
import { gameServerCommand } from "../../../../tools/game.mjs";

// The last lines of the log stay in memory for the operator console's tail (GET /api/admin/worlds/<id>/ops).
const recent: LogLine[] = [];
const log = (line: LogLine): void => {
  jsonLogger(line);
  recent.push({ t: new Date().toISOString(), ...line });
  if (recent.length > 200) recent.shift();
};

const cfg = loadConfig();
try {
  process.loadEnvFile(path.join(cfg.root, ".env"));
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
}
// before the room store: the game's library objects must be registered before a room is read
const game = await loadStudioGame(cfg.gameDir);
const previews = runicPreviews(game.preview);

const admins = new AdminList(cfg.adminsFile);
const sessions = new SessionStore(cfg.sessionHours * 3600_000);

const store = new RoomStore({
  roomsDir: cfg.roomsDir,
  loadLibrary,
  commitIdleMs: cfg.commitIdleMs,
  log,
});
await store.init();

// "Describe it" (src/ai): the key file is read once; without it every AI route runs on the fake provider
const aiConfig = loadAiConfig();
const ai = new AiService({
  config: aiConfig,
  store,
  devDir: cfg.ai.dir,
  root: cfg.root,
  checkoutRoot: cfg.ai.checkout,
  fakeLatencyMs: cfg.ai.fakeMs,
  log,
});

const hub = new LiveHub(store, log, (slug) => ({
  status: { state: store.state(slug) },
  ai: { proposals: ai.list(slug) },
}));
// a save can move a room between draft, review, live and edited
store.on("saved", ({ slug }: { slug: string }) =>
  hub.broadcast(slug, { type: "status", status: { state: store.state(slug) } }),
);
ai.on("event", (e: { slug: string | null; msg: Record<string, unknown> }) => {
  if (e.slug) hub.broadcast(e.slug, e.msg);
});

const runicUpdates = new RunicUpdates({
  update: async (slug, current) => {
    await store.flush(slug);
    if (!current()) return { kind: "superseded" };
    const check = await checkRoom(slug, () => {}, cfg.roomsDir);
    if (!check.ok) throw Error("Fix room errors before updating the preview");
    return previews.update({ room: slug, roomsDir: cfg.roomsDir }, current);
  },
  publish: (status) =>
    hub.broadcast(status.slug, { type: "draft.runic", ...status }),
});
store.on("op", ({ slug, version }) => runicUpdates.changed(slug, version));
store.on("room", ({ slug, version }) => runicUpdates.changed(slug, version));

// The running game world: in-world building edits and publishes go to the game's default gamemode.
const catalog = new GameCatalog(cfg.gameDir, cfg.root, () => game.service.roomFeatures?.(cfg.gameDir) ?? {});
const worlds = new GameWorlds(cfg.root, Object.keys(game.manifest.gamemodes ?? {}), () => catalog.rooms(), log, game.service.saveFacts);
const operator = kitServerOperator(cfg.root, gameServerCommand(cfg.gameDir, game.manifest, { quiet: true }));
const liveWorlds = new Map<string, LiveWorld>();
const liveWorld = game.manifest.defaultGamemode;
const live = (world: string): LiveWorld => {
  let w = liveWorlds.get(world);
  if (!w) {
    w = new LiveWorld({
      root: cfg.root,
      gameDir: cfg.gameDir,
      assets: game.assets,
      pack: game.pack,
      roomsDir: cfg.roomsDir,
      world,
      db: worlds.db(world),
      stateFile: path.join(cfg.devDir, "live", `${world}.json`),
      operator,
      store,
      log,
      bootMs: () => worlds.live(world)?.bootMs ?? null,
    });
    liveWorlds.set(world, w);
  }
  return w;
};

const deps: Deps = {
  cfg,
  store,
  sessions,
  admins,
  log,
  recent: () => [...recent].reverse(),
  ai,
  live: liveWorld ? live : undefined,
  liveWorld,
  previews,
  runicUpdates,
  game,
  worlds,
  operator,
  catalog,
};

const server = http.createServer(makeHandler(deps));
server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://x");
  const slug = url.searchParams.get("room") ?? "";
  void (async () => {
    try {
      if (url.pathname !== "/ws" || !store.has(slug))
        throw new Error("no such room");
      const who = await whoIs(req, deps);
      if (!who) throw new Error("401");
      hub.accept(req, socket, head, who, slug);
    } catch (e) {
      const code =
        (e as Error).message === "401" ? "401 Unauthorized" : "404 Not Found";
      socket.write(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    }
  })();
});

server.listen(cfg.port, cfg.host, () => {
  log({
    msg: "studio service listening",
    host: cfg.host,
    port: cfg.port,
    noAuth: cfg.noAuth,
    rooms: [...store.rooms.keys()],
    game: path.relative(cfg.root, cfg.gameDir),
    world: liveWorld ?? null,
    admins: admins
      .all()
      .map((a) => `${a.label}${a.owner ? " (owner)" : ""} ${a.address}`),
    signInHosts: cfg.signInHosts,
    commitIdleMs: cfg.commitIdleMs,
    ai: {
      provider: ai.provider.name,
      keyFile: aiConfig.file,
      key: keyHint(aiConfig),
      error: aiConfig.error,
      models: aiConfig.models,
    }, // the key's last 4 characters only
  });
});

async function shutdown(): Promise<void> {
  runicUpdates.close();
  hub.close();
  for (const [what, done] of [
    ["preview", previews.stop()],
    ["rooms", store.flushAll()],
  ] as const) {
    await done.catch((e: Error) =>
      log({ msg: `shutdown: ${what} failed`, err: e.message }),
    );
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3_000).unref();
}
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => void shutdown());
