// Client-side names for the wire's payloads (packages/protocol/wire.ts, generated from
// engine/kit-protocol), and the client state built from them.
import type {
    Bank,
    BankSlot,
    Downstream,
    GroundItems,
    GroundStack,
    Inventory,
    ItemSlot,
    ServerMessage,
    Skill,
    Skills,
    Trade,
} from "@runic/protocol/wire";

export type Payload<T extends ServerMessage["type"]> = Extract<ServerMessage, { type: T }>["payload"];
/** A session reply outside a frame: the connection's welcome or the login's answer. */
export type ReplyPayload<T extends Exclude<Downstream["type"], "frame">> = Extract<Downstream, { type: T }>["payload"];

export type InventorySlotMessage = ItemSlot;
export type InventoryServerUpdate = Inventory;
export type BankSlotMessage = BankSlot;
export type BankServerUpdate = Bank;
export type NpcInfoPayload = { loopCycle: number; large: boolean; packet: Uint8Array };
export type GroundItemStackMessage = GroundStack;
export type GroundItemsServerPayload = GroundItems;

export type GroundItemActionPayload = {
    stackId: number;
    tile: { x: number; y: number; level?: number };
    itemId: number;
    quantity?: number;
    /** 1-5 select the item's ground actions, 6 is Examine. */
    opNum: number;
};

export type TradeOfferEntryMessage = ItemSlot;

export type TradePartyViewState = {
    playerId?: number;
    name?: string;
    offers: TradeOfferEntryMessage[];
    accepted?: boolean;
    confirmAccepted?: boolean;
};

export type TradeWindowState = {
    open: boolean;
    sessionId?: string;
    stage: "offer" | "confirm";
    self?: TradePartyViewState;
    other?: TradePartyViewState;
    infoMessage?: string;
    requestFrom?: { playerId: number; name?: string } | undefined;
};

export type TradeServerPayload = Trade;

export type ChatMessageEvent = Payload<"chat">;

export type {
    FriendSnapshot,
    FriendsChatAction,
    FriendsChatMemberSnapshot,
    FriendsChatSnapshot,
    IgnoreSnapshot,
} from "../../../common/social/FriendsChat";

export type NotificationEvent = Payload<"notification">;

export type HitsplatServerPayload = {
    targetType: "player" | "npc";
    targetId: number;
    damage: number;
    style?: number;
    type2?: number;
    damage2?: number;
    delayCycles?: number;
    tick?: number;
};

export type SpotAnimationPayload = Payload<"spot">;

export type SkillEntryMessage = Skill;

export type SkillsServerPayload = Skills;

export type RunEnergyState = {
    percent: number;
    units: number;
    running: boolean;
    weight: number;
    stamina?: {
        ticks: number;
        msPerTick: number;
        multiplier: number;
        expiresAt: number;
    };
};
