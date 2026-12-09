// corepack yarn dev: verifies the cache, builds the content pack, then runs kit-server (release,
// ws://127.0.0.1:43594) and the client dev server (http://127.0.0.1:3000). `server` skips the client;
// `pack` only builds the content pack (corepack yarn build-pack).
// RUNIC_GAME picks the game directory (default games/hello); the client reads the same variable.
// A game whose engine crate builds `kit-server-<name>` (`<game>/engine/src/bin`) runs that server binary.
// A game with an authored cache (game.json `cache.source`) runs both on the cache ensure-cache builds.
// RUNIC_PORT and RUNIC_CLIENT_PORT move kit-server and the client off those ports; RUNIC_CLIENT_HMR=0 turns
// off the client's hot reload (a client behind a proxy that sends every WebSocket to kit-server).
// The repo-root .env reaches both.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clientServerEnv } from "./client-env.mjs";
import { gameCacheRoot, gamePack, gameServerCommand, readGame } from "./game.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
try {
  process.loadEnvFile(path.join(root, ".env"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const { dir: gameDir, game } = readGame(root);
const packJs = gamePack(gameDir, game);
const env = { ...process.env };
const { RUNIC_PORT: port, RUNIC_CLIENT_PORT: clientPort } = process.env;
// A caller serving the client elsewhere (the studio's public preview) names the server address itself.
if (port && !process.env.VITE_DEFAULT_WS_URL) Object.assign(env, clientServerEnv(game, `ws://localhost:${port}`));
const children = new Set();
let stopping = false;
// kit-server saves connected players on SIGINT; vite (behind yarn exec) stops on SIGTERM.
const run = (cmd, args, cwd = root, stopSignal = "SIGTERM") =>
  new Promise((done, fail) => {
    if (stopping) return done();
    const child = spawn(cmd, args, { cwd, env, stdio: "inherit" });
    child.stopSignal = stopSignal;
    children.add(child);
    child.on("error", fail);
    child.on("exit", (code, signal) => {
      children.delete(child);
      code === 0 || signal || stopping ? done() : fail(new Error(`${cmd} ${args.join(" ")} exited with ${code}`));
    });
  });
const stop = () => {
  stopping = true;
  children.forEach((c) => c.kill(c.stopSignal));
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const mode = process.argv[2];
try {
  if (mode !== "pack") await run(process.execPath, ["--import", "tsx", "tools/ensure-cache.ts"]);
  await run("corepack", ["yarn", "workspace", "@runic/kit", "build-pack", "--game", gameDir]);
  if (mode !== "pack") await serve();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  stop();
}

async function serve() {
  const serverArgs = ["--pack", packJs, "--gamemode", game.defaultGamemode, "--cache", gameCacheRoot(root, game), ...(port ? ["--port", port] : [])];
  const { cmd, pre } = gameServerCommand(gameDir, game);
  const server = run(cmd, [...pre, ...serverArgs], root, "SIGINT");
  const client = mode === "server" ? [] : [run("corepack", ["yarn", "exec", "vite", ...(clientPort ? ["--port", clientPort] : [])], `${root}apps/client`)];
  await Promise.race([server, ...client]);
}
