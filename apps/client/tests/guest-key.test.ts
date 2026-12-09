// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";

import { existingGuestKey, guestKey } from "../network/guestKey";

const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
    localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
    },
};

test("a guest key is made once, stored, and in the form the server accepts", (t) => {
    assert.equal(existingGuestKey(), undefined);
    // Bytes whose base64 has + and /, which base64url must replace.
    t.mock.method(crypto, "getRandomValues", (a: Uint8Array) => a.fill(0xfb));
    const key = guestKey();
    // kit-server's guest_key_hash: 32 to 128 base64url characters.
    assert.match(key, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(store.get("runic.guestKey"), key);
    assert.equal(guestKey(), key);
});

test("a stored key is what a returning page uses", () => {
    store.set("runic.guestKey", "r".repeat(43));
    assert.equal(existingGuestKey(), "r".repeat(43));
    assert.equal(guestKey(), "r".repeat(43));
});
