// Coming back from a dropped connection (a deploy's restart, a network blip): retry the socket
// with backoff for a window, log back in paced under the server's login limit, and reload first
// when a deploy replaced the client.
import {
    LOGIN_ALREADY_LOGGED_IN,
    LOGIN_CLIENT_OUTDATED,
    LOGIN_FAILED,
    LOGIN_INVALID_CREDENTIALS,
    LOGIN_SERVER_UPDATING,
    LOGIN_TOO_MANY_ATTEMPTS,
} from "@runic/protocol/wire";
import { characterNoun } from "../../config/gameConfig";
import { existingGuestKey } from "../guestKey";
import { lastLogin } from "../lastLogin";
import { getIdentityToken, walletSession } from "../walletIdentity";
import { send } from "./connection/send";
import { notify, state } from "./state";
import type { ReplyPayload } from "./types";

/** How long a dropped session keeps trying: a deploy's restart with room to spare. */
export const RECONNECT_WINDOW_MS = 3 * 60_000;
const FIRST_DELAY_MS = 250;
const MAX_DELAY_MS = 4_000;
/** The server takes 5 logins per address a minute (kit-server net.rs); one is left for the player. */
export const LOGINS_PER_MINUTE = 4;
const MINUTE_MS = 60_000;
/** A refused login asks again on the same socket after this long. */
export const LOGIN_RETRY_MS = 5_000;

/** The wait before socket attempt `attempt` (0-based): doubling from 250 ms, capped at 4 s. */
export function reconnectDelayMs(attempt: number): number {
    return Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** attempt);
}

/** How long until another login keeps this client within LOGINS_PER_MINUTE. */
export function loginWaitMs(sentAt: readonly number[], now: number): number {
    const recent = sentAt.filter((t) => now - t < MINUTE_MS);
    if (recent.length < LOGINS_PER_MINUTE) return 0;
    return recent[recent.length - LOGINS_PER_MINUTE] + MINUTE_MS - now;
}

/**
 * What a reconnect does with a refused login: ask again, reload for a new client, or stop and
 * show the reply. A refused session token is retried once by signing in again.
 */
export function loginOutcome(code: number | undefined, withToken: boolean): "retry" | "reload" | "final" {
    switch (code) {
        case LOGIN_CLIENT_OUTDATED:
            return "reload";
        case LOGIN_SERVER_UPDATING:
        case LOGIN_ALREADY_LOGGED_IN:
        case LOGIN_TOO_MANY_ATTEMPTS:
        case LOGIN_FAILED:
            return "retry";
        case LOGIN_INVALID_CREDENTIALS:
            return withToken ? "retry" : "final";
        default:
            return "final";
    }
}

/** The server refuses these before it spends the session token, so the token is still good. */
function tokenKept(code: number | undefined): boolean {
    return code === LOGIN_SERVER_UPDATING || code === LOGIN_TOO_MANY_ATTEMPTS;
}

/** The page's entry script; Vite names it by content hash, so it names the build. */
export function entryScript(html: string): string | undefined {
    return /<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/.exec(html)?.[1];
}

/** Whether the served page names a different build from the one running. */
export function buildChanged(loaded: string | null | undefined, servedHtml: string): boolean {
    const served = entryScript(servedHtml);
    return !!loaded && !!served && served !== loaded;
}

async function newBuildServed(): Promise<boolean> {
    if (typeof document === "undefined" || typeof location === "undefined") return false;
    const loaded = document.querySelector('script[type="module"][src]')?.getAttribute("src");
    try {
        const res = await fetch(location.pathname, { cache: "no-store" });
        return res.ok && buildChanged(loaded, await res.text());
    } catch {
        return false;
    }
}

export type ReconnectStatus = "none" | "retrying" | "gave-up";

export function reconnectStatus(): ReconnectStatus {
    if (state.reconnectGaveUp) return "gave-up";
    return state.reconnectStartedAt ? "retrying" : "none";
}

/** Stops retrying: back in, stopped by the player, or a final reply. */
export function endReconnect(): void {
    if (state.reconnectTimer) clearTimeout(state.reconnectTimer);
    if (state.loginTimer) clearTimeout(state.loginTimer);
    state.reconnectTimer = null;
    state.loginTimer = null;
    state.reconnectStartedAt = 0;
    state.reconnectAttempts = 0;
    state.reconnectGaveUp = false;
}

function giveUp(): void {
    endReconnect();
    state.reconnectGaveUp = true;
    // Detached first, so its close is not another drop.
    const socket = state.socket;
    state.socket = null;
    try {
        socket?.close(1000, "gave up");
    } catch {}
    console.log("[ws] reconnection failed");
    notify(state.reconnectFailedListeners, "[ws] reconnect failed");
}

/** After an unexpected close: the next socket attempt, or giving up once the window has passed. */
export function scheduleReconnect(connect: (url: string) => void, now = Date.now()): void {
    if (state.reconnectTimer) return;
    if (!state.reconnectStartedAt) state.reconnectStartedAt = now;
    if (now - state.reconnectStartedAt >= RECONNECT_WINDOW_MS) return giveUp();
    const delay = reconnectDelayMs(state.reconnectAttempts++);
    console.log(`[ws] reconnecting in ${delay}ms...`);
    state.reconnectTimer = setTimeout(() => {
        state.reconnectTimer = null;
        connect(state.lastUrl);
    }, delay);
}

/** A reconnect's socket is open: reload if a deploy replaced the client, else log back in. */
export async function resumeSession(ws: WebSocket): Promise<void> {
    if (await newBuildServed()) {
        endReconnect();
        location.reload();
        return;
    }
    sendResumeLogin(ws);
}

function sendResumeLogin(ws: WebSocket, wait = 0): void {
    if (state.loginTimer) clearTimeout(state.loginTimer);
    state.loginTimer = null;
    if (state.socket !== ws || !state.reconnectStartedAt) return;
    const now = Date.now();
    if (now - state.reconnectStartedAt >= RECONNECT_WINDOW_MS) return giveUp();
    wait = Math.max(wait, loginWaitMs(state.loginSentAt, now));
    if (wait > 0) {
        state.loginTimer = setTimeout(() => sendResumeLogin(ws), wait);
        return;
    }
    if (ws.readyState !== WebSocket.OPEN) return;
    state.loginSentAt = [...state.loginSentAt.filter((t) => now - t < MINUTE_MS), now];
    const username = state.sessionUsername ?? "";
    const revision = state.sessionRevision;
    state.resumeWithToken = state.sessionToken !== null;
    if (state.sessionToken) {
        send({ type: "login", payload: { username, identityToken: "", revision, sessionToken: state.sessionToken, create: false } });
        return;
    }
    // The token is spent: sign in again the way this session did, without asking the player.
    const guestKey = existingGuestKey();
    if (state.sessionGuest) {
        if (guestKey) send({ type: "login", payload: { username, identityToken: "", revision, guestKey, create: false } });
        else stopWith(`Your guest ${characterNoun} could not be found here. Play as a guest to start again.`);
        return;
    }
    if (state.sessionPassword || !walletSession().authenticated) return stopWith("Sign in again to keep playing.");
    getIdentityToken().then(
        (identityToken) => {
            if (state.socket !== ws || !state.reconnectStartedAt) return;
            const character = lastLogin()?.character;
            send({ type: "login", payload: { username, identityToken, revision, guestKey, character, create: false } });
        },
        () => stopWith("Sign in again to keep playing."),
    );
}

/** No way back in without the player: the login screen, saying why. */
function stopWith(error: string): void {
    endReconnect();
    state.resumable = false;
    notify(state.loginResponseListeners, "[ws] login response", {
        success: false,
        errorCode: LOGIN_INVALID_CREDENTIALS,
        error,
        characters: [],
    });
}

/** A reconnect's login reply. True when the reconnect handled it and the client must not see it. */
export function reconnectReply(reply: ReplyPayload<"login_response">): boolean {
    if (!state.reconnectStartedAt) return false;
    const outcome = reply.success ? "final" : loginOutcome(reply.errorCode, state.resumeWithToken);
    if (outcome === "final") {
        endReconnect();
        return false;
    }
    if (outcome === "reload") {
        endReconnect();
        location.reload();
        return true;
    }
    if (!tokenKept(reply.errorCode)) state.sessionToken = reply.sessionToken ?? null;
    console.log(`[ws] login refused (${reply.errorCode}), asking again`);
    const ws = state.socket;
    if (ws) sendResumeLogin(ws, reply.errorCode === LOGIN_TOO_MANY_ATTEMPTS ? MINUTE_MS : LOGIN_RETRY_MS);
    return true;
}
