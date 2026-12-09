// Regenerates host-methods.json, the engine's contract with the kit: host methods, sandbox
// calls, registry kinds, gamemode hooks and HOST_API_VERSION.
//   node --import tsx packages/kit/scripts/host-methods.ts
import fs from "node:fs";
import { hostContract, isHot } from "../src/index";

const contract = hostContract();
fs.writeFileSync(
  new URL("../host-methods.json", import.meta.url),
  JSON.stringify(contract, null, 1) + "\n",
);
const { methods } = contract;
console.log(
  `host methods: ${methods.length} (${methods.filter((m) => isHot(m.kind)).length} hot)`,
);
