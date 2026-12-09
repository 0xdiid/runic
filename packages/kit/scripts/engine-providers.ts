// Regenerates engine-providers.json, the engine's provider checklist, from ENGINE_PROVIDERS.
//   node --import tsx packages/kit/scripts/engine-providers.ts
import fs from "node:fs";
import { ENGINE_PROVIDERS, ENGINE_PROVIDERS_VERSION } from "../src/engineProviders";

export const engineProvidersJson = (): string =>
  JSON.stringify({ version: ENGINE_PROVIDERS_VERSION, providers: ENGINE_PROVIDERS }, null, 1) + "\n";

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) {
  fs.writeFileSync(new URL("../engine-providers.json", import.meta.url), engineProvidersJson());
  console.log(`engine providers: ${Object.keys(ENGINE_PROVIDERS).length} sections`);
}
