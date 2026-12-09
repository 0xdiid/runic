// @test-environment: unit
// The game's client module loads its audio in loadAudio, so the client has to create its
// modules before calling it; called on the empty placeholder, the game is silent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("the client creates its modules before loading their audio", () => {
    const src = readFileSync(new URL("../game/OsrsClient.ts", import.meta.url), "utf8");
    const created = src.indexOf("this.initCacheDependent();");
    const loaded = src.indexOf("await this.modules.loadAudio();");
    assert.ok(created > 0 && loaded > 0, "both calls are in OsrsClient.ts");
    assert.ok(created < loaded, "initCacheDependent (which creates the modules) runs before loadAudio");
});
