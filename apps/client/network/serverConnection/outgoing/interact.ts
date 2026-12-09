import { PLAYER_OP_FOLLOW, PLAYER_OP_TRADE } from "@runic/protocol/wire";
import { clientSink } from "../clientSink";
import { pushIntent } from "../intents";

/** `run` for a click: ctrl inverts the run toggle, ctrl+shift always runs. */
export function clickRun(modifierFlags: number, runToggle: boolean): boolean | undefined {
    if ((modifierFlags & 3) === 3) return true;
    if ((modifierFlags & 1) !== 0) return !runToggle;
    return undefined;
}

export function opRun(modifierFlags: number): boolean | undefined {
    return clickRun(modifierFlags | 0, clientSink()?.runToggled() ?? false);
}

export function sendInteractFollow(targetId: number, mode: "follow" | "trade" = "follow"): void {
    sendPlayerOption(targetId, mode === "trade" ? PLAYER_OP_TRADE : PLAYER_OP_FOLLOW);
}

/** A player op (1..8) picked from a menu or a CS2 chatbox action. */
export function sendPlayerOption(targetId: number, option: number, modifierFlags: number = 0): void {
    const id = targetId | 0;
    const op = option | 0;
    if (id < 0 || op < 1 || op > 8) return;
    pushIntent({ kind: "op", target: { kind: "player", id }, op, run: opRun(modifierFlags) });
}

export function sendNpcOption(npcId: number, opNum: number, modifierFlags: number = 0): void {
    const op = opNum | 0;
    if (npcId == null || op < 1 || op > 5) return;
    pushIntent({ kind: "op", target: { kind: "npc", id: npcId | 0 }, op, run: opRun(modifierFlags) });
}

export function sendLocOption(locId: number, x: number, y: number, opNum: number, modifierFlags: number = 0, sourceKey?: string): void {
    const op = opNum | 0;
    if (op < 1 || op > 5) return;
    pushIntent({
        kind: "op",
        target: { kind: "loc", id: locId | 0, x: x | 0, y: y | 0, ...(sourceKey === undefined ? {} : {sourceKey}) },
        op,
        run: opRun(modifierFlags),
    });
}

export function sendWalkTo(x: number, y: number, modifierFlags: number = 0): void {
    pushIntent({ kind: "move", x: x | 0, y: y | 0, run: opRun(modifierFlags) });
}
