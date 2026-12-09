// @test-environment: unit
// Coming back from a server restart, with the socket and timers faked.
import assert from "node:assert/strict";
import { mock, test } from "node:test";
import {
    CLOSE_LOGOUT,
    LOGIN_ALREADY_LOGGED_IN,
    LOGIN_CLIENT_OUTDATED,
    LOGIN_INVALID_CREDENTIALS,
    LOGIN_SERVER_UPDATING,
    LOGIN_TOO_MANY_ATTEMPTS,
    LOGIN_WORLD_FULL,
    decodeUpstream,
    type Upstream,
} from "@runic/protocol/wire";
import { decodeWith } from "@runic/protocol/wireRuntime";

import { existingGuestKey } from "../network/guestKey";
import { registerIdentityTokenGetter } from "../network/walletIdentity";
import { initServerConnection } from "../network/serverConnection/connection/init";
import { handleSessionReply } from "../network/serverConnection/handlers/dispatch";
import { retryReconnect, sendLogin, suppressReconnection } from "../network/serverConnection/login";
import {
    buildChanged,
    endReconnect,
    LOGIN_RETRY_MS,
    LOGINS_PER_MINUTE,
    loginOutcome,
    loginWaitMs,
    RECONNECT_WINDOW_MS,
    reconnectDelayMs,
    reconnectStatus,
} from "../network/serverConnection/reconnect";
import { state } from "../network/serverConnection/state";

type Login = Extract<Upstream, { type: "login" }>["payload"];

class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    static made: FakeSocket[] = [];
    readyState = 0;
    binaryType = "";
    sent: Upstream[] = [];
    private listeners = new Map<string, ((e: unknown) => void)[]>();
    constructor(readonly url: string) {
        FakeSocket.made.push(this);
    }
    addEventListener(type: string, f: (e: unknown) => void) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), f]);
    }
    removeEventListener(type: string, f: (e: unknown) => void) {
        this.listeners.set(type, (this.listeners.get(type) ?? []).filter((g) => g !== f));
    }
    send(bytes: Uint8Array) {
        this.sent.push(decodeWith(decodeUpstream, bytes));
    }
    open() {
        this.readyState = 1;
        this.emit("open", {});
    }
    close(code = 1000, reason = "") {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.emit("close", { code, reason, wasClean: true });
    }
    /** The server went away without a close frame. */
    drop() {
        this.readyState = 3;
        this.emit("close", { code: 1006, reason: "", wasClean: false });
    }
    private emit(type: string, e: unknown) {
        for (const f of this.listeners.get(type) ?? []) f(e);
    }
}
(globalThis as any).WebSocket = FakeSocket;
registerIdentityTokenGetter(async () => "wallet.token");

const replies: { success: boolean; errorCode?: number }[] = [];
state.loginResponseListeners.add((r) => replies.push(r));
const disconnects: boolean[] = [];
state.disconnectListeners.add((e) => disconnects.push(e.willReconnect));
let gaveUp = 0;
state.reconnectFailedListeners.add(() => gaveUp++);

const socket = () => FakeSocket.made.at(-1)!;
const logins = (ws = socket()) => ws.sent.filter((m) => m.type === "login").map((m) => (m as { payload: Login }).payload);
const flush = () => new Promise((r) => setImmediate(r));
const reply = (success: boolean, errorCode?: number, sessionToken?: string) =>
    handleSessionReply({ type: "login_response", payload: { success, errorCode, sessionToken, displayName: success ? "pip" : undefined, characters: [] } });

/** In the world as "pip", holding session token "t1". */
async function inWorld(guest = false, password?: { password: string; create: boolean }): Promise<void> {
    suppressReconnection();
    state.socket = null;
    state.loginSentAt = [];
    FakeSocket.made = [];
    replies.length = disconnects.length = gaveUp = 0;
    initServerConnection("ws://test");
    socket().open();
    await sendLogin(guest || password ? "Pip" : "", 0, guest, undefined, password);
    reply(true, undefined, "t1");
    replies.length = 0;
}

/** A dropped socket comes back after its backoff delay and opens. */
async function reconnectOnce(delay: number): Promise<FakeSocket> {
    const before = FakeSocket.made.length;
    mock.timers.tick(delay);
    assert.equal(FakeSocket.made.length, before + 1, `a new socket ${delay} ms after the drop`);
    socket().open();
    await flush();
    return socket();
}

mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });

test("the retry schedule backs off from 250 ms to a 4 s cap", () => {
    assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(reconnectDelayMs), [250, 500, 1000, 2000, 4000, 4000, 4000]);
});

test("waits-not-login: a dropped session reconnects instead of falling to sign-in", async () => {
    await inWorld();
    socket().drop();
    assert.deepEqual(disconnects, [true], "the client is told to wait, not to show the login screen");
    assert.equal(reconnectStatus(), "retrying");
    // Server still down: every attempt fails, and each next one waits longer.
    for (const delay of [250, 500, 1000, 2000, 4000, 4000]) {
        const before = FakeSocket.made.length;
        mock.timers.tick(delay - 1);
        assert.equal(FakeSocket.made.length, before, "no attempt before its delay");
        mock.timers.tick(1);
        assert.equal(FakeSocket.made.length, before + 1);
        socket().drop();
    }
    assert.ok(disconnects.every((w) => w), "still waiting after every failed attempt");
    assert.equal(gaveUp, 0);
    assert.equal(replies.length, 0, "no login reply reaches the client to send it to the login screen");
});

test("a deliberate logout still goes straight to the login screen", async () => {
    await inWorld();
    socket().close(1000, CLOSE_LOGOUT);
    assert.deepEqual(disconnects, [false]);
    mock.timers.tick(10_000);
    assert.equal(FakeSocket.made.length, 1, "no reconnect after a logout");
    assert.equal(reconnectStatus(), "none");
});

test("returns-unprompted: back in with the session token, paced under the server's login limit", async () => {
    await inWorld();
    socket().drop();
    const ws = await reconnectOnce(250);
    assert.deepEqual(logins(ws), [{ username: "pip", identityToken: "", revision: 0, sessionToken: "t1", guestKey: undefined, character: undefined, password: undefined, create: false }],
        "the login goes out on its own, naming the account, with the token");
    // The old server is still shutting down: asked again later, on the same socket, with the same token.
    reply(false, LOGIN_SERVER_UPDATING);
    assert.equal(replies.length, 0, "a retryable refusal never reaches the login screen");
    assert.equal(state.sessionToken, "t1", "refused before the server spent it");
    mock.timers.tick(LOGIN_RETRY_MS - 1);
    assert.equal(logins(ws).length, 1);
    mock.timers.tick(1);
    assert.equal(logins(ws).at(-1)?.sessionToken, "t1");
    // However long it refuses, logins stay within LOGINS_PER_MINUTE in any minute.
    const sentAt = [Date.now()];
    for (let i = 0; i < 10; i++) {
        const n = logins(ws).length;
        reply(false, LOGIN_SERVER_UPDATING);
        while (logins(ws).length === n) mock.timers.tick(100);
        sentAt.push(Date.now());
    }
    sentAt.unshift(sentAt[0] - LOGIN_RETRY_MS);
    for (const t of sentAt) assert.ok(sentAt.filter((u) => u >= t && u < t + 60_000).length <= LOGINS_PER_MINUTE);
    // The new server lets the player in: the client sees the success, and goes on to the handshake.
    reply(true, undefined, "t2");
    assert.deepEqual(replies.map((r) => r.success), [true]);
    assert.equal(reconnectStatus(), "none");
    assert.equal(state.sessionToken, "t2");
});

test("login pacing: the fifth login in a minute waits for the first to age out", () => {
    assert.equal(loginWaitMs([0, 1000, 2000], 3000), 0);
    assert.equal(loginWaitMs([0, 1000, 2000, 3000], 4000), 56_000);
    assert.equal(loginWaitMs([0, 1000, 2000, 3000], 61_000), 0);
});

test("retryable and final replies", async () => {
    assert.equal(loginOutcome(LOGIN_SERVER_UPDATING, true), "retry");
    assert.equal(loginOutcome(LOGIN_ALREADY_LOGGED_IN, true), "retry", "still leaving the world");
    assert.equal(loginOutcome(LOGIN_TOO_MANY_ATTEMPTS, false), "retry");
    assert.equal(loginOutcome(LOGIN_INVALID_CREDENTIALS, true), "retry", "an expired token signs in again");
    assert.equal(loginOutcome(LOGIN_INVALID_CREDENTIALS, false), "final");
    assert.equal(loginOutcome(LOGIN_WORLD_FULL, true), "final");
    assert.equal(loginOutcome(LOGIN_CLIENT_OUTDATED, true), "reload");
    // A final reply ends the reconnect and reaches the client, which shows its own screen and message.
    await inWorld();
    socket().drop();
    await reconnectOnce(250);
    reply(false, LOGIN_WORLD_FULL);
    assert.deepEqual(replies.map((r) => r.errorCode), [LOGIN_WORLD_FULL]);
    assert.equal(reconnectStatus(), "none");
    socket().drop();
    assert.deepEqual(disconnects.at(-1), false, "and the session is over");
});

test("guests-too: a guest whose token was spent comes back with the same guest key", async () => {
    await inWorld(true);
    const key = existingGuestKey();
    assert.ok(key);
    socket().drop();
    const ws = await reconnectOnce(250);
    assert.equal(logins(ws)[0].sessionToken, "t1");
    // Its old connection was still leaving the world; the server spent the token.
    reply(false, LOGIN_ALREADY_LOGGED_IN);
    mock.timers.tick(LOGIN_RETRY_MS);
    const again = logins(ws).at(-1)!;
    assert.equal(again.sessionToken, undefined);
    assert.equal(again.identityToken, "", "no sign-in");
    assert.equal(again.guestKey, key, "the same guest");
    reply(true, undefined, "t2");
    assert.deepEqual(replies.map((r) => r.success), [true]);
});

test("a password session whose token was spent goes back to sign-in; the password was not kept", async () => {
    await inWorld(false, { password: "correct horse", create: false });
    socket().drop();
    const ws = await reconnectOnce(250);
    assert.equal(logins(ws)[0].sessionToken, "t1");
    reply(false, LOGIN_ALREADY_LOGGED_IN);
    mock.timers.tick(LOGIN_RETRY_MS);
    await flush();
    assert.equal(logins(ws).length, 1, "nothing to sign in with again");
    assert.ok(logins(ws).every((l) => l.password === undefined && l.identityToken === ""));
    assert.deepEqual(replies.map((r) => r.success), [false], "the login screen says to sign in again");
});

test("new-client-loaded: a deploy's new build reloads the page before logging in", async () => {
    assert.equal(buildChanged("/assets/index-a1.js", '<script type="module" crossorigin src="/assets/index-b2.js"></script>'), true);
    assert.equal(buildChanged("/assets/index-a1.js", '<script type="module" crossorigin src="/assets/index-a1.js"></script>'), false);
    assert.equal(buildChanged("/index.tsx", "<html>no script</html>"), false, "an unreadable page is no reason to reload");
    let served = "/assets/index-b2.js";
    let reloads = 0;
    const g = globalThis as any;
    g.document = { querySelector: () => ({ getAttribute: () => "/assets/index-a1.js" }) };
    g.location = { pathname: "/", reload: () => reloads++ };
    const realFetch = g.fetch;
    g.fetch = async () => ({ ok: true, text: async () => `<script type="module" crossorigin src="${served}"></script>` });
    try {
        await inWorld();
        socket().drop();
        let ws = await reconnectOnce(250);
        assert.equal(reloads, 1);
        assert.equal(logins(ws).length, 0, "the old client never logs in");
        // The same build: no reload, straight back in.
        served = "/assets/index-a1.js";
        await inWorld();
        socket().drop();
        ws = await reconnectOnce(250);
        assert.equal(reloads, 1);
        assert.equal(logins(ws).length, 1);
        // A server that says the client is outdated reloads it too.
        reply(false, LOGIN_CLIENT_OUTDATED);
        assert.equal(reloads, 2);
        assert.equal(replies.length, 0);
    } finally {
        delete g.document;
        delete g.location;
        g.fetch = realFetch;
    }
});

test("gives-up-clearly: past the window it gives up once, and try again starts over", async () => {
    await inWorld();
    socket().drop();
    const start = Date.now();
    while (Date.now() - start < RECONNECT_WINDOW_MS + 5_000 && gaveUp === 0) {
        const before = FakeSocket.made.length;
        mock.timers.tick(250);
        if (FakeSocket.made.length > before) socket().drop();
    }
    assert.equal(gaveUp, 1);
    assert.equal(reconnectStatus(), "gave-up");
    assert.ok(Date.now() - start >= RECONNECT_WINDOW_MS);
    const made = FakeSocket.made.length;
    mock.timers.tick(60_000);
    assert.equal(FakeSocket.made.length, made, "no attempts after giving up");
    assert.equal(replies.length, 0, "and no fall to the login screen");
    // The player's "try again".
    retryReconnect();
    assert.equal(FakeSocket.made.length, made + 1);
    assert.equal(reconnectStatus(), "retrying");
    socket().open();
    await flush();
    assert.equal(logins().at(-1)?.sessionToken, "t1");
    endReconnect();
});
