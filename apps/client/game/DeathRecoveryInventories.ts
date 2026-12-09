import { DEATH_RECOVERY_SLOTS, INV_DEATH_RECOVERY } from "../common/gamemode/ClientIds";
import { Inventory } from "../rs/inventory/Inventory";

/** The account containers the death recovery interfaces read (OSRS: gravestone, Death's Office). */
export function createDeathRecoveryInventories(): Map<number, Inventory> {
    return new Map(INV_DEATH_RECOVERY.map((id) => [id, new Inventory(DEATH_RECOVERY_SLOTS)]));
}
