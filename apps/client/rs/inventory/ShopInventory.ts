import { Inventory } from "./Inventory";

export function applyShopStock(
    inventory: Inventory,
    stock: ReadonlyArray<{ slot: number; itemId: number; quantity?: number }>,
): void {
    inventory.clear();
    for (const entry of stock) {
        // Never clamp an invalid index onto another item's legitimate slot.
        if (!Number.isInteger(entry.slot) || entry.slot < 0 || entry.slot >= inventory.capacity) continue;
        if (!Number.isInteger(entry.itemId) || entry.itemId <= 0) continue;
        const quantity = entry.quantity ?? 1;
        if (!Number.isInteger(quantity) || quantity < 0 || quantity > 2147483647) continue;
        inventory.setSlot(entry.slot, entry.itemId, quantity);
    }
}
