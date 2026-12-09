// @test-environment: unit
import assert from "node:assert/strict";
import { fetchRangeStreaming } from "../rs/cache/js5/StreamRange";

async function main() {
    const originalFetch = globalThis.fetch;
    try {
        for (const chunks of [[[1, 2], [3, 4]], [[1, 2]], [[1, 2, 3, 4, 5]], [[1, 2, 3, 4], [5]]]) {
            const buffer = new ArrayBuffer(10);
            const progress: number[] = [];
            let index = 0;
            const stream = new ReadableStream<Uint8Array>({
                pull(controller) {
                    if (index < chunks.length) controller.enqueue(new Uint8Array(chunks[index++]));
                    else controller.close();
                },
            });
            globalThis.fetch = (async () => new Response(stream, { status: 206, headers: { "Content-Range": "bytes 2-5/10" } })) as typeof fetch;
            const length = chunks.flat().length;
            const result = fetchRangeStreaming("https://cache.test/dat2", 2, 6, buffer, undefined, size => progress.push(size));
            if (length <= 4) {
                assert.equal(await result, length);
                assert.deepEqual([...new Uint8Array(buffer).slice(2, 2 + length)], chunks.flat());
            } else {
                await assert.rejects(result, /Oversized/);
                assert.ok(progress.reduce((sum, size) => sum + size, 0) <= 4);
            }
            assert.deepEqual([...new Uint8Array(buffer).slice(6)], [0, 0, 0, 0]);
            assert.equal(stream.locked, false);
        }
        let cancelled = false;
        const stream = new ReadableStream({ cancel() { cancelled = true; } });
        globalThis.fetch = (async () => new Response(stream, { status: 206, headers: { "Content-Range": "bytes 2-5/11" } })) as typeof fetch;
        const buffer = new ArrayBuffer(10);
        await assert.rejects(fetchRangeStreaming("https://cache.test/dat2", 2, 6, buffer, undefined, () => assert.fail()), /total/);
        assert.equal(cancelled, true);
        assert.ok(new Uint8Array(buffer).every(byte => byte === 0));
        globalThis.fetch = (async () => { assert.fail("invalid intervals must not fetch"); }) as typeof fetch;
        for (const [start, end] of [[-1, 2], [2, 2], [0, 11], [0.5, 2]]) {
            await assert.rejects(fetchRangeStreaming("https://cache.test/dat2", start, end, buffer, undefined, () => {}), /Invalid cache range/);
        }
    } finally { globalThis.fetch = originalFetch; }
    console.log("Streamed ranges reject excess bytes and invalid headers, release readers, and retain short-read counts");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
