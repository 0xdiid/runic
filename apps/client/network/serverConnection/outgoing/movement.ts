import { pushIntent } from "../intents";

/** A client-owned setting (a transmit varp) the server keeps. */
export function sendVarpTransmit(varpId: number, value: number): void {
    pushIntent({ kind: "pref", varp: varpId | 0, value: value | 0 });
}
