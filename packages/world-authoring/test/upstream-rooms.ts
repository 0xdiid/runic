// The original prologue rooms.
// Preserve the original frozen-hash tests without freezing the playable adaptation.
import { ROOMS, WORLD } from "./fixtures.ts";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";

export function upstreamRooms(): string {
    const root = mkdtempSync(path.join(os.tmpdir(), "runic-prologue-"));
    after(() => rmSync(root, { recursive: true, force: true }));
    const roomsDir = path.join(root, "rooms");
    cpSync(ROOMS, roomsDir, { recursive: true });
    cpSync(WORLD, path.join(root, "world"), { recursive: true });
    for (const slug of ["office", "lobby", "green"]) {
        cpSync(new URL(`./fixtures/${slug}-upstream.json`, import.meta.url), path.join(roomsDir, slug, "room.json"));
    }
    return roomsDir;
}
