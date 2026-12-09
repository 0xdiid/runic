import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
export interface CachePin {
    schemaVersion: number;
    name: string;
    archiveUrl: string;
    archiveSha256: string;
    keysUrl: string;
    identity: { id: number; scope: string; game: string; environment: string; timestamp: string; builds: Array<{ major: number }>; size: number };
    files: Record<string, { bytes: number; sha256: string }>;
}
export async function verifyCache(directory: string, pin: CachePin): Promise<void> {
    const info = JSON.parse(await readFile(path.join(directory, "info.json"), "utf8"));
    if (!info || typeof info !== "object" || Array.isArray(info)) throw new Error("Cache identity metadata must be an object");
    // Object property order is irrelevant; array order and value types are not.
    for (const [key, expected] of Object.entries(pin.identity)) {
        if (!isDeepStrictEqual(info[key], expected)) throw new Error(`Cache identity mismatch: ${key}`);
    }
    for (const [name, expected] of Object.entries(pin.files)) {
        if (path.basename(name) !== name) throw new Error(`Invalid cache filename: ${name}`);
        const filename = path.join(directory, name);
        if ((await stat(filename)).size !== expected.bytes) throw new Error(`Cache size mismatch: ${name}`);
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(filename)) hash.update(chunk);
        if (hash.digest("hex") !== expected.sha256) throw new Error(`Cache checksum mismatch: ${name}`);
    }
}
