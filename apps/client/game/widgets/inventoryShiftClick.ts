import { INVENTORY_GROUP } from "../../common/gamemode/ClientIds";
import { getShiftClickActionIndex } from "../../ui/menu/MenuEngine";

/** Inventory script 6007 reserves operations 1/5/10 for Shift/Use/Examine. */
const INVENTORY_ITEM_OPERATIONS = [2, 3, 4, 6, 7];

export function resolveInventoryShiftClick<T extends { opIndex?: number }>(
    entries: readonly T[],
    groupId: number,
    itemId: number | undefined,
    shiftHeld: boolean,
    enabled: boolean,
    hasSelection: boolean,
    loadItem: (id: number) => unknown,
): T | undefined {
    if (groupId !== INVENTORY_GROUP || !itemId || itemId < 0 || !shiftHeld || !enabled || hasSelection) {
        return undefined;
    }
    let index: number;
    try {
        index = getShiftClickActionIndex(loadItem(itemId));
    } catch {
        return undefined;
    }
    if (index < 0 || index >= INVENTORY_ITEM_OPERATIONS.length) return undefined;
    return entries.find((entry) => entry.opIndex === INVENTORY_ITEM_OPERATIONS[index]);
}
