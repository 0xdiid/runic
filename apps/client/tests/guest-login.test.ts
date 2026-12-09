// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeUpstream, type Upstream } from "@runic/protocol/wire";
import { decodeWith } from "@runic/protocol/wireRuntime";

import { existingGuestKey } from "../network/guestKey";
import { registerIdentityTokenGetter } from "../network/walletIdentity";
import { handleSessionReply } from "../network/serverConnection/handlers/dispatch";
import { sendLogin } from "../network/serverConnection/login";
import { state } from "../network/serverConnection/state";

const sent: Upstream[] = [];
state.socket = {
    readyState: WebSocket.OPEN,
    send: (bytes: Uint8Array) => void sent.push(decodeWith(decodeUpstream, bytes)),
} as unknown as WebSocket;
registerIdentityTokenGetter(async () => "wallet.token");

const lastLogin = () => {
    const msg = sent.at(-1);
    assert.equal(msg?.type, "login");
    return (msg as Extract<Upstream, { type: "login" }>).payload;
};

// One sequence: the order is the point (a browser with no guest, then a guest, then a sign-in).
test("guest and wallet logins carry what the server needs", async () => {
    await sendLogin("", 0);
    assert.equal(lastLogin().identityToken, "wallet.token");
    assert.equal(lastLogin().guestKey, undefined, "no key is made for a wallet sign-in");
    assert.equal(existingGuestKey(), undefined);

    await sendLogin("Pip", 0, true);
    assert.equal(lastLogin().identityToken, "", "a guest login has no identity token");
    assert.equal(lastLogin().username, "Pip");
    const key = lastLogin().guestKey;
    assert.match(key ?? "", /^[A-Za-z0-9_-]{43}$/);

    // Signing in afterwards sends the guest's key, so the new account claims the guest.
    await sendLogin("", 0);
    assert.equal(lastLogin().identityToken, "wallet.token");
    assert.equal(lastLogin().guestKey, key);
});

test("a chosen character goes with the login, and only then", async () => {
    await sendLogin("Pip", 0, false, 7);
    assert.equal(lastLogin().character, 7);
    await sendLogin("Pip", 0);
    assert.equal(lastLogin().character, undefined);
});

test("a password login carries the name and password, and says whether to make the account", async () => {
    assert.ok(existingGuestKey(), "this browser has a guest");
    await sendLogin("Pat", 0, false, undefined, { password: "correct horse", create: true });
    const made = lastLogin();
    assert.deepEqual([made.username, made.password, made.create], ["Pat", "correct horse", true]);
    assert.equal(made.identityToken, "", "the wallet is not asked");
    assert.equal(made.guestKey, undefined, "and no guest is claimed");
    assert.equal(state.sessionPassword, true);

    await sendLogin("Pat", 0, false, undefined, { password: "correct horse", create: false });
    assert.equal(lastLogin().create, false, "signing in never makes an account");

    await sendLogin("", 0);
    assert.deepEqual([lastLogin().password, lastLogin().create], [undefined, false]);
    assert.equal(state.sessionPassword, false);
});

test("a reconnect names the account the server logged in", () => {
    state.sessionUsername = "";
    handleSessionReply({
        type: "login_response",
        payload: { success: true, displayName: "pip", sessionToken: "t", characters: [] },
    });
    assert.equal(state.sessionUsername, "pip");
    assert.equal(state.sessionToken, "t");
});
