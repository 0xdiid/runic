// @test-environment: unit
// The assembler's CS2 stack table (engine/kit-cache-build/src/cs2_stack.json) matches what the VM's
// handlers do. CS2_STACK_WRITE=1 regenerates it.
import assert from "node:assert/strict";
import fs from "node:fs";
import { stackTableJson } from "../rs/cs2/StackEffects";

const file = new URL("../../../engine/kit-cache-build/src/cs2_stack.json", import.meta.url);
const table = stackTableJson();
if (process.env.CS2_STACK_WRITE === "1") fs.writeFileSync(file, table);
assert.equal(fs.readFileSync(file, "utf8"), table, "regenerate with CS2_STACK_WRITE=1");
// Spot checks against the handlers: add pops two ints for one, sconst pushes a string.
const parsed = JSON.parse(table);
assert.deepEqual(parsed["4000"], [2, 1, 0, 0]);
assert.deepEqual(parsed["3"], [0, 0, 0, 1]);
