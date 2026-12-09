// The live socket's order: the sender gets "ack" before the broadcast "op" (the UI matches its echo by the
// acked seq); a second peer gets the op too.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

import { loadLibrary } from "../src/library.ts";
import { LOCAL_WHO } from "../src/auth.ts";
import { RoomStore } from "../src/rooms.ts";
import { LiveHub } from "../src/ws.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../..");

test("ws: ack precedes the broadcast op for the sender; other peers get the op", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "builder-svc-ws-"));
    mkdirSync(path.join(dir, "office"));
    cpSync(path.join(repoRoot, "apps/studio/service/test/fixtures/office/room.json"), path.join(dir, "office/room.json"));
    mkdirSync(path.join(dir, "schema"));
    cpSync(path.join(repoRoot, "packages/world-authoring/schema/room.schema.json"), path.join(dir, "schema/room.schema.json"));
    const store = new RoomStore({ roomsDir: dir, loadLibrary, commitIdleMs: 60_000, log: () => {} });
    await store.init();
    const hub = new LiveHub(store, () => {}, () => ({}), 60_000);
    const server = http.createServer();
    server.on("upgrade", (req, socket, head) => hub.accept(req, socket, head, LOCAL_WHO, "office"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/ws?room=office`;
    const open = async () => {
        const ws = new WebSocket(url);
        const msgs: Array<{ type: string; [k: string]: unknown }> = [];
        ws.on("message", (d) => msgs.push(JSON.parse(String(d))));
        await new Promise((r) => ws.once("open", r));
        return { ws, msgs };
    };
    const until = async (ok: () => boolean) => {
        for (const end = Date.now() + 5_000; !ok(); ) {
            if (Date.now() > end) throw new Error("timeout");
            await new Promise((r) => setTimeout(r, 10));
        }
    };
    try {
        const a = await open();
        const b = await open();
        await until(() => a.msgs.some((m) => m.type === "hello") && b.msgs.some((m) => m.type === "hello"));
        a.ws.send(JSON.stringify({ type: "op", id: "x1", op: { type: "place", placement: { object: "plant", x: 8, y: 6, rot: 0 } }, base: 0 }));
        await until(() => a.msgs.some((m) => m.type === "op") && b.msgs.some((m) => m.type === "op"));
        const types = a.msgs.filter((m) => m.type === "ack" || m.type === "op").map((m) => m.type);
        assert.deepEqual(types, ["ack", "op"]);
        const ack = a.msgs.find((m) => m.type === "ack")!;
        const op = a.msgs.find((m) => m.type === "op")!;
        assert.equal(ack.id, "x1");
        assert.equal(ack.seq, op.seq);
        assert.ok(!b.msgs.some((m) => m.type === "ack"), "only the sender is acked");
        a.ws.close();
        b.ws.close();
    } finally {
        hub.close();
        server.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
