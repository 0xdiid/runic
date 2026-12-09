import { formatBytes } from "../common/utils/BytesUtil";
import { GameState, LoginIndex } from "./login/GameState";
import type { LoginState } from "./login/LoginState";

type StatusState = Pick<LoginState, "downloadTotal" | "downloadCurrent" | "loadingText" |
    "loadingPercent" | "loginIndex" | "response0" | "response1" | "response2" | "response3">;

/** Plain text for the optional DOM status display, including canvas-only login errors. */
export function describePlayerStatus(state: GameState, login: StatusState, connected: boolean): string {
    switch (state) {
        case GameState.DOWNLOADING:
            return login.downloadTotal > 0
                ? `Downloading game files: ${formatBytes(login.downloadCurrent)} of ${formatBytes(login.downloadTotal)}`
                : "Preparing game download…";
        case GameState.LOADING: return `Loading game: ${login.loadingText || "Preparing assets"} (${login.loadingPercent}%)`;
        case GameState.CONNECTING: return "Connecting to server…";
        case GameState.LOADING_GAME: return "Loading your character and world…";
        case GameState.LOGGED_IN: return connected ? "Connected" : "Connection interrupted";
        case GameState.RECONNECTING:
        case GameState.CONNECTION_LOST: return "Connection lost. Reconnecting…";
        case GameState.PLEASE_WAIT: return "Please wait…";
        case GameState.ERROR: return "Unable to load the game. Reload to retry.";
        default: {
            if (login.loginIndex === LoginIndex.WELCOME) return "Ready to log in";
            const response = [login.response0, login.response1, login.response2, login.response3]
                .map(line => line.replace(/<br\s*\/?\s*>/gi, " ").replace(/<[^>]*>/g, "").trim())
                .filter(Boolean).join(" ");
            if (response) return response;
            if (login.loginIndex === LoginIndex.INVALID_CREDENTIALS) return "Login unsuccessful. Please try again.";
            if (login.loginIndex === LoginIndex.TRY_AGAIN) return "Unable to log in. Please try again.";
            return "Ready to log in";
        }
    }
}
