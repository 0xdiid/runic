// The sign-in screen (spec §5 "Login"): a browser wallet signs an EIP-4361 message → `POST /auth/wallet` →
// session. A 403 means the wallet is not in rooms/admins.json.

import { useEffect, useState } from "react";
import { getAddress, toHex, type EIP1193Provider } from "viem";
import { createSiweMessage, generateSiweNonce } from "viem/siwe";

import { mark } from "@game/studio";

import { api, type Session } from "../api.ts";

type Wallet = { id: string; name: string; provider: EIP1193Provider };
type Outcome = { kind: "idle" } | { kind: "busy"; step: string } | { kind: "choose"; wallets: Wallet[] } | { kind: "not-admin"; message: string } | { kind: "error"; message: string };

/** The token is traded for a session cookie at once, so it need not live long. */
const TOKEN_MS = 10 * 60_000;

// EIP-6963: each installed wallet announces itself, so several can sit side by side.
const announced = new Map<string, Wallet>();
window.addEventListener("eip6963:announceProvider", (e) => {
    const { info, provider } = (e as CustomEvent<{ info: { rdns: string; name: string }; provider: EIP1193Provider }>).detail;
    announced.set(info.rdns, { id: info.rdns, name: info.name, provider });
});
window.dispatchEvent(new Event("eip6963:requestProvider"));

/** The wallets this browser has; an older wallet that only sets `window.ethereum` is the one entry. */
function browserWallets(): Wallet[] {
    if (announced.size > 0) return [...announced.values()];
    const legacy = (window as { ethereum?: EIP1193Provider }).ethereum;
    return legacy ? [{ id: "injected", name: "Browser wallet", provider: legacy }] : [];
}

/** The identity token the service checks (service/src/wallet.ts). */
async function signIn({ provider }: Wallet, chainId: number): Promise<string> {
    const [account] = await provider.request({ method: "eth_requestAccounts" });
    const address = getAddress(account);
    const now = new Date();
    const message = createSiweMessage({
        address,
        chainId,
        domain: location.host,
        uri: location.origin,
        version: "1",
        nonce: generateSiweNonce(),
        statement: "Sign in to the studio. This is free and sends no transaction.",
        issuedAt: now,
        expirationTime: new Date(now.getTime() + TOKEN_MS),
    });
    const signature = await provider.request({ method: "personal_sign", params: [toHex(message), address] });
    return btoa(JSON.stringify({ message, signature }));
}

export function Login({ onSession }: { onSession: (s: Session) => void }) {
    const [state, setState] = useState<Outcome>({ kind: "busy", step: "loading…" });
    const [chainId, setChainId] = useState<number>();
    useEffect(() => {
        api.authConfig()
            .then((c) => {
                setChainId(c.chainId);
                setState({ kind: "idle" });
            })
            .catch((e: Error) => setState({ kind: "error", message: `the studio service did not answer: ${e.message}` }));
    }, []);

    const use = async (wallet: Wallet) => {
        if (chainId === undefined) return;
        try {
            setState({ kind: "busy", step: "waiting for your wallet…" });
            const token = await signIn(wallet, chainId);
            setState({ kind: "busy", step: "verifying…" });
            onSession(await api.wallet(token));
        } catch (e) {
            const err = e as Error & { status?: number; code?: number };
            // 4001: the user said no in the wallet (EIP-1193)
            if (err.code === 4001) setState({ kind: "error", message: "You rejected the request in your wallet. Sign in again and approve it; signing is free and sends no transaction." });
            else if (err.status === 403) setState({ kind: "not-admin", message: err.message });
            else if (err.status === 401) setState({ kind: "error", message: `the service refused the sign-in: ${err.message}` });
            else setState({ kind: "error", message: err.message });
        }
    };
    const go = () => {
        const wallets = browserWallets();
        if (wallets.length === 0) setState({ kind: "error", message: "No wallet was found. Install a browser wallet such as MetaMask, or open this page in your wallet app's browser." });
        else if (wallets.length === 1) void use(wallets[0]);
        else setState({ kind: "choose", wallets });
    };

    return (
        <div className="gate" data-testid="login">
            <div className="gate-hero">
                {mark && <div className="gate-mark">{mark}</div>}
                <div className="gate-hello">
                    <b>{__GAME_TITLE__} studio</b>
                    <span>Build the world, then watch it live.</span>
                </div>
            </div>
            <div className="gate-card">
                <p>Sign in with your wallet. The studio checks it against the builders in <code>rooms/admins.json</code>.</p>
                {state.kind === "not-admin" && (
                    <div className="err" data-testid="login-not-admin">
                        Not an admin: {state.message}. Ask the registry owner to add your wallet to <code>rooms/admins.json</code>.
                    </div>
                )}
                {state.kind === "error" && <div className="err">{state.message}</div>}
                {state.kind === "choose" ? (
                    state.wallets.map((w) => (
                        <button key={w.id} className="gate-go" onClick={() => void use(w)} data-testid="sign-in-wallet">
                            {w.name}
                        </button>
                    ))
                ) : (
                    <button className="gate-go" disabled={chainId === undefined || state.kind === "busy"} onClick={go} data-testid="sign-in">
                        {state.kind === "busy" ? state.step : "Sign in with wallet"}
                    </button>
                )}
            </div>
        </div>
    );
}
