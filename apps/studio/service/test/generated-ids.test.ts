// Accepting a generated object gives it the next loc id and moves no existing one: the game's objects follow its
// order file (game.json studio.order), and an accept appends to it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { writeGenerated } from "../src/ai/objects.ts";
import { FIRST_LOC_ID } from "../../../../packages/world-authoring/src/bundle.ts";
import type { ObjectSpec } from "../../../../packages/world-authoring/src/objects/dsl.ts";
import { loadGameLibrary } from "../../../../packages/world-authoring/src/objects/game.ts";
import { libraryObjects } from "../../../../packages/world-authoring/src/objects/library.ts";
import { REPO_ROOT } from "../../../../packages/world-authoring/src/room.ts";

const crate = (key: string): ObjectSpec => ({
    key, style: "plain", name: "Test crate", category: "village", footprint: { w: 1, h: 1 }, placement: "normal",
    solid: true, interactive: false, actions: [], lighting: "natural", budget: 20, note: "test",
    parts: [{ prim: "box", min: [-40, 0, -40], max: [40, 80, 40], bevel: 0, colour: "stone", faces: [], skip: [], insets: [], flat: false, alpha: 0 }],
});
const provenance = { model: "fixture", requestId: "fixture", prompt: "test", admin: "test", date: "2026-11-07T00:00:00.000Z" };

test("accepting a generated object appends its loc id and moves no existing one", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "generated-ids-"));
    try {
        // a game with a generated/, order and PROVENANCE.md the accept may write to
        mkdirSync(path.join(dir, "objects"));
        writeFileSync(path.join(dir, "objects/order.json"), "[]\n");
        writeFileSync(path.join(dir, "PROVENANCE.md"), "# Asset provenance\n");
        const styles = path.relative(dir, path.join(import.meta.dirname, "fixtures/game/styles"));
        writeFileSync(path.join(dir, "game.json"), JSON.stringify({ studio: { generated: "objects/generated", order: "objects/order.json", styles } }));
        await loadGameLibrary(dir);
        // the checkout is the service's root, as in production: the library sees the accept at once
        writeGenerated(REPO_ROOT, crate("firstCrate"), provenance, 0);
        const before = libraryObjects().map((o) => o.key);
        assert.equal(before.at(-1), "firstCrate");
        writeGenerated(REPO_ROOT, crate("secondCrate"), provenance, 0);
        const after = libraryObjects().map((o) => o.key);
        assert.deepEqual(after.slice(0, before.length), before, "no existing object moved");
        assert.deepEqual(after.slice(before.length), ["secondCrate"]);
        const row = readFileSync(path.join(dir, "PROVENANCE.md"), "utf8").split("\n").find((l) => l.startsWith("| secondCrate |"))!;
        assert.equal(row.split("|")[4].trim(), String(FIRST_LOC_ID + after.length - 1), "PROVENANCE.md names its loc id");
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
