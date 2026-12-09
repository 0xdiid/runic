// The client build's default server (the VITE_* variables apps/client/config/clientEnv.ts reads) for
// a game served at a WebSocket URL.
//   node tools/client-env.mjs <ws url> <command...>   runs the command with them (deploy/build.sh)
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readGame } from "./game.mjs";

export function clientServerEnv(game, wsUrl) {
  const { host: address, protocol } = new URL(wsUrl);
  const name = game.title ?? "Local Development";
  return {
    VITE_DEFAULT_WS_URL: wsUrl,
    VITE_DEFAULT_SERVER_ADDRESS: address,
    VITE_DEFAULT_SERVER_NAME: name,
    VITE_SERVERS_JSON: JSON.stringify([{ name, address, secure: protocol === "wss:" }]),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [wsUrl, cmd, ...args] = process.argv.slice(2);
  if (!cmd) throw new Error("usage: node tools/client-env.mjs <ws url> <command...>");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const env = { ...process.env, ...clientServerEnv(readGame(root).game, wsUrl) };
  process.exitCode = spawnSync(cmd, args, { env, stdio: "inherit" }).status ?? 1;
}
