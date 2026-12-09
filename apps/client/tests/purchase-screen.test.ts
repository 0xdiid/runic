// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";

import {
    buyCharacter,
    JOIN_GAVE_UP,
    JOINING_TEXT,
    MESSAGES,
    mayDisownFunds,
    type PendingStore,
    priceChanged,
    PurchaseScreen,
} from "../network/characterPurchase";
import { fakeChain, PRICE, store, tick, until } from "./fakeChain";

/** The login screen's purchase with a fake wallet and chain, and a server that lets the buyer in once it sees the character. */
function screen(f: ReturnType<typeof fakeChain>, pending: PendingStore, opts: { joinMs?: number; serverLagSubmits?: number } = {}) {
    const login = { submits: 0, seen: 0, down: false };
    let paidAt = 0;
    let failed = 0;
    const s = new PurchaseScreen(
        {
            purchase: (agreed, onStep, store, stop) =>
                buyCharacter(f.wallet, f.chain, agreed, onStep, { pollMs: 1, pending: store, stop }),
            pending,
            paidAt: { get: () => paidAt, set: (at) => (paidAt = at) },
            login: {
                // The server answers "no character" until its chain listener has caught up.
                waiting: () => !login.down && !(f.state.owned > 0n && login.seen > (opts.serverLagSubmits ?? 0)),
                submit: () => {
                    login.submits++;
                    if (f.state.owned > 0n) login.seen++;
                },
            },
            onChange: () => {},
            onFailed: () => failed++,
        },
        { retryMs: 2, joinMs: opts.joinMs ?? 1000, pendingLoginMs: 1000, paidMemoryMs: 60_000 },
    );
    return { s, login, failed: () => failed };
}

test("never-twice: Stop waiting then Buy at once waits on the same mint; it lands once", async () => {
    const f = fakeChain(PRICE * 3n);
    f.state.auto = false;
    const send = f.wallet.send;
    f.wallet.send = async (to, data) => {
        const hash = await send(to, data);
        if (f.log.at(-1) === "approve") f.mine();
        return hash;
    };
    const { s } = screen(f, store());
    s.buy(PRICE);
    await until(() => f.log.includes("mint"), "the mint");
    s.stop();
    await until(() => !s.busy, "the wait to end");
    assert.equal(s.message, MESSAGES.stopped);
    s.buy(PRICE);
    await tick(10);
    f.mine();
    await until(() => s.paid, "the purchase");
    assert.deepEqual(f.log, ["approve", "mint", "refresh"]);
    assert.equal(f.state.charged, PRICE);
    s.dispose();
});

test("never-twice: Stop waiting then Buy while the first mint lands between reads still charges once", async () => {
    const f = fakeChain(PRICE * 3n, PRICE);
    f.state.auto = false;
    const { s } = screen(f, store());
    s.buy(PRICE);
    await until(() => f.log.includes("mint"), "the mint");
    s.stop();
    await until(() => !s.busy, "the wait to end");
    f.mine();
    s.buy(PRICE);
    await until(() => s.paid, "the purchase");
    assert.deepEqual(f.log, ["mint", "refresh"]);
    assert.equal(f.state.charged, PRICE);
    s.dispose();
});

test("never-twice: I did not pay is not offered for a payment the funding screen says was made, and Buy funds once", async () => {
    const f = fakeChain(0n);
    const pending = store();
    const { s } = screen(f, pending);
    s.buy(PRICE);
    await until(() => f.log.includes("fund 5.00") && s.busy === "Your payment is on its way. This can take a few minutes, so keep this page open.", "the wait for funds");
    assert.equal(mayDisownFunds(s.stored), false);
    s.didNotPay();
    s.stop();
    await until(() => !s.busy, "the wait to end");
    s.buy(PRICE);
    await tick(10);
    f.state.balance = PRICE;
    await until(() => s.paid, "the purchase");
    assert.deepEqual(f.log, ["fund 5.00", "approve", "mint", "refresh"], "one funding screen");
    s.dispose();
});

test("failures-explained: a funding screen closed without a confirmed payment offers I did not pay at once", async () => {
    const f = fakeChain(0n);
    f.wallet.addFunds = async () => false;
    const { s } = screen(f, store());
    s.buy(PRICE);
    await until(() => s.busy.includes("on its way"), "the wait for funds");
    assert.ok(mayDisownFunds(s.stored));
    s.didNotPay();
    await until(() => !s.busy, "the wait to end");
    assert.equal(s.message, MESSAGES.noPayment);
    assert.equal(s.stored, undefined);
    s.dispose();
});

test("never-twice: I did not pay after a reload with the funding screen left open says what to do", async () => {
    const f = fakeChain(0n);
    const pending = store({ wallet: f.wallet.address, agreed: String(PRICE), at: Date.now(), funds: String(PRICE), from: "0" });
    const { s, failed } = screen(f, pending);
    s.resume(PRICE);
    await until(() => s.busy !== "" && s.busy.includes("on its way"), "the resumed wait");
    assert.ok(mayDisownFunds(s.stored));
    s.didNotPay();
    await until(() => !s.busy, "the wait to end");
    assert.equal(s.message, MESSAGES.noPayment);
    assert.equal(failed(), 1, "the price is loaded again");
    assert.deepEqual(f.log, [], "nothing funded or sent");
    s.dispose();
});

test("resumes: a refresh mid-mint waits on the mint it sent and lets the player in", async () => {
    const f = fakeChain(PRICE * 3n);
    f.state.auto = false;
    const send = f.wallet.send;
    f.wallet.send = async (to, data) => {
        const hash = await send(to, data);
        if (f.log.at(-1) === "approve") f.mine();
        return hash;
    };
    const pending = store();
    const before = screen(f, pending);
    before.s.buy(PRICE);
    await until(() => f.log.includes("mint"), "the mint");
    // The page goes away; its wait stops with it.
    before.s.stop();
    before.s.dispose();
    await until(() => !before.s.busy, "the old page to stop");

    const after = screen(f, pending);
    after.s.resume(PRICE);
    await tick(10);
    f.mine();
    await until(() => after.login.submits > 0, "a login");
    assert.deepEqual(f.log, ["approve", "mint", "refresh"]);
    assert.equal(f.state.charged, PRICE);
    after.s.dispose();
});

test("price-shown: a price change between quote and press is told, up or down, and nothing is sent", async () => {
    for (const now of [PRICE - 1_000_000n, PRICE + 1_000_000n]) {
        const f = fakeChain(PRICE * 2n);
        const { s, failed } = screen(f, store());
        f.state.price = now;
        s.buy(PRICE);
        await until(() => !s.busy, "the purchase to stop");
        assert.equal(s.message, priceChanged(PRICE, now));
        assert.equal(failed(), 1, "the screen loads the new price");
        assert.deepEqual(f.log, []);
        s.buy(now);
        await until(() => s.paid, "the purchase at the new price");
        assert.equal(f.state.charged, now);
        s.dispose();
    }
});

test("paid-means-in: after the mint the screen keeps asking until the server sees the character, with no press", async () => {
    const f = fakeChain(PRICE);
    const { s, login } = screen(f, store(), { serverLagSubmits: 20 });
    s.buy(PRICE);
    await until(() => s.joining, "the join");
    assert.equal(s.status, JOINING_TEXT);
    await until(() => login.seen === 21, "the server to let them in");
    await tick(20);
    assert.equal(login.submits, 21, "kept asking past the old three tries, and stopped once in");
    assert.equal(s.message, "");
    s.dispose();
});

test("paid-means-in: a server that is down for a while is waited out", async () => {
    const f = fakeChain(PRICE);
    const { s, login } = screen(f, store());
    login.down = true;
    s.buy(PRICE);
    await until(() => s.joining, "the join");
    await tick(30);
    assert.equal(login.submits, 0, "no login while the server is away");
    login.down = false;
    await until(() => login.seen > 0, "a login once it is back");
    s.dispose();
});

test("paid-means-in: past the window it says the character is theirs, and Try again asks again without paying", async () => {
    const f = fakeChain(PRICE);
    const { s, login } = screen(f, store(), { joinMs: 30, serverLagSubmits: 1_000_000 });
    s.buy(PRICE);
    await until(() => !s.busy && !s.joining && s.paid, "the window to pass");
    assert.equal(s.status, JOIN_GAVE_UP);
    const asked = login.submits;
    s.buy(PRICE);
    assert.ok(s.joining);
    await until(() => login.submits > asked, "another login");
    assert.equal(f.state.charged, PRICE);
    assert.deepEqual(f.log, ["approve", "mint", "refresh"]);
    s.dispose();
});

test("fewest-prompts: a funded wallet buys with one press and only the two sends the contract requires", async () => {
    const f = fakeChain(PRICE);
    const { s } = screen(f, store());
    s.buy(PRICE);
    await until(() => s.paid, "the purchase");
    assert.deepEqual(f.log.filter((l) => l !== "refresh"), ["approve", "mint"]);
    s.dispose();
});
