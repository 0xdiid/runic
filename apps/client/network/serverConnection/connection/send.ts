import type { Upstream } from "@runic/protocol/wire";
import { encodeUpstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";

import { flushIntents } from "../intents";
import { state } from "../state";

/** A session message (hello, login, handshake); in-world input goes through `pushIntent`. */
export function send(msg: Exclude<Upstream, { type: "envelope" }>): void {
    const socket = state.socket;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    // Queued intents go first so a session change cannot overtake them.
    flushIntents();
    socket.send(encodeWith(encodeUpstream, msg) as Uint8Array<ArrayBuffer>);
}

