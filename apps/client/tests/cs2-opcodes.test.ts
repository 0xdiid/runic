// @test-environment: unit
// The assembler's CS2 opcode names (engine/kit-cache-build/src/cs2_opcodes.json) are the VM's
// `Opcodes` members in source order, the first name of an op being its disassembly name.
// CS2_OPCODES_WRITE=1 regenerates the file.
import assert from "node:assert/strict";
import fs from "node:fs";

const file = new URL(
  "../../../engine/kit-cache-build/src/cs2_opcodes.json",
  import.meta.url,
);
const source = fs.readFileSync(
  new URL("../rs/cs2/Opcodes.ts", import.meta.url),
  "utf8",
);
const rows = source.split("\n").flatMap((line) => {
  const m = /^\s*([A-Z0-9_]+) = (\d+),\s*$/.exec(line);
  return m && Number(m[2]) <= 0xffff
    ? [[m[1].toLowerCase(), Number(m[2])]]
    : [];
});
const table = `[\n${rows.map((r) => JSON.stringify(r).replace(",", ", ")).join(",\n")}\n]\n`;
if (process.env.CS2_OPCODES_WRITE === "1") fs.writeFileSync(file, table);
assert.equal(
  fs.readFileSync(file, "utf8"),
  table,
  "regenerate with CS2_OPCODES_WRITE=1",
);
assert.deepEqual(rows[0], ["iconst", 0]);
