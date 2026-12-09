import {clearItemContainers} from "./itemContainers";
import { state } from "../state";
import { createDefaultTradeState } from "./defaults";

/** Drop character snapshots without removing live subscribers or transport metadata. */
export function clearCachedSessionState(): void {
    clearItemContainers();
    state.lastHandshake = undefined;
    state.lastAnim = undefined;
    state.lastInventorySnapshot = undefined;
    state.lastBankState = undefined;
    state.lastSkillsState = undefined;
    state.lastGroundItems = undefined;
    state.lastFriendsChat = undefined;
    state.lastRunEnergyState = undefined;
    state.lastTradeState = createDefaultTradeState();
    state.combatStateStore.clearLatest();
}
