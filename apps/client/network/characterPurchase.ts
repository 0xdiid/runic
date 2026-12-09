import {
    type Address,
    createPublicClient,
    encodeFunctionData,
    erc20Abi,
    type Hex,
    http,
    parseAbi,
    TransactionNotFoundError,
    TransactionReceiptNotFoundError,
} from "viem";
import { base, baseSepolia } from "viem/chains";
import { characterNoun } from "../config/gameConfig";

declare const __CHARACTER_TOKEN__: string | undefined;
declare const __CHAIN_ID__: number | undefined;
declare const __CHAIN_RPC_URL__: string | undefined;

/** The chain the character contracts live on; vite.config.mjs allows only these two. */
export const CHAIN = typeof __CHAIN_ID__ !== "undefined" && __CHAIN_ID__ === base.id ? base : baseSepolia;

const CHARACTER_ABI = parseAbi([
    "function price() view returns (uint256)",
    "function USDC() view returns (address)",
    "function mint(uint256 maxPrice) returns (uint256)",
    "function balanceOf(address owner) view returns (uint256)",
]);

const POLL_MS = 5000;
/** A sent transaction the node has never heard of for this long was dropped and will not land. */
const DROP_MS = 10 * 60 * 1000;
/** After this long a payment the provider confirmed may be written off as not made. */
export const FUNDS_GIVE_UP_MS = 60 * 60 * 1000;

/** The player's wallet, from walletIdentity.ts (or a test). */
export type PurchaseWallet = {
    address: Address;
    /**
     * Opens the funding screen for `amount` (USDC, decimal). Resolves true once the provider confirmed
     * the payment, false if the screen closed with a payment only possibly made; rejects if the player backs out.
     */
    addFunds: (amount: string, usdc: Address) => Promise<boolean>;
    /** Sends with no wallet screens and returns the transaction hash. */
    send: (to: Address, data: Hex) => Promise<Hex>;
    /** Makes the identity token name this wallet, so the server's login sees it. */
    refresh: () => Promise<void>;
};

/** What the purchase needs to know about `owner`, all read at one block so the values agree. */
export type ChainSnapshot = {
    owned: bigint;
    price: bigint;
    balance: bigint;
    allowance: bigint;
};
export type TxStatus = "success" | "reverted" | "pending" | "unknown";

/** What the purchase reads from the contracts. */
export type PurchaseChain = {
    token: Address;
    usdc: () => Promise<Address>;
    snapshot: (usdc: Address, owner: Address) => Promise<ChainSnapshot>;
    /** A sent transaction: landed, known to the node ("pending"), or not known at all. */
    status: (hash: Hex) => Promise<TxStatus>;
};

export type PurchaseStep = "funding" | "waiting-for-funds" | "paying";

/**
 * Something sent from `wallet` with no known outcome. While one is stored the purchase resolves it
 * on chain before doing anything else, so nothing is funded or sent twice. `agreed` is the price the
 * player pressed Buy at; `at` is when it was stored.
 * - funds: the funding screen opened for `funds`, with `from` in the wallet; `confirmed` once the provider said paid.
 * - mint/approve: stored before sending, `hash` added once the wallet returns it.
 */
type PendingFunds = { funds: string; from?: string; confirmed?: boolean };
export type PendingPurchase = { wallet: Address; agreed?: string; at?: number } & (
    | PendingFunds
    | { hash?: Hex; mint: boolean }
);
export type PendingStore = {
    get: () => PendingPurchase | undefined;
    set: (p?: PendingPurchase) => void;
};

function memoryStore(): PendingStore {
    let held: PendingPurchase | undefined;
    return { get: () => held, set: (p) => (held = p) };
}

/** Thrown with a message the player can read; other errors stay out of the UI. */
export class PurchaseError extends Error {}

export const MESSAGES = {
    unavailable: "Purchases are not available right now. Nothing was charged. Play as a guest, or try again later.",
    loading: "Purchases are still loading. Nothing was charged. Try again in a moment.",
    unfinished:
        "The purchase did not finish. Press Buy to pick up where it stopped: anything already paid is counted, never charged again.",
    otherWallet:
        "A purchase started with another wallet has not finished. Nothing was charged from this one. Sign in with that wallet to finish it.",
    noPayment:
        "Stopped waiting for a payment. If you did not pay, nothing was charged. If you did, the money is on its way to your wallet: do not pay again, wait a few minutes, then press Buy, which uses it first.",
    stopped:
        "Stopped watching. Your purchase may still go through, and nothing more will be charged for it. Press Check my payment to look again.",
    backedOut: "The payment window closed before a payment was made, so nothing was charged. Press Buy to try again.",
    reverted: `The purchase did not go through. No ${characterNoun} was bought and no USDC was taken. Press Buy to try again.`,
};

export const priceChanged = (was: bigint, now: bigint) =>
    `The price has gone ${now > was ? "up" : "down"} to $${usdcAmount(now)} (it was $${usdcAmount(was)}). Nothing was charged. Press Buy for $${usdcAmount(now)} to continue.`;

export const arrivedShort = (got: bigint, price: bigint) =>
    `$${usdcAmount(got)} reached your wallet, short of the $${usdcAmount(price)} price. It stays in your wallet and nothing was spent. Press Buy to add the rest.`;

type WalletGetter = () => Promise<PurchaseWallet>;
let getter: WalletGetter | undefined;

export function registerPurchaseWallet(next: WalletGetter | undefined): void {
    getter = next;
}

/** USDC has six decimals. `5000000n` is `5.00`, `5250000n` is `5.25`. */
export function usdcAmount(value: bigint): string {
    const cents = (value + 9999n) / 10000n;
    return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

/**
 * Buys one character at `agreed`, the price the player saw: funds if short, approves, mints.
 * Each pass starts from the chain, so a retry or reload continues rather than repeats:
 * - a wallet that already owns a character pays nothing;
 * - anything stored in `pending` is resolved on chain first and never sent or funded again;
 * - the allowance is set to exactly the price, and reset if it covers two, so however many mints
 *   are in flight at most one can take USDC;
 * - a price other than `agreed`, up or down, stops before anything is spent.
 * `stop` ends a wait and keeps what is stored.
 */
export async function buyCharacter(
    wallet: PurchaseWallet,
    chain: PurchaseChain,
    agreed: bigint,
    onStep: (step: PurchaseStep) => void,
    { pollMs = POLL_MS, dropMs = DROP_MS, pending = memoryStore(), stop = undefined as AbortSignal | undefined } = {},
): Promise<void> {
    const me = wallet.address;
    const was = pending.get();
    if (was && was.wallet !== me) throw new PurchaseError(MESSAGES.otherWallet);
    const usdc = await chain.usdc();
    // Ends early on Stop waiting, so the button answers at once.
    const pause = () =>
        new Promise((resolve) => {
            setTimeout(resolve, pollMs);
            stop?.addEventListener("abort", resolve, { once: true });
        });
    const halt = () => {
        if (stop?.aborted) throw new PurchaseError(MESSAGES.stopped);
    };
    const store = (p: Partial<PendingPurchase> & ({ funds: string } | { mint: boolean })) =>
        pending.set({
            wallet: me,
            agreed: String(agreed),
            at: Date.now(),
            ...p,
        } as PendingPurchase);
    // A read that fails says nothing about the payment, so waits ask again.
    const look = () => chain.snapshot(usdc, me).catch(() => undefined);

    const fundsArrived = async (rec: PendingPurchase & PendingFunds) => {
        onStep("waiting-for-funds");
        for (;;) {
            // The player said no payment was made.
            if (!pending.get()) throw new PurchaseError(MESSAGES.noPayment);
            halt();
            const s = await look();
            if (s && (s.owned > 0n || s.balance >= BigInt(rec.funds))) return pending.set(undefined);
            if (s && rec.from !== undefined && s.balance > BigInt(rec.from)) {
                pending.set(undefined);
                throw new PurchaseError(arrivedShort(s.balance - BigInt(rec.from), BigInt(rec.funds)));
            }
            await pause();
        }
    };
    /** Waits for a sent transaction; undefined when it was dropped. */
    const landed = async (rec: PendingPurchase & { hash: Hex }): Promise<boolean | undefined> => {
        onStep("paying");
        for (;;) {
            halt();
            const status = await chain.status(rec.hash).catch(() => "pending" as const);
            if (status === "success" || status === "reverted") {
                pending.set(undefined);
                return status === "success";
            }
            if (status === "unknown" && Date.now() - (rec.at ?? 0) > dropMs) {
                pending.set(undefined);
                return undefined;
            }
            await pause();
        }
    };
    const send = async (to: Address, data: Hex, mint: boolean) => {
        store({ mint });
        let hash: Hex;
        try {
            hash = await wallet.send(to, data);
        } catch (e) {
            // A mint that may have gone out is kept: the allowance check below decides a resend.
            if (!mint) pending.set(undefined);
            throw e;
        }
        const rec = { ...pending.get()!, hash } as PendingPurchase & { hash: Hex };
        pending.set(rec);
        return landed(rec);
    };
    const reverted = async () => {
        // A mint can revert because another of this wallet's mints took the allowance first.
        if (((await look())?.owned ?? 0n) > 0n) return;
        throw new PurchaseError(MESSAGES.reverted);
    };

    for (;;) {
        const rec = pending.get();
        if (rec && "funds" in rec) {
            await fundsArrived(rec);
            continue;
        }
        if (rec?.hash) {
            const ok = await landed(rec as PendingPurchase & { hash: Hex });
            if (ok === false) await reverted();
            if (ok === false || (ok && rec.mint)) break;
            continue;
        }
        const s = await chain.snapshot(usdc, me);
        if (s.owned > 0n) {
            pending.set(undefined);
            break;
        }
        const capped = s.allowance >= s.price && s.allowance < 2n * s.price;
        if (rec) {
            // A mint sent with no hash back: wait until it lands, or until a resend can only charge once.
            if (rec.mint && !capped && Date.now() - (rec.at ?? 0) <= dropMs) {
                onStep("paying");
                halt();
                await pause();
                continue;
            }
            pending.set(undefined);
        }
        if (s.price !== agreed) throw new PurchaseError(priceChanged(agreed, s.price));
        if (s.balance < s.price) {
            onStep("funding");
            // Stored first: a page closed with the funding screen open must not fund again.
            store({ funds: String(s.price), from: String(s.balance) });
            let confirmed: boolean;
            try {
                confirmed = await wallet.addFunds(usdcAmount(s.price - s.balance), usdc);
            } catch (e) {
                pending.set(undefined);
                throw e instanceof PurchaseError ? e : new PurchaseError(MESSAGES.backedOut);
            }
            store({
                funds: String(s.price),
                from: String(s.balance),
                confirmed,
            });
            continue;
        }
        onStep("paying");
        if (!capped) {
            const data = encodeFunctionData({
                abi: erc20Abi,
                functionName: "approve",
                args: [chain.token, s.price],
            });
            const ok = await send(usdc, data, false);
            if (ok === false) throw new PurchaseError(MESSAGES.reverted);
            if (ok === undefined) continue;
        }
        const ok = await send(
            chain.token,
            encodeFunctionData({
                abi: CHARACTER_ABI,
                functionName: "mint",
                args: [agreed],
            }),
            true,
        );
        if (ok === undefined) continue;
        if (!ok) await reverted();
        break;
    }
    // Paid by now: a failed refresh must not read as a failed purchase. Logins fetch their own.
    await wallet.refresh().catch((e) => console.warn("[purchase] refresh after minting", e));
}

function liveChain(): PurchaseChain & { price: () => Promise<bigint> } {
    const token = (typeof __CHARACTER_TOKEN__ !== "undefined" ? __CHARACTER_TOKEN__ : "") as Address;
    const url = typeof __CHAIN_RPC_URL__ !== "undefined" ? __CHAIN_RPC_URL__ : "";
    if (!token || !url) throw new PurchaseError(MESSAGES.unavailable);
    const client = createPublicClient({ transport: http(url), cacheTime: 0 });
    // Every price and purchase starts here, so an RPC on the wrong chain never shows a price.
    const onChain = async () => {
        if ((await client.getChainId()) !== CHAIN.id) throw new PurchaseError(MESSAGES.unavailable);
    };
    return {
        token,
        price: async () => {
            await onChain();
            return client.readContract({
                address: token,
                abi: CHARACTER_ABI,
                functionName: "price",
            });
        },
        usdc: () =>
            client.readContract({
                address: token,
                abi: CHARACTER_ABI,
                functionName: "USDC",
            }),
        snapshot: async (usdc, owner) => {
            await onChain();
            const blockNumber = await client.getBlockNumber();
            const [owned, price, balance, allowance] = await Promise.all([
                client.readContract({
                    address: token,
                    abi: CHARACTER_ABI,
                    functionName: "balanceOf",
                    args: [owner],
                    blockNumber,
                }),
                client.readContract({
                    address: token,
                    abi: CHARACTER_ABI,
                    functionName: "price",
                    blockNumber,
                }),
                client.readContract({
                    address: usdc,
                    abi: erc20Abi,
                    functionName: "balanceOf",
                    args: [owner],
                    blockNumber,
                }),
                client.readContract({
                    address: usdc,
                    abi: erc20Abi,
                    functionName: "allowance",
                    args: [owner, token],
                    blockNumber,
                }),
            ]);
            return { owned, price, balance, allowance };
        },
        status: async (hash) => {
            try {
                return (await client.getTransactionReceipt({ hash })).status === "success" ? "success" : "reverted";
            } catch (e) {
                if (!(e instanceof TransactionReceiptNotFoundError)) throw e;
            }
            try {
                await client.getTransaction({ hash });
                return "pending";
            } catch (e) {
                if (e instanceof TransactionNotFoundError) return "unknown";
                throw e;
            }
        },
    };
}

/** The character's price in USDC units; show it with {@link usdcAmount} and buy at it. */
export function characterPrice(): Promise<bigint> {
    return liveChain().price();
}

/**
 * Runs the whole purchase at the price the player saw. Rejects with a message fit for the player,
 * and only when nothing is in flight or `pending` holds what is.
 */
export async function purchaseCharacter(
    agreed: bigint,
    onStep: (step: PurchaseStep) => void,
    pending: PendingStore,
    stop?: AbortSignal,
): Promise<void> {
    if (!getter) throw new PurchaseError(MESSAGES.loading);
    try {
        await buyCharacter(await getter(), liveChain(), agreed, onStep, {
            pending,
            stop,
        });
    } catch (e) {
        if (e instanceof PurchaseError) throw e;
        console.warn("[purchase]", e);
        throw new PurchaseError(MESSAGES.unfinished);
    }
}

/** Whether the screen offers "I did not pay": the provider never confirmed a payment, or a confirmed one never came. */
export function mayDisownFunds(p: PendingPurchase | undefined, now = Date.now()): boolean {
    return !!p && "funds" in p && (!p.confirmed || now - (p.at ?? 0) > FUNDS_GIVE_UP_MS);
}

export type LoginPort = {
    /** The login screen is up and the server's last answer was that this sign-in holds no character. */
    waiting: () => boolean;
    submit: () => void;
};

/** When the player last paid; survives a refresh. */
export type PaidStore = { get: () => number; set: (at: number) => void };

const STEP_TEXT: Record<PurchaseStep, string> = {
    funding: "Finish paying in the window that opened.",
    "waiting-for-funds": "Your payment is on its way. This can take a few minutes, so keep this page open.",
    paying: `Getting your ${characterNoun} ready…`,
};
export const JOINING_TEXT = `Your ${characterNoun} is on its way. You will be let in as soon as the world sees it.`;
export const JOIN_GAVE_UP =
    `Your payment went through and the ${characterNoun} is yours, but the world has not seen it yet. Press Try again in a minute; you will not be charged again.`;

/**
 * The purchase as the login screen drives it: one method per button, the status line and labels as
 * fields. Kept out of React so tests can press the buttons.
 */
export class PurchaseScreen {
    busy = "";
    message = "";
    joining = false;
    paid: boolean;
    private abort?: AbortController;
    private resumed = false;
    private joinTimer?: ReturnType<typeof setInterval>;
    private watchTimer?: ReturnType<typeof setInterval>;

    constructor(
        private deps: {
            purchase: typeof purchaseCharacter;
            pending: PendingStore;
            paidAt: PaidStore;
            login: LoginPort;
            onChange: () => void;
            /** A purchase ended without a character; the screen reloads the price. */
            onFailed?: () => void;
        },
        private opts = {
            retryMs: 3000,
            joinMs: 5 * 60 * 1000,
            pendingLoginMs: 15000,
            paidMemoryMs: 30 * 60 * 1000,
        },
    ) {
        this.paid = Date.now() - deps.paidAt.get() < opts.paidMemoryMs;
    }

    get stored(): PendingPurchase | undefined {
        return this.deps.pending.get();
    }

    get status(): string {
        return this.busy || (this.joining ? JOINING_TEXT : this.message);
    }

    /** Buy, Check my payment, and Try again after paying. */
    buy(price: bigint | undefined): void {
        if (this.busy) return;
        if (this.paid) return this.join(true);
        if (price === undefined) return;
        const abort = (this.abort = new AbortController());
        this.message = "";
        this.busy = STEP_TEXT.paying;
        this.deps.onChange();
        // The server may see a mint before this browser gets its receipt.
        this.watchTimer = setInterval(() => {
            const p = this.stored;
            if (p && "mint" in p && p.mint && p.hash && this.deps.login.waiting()) this.deps.login.submit();
        }, this.opts.pendingLoginMs);
        this.deps
            .purchase(
                price,
                (step) => {
                    this.busy = STEP_TEXT[step];
                    this.deps.onChange();
                },
                this.deps.pending,
                abort.signal,
            )
            .then(
                () => {
                    this.paid = true;
                    this.join(true);
                },
                (e: Error) => {
                    this.message = e instanceof PurchaseError ? e.message : MESSAGES.unfinished;
                    this.deps.onFailed?.();
                },
            )
            .finally(() => {
                clearInterval(this.watchTimer);
                this.busy = "";
                this.deps.onChange();
            });
    }

    /** Stop waiting: ends the wait, keeps what is in flight. */
    stop(): void {
        this.abort?.abort();
    }

    /** I did not pay: forgets a payment the provider never confirmed. */
    didNotPay(): void {
        if (!mayDisownFunds(this.stored)) return;
        this.deps.pending.set(undefined);
        this.abort?.abort();
        if (!this.busy) {
            this.message = MESSAGES.noPayment;
            this.deps.onFailed?.();
            this.deps.onChange();
        }
    }

    /** Called once the screen knows the price: carries on a purchase or a join a reload cut short. */
    resume(price: bigint): void {
        if (this.resumed) return;
        this.resumed = true;
        if (this.paid) {
            if (Date.now() - this.deps.paidAt.get() < this.opts.joinMs) this.join(false);
            return;
        }
        const p = this.stored;
        if (p) this.buy(p.agreed ? BigInt(p.agreed) : price);
    }

    /** Asks the server for the character until it has it or the window passes. */
    private join(fresh: boolean): void {
        if (fresh) this.deps.paidAt.set(Date.now());
        this.cancelJoin();
        const until = this.deps.paidAt.get() + this.opts.joinMs;
        this.joining = true;
        this.message = "";
        const tick = () => {
            if (Date.now() >= until) {
                this.cancelJoin();
                if (this.deps.login.waiting()) this.message = JOIN_GAVE_UP;
                return this.deps.onChange();
            }
            if (this.deps.login.waiting()) this.deps.login.submit();
        };
        tick();
        if (this.joining) this.joinTimer = setInterval(tick, this.opts.retryMs);
        this.deps.onChange();
    }

    private cancelJoin(): void {
        clearInterval(this.joinTimer);
        this.joinTimer = undefined;
        this.joining = false;
    }

    /** The player chose something else: a guest, another character. */
    leave(): void {
        this.cancelJoin();
        this.message = "";
    }

    /** Logged out: this visit's payment belongs to that sign-in. */
    forget(): void {
        this.leave();
        this.paid = false;
        this.deps.paidAt.set(0);
    }

    dispose(): void {
        this.cancelJoin();
        clearInterval(this.watchTimer);
    }
}
