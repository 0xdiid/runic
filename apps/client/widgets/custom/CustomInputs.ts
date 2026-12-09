import { UI_TEXT_MAX_CHARS } from "@runic/protocol/wire";
import { pushIntent } from "../../network/serverConnection/intents";
import type { ClientModule, KeyEvent } from "../../game/modules/ClientModule";
import { OSRS_KEY_BACKSPACE, OSRS_KEY_ENTER, OSRS_KEY_ESCAPE } from "../../game/InputManager";
import { markWidgetInteractionDirty } from "../WidgetInteraction";
import type { WidgetManager } from "../WidgetManager";
import type { WidgetNode } from "../WidgetNode";

/** What a custom group's input node keeps on its widget (`schema.ts` sets it). */
export type InputField = { placeholder: string; maxLength: number };

/** One typed key's edit to a text field: Backspace trims, printable ASCII appends up to `max`. */
export function editTextKey(text: string, key: KeyEvent, max: number): string {
    if (key.keyTyped === OSRS_KEY_BACKSPACE) return text.slice(0, -1);
    if (key.keyPressed <= 0 || text.length >= max) return text;
    const char = String.fromCharCode(key.keyPressed);
    return /^[ -~]$/.test(char) ? text + char : text;
}

/**
 * Custom groups' text fields: a click focuses one, keys edit it, Enter sends `ui_text` and Escape
 * or a click elsewhere drops focus. Core client behaviour, always enabled.
 */
export function createCustomInputModule(getWidgetManager: () => WidgetManager | undefined): ClientModule {
    let focused: number | undefined;
    const texts = new Map<number, string>();
    const widget = (uid: number) => getWidgetManager()?.getWidgetByUid(uid) as (WidgetNode & { inputField?: InputField }) | undefined;
    const render = (uid: number) => {
        const w = widget(uid);
        if (!w?.inputField) return;
        const text = texts.get(uid) ?? "";
        w.text = uid === focused ? `${text}*` : text || w.inputField.placeholder;
        markWidgetInteractionDirty(w);
        getWidgetManager()?.invalidateWidgetRender(w);
    };
    const focus = (uid: number | undefined) => {
        const was = focused;
        focused = uid;
        if (was !== undefined) render(was);
        if (uid !== undefined) render(uid);
    };
    return {
        name: "custom-inputs",
        handleWidgetClick(groupId, childId) {
            const uid = ((groupId & 0xffff) << 16) | (childId & 0xffff);
            if (widget(uid)?.inputField) {
                focus(uid);
                return true;
            }
            if (focused !== undefined) focus(undefined);
            return false;
        },
        handleKeyEvents(keyEvents: KeyEvent[]) {
            if (focused === undefined) return false;
            const uid = focused;
            const field = widget(uid)?.inputField;
            if (!field) {
                focused = undefined;
                return false;
            }
            const max = Math.min(field.maxLength, UI_TEXT_MAX_CHARS);
            let text = texts.get(uid) ?? "";
            for (const key of keyEvents) {
                if (key.keyTyped === OSRS_KEY_ESCAPE) {
                    focus(undefined);
                    return true;
                }
                if (key.keyTyped === OSRS_KEY_ENTER) {
                    pushIntent({ kind: "ui_text", widget: uid, text });
                    continue;
                }
                text = editTextKey(text, key, max);
            }
            texts.set(uid, text);
            render(uid);
            return true;
        },
        isTextInputFocused: () => focused !== undefined,
        onInterfaceClosed(groupId) {
            for (const uid of [...texts.keys()]) if (uid >>> 16 === groupId) texts.delete(uid);
            if (focused !== undefined && focused >>> 16 === groupId) focused = undefined;
        },
    };
}
