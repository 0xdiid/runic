// Typechecks each game's folders that have their own tsconfig.json (games/*/<folder>/tsconfig.json): a game's studio
// folder with the studio's TypeScript, its others with the client's.
//   node tools/typecheck-games.mjs [folder...]   default: client client/tests studio tests
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gameDirs } from "./game.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const folders = process.argv.length > 2 ? process.argv.slice(2) : ["client", "client/tests", "studio", "tests"];
let failed = false;
for (const dir of gameDirs(root)) {
  for (const folder of folders) {
    const tsconfig = path.join(dir, folder, "tsconfig.json");
    if (!fs.existsSync(tsconfig)) continue;
    const workspace = folder === "studio" ? "@runic/studio" : "@xrsps/client";
    console.log(`tsc -p ${path.relative(root, tsconfig)}`);
    const run = spawnSync("corepack", ["yarn", "workspace", workspace, "exec", "tsc", "--noEmit", "-p", tsconfig], { cwd: root, stdio: "inherit" });
    if (run.status !== 0) failed = true;
  }
}
process.exitCode = failed ? 1 : 0;
