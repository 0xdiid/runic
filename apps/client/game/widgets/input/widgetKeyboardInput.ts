import { CHAT_INPUT_VARC } from "../../../common/gamemode/ClientIds";
import { OSRS_KEY_BACKSPACE, OSRS_KEY_ENTER, OSRS_KEY_ESCAPE } from "../../InputManager";
import { chatHistory } from "../../../rs/cs2/ChatHistory";
import type { ScriptEvent } from "../../../rs/cs2/Cs2Vm";
import { collectWidgetsWithKeyHandlers } from "../../../widgets/menu/utils";
import type { WidgetInputControllerDeps, WidgetInputFrame } from "./widgetInputTypes";
import type { WidgetManager } from "../../../widgets/WidgetManager";

export function processWidgetKeyboardInput(
    deps: WidgetInputControllerDeps,
    frame: WidgetInputFrame,
    widgetManager: WidgetManager,
): void {
    const { input, mx, my, allRoots, visibleMap, getStaticChildren } = frame;
    if (input.keyEvents.length > 0) {
        // When inputDialogType > 0, keyboard input is captured for the dialog
        // This is native text entry, independent of operation-key scope.
        const dialogActive = deps.getCs2Vm().inputDialogType > 0;
        const moduleHandled = !dialogActive && deps.getModules().handleKeyEvents(input.keyEvents);

        // The native dialog is only the trade Offer-X/Remove-X count; it accepts digits up to 12.
        if (dialogActive) {
            const vm = deps.getCs2Vm();
            const close = () => {
                vm.inputDialogType = 0;
                vm.inputDialogWidgetId = -1;
                vm.inputDialogString = "";
                deps.getVarManager().setVarcString(CHAT_INPUT_VARC, "");
            };
            for (const keyEvent of input.keyEvents) {
                // Keys after Enter or Escape in the same frame belong to no dialog.
                if (vm.inputDialogType === 0) break;
                if (keyEvent.keyTyped === OSRS_KEY_BACKSPACE) {
                    if (vm.inputDialogString.length > 0) {
                        vm.inputDialogString = vm.inputDialogString.slice(0, -1);
                        // The native chatbox input overlay reads VarC 335.
                        deps.getVarManager().setVarcString(CHAT_INPUT_VARC, vm.inputDialogString);
                    }
                } else if (keyEvent.keyTyped === OSRS_KEY_ESCAPE) {
                    close();
                    chatHistory.addMessage("game", "Input cancelled.");
                    deps.setPendingTradeQuantityAction(null);
                } else if (keyEvent.keyTyped === OSRS_KEY_ENTER) {
                    if (vm.inputDialogString.length > 0 && vm.onInputDialogComplete) {
                        vm.onInputDialogComplete("count", parseInt(vm.inputDialogString, 10) || 0);
                    } else {
                        chatHistory.addMessage("game", "No amount entered.");
                        deps.setPendingTradeQuantityAction(null);
                    }
                    close();
                } else if (keyEvent.keyPressed > 0) {
                    const char = String.fromCharCode(keyEvent.keyPressed);
                    if (/^\d$/.test(char) && vm.inputDialogString.length < 12) {
                        vm.inputDialogString += char;
                        deps.getVarManager().setVarcString(CHAT_INPUT_VARC, vm.inputDialogString);
                    }
                }
            }

            // The dialog above is the sole owner of these key events.
            // Do not forward them to widget onKey listeners as well: the
            // chatbox input script would append the same digit a second time.
            return;
        }

        if (moduleHandled) {
            return;
        }

        // Collect ALL widgets with onKey handlers from all roots.
        // Note: some widget trees can reference the same widget via multiple traversal paths
        // (e.g., legacy IF1 `children` plus parentUid-indexed children), so de-duplicate by uid.
        const keyWidgetsByUid = new Map<number, any>();
        for (const root of allRoots) {
            const keyWidgets = collectWidgetsWithKeyHandlers(
                root,
                visibleMap,
                getStaticChildren,
            );
            for (const w of keyWidgets) {
                const uid = (w?.uid ?? 0) | 0;
                if (uid !== 0) keyWidgetsByUid.set(uid, w);
            }
        }
        // Also dispatch keys to InterfaceParent-mounted sub-interfaces
        // (e.g., chatbox input handlers). Mounted interfaces are separate widget trees.
        for (const [containerUid, parent] of widgetManager.interfaceParents) {
            if (!parent) continue;
            // Skip if the container (or any ancestor) is hidden.
            if (widgetManager.isEffectivelyHidden(containerUid)) continue;
            // Root interface is already covered by allRoots.
            if ((parent.group | 0) === (widgetManager.rootInterface | 0)) continue;

            const subRoots = widgetManager.getAllGroupRoots(parent.group);
            for (const root of subRoots) {
                const keyWidgets = collectWidgetsWithKeyHandlers(
                    root,
                    visibleMap,
                    getStaticChildren,
                );
                for (const w of keyWidgets) {
                    const uid = (w?.uid ?? 0) | 0;
                    if (uid !== 0) keyWidgetsByUid.set(uid, w);
                }
            }
        }

        // Process all key events for all widgets with onKey handlers
        for (const keyEvent of input.keyEvents) {
            // Enter-to-type gate (desktop): Enter/Escape toggle chat typing mode and
            // are consumed; while locked, no keys are delivered to chatbox widgets.
            if (deps.getEnterToTypeChat().handleKeyEvent(keyEvent, dialogActive)) {
                continue;
            }
            const blockChatboxKeys = deps.getEnterToTypeChat().shouldBlockChatboxKeys(dialogActive);
            for (const w of keyWidgetsByUid.values()) {
                if (blockChatboxKeys && deps.getEnterToTypeChat().isChatboxGroupUid((w?.uid ?? 0) | 0)) {
                    continue;
                }
                const keyCtx: Partial<ScriptEvent> = {
                    mouseX: mx - (w._absX ?? w.x ?? 0),
                    mouseY: my - (w._absY ?? w.y ?? 0),
                    keyTyped: keyEvent.keyTyped,
                    keyPressed: keyEvent.keyPressed,
                };
                if (w.eventHandlers?.onKey) {
                    deps.getCs2Vm().invokeEventHandler(w, "onKey", keyCtx);
                } else if (w.onKey) {
                    deps.executeScriptListener(w, w.onKey, keyCtx);
                }
            }
            // Enter while typing sends the message (handled by the chatbox scripts
            // above); re-lock so movement keys are captured again (RuneLite behavior).
            if (
                !dialogActive &&
                deps.getEnterToTypeChat().isUnlocked &&
                deps.getEnterToTypeChat().isEnabled() &&
                !deps.getEnterToTypeChat().hasExternalKeyboardFocus() &&
                keyEvent.keyTyped === OSRS_KEY_ENTER
            ) {
                deps.getEnterToTypeChat().setUnlocked(false);
            }
        }
    }
}
