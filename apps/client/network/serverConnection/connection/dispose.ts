import { resetIntents } from "../intents";
import { WS_GLOBAL_KEY } from "../constants";
import { clearCachedSessionState } from "../domain/session";
import { endReconnect } from "../reconnect";
import { state } from "../state";

export function disposeServerConnection(reason: string = "hmr refresh"): void {
    const socket = state.socket;
    // Detach before close: browsers may deliver queued events until close completes.
    state.socket = null;
    resetIntents();
    state.playerSyncContext = null;
    state.playerUpdateDecoder = null;
    endReconnect();
    state.suppressReconnect = true;
    try {
        if (
            socket &&
            (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
        ) {
            try {
                socket.close(1000, reason);
            } catch {}
        }
    } finally {
        try {
            const g: any = (typeof window !== "undefined" ? window : globalThis) as any;
            if (g[WS_GLOBAL_KEY] === socket) g[WS_GLOBAL_KEY] = null;
        } catch {}
        clearCachedSessionState();
    }
}
