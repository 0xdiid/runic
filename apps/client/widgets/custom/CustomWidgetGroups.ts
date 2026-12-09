import type { CustomWidgetGroup } from "@runic/protocol/wire";
import type { WidgetSchemaGroup } from "@runic/kit";
import type { WidgetNode } from "../WidgetNode";
import { expandWidgetGroup } from "./schema";

type WidgetGroupLoadResult = { root: WidgetNode | undefined; widgets: Map<number, WidgetNode> };

/** The pack's custom groups, from the server's `custom_widgets` on entry. */
const groups = new Map<number, WidgetSchemaGroup>();

/** Replaces the custom groups. The wire type is the kit schema with plain arrays for tuples. */
export function setCustomWidgetGroups(rows: readonly CustomWidgetGroup[]): void {
    groups.clear();
    for (const g of rows) groups.set(g.groupId | 0, g as unknown as WidgetSchemaGroup);
}

export function loadCustomWidgetGroup(groupId: number): WidgetGroupLoadResult | undefined {
    const group = groups.get(groupId | 0);
    return group && expandWidgetGroup(group);
}
