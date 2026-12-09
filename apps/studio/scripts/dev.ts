// `npm run dev`: services/builder (3181, wallet sign-in unless --no-auth or BUILDER_NO_AUTH=1) and Vite (3180, proxying
// /api, /auth and /ws) together; Ctrl-C stops both. Flags after `--` go to the service (e.g. `-- --no-auth`).

import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..");
const service = path.resolve(app, "service");
process.env.BUILDER_ROOT ??= path.resolve(app, "../..");
const extra = process.argv.slice(2).filter((a) => a !== "--");
const api = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(service, "src/main.ts"), ...extra], { cwd: service, stdio: "inherit" });
const vite = spawn(process.execPath, [path.join(path.dirname(createRequire(import.meta.url).resolve("vite/package.json")), "bin/vite.js"), "--host", "127.0.0.1"], { cwd: app, stdio: "inherit", env: { ...process.env, FORCE_COLOR: "1" } });

const stop = () => {
    api.kill("SIGTERM");
    vite.kill("SIGTERM");
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
api.on("exit", (c) => {
    if (c) console.error(`[dev] service exited ${c}`);
    vite.kill("SIGTERM");
});
vite.on("exit", (c) => {
    if (c) console.error(`[dev] vite exited ${c}`);
    api.kill("SIGTERM");
});
