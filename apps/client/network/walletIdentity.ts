/**
 * Sign-in with a browser wallet and no third party: the player signs an EIP-4361 message, and the
 * message with its signature is the identity token the server checks (kit-server auth.rs) and the
 * studio takes as a bearer. It is kept until it expires, so a return visit asks for no signature.
 */
import {
  type Address,
  createWalletClient,
  custom,
  type EIP1193Provider,
  getAddress,
  type Hex,
  toHex,
} from "viem";
import { createSiweMessage, generateSiweNonce } from "viem/siwe";

import {
  readLocalStorageJson,
  removeLocalStorageItem,
  writeLocalStorageItem,
} from "../common/utils/localStorage";
import {
  CHAIN,
  PurchaseError,
  registerPurchaseWallet,
} from "./characterPurchase";

const STORAGE_KEY = "runic.walletSignIn";
/** How long one signature keeps a browser signed in; the server refuses a longer one. */
export const SIGN_IN_DAYS = 7;
/** A token this close to expiry may lapse on its way to the server. */
const EXPIRY_MARGIN_MS = 60_000;

export const NO_WALLET =
  "No wallet was found. Install a browser wallet such as MetaMask, or open this page in your wallet app's browser.";

export type BrowserWallet = {
  id: string;
  name: string;
  provider: EIP1193Provider;
};

/** A finished sign-in. `wallet` is the BrowserWallet it was signed with. */
export type SignIn = {
  address: Address;
  wallet: string;
  message: string;
  signature: Hex;
  expires: number;
};

const announced = new Map<string, BrowserWallet>();
let chosen: string | undefined;

if (
  typeof window !== "undefined" &&
  typeof window.addEventListener === "function"
) {
  // EIP-6963: each installed wallet announces itself, so several can sit side by side.
  window.addEventListener("eip6963:announceProvider", (e) => {
    const { info, provider } = (
      e as CustomEvent<{
        info: { rdns: string; name: string };
        provider: EIP1193Provider;
      }>
    ).detail;
    announced.set(info.rdns, { id: info.rdns, name: info.name, provider });
  });
  window.dispatchEvent(new Event("eip6963:requestProvider"));
}

/** The wallets this browser has; an older wallet that only sets `window.ethereum` is the one entry. */
export function browserWallets(): BrowserWallet[] {
  if (announced.size > 0) return [...announced.values()];
  const legacy = (globalThis as { ethereum?: EIP1193Provider }).ethereum;
  return legacy
    ? [{ id: "injected", name: "Browser wallet", provider: legacy }]
    : [];
}

/** The wallet the next sign-in uses, for a browser with several. */
export function chooseWallet(id: string): void {
  chosen = id;
}

export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** The message the wallet shows and signs. The server reads the address, domain and both times from it. */
export function signInMessage(
  address: Address,
  host: string,
  origin: string,
  now = new Date(),
): { message: string; expires: number } {
  const expires = now.getTime() + SIGN_IN_DAYS * 24 * 60 * 60 * 1000;
  const message = createSiweMessage({
    address,
    chainId: CHAIN.id,
    domain: host,
    uri: origin,
    version: "1",
    nonce: generateSiweNonce(),
    statement: "Sign in to play. This is free and sends no transaction.",
    issuedAt: now,
    expirationTime: new Date(expires),
  });
  return { message, expires };
}

/** The stored sign-in while it can still be sent. */
export function liveSignIn(
  s: SignIn | undefined,
  now = Date.now(),
): SignIn | undefined {
  return s &&
    typeof s.expires === "number" &&
    s.expires > now + EXPIRY_MARGIN_MS
    ? s
    : undefined;
}

const stored = () => liveSignIn(readLocalStorageJson<SignIn>(STORAGE_KEY));
/** Base64 so it also fits an Authorization header; the message is ASCII. */
const tokenOf = (s: SignIn) =>
  btoa(JSON.stringify({ message: s.message, signature: s.signature }));

const rejected = (e: unknown) => (e as { code?: number })?.code === 4001;

async function signIn(): Promise<SignIn> {
  const wallets = browserWallets();
  const wallet = wallets.find((w) => w.id === chosen) ?? wallets[0];
  if (!wallet) throw new Error(NO_WALLET);
  try {
    const [account] = (await wallet.provider.request({
      method: "eth_requestAccounts",
    })) as string[];
    const address = getAddress(account);
    const { message, expires } = signInMessage(
      address,
      window.location.host,
      window.location.origin,
    );
    const signature = (await wallet.provider.request({
      method: "personal_sign",
      params: [toHex(message), address],
    })) as Hex;
    const done: SignIn = {
      address,
      wallet: wallet.id,
      message,
      signature,
      expires,
    };
    writeLocalStorageItem(STORAGE_KEY, JSON.stringify(done));
    return done;
  } catch (e) {
    throw new Error(
      rejected(e)
        ? "Sign-in cancelled."
        : `Sign-in failed: ${(e as Error)?.message ?? e}`,
    );
  }
}

type IdentityTokenGetter = () => Promise<string>;
let override: IdentityTokenGetter | undefined;

/** Tests and harnesses stand in for the wallet. */
export function registerIdentityTokenGetter(
  next: IdentityTokenGetter | undefined,
): void {
  override = next;
}

/** The identity token, asking the wallet for a signature only when none is kept. */
export async function getIdentityToken(): Promise<string> {
  if (override) return override();
  return tokenOf(stored() ?? (await signIn()));
}

/** The sign-in as the login screen and the reconnect see it. */
export function walletSession(): { authenticated: boolean; who?: string } {
  const s = stored();
  return { authenticated: !!s, who: s && shortAddress(s.address) };
}

export function signOut(): void {
  removeLocalStorageItem(STORAGE_KEY);
}

// The purchase pays from the wallet the player signed in with: the server only knows that one.
registerPurchaseWallet(async () => {
  const s = stored();
  const wallet = s && browserWallets().find((w) => w.id === s.wallet);
  if (!s || !wallet)
    throw new PurchaseError(
      "Your wallet was not found. Unlock it, sign in again, then press Buy.",
    );
  const client = createWalletClient({
    account: s.address,
    chain: CHAIN,
    transport: custom(wallet.provider),
  });
  return {
    address: s.address,
    addFunds: async (amount) => {
      throw new PurchaseError(
        `Your wallet needs ${amount} more USDC on ${CHAIN.name}. Nothing was charged. Add it to ${shortAddress(s.address)}, then press Buy.`,
      );
    },
    send: async (to, data) => {
      const [current] = await client.requestAddresses();
      if (current.toLowerCase() !== s.address.toLowerCase()) {
        throw new PurchaseError(
          `Switch your wallet to ${shortAddress(s.address)}, the account you signed in with. Nothing was charged.`,
        );
      }
      await client.switchChain({ id: CHAIN.id }).catch((e) => {
        // 4902: the wallet has never heard of the chain.
        if ((e as { code?: number })?.code !== 4902) throw e;
        return client.addChain({ chain: CHAIN });
      });
      return client.sendTransaction({ to, data });
    },
    refresh: async () => {},
  };
});
