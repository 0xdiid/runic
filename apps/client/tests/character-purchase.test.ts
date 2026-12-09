// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";

import {
    buyCharacter,
    MESSAGES,
    mayDisownFunds,
    FUNDS_GIVE_UP_MS,
    priceChanged,
    purchaseCharacter,
    PurchaseError,
    registerPurchaseWallet,
    usdcAmount,
} from "../network/characterPurchase";
import { fakeChain, ME, PRICE, store, tick, TOKEN } from "./fakeChain";

const fast = { pollMs: 1 };

test("fewest-prompts: a funded wallet buys with one call, two chain-required sends and no funding screen", async () => {
    const { log, state, chain, wallet } = fakeChain(PRICE);
    const steps: string[] = [];
    await buyCharacter(wallet, chain, PRICE, (s) => steps.push(s), fast);
    assert.deepEqual(log, ["approve", "mint", "refresh"]);
    assert.deepEqual([...new Set(steps)], ["paying"], "never the funding screen");
    assert.equal(state.charged, PRICE);
});

test("fewest-prompts: an approval already in place is not asked for again", async () => {
    const { log, chain, wallet } = fakeChain(PRICE, PRICE);
    await buyCharacter(wallet, chain, PRICE, () => {}, fast);
    assert.deepEqual(log, ["mint", "refresh"]);
});

test("funding asks for the shortfall and waits for it to arrive", async () => {
    const { log, state, chain, wallet } = fakeChain(1_250_000n);
    const steps: string[] = [];
    wallet.addFunds = async (amount) => {
        log.push(`fund ${amount}`);
        setTimeout(() => (state.balance = PRICE), 10);
        return true;
    };
    await buyCharacter(wallet, chain, PRICE, (s) => steps.push(s), fast);
    assert.deepEqual(log, ["fund 3.75", "approve", "mint", "refresh"]);
    assert.deepEqual([...new Set(steps)], ["funding", "waiting-for-funds", "paying"]);
});

test("failures-explained: backing out of the funding screen says nothing was charged", async () => {
    const { log, chain, wallet } = fakeChain(0n);
    const pending = store();
    wallet.addFunds = () => Promise.reject(new Error("exited"));
    await assert.rejects(
        buyCharacter(wallet, chain, PRICE, () => {}, { ...fast, pending }),
        { message: MESSAGES.backedOut },
    );
    assert.deepEqual(log, []);
    assert.equal(pending.held, undefined);
});

test("resumes: a payment on its way is waited for after a reload, and never funded again", async () => {
    const { log, state, chain, wallet } = fakeChain(0n);
    const pending = store();
    wallet.addFunds = async (amount) => (log.push(`fund ${amount}`), true);
    const first = buyCharacter(wallet, chain, PRICE, () => {}, {
        ...fast,
        pending,
        stop: AbortSignal.abort(),
    });
    await assert.rejects(first, { message: MESSAGES.stopped });
    assert.deepEqual(pending.held && "funds" in pending.held && pending.held.confirmed, true);

    // The reload: a fresh call with the same store, and a flaky RPC while the money is on its way.
    state.rpcDown = true;
    setTimeout(() => ((state.rpcDown = false), (state.balance = PRICE)), 20);
    const steps: string[] = [];
    await buyCharacter(wallet, chain, PRICE, (s) => steps.push(s), {
        ...fast,
        pending,
    });
    assert.deepEqual(log, ["fund 5.00", "approve", "mint", "refresh"], "no second funding screen");
    assert.equal(steps[0], "waiting-for-funds");
    assert.equal(pending.held, undefined);
});

test("resumes: a page closed with the funding screen open waits on reload", async () => {
    const { chain, wallet } = fakeChain(0n);
    const pending = store();
    wallet.addFunds = () => new Promise(() => {});
    void buyCharacter(wallet, chain, PRICE, () => {}, { ...fast, pending });
    await tick(10);
    assert.deepEqual(pending.held && "funds" in pending.held && [pending.held.funds, pending.held.confirmed], [
        String(PRICE),
        undefined,
    ]);
    assert.ok(mayDisownFunds(pending.held), "an unanswered funding screen may be disowned");
});

test("never-twice: a confirmed payment cannot be disowned until it has had an hour to arrive", () => {
    const at = Date.now();
    const held = { wallet: ME, at, funds: String(PRICE), confirmed: true };
    assert.equal(mayDisownFunds(held, at + 60_000), false);
    assert.equal(mayDisownFunds(held, at + FUNDS_GIVE_UP_MS + 1), true);
});

test("failures-explained: money that arrives short of the price stops the wait and says so", async () => {
    const { log, state, chain, wallet } = fakeChain(1_000_000n);
    wallet.addFunds = async (amount) => {
        log.push(`fund ${amount}`);
        setTimeout(() => (state.balance = 4_500_000n), 10);
        return true;
    };
    await assert.rejects(
        buyCharacter(wallet, chain, PRICE, () => {}, fast),
        /\$3\.50 reached your wallet, short of the \$5\.00 price.*nothing was spent/,
    );
    assert.deepEqual(log, ["fund 4.00"]);
});

test("never-twice: a wallet that already owns a character pays nothing", async () => {
    const { log, state, chain, wallet } = fakeChain(PRICE);
    state.owned = 1n;
    await buyCharacter(wallet, chain, PRICE, () => {}, fast);
    assert.deepEqual(log, ["refresh"]);
});

test("never-twice: stopping a wait keeps the mint, and the next press waits on it instead of sending another", async () => {
    const { log, state, chain, wallet, mine } = fakeChain(PRICE * 3n);
    const pending = store();
    const stop = new AbortController();
    state.auto = false;
    wallet.send = ((send) => async (to, data) => {
        const hash = await send(to, data);
        if (log.at(-1) === "approve") mine();
        return hash;
    })(wallet.send);
    const first = buyCharacter(wallet, chain, PRICE, () => {}, {
        ...fast,
        pending,
        stop: stop.signal,
    });
    await tick(10);
    stop.abort();
    await assert.rejects(first, { message: MESSAGES.stopped });
    assert.ok(pending.held && "hash" in pending.held, "the mint is still remembered");

    const again = buyCharacter(wallet, chain, PRICE, () => {}, {
        ...fast,
        pending,
    });
    await tick(10);
    mine();
    await again;
    assert.deepEqual(log, ["approve", "mint", "refresh"]);
    assert.equal(state.charged, PRICE);
});

test("never-twice: a mint sent with no hash back is resent only when the allowance covers one mint", async () => {
    const { log, state, chain, wallet, mine } = fakeChain(PRICE * 3n, PRICE);
    state.auto = false;
    const send = wallet.send;
    // The first mint went out, but the wallet call failed before returning its hash.
    wallet.send = async (to, data) => {
        await send(to, data);
        throw new Error("network error after broadcast");
    };
    const pending = store();
    await assert.rejects(
        buyCharacter(wallet, chain, PRICE, () => {}, { ...fast, pending }),
        /after broadcast/,
    );
    assert.ok(pending.held && "mint" in pending.held && !pending.held.hash, "remembered without a hash");

    wallet.send = send;
    const again = buyCharacter(wallet, chain, PRICE, () => {}, { ...fast, pending });
    await tick(10);
    mine();
    await again;
    assert.deepEqual(log, ["mint", "mint", "refresh"]);
    assert.equal(state.charged, PRICE, "two mints in flight, one allowance, one charge");
});

test("never-twice: a hashless mint with no capped allowance is waited on, not followed by a second approve", async () => {
    const { log, state, chain, wallet } = fakeChain(PRICE * 3n, 0n);
    const pending = store({ wallet: ME, mint: true, at: Date.now() });
    const buying = buyCharacter(wallet, chain, PRICE, () => {}, { ...fast, pending });
    await tick(20);
    assert.deepEqual(log, [], "no approve while the earlier mint may still land");
    state.owned = 1n;
    await buying;
    assert.deepEqual(log, ["refresh"]);
});

test("never-twice: an allowance big enough for two mints is reset to the price first", async () => {
    const { log, chain, wallet, state } = fakeChain(PRICE, PRICE * 10n);
    await buyCharacter(wallet, chain, PRICE, () => {}, fast);
    assert.deepEqual(log, ["approve", "mint", "refresh"]);
    assert.equal(state.allowance, 0n);
});

test("resumes: a reload picks up the mint it sent; confirmed is bought, reverted says nothing was taken", async () => {
    const { log, chain, wallet } = fakeChain(PRICE);
    const pending = store({
        wallet: ME,
        hash: "0xb",
        mint: true,
        at: Date.now(),
    });
    chain.status = async () => "success";
    await buyCharacter(wallet, chain, PRICE, () => {}, { ...fast, pending });
    assert.deepEqual(log, ["refresh"], "nothing funded or sent");

    pending.held = { wallet: ME, hash: "0xb", mint: true, at: Date.now() };
    chain.status = async () => "reverted";
    await assert.rejects(
        buyCharacter(wallet, chain, PRICE, () => {}, { ...fast, pending }),
        { message: MESSAGES.reverted },
    );
    assert.equal(pending.held, undefined);
});

test("resumes: a mint the chain never heard of is dropped after a while, then bought once", async () => {
    const { log, state, chain, wallet } = fakeChain(PRICE, PRICE);
    const pending = store({
        wallet: ME,
        hash: "0xdead",
        mint: true,
        at: Date.now(),
    });
    await buyCharacter(wallet, chain, PRICE, () => {}, {
        ...fast,
        pending,
        dropMs: 20,
    });
    assert.deepEqual(log, ["mint", "refresh"]);
    assert.equal(state.charged, PRICE);
});

test("failures-explained: another wallet's pending payment blocks paying from this one", async () => {
    const { log, chain, wallet } = fakeChain(PRICE);
    const pending = store({ wallet: TOKEN, funds: String(PRICE * 2n) });
    await assert.rejects(
        buyCharacter(wallet, chain, PRICE, () => {}, { pending }),
        { message: MESSAGES.otherWallet },
    );
    assert.deepEqual(log, []);
    assert.ok(pending.held);
});

test("failures-explained: a reverted approve sends no mint and says no USDC was taken", async () => {
    const { log, chain, wallet } = fakeChain(PRICE);
    chain.status = async () => "reverted";
    await assert.rejects(
        buyCharacter(wallet, chain, PRICE, () => {}, fast),
        { message: MESSAGES.reverted },
    );
    assert.deepEqual(log, ["approve"]);
});

test("never-twice: a mint that reverts because another of this wallet's mints landed is a success", async () => {
    const { log, state, chain, wallet } = fakeChain(PRICE, PRICE);
    chain.status = async () => {
        state.owned = 1n;
        return "reverted";
    };
    await buyCharacter(wallet, chain, PRICE, () => {}, fast);
    assert.deepEqual(log, ["mint", "refresh"]);
});

test("a refresh that fails after minting is not a failed purchase", async () => {
    const { log, chain, wallet } = fakeChain(PRICE);
    wallet.refresh = async () => {
        log.push("refresh");
        throw new Error("Too many requests.");
    };
    await buyCharacter(wallet, chain, PRICE, () => {}, fast);
    assert.deepEqual(log, ["approve", "mint", "refresh"]);
});

test("price-shown: a price that went up or down stops before any screen or transaction and names both prices", async () => {
    for (const now of [PRICE + 1_000_000n, PRICE - 1_000_000n]) {
        const { log, state, chain, wallet } = fakeChain(0n);
        state.price = now;
        const err = await buyCharacter(wallet, chain, PRICE, () => {}, fast).then(
            () => undefined,
            (e: Error) => e,
        );
        assert.ok(err instanceof PurchaseError);
        assert.equal(err.message, priceChanged(PRICE, now));
        assert.match(
            err.message,
            now > PRICE ? /gone up to \$6\.00 \(it was \$5\.00\)/ : /gone down to \$4\.00 \(it was \$5\.00\)/,
        );
        assert.deepEqual(log, []);
    }
});

test("price-shown: a price that changes while the payment arrives stops before approve or mint", async () => {
    const { log, state, chain, wallet } = fakeChain(0n);
    wallet.addFunds = async (amount) => {
        log.push(`fund ${amount}`);
        setTimeout(() => ((state.balance = PRICE), (state.price = PRICE - 1n)), 10);
        return true;
    };
    await assert.rejects(
        buyCharacter(wallet, chain, PRICE, () => {}, fast),
        /gone down/,
    );
    assert.deepEqual(log, ["fund 5.00"]);
    assert.equal(state.charged, 0n);
});

test("failures-explained: every message says whether money moved and what to do next", () => {
    const all = [...Object.values(MESSAGES), priceChanged(PRICE, PRICE + 1n)];
    for (const m of all) {
        assert.match(m, /charged|spent|taken|paid|counted/, `money: ${m}`);
        assert.match(m, /Press|press|Sign in|Try again|try again|Wait|wait/, `next step: ${m}`);
    }
});

test("failures-explained: the purchase only ever shows the player its own messages", async () => {
    registerPurchaseWallet(undefined);
    const pending = store();
    await assert.rejects(
        purchaseCharacter(PRICE, () => {}, pending),
        { message: MESSAGES.loading },
    );
    registerPurchaseWallet(() => Promise.reject(new Error("0xdeadbeef: gas estimation failed")));
    await assert.rejects(
        purchaseCharacter(PRICE, () => {}, pending),
        { message: MESSAGES.unfinished },
    );
    registerPurchaseWallet(undefined);
});

test("amounts round up to the cent, so a shortfall is never short", () => {
    assert.equal(usdcAmount(5_000_000n), "5.00");
    assert.equal(usdcAmount(3_750_000n), "3.75");
    assert.equal(usdcAmount(1n), "0.01");
    assert.equal(usdcAmount(1_000_001n), "1.01");
});
