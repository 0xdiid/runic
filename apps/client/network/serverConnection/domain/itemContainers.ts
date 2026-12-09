import {copyItemContainerSnapshot,type ItemContainerSnapshot} from '@runic/protocol/ItemContainerSnapshot';
import type {Inventory} from '../../../rs/inventory/Inventory';
import {markInvTransmit} from '../../../game/TransmitCycles';
import {notify} from '../state';
const snapshots=new Map<number,ItemContainerSnapshot>();
const listeners=new Set<(snapshot:ItemContainerSnapshot)=>void>();
export function emitItemContainer(input:ItemContainerSnapshot):void {
    const snapshot=copyItemContainerSnapshot(input);
    snapshots.set(snapshot.containerId,snapshot);
    for(const listener of listeners) notify([listener],'item container',copyItemContainerSnapshot(snapshot));
}
export function subscribeItemContainers(listener:(snapshot:ItemContainerSnapshot)=>void):()=>void {
    listeners.add(listener);
    for(const snapshot of snapshots.values()) notify([listener],'item container',copyItemContainerSnapshot(snapshot));
    return ()=>{listeners.delete(listener);};
}
export function clearItemContainers():void {
    for(const snapshot of [...snapshots.values()]) emitItemContainer({...snapshot,slots:[]});
    snapshots.clear();
}
/** Only pre-registered cache inventories can be updated by this transport. */
export function applyItemContainerSnapshot(inventories:ReadonlyMap<number,Inventory>,input:ItemContainerSnapshot):boolean {
    const snapshot=copyItemContainerSnapshot(input),inventory=inventories.get(snapshot.containerId);
    if (!inventory || inventory.capacity !== snapshot.capacity) return false;
    inventory.setSnapshot(snapshot.slots);
    markInvTransmit(snapshot.containerId);
    return true;
}
