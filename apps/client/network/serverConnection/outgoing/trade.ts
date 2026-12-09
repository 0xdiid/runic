import { pushIntent } from "../intents";

// Accept and decline are per screen on the server, so both screens send the same intent.
export function sendTradeOffer(slot: number, quantity: number): void {
    pushIntent({ kind: "trade", action: "offer", slot: slot | 0, amount: Math.floor(quantity) });
}
export function sendTradeRemove(slot: number, quantity: number): void {
    pushIntent({ kind: "trade", action: "remove", slot: slot | 0, amount: Math.floor(quantity) });
}
export function sendTradeAccept(): void {
    pushIntent({ kind: "trade", action: "accept" });
}
export function sendTradeDecline(): void {
    pushIntent({ kind: "trade", action: "decline" });
}
