import { pushIntent } from "../intents";
import type { WidgetActionClientPayload } from "../types";

/** The player closed an interface. */
export function sendWidgetClose(): void {
    pushIntent({ kind: "close" });
}

/** Interface component op 1..10 (`subOpId` from an op submenu). */
export function sendWidgetAction(payload: WidgetActionClientPayload): void {
    const widget = Number(payload?.widgetId);
    const op = Math.floor(Number(payload?.opId ?? 1));
    if (!Number.isFinite(widget) || !(op >= 1 && op <= 10)) return;
    const int = (v: number | undefined) => (Number.isFinite(v) ? Math.floor(v as number) : undefined);
    const subOp = int(payload.subOpId);
    pushIntent({
        kind: "ui",
        widget: widget | 0,
        op,
        subOp: subOp !== undefined && subOp >= 1 ? subOp : undefined,
        slot: int(payload.slot),
        item: int(payload.itemId),
    });
}

/** CS2 `if_triggeroplocal`: the same interface op a click sends (`ui`), as the TS server mapped it. */
export function sendIfTriggerOpLocal(
    widgetUid: number,
    childIndex: number,
    itemId: number,
    opcodeParam: number,
): void {
    sendWidgetAction({
        widgetId: widgetUid,
        groupId: (widgetUid >>> 16) & 0xffff,
        childId: childIndex >= 0 ? childIndex : widgetUid & 0xffff,
        opId: opcodeParam,
        slot: childIndex >= 0 ? childIndex : undefined,
        itemId: itemId >= 0 ? itemId : undefined,
    });
}

