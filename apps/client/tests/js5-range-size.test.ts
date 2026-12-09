// @test-environment: unit
import assert from "node:assert/strict";
import { Js5RangeClient } from "../rs/cache/js5/Js5RangeClient";
import { SparseMemoryStore } from "../rs/cache/store/SparseMemoryStore";
import { PresenceBitset } from "../rs/cache/js5/PresenceBitset";
import { Sector } from "../rs/cache/store/Sector";

async function main() {
    const originalFetch = globalThis.fetch;
    const size = Sector.SIZE * 2;
    try {
        for (const total of [String(size), String(size + 1), "*"]) {
            const buffer = new ArrayBuffer(size);
            const index = new Uint8Array([0, 0, 1, 0, 0, 1]).buffer;
            const presence = PresenceBitset.forSectorCount(2, false);
            const store = new SparseMemoryStore(buffer, [index], presence);
            const client = new Js5RangeClient("https://cache.test/dat2", store);
            let notifications = 0;
            let disabled = 0;
            client.onFetched(() => notifications++);
            client.onRangeUnsupported = () => disabled++;
            globalThis.fetch = (async (_url: unknown, options?: RequestInit) => {
                assert.equal(new Headers(options?.headers).get("Range"), `bytes=${Sector.SIZE}-${size - 1}`);
                const bytes = new Uint8Array(Sector.SIZE);
                bytes[8] = 42;
                return new Response(bytes, { status: 206, headers: { "Content-Range": `bytes ${Sector.SIZE}-${size - 1}/${total}` } });
            }) as typeof fetch;
            if (total === String(size)) {
                await client.requestGroup(0, 0);
                assert.equal(presence.hasSectors(1, 1), true);
                assert.equal(new Uint8Array(buffer)[Sector.SIZE + 8], 42);
                assert.equal(notifications, 1);
                assert.equal(disabled, 0);
            } else {
                await assert.rejects(client.requestGroup(0, 0), /Unexpected Content-Range total/);
                assert.equal(presence.hasSectors(1, 1), false);
                assert.ok(new Uint8Array(buffer).every(byte => byte === 0));
                assert.equal(notifications, 0);
                assert.equal(disabled, 1);
                assert.equal(client.rangeUnsupported, true);
            }
        }
    } finally { globalThis.fetch = originalFetch; }
    console.log("JS5 accepts only ranges matching the allocated cache size before marking sectors present");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
