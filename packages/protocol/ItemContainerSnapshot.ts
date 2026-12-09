export type ItemContainerSnapshot = {
    containerId:number;
    capacity:number;
    slots:{slot:number;itemId:number;quantity:number}[];
};
/** Bounded full snapshots; omitted slots are empty. Reject ambiguous/overflowing data. */
export function copyItemContainerSnapshot(value: ItemContainerSnapshot): ItemContainerSnapshot {
    if (!value || !Number.isInteger(value.containerId) || value.containerId < 0 || value.containerId > 65535 ||
        !Number.isInteger(value.capacity) || value.capacity < 1 || value.capacity > 1024 ||
        !Array.isArray(value.slots) || value.slots.length > value.capacity) throw new RangeError("Invalid item container snapshot");
    const seen=new Set<number>();
    const slots=value.slots.map(entry=>{
        if (!entry || !Number.isInteger(entry.slot) || entry.slot < 0 || entry.slot >= value.capacity || seen.has(entry.slot) ||
            !Number.isInteger(entry.itemId) || entry.itemId < -1 || entry.itemId > 65534 ||
            !Number.isInteger(entry.quantity) || entry.quantity < 0 || entry.quantity > 2147483647 ||
            (entry.itemId === -1 ? entry.quantity !== 0 : entry.quantity === 0)) throw new RangeError("Invalid item container slot");
        seen.add(entry.slot);return {slot:entry.slot,itemId:entry.itemId,quantity:entry.quantity};
    });
    return {containerId:value.containerId,capacity:value.capacity,slots};
}
