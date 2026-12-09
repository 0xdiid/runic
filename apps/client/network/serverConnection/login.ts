import * as deviceUtilModule from "../../common/utils/DeviceUtil";
import { initServerConnection } from "./connection/init";
import { send } from "./connection/send";
import { pushIntent } from "./intents";
import { endReconnect, reconnectStatus } from "./reconnect";
import { existingGuestKey, guestKey } from "../guestKey";
import { getIdentityToken } from "../walletIdentity";
import { state } from "./state";
import type { Payload, ReplyPayload } from "./types";

/** A character a player holding several can log in as. */
export type { CharacterChoice } from "@runic/protocol/wire";

export function subscribeLoginResponse(cb: (info: ReplyPayload<"login_response">) => void): () => void {
    state.loginResponseListeners.add(cb);
    return () => state.loginResponseListeners.delete(cb);
}

/**
 * Subscribe to logout response events from server.
 */
export function subscribeLogoutResponse(cb: (info: Payload<"logout_response">) => void): () => void {
    state.logoutResponseListeners.add(cb);
    return () => state.logoutResponseListeners.delete(cb);
}

/**
 * Sign in with a wallet (or as this browser's guest, or with a password), then send the login to
 * the server. `username` names a new account and may be empty for returning wallet players and
 * guests. A wallet sign-in also sends the guest key, so a new account claims the guest's
 * character. `character` is the token chosen by a player the server asked to choose. `password`
 * signs in to `username`'s account, or makes it when `create` is set; it is sent and not kept.
 * If the state.socket isn't open (e.g., after logout), this will reconnect first.
 * Rejects if the wallet sign-in fails or is cancelled.
 */
export async function sendLogin(
    username: string,
    revision: number = 0,
    guest = false,
    character?: number,
    password?: { password: string; create: boolean },
): Promise<void> {
    const attemptId = ++state.loginConnectAttemptId;
    const identityToken = guest || password ? "" : await getIdentityToken();
    const key = password ? undefined : guest ? guestKey() : existingGuestKey();
    if (attemptId !== state.loginConnectAttemptId) return;
    state.sessionUsername = username;
    state.sessionToken = null;
    state.sessionRevision = revision;
    state.sessionGuest = guest;
    state.sessionPassword = !!password;
    endReconnect();
    state.suppressReconnect = false;

    const sendLoginPayload = () => {
        send({
            type: "login",
            payload: { username, identityToken, revision, guestKey: key, character, password: password?.password, create: !!password?.create },
        });
    };

    const attachLoginOnOpen = (targetSocket: WebSocket) => {
        const sendLoginOnOpen = () => {
            targetSocket.removeEventListener("open", sendLoginOnOpen);
            if (attemptId !== state.loginConnectAttemptId) return;
            if (state.socket !== targetSocket || targetSocket.readyState !== WebSocket.OPEN) return;
            sendLoginPayload();
        };

        targetSocket.addEventListener("open", sendLoginOnOpen);
    };

    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
        // Not connected (after a logout, say): connect, and send the login once the socket opens.
        console.log("[ws] Socket not open, connecting before login...");
        initServerConnection(state.lastUrl);
        if (state.socket) attachLoginOnOpen(state.socket);
        return;
    }

    sendLoginPayload();
}

/**
 * Send logout request to server.
 * Server will check if player can logout (not in combat, etc.) and respond.
 * If approved, server saves player state and closes connection.
 * Use subscribeLogoutResponse to handle the server's response.
 * False when there is no connection to ask, so no response will come.
 */
export function sendLogout(): boolean {
    // A reconnecting socket has no player in the world to log out.
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN || reconnectStatus() !== "none") return false;
    pushIntent({ kind: "logout" });
    return true;
}

/**
 * Suppress reconnection after server-approved logout.
 * Called by the client when logout is confirmed.
 */
export function suppressReconnection(): void {
    // Clear session credentials - user logged out intentionally
    state.sessionUsername = null;
    state.sessionToken = null;
    state.loginConnectAttemptId++;
    state.suppressReconnect = true;
    state.resumable = false;
    endReconnect();
}

/** After a reconnect gave up: another window of attempts, for the player's "try again". */
export function retryReconnect(): void {
    if (!state.reconnectGaveUp) return;
    endReconnect();
    state.reconnectStartedAt = Date.now();
    initServerConnection(state.lastUrl);
}

/**
 * Send the handshake (after a successful login).
 */
export function sendHandshake(): void {
    if (!state.socket || state.socket.readyState !== WebSocket.OPEN) {
        console.warn("[ws] Cannot send handshake - state.socket not open");
        return;
    }
    const { isMobileMode } = deviceUtilModule;
    const clientType = isMobileMode ? 1 : 0;
    send({ type: "handshake", payload: { clientType } });
}
