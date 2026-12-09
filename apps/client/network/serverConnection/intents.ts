import type { CustomIntent, IntentFields, IntentSchema } from "@runic/kit";
import type { CustomValue, Intent } from "@runic/protocol/wire";
import { encodeUpstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";

import { state } from "./state";

let pending: Intent[] = [];
let scheduled = false;

/** Queues an intent; everything queued in the same task goes out as one envelope. */
export function pushIntent(intent: Intent): void {
    pending.push(intent);
    if (!scheduled) {
        scheduled = true;
        queueMicrotask(flushIntents);
    }
}

/** Queues a pack-declared intent (`defineIntent`) with its declared fields. */
export function pushCustomIntent<S extends IntentSchema>(intent: CustomIntent<S>, fields: IntentFields<S>): void {
    pushIntent({ kind: "custom", name: intent.name, fields: fields as unknown as Record<string, CustomValue> });
}

/** Sends the queued intents as one envelope targeting the next server tick. */
export function flushIntents(): void {
    scheduled = false;
    const intents = pending;
    pending = [];
    const socket = state.socket;
    if (intents.length === 0 || !socket || socket.readyState !== WebSocket.OPEN) return;
    state.envelopeSeq += 1;
    const bytes = encodeWith(encodeUpstream, {
        type: "envelope",
        payload: { targetTick: state.currentTick + 1, seq: state.envelopeSeq, intents },
    });
    socket.send(bytes as Uint8Array<ArrayBuffer>);
}

/** A new connection is a new session: drop anything queued for the old one. */
export function resetIntents(): void {
    pending = [];
    state.envelopeSeq = 0;
}
