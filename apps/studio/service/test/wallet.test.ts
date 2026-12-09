// Wallet sign-in: the token's domain, time and signature checks, the host allow-list and the auth routes.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createSiweMessage } from "viem/siwe";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

import { AdminList } from "../src/admins.ts";
import { SessionStore } from "../src/auth.ts";
import { loadConfig } from "../src/config.ts";
import { makeHandler, type Deps } from "../src/http.ts";
import { SignInError, verifySignIn } from "../src/wallet.ts";

const HOSTS = ["admin.example.com", "play.example.com"];
const NOW = Date.parse("2026-11-16T12:00:00Z");
const DAY = 24 * 3600_000;
const alice = privateKeyToAccount(generatePrivateKey());
const mallory = privateKeyToAccount(generatePrivateKey());

const encode = (message: string, signature: string) => Buffer.from(JSON.stringify({ message, signature })).toString("base64");

function message(o: { domain?: string; issuedAt?: number; expires?: number } = {}): string {
    const domain = o.domain ?? HOSTS[0];
    const issuedAt = o.issuedAt ?? NOW - 60_000;
    return createSiweMessage({
        address: alice.address,
        chainId: 84532,
        domain,
        uri: `https://${domain}`,
        version: "1",
        nonce: "abcdefgh12345678",
        statement: "Sign in to the studio.",
        issuedAt: new Date(issuedAt),
        expirationTime: new Date(o.expires ?? issuedAt + 7 * DAY),
    });
}

async function token(o: Parameters<typeof message>[0] = {}, signer = alice): Promise<string> {
    const m = message(o);
    return encode(m, await signer.signMessage({ message: m }));
}

const refused = (t: string | Promise<string>, why: RegExp) =>
    assert.rejects(async () => verifySignIn(await t, HOSTS, NOW), (e) => e instanceof SignInError && why.test(e.message));

test("a signed message for an allowed domain yields the checksummed address", async () => {
    assert.equal(await verifySignIn(await token(), HOSTS, NOW), alice.address);
    assert.equal(await verifySignIn(await token({ domain: HOSTS[1] }), HOSTS, NOW), alice.address);
});

test("a message for another domain is refused", () => refused(token({ domain: "evil.example" }), /not this site/));

test("an expired message is refused", () => refused(token({ issuedAt: NOW - 8 * DAY }), /expired/));

test("a message dated in the future is refused, a few minutes of clock skew is not", async () => {
    await refused(token({ issuedAt: NOW + 6 * 60_000 }), /future/);
    assert.equal(await verifySignIn(await token({ issuedAt: NOW + 4 * 60_000 }), HOSTS, NOW), alice.address);
});

test("a message that lasts too long is refused", () => refused(token({ expires: NOW + 30 * DAY }), /too long/));

test("a message changed after signing is refused", async () => {
    const m = message();
    const signature = await alice.signMessage({ message: m });
    // a later expiry that still passes every time check
    const later = m.replace(/Expiration Time: .*/, `Expiration Time: ${new Date(NOW + 7.5 * DAY).toISOString()}`);
    assert.notEqual(later, m);
    await refused(encode(later, signature), /does not match/);
});

test("a signature from another key is refused", () => refused(token({}, mallory), /does not match/));

test("garbage is refused", async () => {
    const m = message();
    await refused("", /base64 JSON/);
    await refused("not a token", /base64 JSON/);
    await refused(Buffer.from("[1]").toString("base64"), /message and a signature/);
    await refused(encode("hello", "0x00"), /needs an address/);
    await refused(encode(m.replace(/\nExpiration Time: .*/, ""), "0x00"), /needs an address/);
    await refused(encode(m, "0x1234"), /does not match/);
    await refused(encode(m, "nonsense"), /does not match/);
});

test("the allow-list is the studio's host and the game origins' hosts, from configuration", () => {
    const env = { RUNIC_GAME: "apps/studio/service/test/fixtures/game" };
    assert.deepEqual(loadConfig({ ...env, ADMIN_DOMAIN: "Admin.example.com", BUILDER_GAME_ORIGINS: "https://play.example.com" }, []).signInHosts, HOSTS);
    assert.deepEqual(loadConfig({ ...env, BUILDER_UI_PORT: "4180", RUNIC_CLIENT_PORT: "3713" }, []).signInHosts, ["localhost:4180", "127.0.0.1:4180", "localhost:3713", "127.0.0.1:3713"]);
});

test("POST /auth/wallet opens a session for an admin wallet; the token also works as a bearer", async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "studio-wallet-"));
    const adminsFile = path.join(dir, "admins.json");
    writeFileSync(adminsFile, JSON.stringify({ admins: [{ address: alice.address, label: "alice", owner: true }] }));
    const deps = {
        cfg: { noAuth: false, signInHosts: HOSTS, gameOrigins: [], chainId: 84532, sessionHours: 1 },
        admins: new AdminList(adminsFile),
        sessions: new SessionStore(3600_000),
        log: () => {},
        previews: {},
    } as unknown as Deps;
    const server = http.createServer(makeHandler(deps)).listen(0, "127.0.0.1");
    t.after(() => {
        server.close();
        rmSync(dir, { recursive: true });
    });
    await once(server, "listening");
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (identityToken: string) => fetch(`${base}/auth/wallet`, { method: "POST", body: JSON.stringify({ identityToken }) });
    // signed now: the route reads the real clock
    const fresh = (signer = alice, domain = HOSTS[0]) => {
        const m = createSiweMessage({ address: signer.address, chainId: 84532, domain, uri: `https://${domain}`, version: "1", nonce: "abcdefgh12345678", issuedAt: new Date(), expirationTime: new Date(Date.now() + 600_000) });
        return signer.signMessage({ message: m }).then((s) => encode(m, s));
    };

    const good = await fresh();
    const ok = await post(good);
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { address: alice.address, label: "alice", owner: true });
    const cookie = ok.headers.get("set-cookie")!.split(";")[0];
    assert.equal((await fetch(`${base}/auth/me`, { headers: { cookie } })).status, 200);
    assert.equal((await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${good}` } })).status, 200);

    assert.equal((await post(await fresh(mallory))).status, 403);
    assert.equal((await post(await fresh(alice, "evil.example"))).status, 401);
    assert.equal((await fetch(`${base}/auth/me`, { headers: { authorization: `Bearer ${await fresh(alice, "evil.example")}` } })).status, 401);
    assert.deepEqual(await (await fetch(`${base}/auth/config`)).json(), { noAuth: false, chainId: 84532 });
});
