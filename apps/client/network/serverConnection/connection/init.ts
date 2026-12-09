import { PlayerSyncContext } from "../../../game/sync/PlayerSyncContext";
import { PlayerUpdateDecoder } from "../../../game/sync/PlayerUpdateDecoder";
import { handleDownstream } from "../handlers/frame";
import { resetIntents } from "../intents";
import { DEFAULT_URL, WS_GLOBAL_KEY } from "../constants";
import { state } from "../state";
import { resumeSession } from "../reconnect";
import { initSocketCloseHandler } from "./closeHandler";

let unloadBound = false;

export function initServerConnection(url: string = DEFAULT_URL): void {
    state.lastUrl = url;
    // On HMR refresh, proactively close any previous live state.socket stored globally
    try {
        const g: any = (typeof window !== "undefined" ? window : globalThis) as any;
        const existing: WebSocket | null | undefined = g[WS_GLOBAL_KEY];
        if (
            existing &&
            (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)
        ) {
            try {
                existing.close(1000, "refresh");
            } catch {}
        }
    } catch {}

    if (
        state.socket &&
        (state.socket.readyState === WebSocket.OPEN || state.socket.readyState === WebSocket.CONNECTING)
    )
        return;

    try {
        state.playerSyncContext = new PlayerSyncContext();
        state.playerUpdateDecoder = new PlayerUpdateDecoder();
        state.socket = new WebSocket(url);
        const ws = state.socket;
        try {
            ws.binaryType = "arraybuffer";
        } catch {}

        ws.addEventListener("open", () => {
            if (state.socket !== ws) return;

            state.suppressReconnect = false;
            resetIntents();
            if (state.reconnectStartedAt) {
                console.log("[ws] Reconnected - attempting session resumption...");
                void resumeSession(ws);
            }
            // eslint-disable-next-line no-console
            console.log(`[ws] connected to ${url}`);
            // Track as global singleton so subsequent refreshes can close it before re-init
            try {
                const g: any = (typeof window !== "undefined" ? window : globalThis) as any;
                g[WS_GLOBAL_KEY] = ws;
            } catch {}
        });

        ws.addEventListener("message", (evt) => {
            if (state.socket !== ws) return;

            const raw = evt.data;
            if (!(raw instanceof ArrayBuffer)) return;
            try {
                handleDownstream(new Uint8Array(raw), () => state.socket === ws);
            } catch (e) {
                // eslint-disable-next-line no-console
                console.warn("[ws] parse error:", e);
            }
        });

        initSocketCloseHandler(ws, initServerConnection);

        ws.addEventListener("error", (e) => {
            if (state.socket !== ws) return;
            // eslint-disable-next-line no-console
            console.warn("[ws] error", e);
        });

        // Close gracefully before page reload/navigation
        try {
            if (typeof window !== "undefined") {
                const onBeforeUnload = () => {
                    state.suppressReconnect = true;
                    try {
                        state.socket?.close(1000, "page unload");
                    } catch {}
                };
                if (!unloadBound) {
                    window.addEventListener("beforeunload", onBeforeUnload);
                    unloadBound = true;
                }
            }
        } catch {}
    } catch (e) {
        // eslint-disable-next-line no-console
        console.warn("Failed to create WebSocket:", e);
        return;
    }
}
