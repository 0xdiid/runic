import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { CachePin } from "@runic/cache/integrity";

/** Publish only the verified pin; readers must never see a partially written catalog. */
export async function ensureCacheCatalog(root: string, pin: CachePin, verifyOnly = false): Promise<void> {
    const { game, environment, builds, timestamp, size } = pin.identity;
    const expected = [{ name: pin.name, game, environment, revision: builds[0].major, timestamp, size }];
    const filename = path.join(root, "caches.json");
    let current: unknown;
    try {
        current = JSON.parse(await fs.readFile(filename, "utf8"));
    } catch (error: any) {
        if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    if (isDeepStrictEqual(current, expected)) return;
    if (verifyOnly) throw new Error(`Cache catalog missing or inconsistent with pinned archive: ${filename}. Run cache setup to repair it.`);
    const temporary = path.join(root, `.caches-${randomUUID()}.json`);
    try {
        await fs.writeFile(temporary, JSON.stringify(expected), { flag: "wx" });
        await fs.rename(temporary, filename);
    } finally {
        await fs.rm(temporary, { force: true });
    }
}
