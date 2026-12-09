import type { AnimSet } from "@runic/protocol/wire";
import { PlayerSyncContext } from "../../game/sync/PlayerSyncContext";
import { PlayerUpdateDecoder } from "../../game/sync/PlayerUpdateDecoder";
import type { PlayerSyncFrame } from "../../game/sync/PlayerSyncTypes";
import type { ProjectileLaunch } from "../../common/projectiles/ProjectileLaunch";
import { CombatStateStore } from "../combat/CombatStateStore";
import { DEFAULT_SERVER_TICK_MS, DEFAULT_URL } from "./constants";
import { createDefaultTradeState } from "./domain/defaults";
import type {
    BankServerUpdate,
    ChatMessageEvent,
    GroundItemsServerPayload,
    FriendsChatSnapshot,
    InventoryServerUpdate,
    InventorySlotMessage,
    NpcInfoPayload,
    NotificationEvent,
    Payload,
    ReplyPayload,
    RunEnergyState,
    SkillEntryMessage,
    SpotAnimationPayload,
    TradeWindowState,
} from "./types";
import type { SkillsUpdateEvent } from "./types/sync";
import type {
    RebuildNormalPayload,
    RebuildRegionPayload,
    RebuildWorldEntityPayload,
    WorldEntityInfoPayload,
} from "./types/sync";
import type { WidgetServerPayload } from "./types/widgets";

export type HandshakePayload = Payload<"handshake">;

export type GroundItemsSnapshotPayload = Extract<GroundItemsServerPayload, { kind: "snapshot" }>;

export type InternalSkillsState = {
    totalLevel: number;
    combatLevel: number;
    byId: Map<number, SkillEntryMessage>;
};

export const state = {
    socket: null as WebSocket | null,
    lastUrl: DEFAULT_URL,
    reconnectTimer: null as ReturnType<typeof setTimeout> | null,
    reconnectAttempts: 0,
    /** When the current run of reconnect attempts began; 0 when not reconnecting. */
    reconnectStartedAt: 0,
    reconnectGaveUp: false,
    loginTimer: null as ReturnType<typeof setTimeout> | null,
    /** When this client's recent logins were sent, to stay under the server's limit. */
    loginSentAt: [] as number[],
    /** Whether the reconnect's last login offered the session token. */
    resumeWithToken: false,
    /** Logged in, so a drop reconnects; ended by logout and by a final login reply. */
    resumable: false,
    /** Set by logout, unload and dispose: the next close does not reconnect. */
    suppressReconnect: false,
    loginConnectAttemptId: 0,
    sessionUsername: null as string | null,
    /** Whether the session signed in as this browser's guest, to sign in the same way again. */
    sessionGuest: false,
    /** Whether the session signed in with a password, which is not kept to sign in with again. */
    sessionPassword: false,
    /** Single-use reconnect token from the last successful login; never the password. */
    sessionToken: null as string | null,
    sessionRevision: 0,
    currentTick: 0,
    /** Last envelope seq sent on this connection; restarts at 1 per socket. */
    envelopeSeq: 0,
    serverTickMs: DEFAULT_SERVER_TICK_MS,
    serverClockOffsetMs: 0,
    lastTickServerTimeMs: 0,
    lastTickLocalRecvMs: 0,
    clientCycleProvider: undefined as (() => number | undefined | null) | undefined,
    clientCycleFallbackStartMs: 0,
    clientCycleFallbackBaseCycle: 0,
    playerSyncContext: null as PlayerSyncContext | null,
    playerUpdateDecoder: null as PlayerUpdateDecoder | null,
    lastWelcome: undefined as ReplyPayload<"welcome"> | undefined,
    lastAnim: undefined as AnimSet | undefined,
    lastHandshake: undefined as
        | HandshakePayload
        | undefined,
    lastInventorySnapshot: undefined as InventorySlotMessage[] | undefined,
    lastBankState: undefined as { capacity: number; slots: import("./types").BankSlotMessage[] } | undefined,
    lastTradeState: createDefaultTradeState(),
    lastSkillsState: undefined as InternalSkillsState | undefined,
    lastGroundItems: undefined as GroundItemsSnapshotPayload | undefined,
    lastFriendsChat: undefined as FriendsChatSnapshot | undefined,
    lastRunEnergyState: undefined as RunEnergyState | undefined,
    combatStateStore: new CombatStateStore(),
    tickListeners: new Set<(tick: number, time: number) => void>(),
    npcInfoListeners: new Set<(payload: NpcInfoPayload) => void>(),
    projectileListeners: new Set<(spawn: ProjectileLaunch) => void>(),
    soundListeners: new Set<(payload: Payload<"sound">) => void>(),
    playSongListeners: new Set<(payload: Payload<"play_song">) => void>(),
    playJingleListeners: new Set<(payload: Payload<"play_jingle">) => void>(),
    animListeners: new Set<(anim: AnimSet) => void>(),
    rebuildRegionListeners: new Set<(payload: RebuildRegionPayload) => void>(),
    rebuildNormalListeners: new Set<(payload: RebuildNormalPayload) => void>(),
    rebuildWorldEntityListeners: new Set<(payload: RebuildWorldEntityPayload) => void>(),
    worldEntityInfoListeners: new Set<(payload: WorldEntityInfoPayload) => void>(),
    welcomeListeners: new Set<(info: ReplyPayload<"welcome">) => void>(),
    loginResponseListeners: new Set<(info: ReplyPayload<"login_response">) => void>(),
    logoutResponseListeners: new Set<(info: Payload<"logout_response">) => void>(),
    handshakeListeners: new Set<
        (info: HandshakePayload) => void
    >(),
    inventoryListeners: new Set<(update: InventoryServerUpdate) => void>(),
    widgetListeners: new Set<(payload: WidgetServerPayload) => void>(),
    skillsListeners: new Set<(update: SkillsUpdateEvent) => void>(),
    runEnergyListeners: new Set<(state: RunEnergyState) => void>(),
    bankListeners: new Set<(payload: BankServerUpdate) => void>(),
    tradeListeners: new Set<(state: TradeWindowState) => void>(),
    chatMessageListeners: new Set<(msg: ChatMessageEvent) => void>(),
    friendsChatListeners: new Set<(snapshot: FriendsChatSnapshot) => void>(),
    notificationListeners: new Set<(event: NotificationEvent) => void>(),
    groundItemListeners: new Set<(payload: GroundItemsServerPayload) => void>(),
    playerSyncListeners: new Set<(frame: PlayerSyncFrame) => void>(),
    disconnectListeners: new Set<
        (evt: { code: number; reason: string; willReconnect: boolean }) => void
    >(),
    reconnectFailedListeners: new Set<() => void>(),
    spotListeners: new Set<(payload: SpotAnimationPayload) => void>(),
};

/** Calls every listener; one that throws is logged and the rest still run. */
export function notify<A extends unknown[]>(
    listeners: Iterable<(...args: A) => void>,
    what: string,
    ...args: A
): void {
    for (const cb of listeners) {
        try {
            cb(...args);
        } catch (err) {
            console.warn(`${what} listener error`, err);
        }
    }
}

export function cloneRunEnergyState(s: RunEnergyState): RunEnergyState {
    return { ...s, stamina: s.stamina ? { ...s.stamina } : undefined };
}
