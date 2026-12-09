import { pushIntent } from "../intents";

/** A slot as the drag intent's u16; an unslotted (static) component is 65535, as IF_BUTTOND sent -1. */
const dragSlot = (slot: number) => (Number.isInteger(slot) && slot >= 0 && slot < 0xffff ? slot : 0xffff);

/** Widget drag-and-drop (bank, bank tabs, deposit box); the server reads the items itself. */
export function sendWidgetDrag(
    sourceWidgetId: number,
    sourceSlot: number,
    targetWidgetId: number,
    targetSlot: number,
): void {
    pushIntent({
        kind: "drag",
        widget: sourceWidgetId | 0,
        fromSlot: dragSlot(sourceSlot),
        toWidget: targetWidgetId | 0,
        toSlot: dragSlot(targetSlot),
    });
}

function int(v: number): number {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(-2147483648, Math.min(2147483647, Math.floor(n))) : 0;
}

type PromptKind = "count" | "name" | "text";
/** The id of the server prompt open per kind (its `prompt` message); 0 when none. */
const openPrompts: Record<PromptKind, number> = { count: 0, name: 0, text: 0 };

export function setOpenPrompt(kind: PromptKind, id: number): void {
    openPrompts[kind] = id | 0;
}

/** A reply names the prompt it answers, once; a client-side dialog after it sends 0. */
function takePrompt(kind: PromptKind): number {
    const id = openPrompts[kind];
    openPrompts[kind] = 0;
    return id;
}

export function sendResumeCountDialog(amount: number): void {
    pushIntent({ kind: "resume", prompt: takePrompt("count"), value: { kind: "count", value: int(amount) } });
}

export function sendResumeNameDialog(value: string): void {
    pushIntent({ kind: "resume", prompt: takePrompt("name"), value: { kind: "name", value: String(value ?? "") } });
}

export function sendResumeStringDialog(value: string): void {
    pushIntent({ kind: "resume", prompt: takePrompt("text"), value: { kind: "text", value: String(value ?? "") } });
}
