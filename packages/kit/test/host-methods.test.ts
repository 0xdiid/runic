// @test-environment: unit
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { hostContract } from "../src/index";
import { FakeRegistry } from "../src/testing";

test("host-methods.json matches the kit (regenerate: corepack yarn workspace @runic/kit host-methods)", () => {
  const committed = JSON.parse(
    fs.readFileSync(new URL("../host-methods.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(hostContract())), committed);
});

// engine/kit-content/src/registry.rs asserts the same vectors.
test("the fake registry resolves registry-keys.json like the engine", () => {
  const { cases } = JSON.parse(
    fs.readFileSync(new URL("../registry-keys.json", import.meta.url), "utf8"),
  );
  for (const c of cases) {
    const fns = new Map<number, () => void>();
    const names = new Map<unknown, number>();
    const revive = (v: any): any => {
      if (v === null) return undefined;
      if (Array.isArray(v)) return v.map(revive);
      if (typeof v !== "object") return v;
      if ("$fn" in v) {
        if (!fns.has(v.$fn)) {
          const fn = () => {};
          fns.set(v.$fn, fn);
          names.set(fn, v.$fn);
        }
        return fns.get(v.$fn);
      }
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, revive(x)]),
      );
    };
    const r: any = new FakeRegistry();
    for (const [kind, ...args] of c.register) r[kind](...revive(args));
    for (const [kind, args, want] of c.find) {
      const got = r[kind](...revive(args));
      assert.equal(
        got === undefined ? null : names.get(got),
        want,
        `${c.name}: ${kind}(${JSON.stringify(args)})`,
      );
    }
  }
});
