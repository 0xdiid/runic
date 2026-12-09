import { describe, expect, it } from "vitest";

import { lastJson, parseCheck, type RunResult } from "./authoring-cli.ts";

const run = (stdout: string, stderr = ""): RunResult => ({
    code: 0,
    ms: 1,
    lines: [...stderr.split("\n").filter(Boolean).map((text) => ({ stream: "stderr" as const, text })), ...stdout.split("\n").filter(Boolean).map((text) => ({ stream: "stdout" as const, text }))],
});

describe("cli output parsing", () => {
    it("reads check's pretty-printed JSON with its issue objects", () => {
        const r = run(JSON.stringify({ ok: true, slug: "lobby", errors: [], warnings: [{ rule: "exit", message: "no return exit", at: "$.exits[0]" }], info: { placements: 56 } }, null, 2), "OK lobby (draft): 0 error(s), 1 warning(s)\n  warning [exit] no return exit");
        const c = parseCheck(r)!;
        expect(c.ok).toBe(true);
        expect(c.warnings).toEqual(["[exit] no return exit ($.exits[0])"]);
        expect((c.info as { placements: number }).placements).toBe(56);
    });

    it("reads a compact JSON line and string issues", () => {
        const c = parseCheck(run('progress…\n{"ok":false,"errors":["bad"],"warnings":[]}'))!;
        expect(c).toMatchObject({ ok: false, errors: ["bad"], warnings: [] });
        expect(lastJson(run("nothing here"))).toBeUndefined();
        expect(parseCheck(run('{"slug":"x"}'))).toBeUndefined();
    });
});
