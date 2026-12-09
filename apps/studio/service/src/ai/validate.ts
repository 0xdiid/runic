// The real `check` (world-authoring room.ts checkSlug, what the CLI's `check` runs) on a draft:
// the candidate room and every other room are written to a temp rooms dir with a copy of regions.json, and
// the library is the checkout's plus the branch's generated objects plus the proposal's new objects (what
// `check --extra-objects` does). Nothing under rooms/ is touched; the temp dir is removed.

import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { Room } from "../../../src/model/room.ts";
import { serializeRoom } from "../../../src/model/serialize.ts";
import type { Issue } from "../../../../../packages/world-authoring/src/objects/dsl.ts";
import { checkSlug, type Library as CbLibrary } from "../../../../../packages/world-authoring/src/room.ts";

export type Verdict = { fits: boolean; walkable: boolean; triangles: number; notes: string[] };
export type CheckOutcome = { ok: boolean; errors: Issue[]; warnings: Issue[]; verdict: Verdict; ms: number };

const FIT_RULES = new Set(["overlap", "bounds", "object", "spawn", "overlap-model", "overlap-scene", "special", "floor", "schema", "budget"]);

export function runCheck(room: Room, others: Room[], regionsFile: string | null, lib: CbLibrary): CheckOutcome {
    const t0 = performance.now();
    const dir = mkdtempSync(path.join(os.tmpdir(), "builder-ai-check-"));
    try {
        for (const r of [...others.filter((o) => o.slug !== room.slug), room]) {
            mkdirSync(path.join(dir, r.slug), { recursive: true });
            writeFileSync(path.join(dir, r.slug, "room.json"), serializeRoom(r));
        }
        if (regionsFile && existsSync(regionsFile)) cpSync(regionsFile, path.join(dir, "regions.json"));
        else writeFileSync(path.join(dir, "regions.json"), "{}\n");
        const r = checkSlug(room.slug, { roomsDir: dir, lib });
        const errors = r.errors as Issue[];
        const warnings = r.warnings as Issue[];
        const info = r.info as { triangles?: number; unreachable?: string[] };
        const verdict: Verdict = {
            fits: !errors.some((e) => FIT_RULES.has(e.rule)),
            walkable: !errors.some((e) => e.rule === "reachability") && !(info.unreachable ?? []).length,
            triangles: info.triangles ?? 0,
            notes: warnings.map((w) => w.message),
        };
        return { ok: r.ok, errors, warnings, verdict, ms: Math.round(performance.now() - t0) };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
