import type { WidgetNode } from "../../../widgets/WidgetNode";
import type { WidgetManager } from "../../../widgets/WidgetManager";
import type { WidgetInputControllerDeps, WidgetInputFrame } from "./widgetInputTypes";

/** Dispatch CS2 operation shortcuts even on frames without browser key events. */
export function processWidgetOperationKeys(
    deps: WidgetInputControllerDeps, frame: WidgetInputFrame, manager: WidgetManager,
): void {
    const vm = deps.getCs2Vm();
    if (vm.operationKeyMode === 1) return;
    const cycle = deps.getTransmitCycles().cycleCntr;
    const seen = new Set<WidgetNode>();
    const widgets: WidgetNode[] = [];
    const visit = (widget: WidgetNode | null) => {
        if (!widget || seen.has(widget)) return;
        seen.add(widget);
        if (widget.hidden || frame.visibleMap.get(widget.uid) === false) return;
        if (widget.hasKeyBindings && widget.opKeys) widgets.push(widget);
        for (const child of frame.getStaticChildren(widget.uid)) visit(child);
        for (const child of widget.children ?? []) visit(child);
    };
    for (const root of frame.allRoots) visit(root);
    for (const [uid, parent] of manager.interfaceParents) {
        if (!parent || manager.isEffectivelyHidden(uid)) continue;
        for (const root of manager.getAllGroupRoots(parent.group)) visit(root);
    }
    const held = (key: number) => frame.input.isKeyHeld(key);
    for (const widget of widgets) {
        if (vm.operationKeyMode === 2 && (widget.uid >>> 16) !== vm.operationKeyScopeId) continue;
        if (vm.operationKeyMode === 3 && widget.uid !== vm.operationKeyScopeId) continue;
        for (let slot = 0; slot < Math.min(11, widget.opKeys!.length); slot++) {
            const binding = widget.opKeys![slot];
            if (!binding) continue;
            if (widget.opKeyIgnoreHeld?.[slot]) {
                (widget.keyTimers ??= [])[slot] = Number.MAX_SAFE_INTEGER;
                widget.opKeyIgnoreHeld[slot] = false;
            }
            let active = false;
            let fire = false;
            for (let i = 0; i < binding.keyChars.length; i++) {
                const key = binding.keyChars[i] & 255;
                if (!frame.input.wasKeyPressed(key) && !(widget.keyTimers && held(key))) continue;
                active = true;
                if ((widget.keyTimers?.[slot] ?? 0) > cycle) break;
                const mask = binding.keyCodes[i] ?? 0;
                if (((mask & 8) === 0 || (!held(86) && !held(82) && !held(81))) &&
                    ((mask & 2) === 0 || held(86)) && ((mask & 1) === 0 || held(82)) &&
                    ((mask & 4) === 0 || held(81))) {
                    fire = true;
                    break;
                }
            }
            if (fire) {
                const previous = widget.keyTimers?.[slot] ?? 0;
                const rate = widget.opKeyRates?.[slot]?.rate ?? 0;
                const initialDelay = widget.opKeyRates?.[slot]?.initialDelay ?? 0;
                (widget.keyTimers ??= [])[slot] = rate > 0
                    ? cycle + rate + (previous === 0 ? initialDelay : 0)
                    : Number.MAX_SAFE_INTEGER;
                if (slot === 10) deps.getSpellSelection().selectWidgetShortcut(widget);
                else deps.handleWidgetAction({ widget, source: "keyboard", opIndex: slot + 1,
                    option: widget.actions?.[slot] ?? undefined, target: "" });
            } else if (!active && widget.keyTimers) widget.keyTimers[slot] = 0;
        }
    }
}
