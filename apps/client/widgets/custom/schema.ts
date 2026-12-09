import type { WidgetSchemaGroup, WidgetSchemaNode } from "@runic/kit";
import type { WidgetNode } from "../WidgetNode";
import { UI_TEXT_MAX_CHARS } from "@runic/protocol/wire";

const TYPES = { layer: 0, rect: 3, text: 4, graphic: 5, item: 5, model: 6, input: 4 } as const;

/** One schema node as an IF3 widget: shared defaults, then what its kind sets. */
function expand(groupId: number, n: WidgetSchemaNode): WidgetNode {
    const uid = ((groupId & 0xffff) << 16) | (n.id & 0xffff);
    const [w, h] = [n.w ?? 0, n.h ?? 0];
    const widget: WidgetNode = {
        uid, id: uid, childIndex: -1, groupId, fileId: n.id, isIf3: true, contentType: 0,
        parentUid: n.parent === undefined ? -1 : ((groupId & 0xffff) << 16) | (n.parent & 0xffff),
        type: TYPES[n.kind],
        rawX: n.x ?? 0, rawY: n.y ?? 0, rawWidth: w, rawHeight: h,
        xPositionMode: n.xMode ?? 0, yPositionMode: n.yMode ?? 0, widthMode: n.wMode ?? 0, heightMode: n.hMode ?? 0,
        x: 0, y: 0, width: w, height: h, scrollX: 0, scrollY: 0, scrollWidth: 0, scrollHeight: 0,
        isHidden: n.hidden ?? false, hidden: n.hidden ?? false, cachedHidden: false,
        rootIndex: -1, cycle: -1, modelFrame: 0, modelFrameCycle: 0, aspectWidth: 1, aspectHeight: 1,
        itemId: -1, itemQuantity: 0,
    };
    if (n.ops?.length) {
        widget.actions = [...n.ops];
        widget.flags = n.ops.reduce((flags, _, i) => flags | (1 << (i + 1)), 0);
    }
    switch (n.kind) {
        case "layer":
            [widget.scrollWidth, widget.scrollHeight] = n.scroll ?? [0, 0];
            widget.noClickThrough = n.noClickThrough;
            break;
        case "rect":
            Object.assign(widget, { color: n.color, textColor: n.color, filled: n.filled ?? false, opacity: n.opacity ?? 0, mouseOverColor: n.hoverColor ?? n.color });
            break;
        case "text":
            Object.assign(widget, {
                text: n.text ?? "", fontId: n.font, textColor: n.color, textShadowed: n.shadow ?? false,
                xTextAlignment: n.align?.[0] ?? 0, yTextAlignment: n.align?.[1] ?? 0, lineHeight: n.lineHeight,
            });
            break;
        case "graphic":
            Object.assign(widget, { spriteId: n.sprite, spriteTiling: n.tiled ?? false });
            break;
        case "item":
            Object.assign(widget, {
                itemId: n.item ?? -1, itemQuantity: n.quantity ?? 0, itemQuantityMode: n.quantityMode ?? 0, text: "",
                borderType: n.outline ?? 0, graphicShadow: n.shadow ?? 0, shadowColor: n.shadow ?? 0,
            });
            break;
        case "input":
            Object.assign(widget, {
                text: n.text || n.placeholder || "", fontId: n.font, textColor: n.color, textShadowed: n.shadow ?? false,
                inputField: { placeholder: n.placeholder ?? "", maxLength: n.maxLength ?? UI_TEXT_MAX_CHARS },
            });
            // Clickable so a click can focus it; the click itself never reaches the server.
            if (!widget.actions?.length) {
                widget.actions = ["Select"];
                widget.flags = 1 << 1;
            }
            break;
        case "model": {
            const [rotationX, rotationY, rotationZ] = n.rotation ?? [0, 0, 0];
            Object.assign(widget, { modelId: n.model, modelType: 1, modelZoom: n.zoom ?? 100, rotationX, rotationY, rotationZ });
            break;
        }
    }
    return widget;
}

/** A shipped group as the widget loader takes it. */
export function expandWidgetGroup(group: WidgetSchemaGroup): { root: WidgetNode | undefined; widgets: Map<number, WidgetNode> } {
    const widgets = new Map<number, WidgetNode>();
    let root: WidgetNode | undefined;
    for (const n of group.nodes) {
        const widget = expand(group.groupId, n);
        widgets.set(widget.uid, widget);
        if (widget.parentUid === -1) root ??= widget;
    }
    return { root, widgets };
}
