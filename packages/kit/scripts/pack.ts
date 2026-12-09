// Builds a game's content pack for the engine (engine/kit-content): an esbuild IIFE (global `pack`)
// of the entry its game.json names, with Runic and React, plus its manifest and pack data.
//   node --import tsx packages/kit/scripts/pack.ts [--game <dir>] [--out <dir>] [--no-data]
// The game is --game, else RUNIC_GAME (relative to the repository). --no-data skips pack-data.json.
// Gates: the entry's closure typechecks against the kit (the game's tsconfig, which esbuild also
// reads), and the bundle reads nothing outside the game's roots or from Node. Then it loads through
// the sandbox prelude and registers against an empty host, and keeps no new game state in module
// scope (module-state.ts).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { buildSync } from "esbuild";
import { HOST_API_VERSION, type HostTransport } from "../src/wire";
import { intentSchemaErrors } from "../src/intents";
import { messageSchemaErrors } from "../src/messages";
import { ENGINE_PROVIDERS_VERSION, engineProviderErrors } from "../src/engineProviders";
import type { Kit, PackEntry } from "../src/runtime";
import { loadGame, REPO } from "./game";
import { packData } from "./pack-data";
import { checkModuleState } from "./module-state";

const game = loadGame();
const OUT = game.out;
const rel = (p: string) => path.relative(REPO, p).split(path.sep).join("/");

const tsconfig = path.resolve(game.dir, game.manifest.tsconfig ?? "tsconfig.json");
const tsc = spawnSync(path.join(REPO, "node_modules/.bin/tsc"), ["-p", tsconfig], { stdio: "inherit" });
if (tsc.status !== 0) process.exit(1);

const result = buildSync({
  entryPoints: [path.join(game.dir, game.manifest.entry)],
  tsconfig,
  bundle: true,
  format: "iife",
  globalName: "pack",
  platform: "neutral",
  mainFields: ["module", "main"],
  jsx: "automatic",
  minify: process.env.PACK_MINIFY !== "0", // PACK_MINIFY=0 for readable content stacks
  target: "es2020",
  alias: {
    "@runic/kit": path.join(REPO, "packages/kit/src"),
    "@runic/runic": path.join(REPO, "packages/runic/src"),
  },
  define: { "process.env.NODE_ENV": '"production"' },
  metafile: true,
  write: false,
  legalComments: "none",
});

const ALLOWED = [
  ...[
    game.dir,
    ...(game.manifest.roots ?? []).map((r) => path.resolve(game.dir, r)),
  ].map((d) => `${rel(d)}/`),
  "packages/kit/src/",
  "packages/runic/src/",
  "packages/protocol/", // Shared, versioned presentation and wire contracts.
  "node_modules/",
];
const bad = Object.keys(result.metafile.inputs).filter((f) => {
  const rel = path.relative(REPO, path.resolve(f)).split(path.sep).join("/");
  return (
    rel.startsWith("packages/kit/src/testing/") ||
    !ALLOWED.some((a) => rel.startsWith(a))
  );
});
if (bad.length) {
  console.error(
    `pack reads outside the game's roots and the framework packages:\n  ${bad.join("\n  ")}`,
  );
  process.exit(1);
}

const contentFiles = Object.keys(result.metafile.inputs)
  .map((f) => ({ abs: path.resolve(f), rel: rel(path.resolve(f)) }))
  .filter(
    (f) =>
      /\.tsx?$/.test(f.rel) &&
      !f.rel.startsWith("packages/") &&
      !f.rel.startsWith("node_modules/"),
  );
const stateErrors = checkModuleState(contentFiles);
if (stateErrors.length) {
  console.error(
    `module state (docs/DETERMINISM.md section 9):\n  ${stateErrors.join("\n  ")}`,
  );
  process.exit(1);
}

const bundle = result.outputFiles[0].text;

// Smoke: load the bundle through the sandbox prelude and register against a host that answers
// an empty live world: null, list APIs an empty list (no database is loaded), handles new ids.
let id = 0;
const methods = new Map<string, number>();
let contentErrors = 0;
const reply = (method: string) => {
  if (
    method === "world.players" ||
    method === "data.db.getRows" ||
    method === "data.db.getTables" ||
    method === "data.objsWithParam"
  )
    return [];
  return method === "register" || method === "events.on" ? ++id : null;
};
const sandbox = vm.createContext({
  __kit_call: (method: string, args: string) => {
    methods.set(method, (methods.get(method) ?? 0) + 1);
    if (method === "log.error") {
      contentErrors++;
      console.error("content error:", ...JSON.parse(args));
    }
    return JSON.stringify({ ok: reply(method) });
  },
  __kit_random: () => Math.random(),
  __kit_now: () => Date.now(),
  __kit_log: (level: string, text: string) => {
    if (text.startsWith("queueMicrotask callback threw")) contentErrors++;
    (level === "error" || level === "warn" ? console.error : console.log)(text);
  },
  __kit_authorize: () => true,
  __kit_read_policy: (fn: () => string) => JSON.stringify({ ok: fn() }),
});
const PRELUDE = fs.readFileSync(
  path.join(REPO, "engine/kit-content/src/prelude.js"),
  "utf8",
);
let prelude: { load(): void; runTimer(): boolean };
let entry: PackEntry;
let kit: Kit | undefined;
try {
  prelude = vm.runInContext(PRELUDE, sandbox);
  vm.runInContext(`${bundle}\nglobalThis.pack = pack;`, sandbox);
  entry = sandbox.pack;
  sandbox.pack = {
    ...entry,
    createKit: (transport: HostTransport) => (kit = entry.createKit(transport)),
  };
} catch (error) {
  console.error(
    "pack failed to evaluate:",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
}
// The prelude's microtasks run on this process's queue; timers drain one at a time between them.
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
try {
  prelude.load();
  do await settle();
  while (prelude.runTimer());
} catch (error) {
  console.error(
    "pack register(kit) threw:",
    error instanceof Error
      ? (error.stack ?? error.message).slice(0, 2000)
      : error,
  );
  process.exit(1);
}

if (contentErrors > 0) {
  console.error(
    `pack registration reported ${contentErrors} content errors; refusing incomplete bindings`,
  );
  process.exit(1);
}

// The engine's providers: known sections and members, functions, required members, and every
// section game.json says the game provides.
const providerErrors = engineProviderErrors(
  kit!.hooks.engineProviders,
  game.manifest.engineProviders ?? [],
);
if (providerErrors.length) {
  console.error(`engine providers:\n  ${providerErrors.join("\n  ")}`);
  process.exit(1);
}

const intents = entry.customIntents?.() ?? [];
const intentErrors = intentSchemaErrors(intents);
if (intentErrors.length) {
  console.error(`custom intents:\n  ${intentErrors.join("\n  ")}`);
  process.exit(1);
}
const messages = entry.customMessages?.() ?? [];
const messageErrors = messageSchemaErrors(messages);
if (messageErrors.length) {
  console.error(`custom messages:\n  ${messageErrors.join("\n  ")}`);
  process.exit(1);
}

// The entry's declarations, by pack data file name.
const outputs: Record<string, string> = {};
const output = (name: string, value: unknown) => {
  outputs[name] = JSON.stringify(value) + "\n";
};
output("custom-items.json", entry.customItems?.() ?? []);
output("custom-widgets.json", entry.customWidgets?.() ?? []);
output("client-data.json", entry.clientData?.() ?? {});
const layout = entry.clientLayout?.();
if (layout) output("client-layout.json", layout);
output("custom-intents.json", intents);
const preferences = entry.preferences?.() ?? [];
for (const p of preferences) {
  if (
    !Number.isInteger(p.varp) ||
    p.varp < 0 ||
    (p.mask !== undefined && !Number.isInteger(p.mask))
  )
    throw new Error(`preferences: bad entry ${JSON.stringify(p)}`);
}
output("preferences.json", preferences);
output("custom-messages.json", messages);

const manifest = {
  contentHash: createHash("sha256").update(bundle).digest("hex"),
  hostApi: HOST_API_VERSION,
  game: game.manifest.name,
  ruleset: game.manifest.ruleset ?? "default",
  signIn: game.manifest.signIn,
  gamemodes: Object.keys(game.manifest.gamemodes ?? {}),
  engineProviders: ENGINE_PROVIDERS_VERSION,
  ...(process.argv.includes("--no-data")
    ? {}
    : { dataHash: packData(game, outputs) }),
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "pack.js"), bundle);
fs.writeFileSync(
  path.join(OUT, "pack.manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
);
console.log(
  `${rel(OUT)}/pack.js ${bundle.length} bytes, ${manifest.contentHash}`,
);
console.log(
  `registered ${methods.get("register") ?? 0} bindings; host calls at load: ${[...methods].map(([m, n]) => `${m}x${n}`).join(", ")}`,
);
