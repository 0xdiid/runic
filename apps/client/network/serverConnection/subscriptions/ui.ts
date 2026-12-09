import { cloneRunEnergyState, notify, state, type HandshakePayload } from "../state";
import { cloneTradeState } from "../domain/defaults";
import { cloneGroundItemsPayload } from "../utils/groundItems";
import type {
    BankServerUpdate,
    ChatMessageEvent,
    GroundItemsServerPayload,
    FriendsChatSnapshot,
    InventoryServerUpdate,
    NotificationEvent,
    ReplyPayload,
    RunEnergyState,
    TradeWindowState,
} from "../types";
import type { SkillsUpdateEvent } from "../types/sync";
import type { WidgetServerPayload } from "../types/widgets";
import type { AnimSet, CombatState } from "@runic/protocol/wire";

export function subscribeAnim(cb: (anim: AnimSet) => void): () => void {
    state.animListeners.add(cb);
    if (state.lastAnim) notify([cb], "anim", state.lastAnim);
    return () => state.animListeners.delete(cb);
}

export function subscribeWelcome(cb: (info: ReplyPayload<"welcome">) => void): () => void {
    state.welcomeListeners.add(cb);
    if (state.lastWelcome) notify([cb], "[ws] welcome", state.lastWelcome);
    return () => state.welcomeListeners.delete(cb);
}

export function subscribeHandshake(
    cb: (info: HandshakePayload, replay?: boolean) => void,
): () => void {
    state.handshakeListeners.add(cb);
    if (state.lastHandshake) notify([cb], "handshake", state.lastHandshake, true);
    return () => state.handshakeListeners.delete(cb);
}

export function subscribeInventory(cb: (update: InventoryServerUpdate) => void): () => void {
    state.inventoryListeners.add(cb);
    if (state.lastInventorySnapshot) {
        notify([cb], "inventory", {
            kind: "snapshot",
            slots: state.lastInventorySnapshot.map((slot) => ({ ...slot })),
        });
    }
    return () => state.inventoryListeners.delete(cb);
}

export function subscribeBank(cb: (update: BankServerUpdate) => void): () => void {
    state.bankListeners.add(cb);
    if (state.lastBankState) {
        notify([cb], "bank", {
            kind: "snapshot",
            capacity: state.lastBankState.capacity,
            slots: state.lastBankState.slots.map((slot) => ({ ...slot })),
        });
    }
    return () => state.bankListeners.delete(cb);
}

export function subscribeTrade(cb: (state: TradeWindowState) => void): () => void {
    state.tradeListeners.add(cb);
    notify([cb], "trade", cloneTradeState(state.lastTradeState));
    return () => state.tradeListeners.delete(cb);
}

export function subscribeGroundItems(cb: (payload: GroundItemsServerPayload) => void): () => void {
    state.groundItemListeners.add(cb);
    if (state.lastGroundItems) notify([cb], "ground item", cloneGroundItemsPayload(state.lastGroundItems));
    return () => state.groundItemListeners.delete(cb);
}

export function subscribeChatMessages(cb: (msg: ChatMessageEvent) => void): () => void {
    state.chatMessageListeners.add(cb);
    return () => state.chatMessageListeners.delete(cb);
}

export function subscribeFriendsChat(cb: (snapshot: FriendsChatSnapshot) => void): () => void {
    state.friendsChatListeners.add(cb);
    if (state.lastFriendsChat) notify([cb], "friends chat", state.lastFriendsChat);
    return () => state.friendsChatListeners.delete(cb);
}

export function subscribeNotifications(cb: (event: NotificationEvent) => void): () => void {
    state.notificationListeners.add(cb);
    return () => state.notificationListeners.delete(cb);
}

export function subscribeSkills(cb: (update: SkillsUpdateEvent) => void): () => void {
    state.skillsListeners.add(cb);
    if (state.lastSkillsState) {
        notify([cb], "skills", {
            kind: "snapshot",
            totalLevel: state.lastSkillsState.totalLevel,
            combatLevel: state.lastSkillsState.combatLevel,
            skills: Array.from(state.lastSkillsState.byId.values()).map((entry) => ({ ...entry })),
        });
    }
    return () => state.skillsListeners.delete(cb);
}

export function subscribeCombat(cb: (payload: CombatState) => void): () => void {
    return state.combatStateStore.subscribe(cb);
}

export function subscribeRunEnergy(cb: (state: RunEnergyState) => void): () => void {
    state.runEnergyListeners.add(cb);
    if (state.lastRunEnergyState) notify([cb], "run energy", cloneRunEnergyState(state.lastRunEnergyState));
    return () => state.runEnergyListeners.delete(cb);
}

export function subscribeWidgetEvents(cb: (payload: WidgetServerPayload) => void): () => void {
    state.widgetListeners.add(cb);
    return () => state.widgetListeners.delete(cb);
}
