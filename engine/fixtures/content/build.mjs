// Regenerate with: node engine/fixtures/content/build.mjs [name ...] (default: every pack)
// Packs are esbuild IIFE bundles (global `pack`) against @runic/kit from packages/kit.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

const { hostApiVersion } = JSON.parse(readFileSync(new URL("../../../packages/kit/host-methods.json", import.meta.url), "utf8"));
const kit = fileURLToPath(new URL("../../../packages/kit/src", import.meta.url));

/** Bundles each `[entry, name]` in `dir` to `<name>.js` and `<name>.manifest.json` for `ruleset`. */
export function buildPacks(dir, packs, ruleset) {
  for (const [entry, name] of packs.filter(([, name]) => process.argv.length < 3 || process.argv.includes(name))) {
    const out = buildSync({
      entryPoints: [`${dir}${entry}`],
      bundle: true,
      format: "iife",
      globalName: "pack",
      jsx: "automatic",
      minify: true,
      target: "es2020",
      alias: { "@runic/kit": kit },
      define: { "process.env.NODE_ENV": '"production"' },
      write: false,
      legalComments: "none",
    });
    const bundle = out.outputFiles[0].text;
    writeFileSync(`${dir}${name}.js`, bundle);
    const contentHash = createHash("sha256").update(bundle).digest("hex");
    writeFileSync(`${dir}${name}.manifest.json`, JSON.stringify({ contentHash, hostApi: hostApiVersion, ruleset }, null, 2) + "\n");
    console.log(`${name}.js ${bundle.length} bytes, ${contentHash}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildPacks(
    fileURLToPath(new URL(".", import.meta.url)),
    [
      ["react-pack.jsx", "react-pack"],
      ["sandbox-pack.ts", "sandbox-pack"],
      ["named-locs-pack.tsx", "named-locs-pack"],
    ],
    "default",
  );
}
