// @test-environment: unit
import assert from "node:assert/strict";
import { fetchCachedFile, type CacheLike } from "../rs/cache/CacheFiles";

const url = "https://cache.test/data";
async function resume(status: number, range: string | undefined, body: string, succeeds: boolean, total?: number, headers: Record<string, string> = {}, hasParts = true) {
    const entries = new Map<string, Response>([[url + "/part/?p=0", new Response("0123", { headers: { "Cache-Part": "0" } })]]);
    if (!hasParts) entries.clear();
    if (total !== undefined) entries.set(url + "/part/manifest", new Response(JSON.stringify({ total })));
    const cache: CacheLike = {
        match: async request => entries.get(String(request))?.clone(),
        matchAll: async () => [...entries.values()].map(response => response.clone()),
        put: async (request, response) => { entries.set(String(request), response.clone()); },
        delete: async request => entries.delete(String(request)),
    };
    const originalFetch = globalThis.fetch;
    const requests: Array<{ method?: string; range?: string }> = [];
    globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
        requests.push({ method: init?.method, range: new Headers(init?.headers).get("Range") ?? undefined });
        if (init?.method === "HEAD") return new Response(null, { status: 200 }); // no known length
        return new Response(body, { status, headers: { ...headers, ...(range ? { "Content-Range": range } : {}) } });
    }) as typeof fetch;
    try {
        const pending = fetchCachedFile("https://cache.test/", "data", false, true, cache);
        if (succeeds) {
            const result = await pending;
            assert.equal(new TextDecoder().decode(result.data), status === 200 ? body : "0123" + (status === 416 ? "" : body));
            assert.ok(entries.has(url));
        } else {
            await assert.rejects(pending, /range|Content-Range|cache response|Content-Length/);
            assert.equal(entries.has(url), false, "invalid responses must not publish a completed cache file");
        }
        assert.equal(requests.at(-1)?.range, hasParts ? "bytes=4-9007199254740991" : undefined);
    } finally { globalThis.fetch = originalFetch; }
}

async function main() {
    await resume(206, "bytes 4-9/10", "456789", true);
    await resume(200, undefined, "0123456789", true);
    await resume(416, "bytes */4", "error body", true);
    for (const range of [undefined, "bytes */3", "bytes */10", "bytes */9007199254740993"]) {
        await resume(416, range, "error", false);
    }
    for (const range of [undefined, "bytes 0-5/10", "bytes 4-8/10", "bytes 4-9/*", "bytes 4-9/11"]) {
        await resume(206, range, "456789", false);
    }
    await resume(206, "bytes 4-9/10", "456", false);
    await resume(206, "bytes 4-9/10", "456789EXTRA", false);
    await resume(206, "bytes 4-9/10", "456789", false, 11);
    await resume(416, "bytes */4", "error", false, 10);
    for (const hasParts of [false, true]) {
        await resume(200, undefined, "0123456789", true, undefined, { "Content-Length": "10" }, hasParts);
        await resume(200, undefined, "0123", false, undefined, { "Content-Length": "10" }, hasParts);
        await resume(200, undefined, "0123456789EXTRA", false, undefined, { "Content-Length": "10" }, hasParts);
        await resume(200, undefined, "", true, undefined, { "Content-Length": "0" }, hasParts);
        // Model the decoded body returned by Fetch, whose size differs from wire size.
        await resume(200, undefined, "decoded", true, undefined, { "Content-Encoding": "gzip", "Content-Length": "25" }, hasParts);
        for (const length of ["-1", "1.5", "invalid", "9007199254740993"]) {
            await resume(200, undefined, "data", false, undefined, { "Content-Length": length }, hasParts);
        }
    }
    console.log("Cache resumes validate ranges, lengths and completion before publishing assembled files");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
