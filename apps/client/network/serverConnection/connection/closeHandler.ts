import { CLOSE_LOGOUT, CLOSE_REPLACED } from "@runic/protocol/wire";
import { resetIntents } from "../intents";
import { WS_GLOBAL_KEY } from "../constants";
import { scheduleReconnect } from "../reconnect";
import { notify, state } from "../state";

export function initSocketCloseHandler(ws: WebSocket, initConnection: (url: string) => void): void {
    ws.addEventListener("close", (evt: CloseEvent) => {
        if (state.socket !== ws) {
            return;
        }

        state.socket = null;
        const reasonPart = evt.reason ? `, reason=${evt.reason}` : "";
        // eslint-disable-next-line no-console
        console.log(`[ws] disconnected (code=${evt.code}, clean=${evt.wasClean}${reasonPart})`);
        resetIntents();
        state.lastSkillsState = undefined;
        state.playerSyncContext = null;
        state.playerUpdateDecoder = null;
        try {
            const g: any = (typeof window !== "undefined" ? window : globalThis) as any;
            if (g[WS_GLOBAL_KEY] === ws) g[WS_GLOBAL_KEY] = null;
            const isIntentionalClose =
                evt.wasClean &&
                (evt.reason === CLOSE_LOGOUT || evt.reason === "page unload" || evt.reason === CLOSE_REPLACED);
            // A logged-in session survives an unexpected close: the client waits while it reconnects.
            const willReconnect = state.resumable && !state.suppressReconnect && !isIntentionalClose;

            console.log(
                `[ws] reconnect check: resumable=${state.resumable}, suppress=${state.suppressReconnect}, intentional=${isIntentionalClose}, willReconnect=${willReconnect}`,
            );

            notify(state.disconnectListeners, "[ws] disconnect", {
                code: evt.code,
                reason: evt.reason || "",
                willReconnect,
            });
            if (willReconnect && !state.reconnectGaveUp) scheduleReconnect(initConnection);
        } catch (err) {
            console.error("[ws] close handling failed", err);
        }
    });
}
