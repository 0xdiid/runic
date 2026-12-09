// Builds an authored cache with kit-cache-build (docs/CACHE-AUTHORING.md) into a
// temp dir and opens it with the client's CacheSystem.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CacheInfo } from "@runic/cache/CacheInfo";
import { CacheFiles } from "../rs/cache/CacheFiles";
import { CacheSystem } from "../rs/cache/CacheSystem";

export const repo = path.resolve(__dirname, "../../..");
export const helloSource = path.join(repo, "games/hello/cache");

export function buildAuthoredCache(source: string, base?: string): { info: CacheInfo; cacheSystem: CacheSystem; dispose(): void } {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), "authored-cache-"));
    const args = ["run", "-q", "--release", "--manifest-path", "Cargo.toml", "-p", "kit-cache-build", "--bin", "kit-cache-build", "--", source, out];
    execFileSync("cargo", base ? [...args, "--base", base] : args, {
        cwd: repo,
        stdio: ["ignore", "ignore", "inherit"],
    });
    const info: CacheInfo = JSON.parse(fs.readFileSync(path.join(out, "caches.json"), "utf8"))[0];
    const dir = path.join(out, info.name);
    const files = new Map<string, ArrayBuffer>();
    for (const name of fs.readdirSync(dir)) {
        const b = fs.readFileSync(path.join(dir, name));
        files.set(name, b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    }
    const cacheSystem = CacheSystem.fromFiles("dat2", new CacheFiles(files));
    return { info, cacheSystem, dispose: () => fs.rmSync(out, { recursive: true }) };
}
