import assert from "node:assert/strict";
import { decodeFunctionData, erc20Abi, type Address, type Hex, parseAbi } from "viem";

import type {
    PendingPurchase,
    PendingStore,
    PurchaseChain,
    PurchaseWallet,
    TxStatus,
} from "../network/characterPurchase";

export const TOKEN = "0x00000000000000000000000000000000000000aa" as Address;
export const USDC = "0x00000000000000000000000000000000000000bb" as Address;
export const ME = "0x00000000000000000000000000000000000000cc" as Address;
export const PRICE = 5_000_000n;
const MINT = parseAbi(["function mint(uint256 maxPrice) returns (uint256)"]);

type Tx = {
    hash: Hex;
    kind: "approve" | "mint";
    amount: bigint;
    status: TxStatus;
};

/**
 * A chain that does what CharacterToken and USDC do: approve sets the allowance, mint reverts above
 * maxPrice or without allowance and balance, else takes the price and gives a character. Sent
 * transactions wait in a mempool until `mine()`, unless `auto`.
 */
export function fakeChain(balance: bigint, allowance = 0n) {
    const log: string[] = [];
    const state = {
        balance,
        allowance,
        price: PRICE,
        owned: 0n,
        charged: 0n,
        auto: true,
        rpcDown: false,
    };
    const txs: Tx[] = [];
    const apply = (tx: Tx) => {
        if (tx.status !== "pending") return;
        if (tx.kind === "approve") {
            state.allowance = tx.amount;
            tx.status = "success";
        } else if (state.price > tx.amount || state.allowance < state.price || state.balance < state.price) {
            tx.status = "reverted";
        } else {
            state.allowance -= state.price;
            state.balance -= state.price;
            state.charged += state.price;
            state.owned += 1n;
            tx.status = "success";
        }
    };
    const mine = () => txs.forEach(apply);
    const drop = (hash: Hex) => {
        const tx = txs.find((t) => t.hash === hash)!;
        tx.status = "unknown";
    };
    const chain: PurchaseChain = {
        token: TOKEN,
        usdc: async () => USDC,
        snapshot: async (usdc, owner) => {
            assert.equal(usdc, USDC);
            assert.equal(owner, ME);
            if (state.rpcDown) throw new Error("rpc down");
            return {
                owned: state.owned,
                price: state.price,
                balance: state.balance,
                allowance: state.allowance,
            };
        },
        status: async (hash) => {
            if (state.rpcDown) throw new Error("rpc down");
            return txs.find((t) => t.hash === hash)?.status ?? "unknown";
        },
    };
    const wallet: PurchaseWallet = {
        address: ME,
        addFunds: async (amount, usdc) => {
            assert.equal(usdc, USDC);
            log.push(`fund ${amount}`);
            return true;
        },
        send: async (to: Address, data: Hex) => {
            let tx: Tx;
            const hash = `0x${(txs.length + 1).toString(16)}` as Hex;
            if (to === USDC) {
                const { functionName, args } = decodeFunctionData({
                    abi: erc20Abi,
                    data,
                });
                assert.equal(functionName, "approve");
                const [spender, amount] = args as [Address, bigint];
                assert.equal(spender.toLowerCase(), TOKEN, "approves the character contract");
                assert.equal(amount, state.price, "approves exactly the price");
                tx = { hash, kind: "approve", amount, status: "pending" };
            } else {
                assert.equal(to, TOKEN);
                const { args } = decodeFunctionData({ abi: MINT, data });
                tx = { hash, kind: "mint", amount: args[0], status: "pending" };
            }
            log.push(tx.kind);
            txs.push(tx);
            if (state.auto) apply(tx);
            return hash;
        },
        refresh: async () => void log.push("refresh"),
    };
    return { log, state, txs, chain, wallet, mine, drop };
}

/** What localStorage is to the login screen: it outlives one call, as it does a reload. */
export function store(held?: PendingPurchase): PendingStore & { held?: PendingPurchase } {
    const s: PendingStore & { held?: PendingPurchase } = {
        held,
        get: () => s.held,
        set: (p) => (s.held = p),
    };
    return s;
}

export const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(cond: () => boolean, what: string, ms = 2000): Promise<void> {
    const end = Date.now() + ms;
    while (!cond()) {
        if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
        await tick(2);
    }
}
