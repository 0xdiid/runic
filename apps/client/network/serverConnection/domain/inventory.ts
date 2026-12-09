import type { InventoryServerUpdate } from "../types";
import { notify, state } from "../state";

export function emitInventory(update: InventoryServerUpdate): void {
    if (update.kind === "snapshot") {
        state.lastInventorySnapshot = update.slots.map((slot) => ({ ...slot }));
    } else if (update.kind === "slot") {
        if (!state.lastInventorySnapshot) state.lastInventorySnapshot = [];
        const idx = state.lastInventorySnapshot.findIndex(
            (s) => (s.slot | 0) === (update.slot.slot | 0),
        );
        if (idx >= 0) state.lastInventorySnapshot[idx] = { ...update.slot };
        else state.lastInventorySnapshot.push({ ...update.slot });
    }

    for (const listener of state.inventoryListeners) {
        if (update.kind === "snapshot") {
            notify([listener], "inventory", { kind: "snapshot", slots: update.slots.map((slot) => ({ ...slot })) });
        } else if (update.kind === "slot") {
            notify([listener], "inventory", { kind: "slot", slot: { ...update.slot } });
        }
    }
}
