import { state } from "../state";

export function isServerConnected(): boolean {
    return !!state.socket && state.socket.readyState === WebSocket.OPEN;
}

export function setServerUrl(url: string): void {
    state.lastUrl = url;
}
