import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import fs from "node:fs/promises";
import path from "node:path";
import { verifyCache, type CachePin } from "@runic/cache/integrity";
import { ensureCacheCatalog } from "./cache-catalog";
import { execFileSync } from "node:child_process";
import { gameCacheRoot, gameCacheSource, readGame } from "./game.mjs";
import { runtimeCacheRoot } from './runtime-paths.mjs';

const here = import.meta.dirname;
const cachesRoot = runtimeCacheRoot(path.resolve(here, '..'));
async function exists(filename: string): Promise<boolean> {
    try { await fs.stat(filename); return true; } catch (error: any) { if (error.code === "ENOENT") return false; throw error; }
}
async function download(url: string): Promise<Buffer> {
    console.log(`[CacheDownloader] ${url}`);
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Cache download failed: ${response.status} ${url}`);
    return Buffer.from(await response.arrayBuffer());
}
/** Rebuilds the game's authored cache (game.json `cache.source`) when its inputs changed. */
async function buildAuthoredCache(gameDir: string, game: any): Promise<void> {
    const root = path.resolve(here, "..");
    const out = gameCacheRoot(root, game);
    const source = gameCacheSource(gameDir, game)!;
    const base = game.cache.base ? path.join(cachesRoot, game.cache.base) : undefined;
    if (base && !(await exists(base))) throw new Error(`Base cache "${game.cache.base}" is missing at ${base}; pin it in the game's cache-lock.json or place it there.`);
    // The stamp covers the source, the base and the builder, so a stale build is rebuilt.
    const hash = createHash("sha256").update(`${game.cache.base ?? ""}\0`);
    const builder = ["engine/kit-cache/src", "engine/kit-cache-build/src"].map((d) => path.join(root, d));
    for (const dir of [source, ...builder]) {
        for (const file of (await fs.readdir(dir, { recursive: true })).sort()) {
            const full = path.join(dir, file);
            if ((await fs.stat(full)).isFile()) hash.update(`${file}\0`).update(await fs.readFile(full));
        }
    }
    const stamp = hash.digest("hex");
    const stampFile = path.join(out, "source.sha256");
    if ((await exists(stampFile)) && (await fs.readFile(stampFile, "utf8")) === stamp) {
        console.log(`[CacheBuilder] Authored cache "${game.cache.name}" is up to date: ${out}`);
        return;
    }
    const staging = `${out}.tmp-${process.pid}`;
    const args = ["run", "-q", "--release", "-p", "kit-cache-build", "--bin", "kit-cache-build", "--", source, staging];
    console.log(`[CacheBuilder] Building authored cache "${game.cache.name}"${base ? ` over ${game.cache.base}` : ""}`);
    try {
        execFileSync("cargo", base ? [...args, "--base", base] : args, { cwd: root, stdio: "inherit" });
        const built = JSON.parse(await fs.readFile(path.join(staging, "caches.json"), "utf8"))[0]?.name;
        if (built !== game.cache.name) throw new Error(`${source}/cache.json names "${built}", game.json cache.name is "${game.cache.name}"`);
        await fs.writeFile(path.join(staging, "source.sha256"), stamp);
        await fs.rm(out, { recursive: true, force: true });
        await fs.rename(staging, out);
    } finally {
        await fs.rm(staging, { recursive: true, force: true });
    }
    console.log(`[CacheBuilder] Built ${out}`);
}
/** The cache the game pins for download (`<game>/cache-lock.json`), if it pins one. */
async function readPin(gameDir: string): Promise<CachePin | undefined> {
    const file = path.join(gameDir, "cache-lock.json");
    if (!(await exists(file))) return undefined;
    const pin: CachePin = JSON.parse(await fs.readFile(file, "utf8"));
    if (pin.schemaVersion !== 1) throw new Error(`${file} schemaVersion ${pin.schemaVersion} is not 1`);
    return pin;
}
async function ensureCache(): Promise<void> {
    const { dir: gameDir, game } = readGame(path.resolve(here, ".."));
    const pin = await readPin(gameDir);
    const gameCache: string | undefined = game.cache?.name;
    if (game.cache?.source) {
        if (pin && game.cache.base === pin.name) await ensurePinned(pin);
        if (!process.argv.includes("--verify")) await buildAuthoredCache(gameDir, game);
        return;
    }
    if (!gameCache) return;
    if (gameCache !== pin?.name) {
        // Only a pinned cache can be downloaded and verified; others are supplied by the game.
        const supplied = path.join(cachesRoot, gameCache);
        if (!(await exists(supplied))) throw new Error(`Game cache "${gameCache}" is not pinned in the game's cache-lock.json and is missing at ${supplied}. Place the cache there.`);
        console.log(`[CacheDownloader] Game cache "${gameCache}" is not pinned; using ${supplied} unverified`);
        return;
    }
    await ensurePinned(pin);
}
async function ensurePinned(pin: CachePin): Promise<void> {
    if (pin.archiveUrl !== `https://archive.openrs2.org/caches/${pin.identity.scope}/${pin.identity.id}/disk.zip`) throw new Error("Invalid pinned archive URL");
    const destination = path.join(cachesRoot, pin.name);
    if (await exists(destination)) {
        await verifyCache(destination, pin);
        await ensureCacheCatalog(cachesRoot, pin, process.argv.includes("--verify"));
        console.log(`[CacheDownloader] Verified archive ${pin.identity.id}: ${pin.name}`);
        return;
    }
    if (process.argv.includes("--verify")) throw new Error(`Pinned cache missing: ${destination}`);
    await fs.mkdir(cachesRoot, { recursive: true });
    // Exclusive lock: a failed download never deletes an existing cache or another target.
    const lockPath = path.join(cachesRoot, ".cache-download.lock");
    const lock = await fs.open(lockPath, "wx");
    let staging: string | undefined;
    try {
        await lock.writeFile(String(process.pid));
        if (await exists(destination)) {
            await verifyCache(destination, pin);
            await ensureCacheCatalog(cachesRoot, pin);
            return;
        }
        staging = await fs.mkdtemp(path.join(cachesRoot, ".download-"));
        const archive = await download(pin.archiveUrl);
        if (createHash("sha256").update(archive).digest("hex") !== pin.archiveSha256) throw new Error("Cache archive checksum mismatch");
        const zip = new AdmZip(archive);
        zip.extractEntryTo("cache/", staging, false, true);
        const keys: Array<{ group: number; key: number[] }> = JSON.parse((await download(pin.keysUrl)).toString("utf8"));
        const xteas = Object.fromEntries(keys.map((entry) => [String(entry.group), entry.key]));
        await fs.writeFile(path.join(staging, "keys.json"), JSON.stringify(xteas));
        await fs.writeFile(path.join(staging, "info.json"), JSON.stringify(pin.identity));
        await verifyCache(staging, pin);
        await fs.rename(staging, destination);
        staging = undefined;
        await ensureCacheCatalog(cachesRoot, pin);
        console.log(`[CacheDownloader] Installed verified archive ${pin.identity.id}`);
    } finally {
        if (staging) await fs.rm(staging, { recursive: true, force: true });
        await lock.close();
        await fs.unlink(lockPath);
    }
}
ensureCache().catch((error) => { console.error("[CacheDownloader] Fatal:", error); process.exitCode = 1; });
