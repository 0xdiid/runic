// @test-environment: unit
// A renderer cleanup deletes the shader programs. Any program a map square is built from must be forgotten with them,
// or the next init's map streaming builds squares against the deleted program (it is still set until the new one
// compiles), and those squares draw nothing: a blank world after a page reload, in any room.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const streaming = read("../render/render/streaming.ts");
const session = read("../render/render/session.ts");

const guard = streaming.slice(
  streaming.indexOf("export function applyReadyStreamGenerationBatch"),
);
const required = [
  ...guard
    .slice(0, guard.indexOf("return 0;\n        }"))
    .matchAll(/!host\.(\w*Program\w*)\b/g),
].map((m) => m[1]);
assert.ok(
  required.length >= 3,
  `streaming waits on its programs (${required.join(", ")})`,
);

const cleanUp = session.slice(session.indexOf("export async function cleanUp"));
const deleted = cleanUp.indexOf("shader.delete()");
assert.ok(deleted > 0, "cleanUp deletes the shader programs");
for (const name of required)
  assert.ok(
    cleanUp.slice(deleted).includes(`host.${name} = undefined;`),
    `cleanUp forgets host.${name} after deleting it`,
  );
console.log("Renderer cleanup forgets the programs map streaming builds from");
