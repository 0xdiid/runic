import { INVENTORY_GROUP } from "../../../common/gamemode/ClientIds";
import type { Target } from "@runic/protocol/wire";

import { chatHelp, emoteText } from "../../../common/chat/chatHelp";
import { parseOutgoingPublicChat, sanitizeChatText } from "../../../common/chat/chatFormatting";
import type { FriendsChatAction } from "../../../common/social/FriendsChat";
import { psxAvailable, psxCommand } from "../../../render/psx/psx";
import { fxCommand } from "../../../render/vfx/config";
import { chatHistory } from "../../../rs/cs2/ChatHistory";
import { clientSink } from "../clientSink";
import { pushIntent } from "../intents";
import type { GroundItemActionPayload } from "../types";

/** The inventory interface (149:0), whose slots inventory item ops name. */
const INVENTORY_WIDGET = INVENTORY_GROUP << 16;

/** An inventory item op picked by its label; the server reads the label back from op 1..5. */
export function sendInventoryUse(slot: number, itemId: number, option: string = "Use"): void {
    const label = option.trim().toLowerCase();
    const ops = clientSink()?.inventoryItemOps(itemId | 0) ?? [];
    const index = ops.findIndex((a) => (a ?? "").trim().toLowerCase() === label);
    if (index < 0) return;
    const target: Target = { kind: "slot", widget: INVENTORY_WIDGET, slot: Math.max(0, slot | 0), item: itemId | 0 };
    pushIntent({ kind: "op", target, op: index + 1, run: undefined });
}

type UseTargetPayload =
    | { kind: "npc"; id?: number; tile?: { x: number; y: number }; plane?: number }
    | { kind: "loc"; sourceKey?: string; id: number; tile?: { x: number; y: number }; plane?: number }
    | { kind: "obj"; id: number; tile?: { x: number; y: number }; plane?: number }
    | { kind: "player"; id?: number; tile?: { x: number; y: number }; plane?: number }
    | { kind: "inv"; slot: number; itemId: number };

function useTarget(t: UseTargetPayload): Target | undefined {
    switch (t?.kind) {
        case "npc":
        case "player":
            return t.id === undefined ? undefined : { kind: t.kind, id: t.id | 0 };
        case "loc":
            return t.tile ? { kind: "loc", id: t.id | 0, x: t.tile.x | 0, y: t.tile.y | 0, ...(t.sourceKey === undefined ? {} : {sourceKey:t.sourceKey}) } : undefined;
        case "obj":
            return t.tile ? { kind: t.kind, id: t.id | 0, x: t.tile.x | 0, y: t.tile.y | 0 } : undefined;
        case "inv":
            return { kind: "slot", widget: INVENTORY_WIDGET, slot: Math.max(0, t.slot | 0), item: t.itemId | 0 };
        default:
            return undefined;
    }
}

export function sendInventoryUseOn(payload: { slot: number; itemId: number; target: UseTargetPayload }): void {
    const on = useTarget(payload.target);
    if (!on) return;
    pushIntent({ kind: "use", slot: Math.max(0, payload.slot | 0), item: payload.itemId | 0, on });
}

/** The selected spell (a spellbook component, `group << 16 | child`) on a target. */
export function sendSpellCast(spell: number, on: Target): void {
    if ((spell | 0) <= 0) return;
    pushIntent({ kind: "cast", spell: spell | 0, on });
}

/** An inventory rearrange (149:0 slot onto slot); the server swaps the two. */
export function sendInventoryMove(from: number, to: number): void {
    if (!(from >= 0 && to >= 0)) return;
    pushIntent({ kind: "drag", widget: INVENTORY_WIDGET, fromSlot: from | 0, toWidget: INVENTORY_WIDGET, toSlot: to | 0 });
}

export function sendGroundItemAction(payload: GroundItemActionPayload): void {
    const op = payload.opNum | 0;
    if (op < 1 || op > 5) return;
    const target: Target = {
        kind: "obj",
        id: payload.itemId | 0,
        x: Number(payload.tile?.x) | 0,
        y: Number(payload.tile?.y) | 0,
    };
    pushIntent({ kind: "op", target, op, run: undefined });
}

export function sendChat(
    text: string,
    messageType: "public" | "game" | "friends_chat" = "public",
): void {
    // ::psx is local: the PSX render look on this page (render/psx/psx.ts), never sent to the server
    const psx = /^::psx\b(.*)$/i.exec(String(text ?? "").trim());
    if (psx && psxAvailable()) {
        for (const line of psxCommand(psx[1])) chatHistory.addMessage("game", line);
        return;
    }
    // ::fx is local too: the renderer VFX config on this page (render/vfx/config.ts), never sent to the server
    const fx = /^::fx\b(.*)$/i.exec(String(text ?? "").trim());
    if (fx) {
        for (const line of fxCommand(fx[1])) chatHistory.addMessage("game", line);
        return;
    }
    // ::help (and /help) is answered here too: common/chat/chatHelp.ts plus the game's ClientGameData helpTopics
    const help = /^(?:::|\/)help\b(.*)$/i.exec(String(text ?? "").trim());
    if (help) {
        for (const line of chatHelp(help[1])) chatHistory.addMessage("game", line);
        return;
    }
    const filtered = sanitizeChatText(String(text ?? ""));
    if (!filtered) return;
    const parsed = parseOutgoingPublicChat(filtered);
    const { colorId, effectId, pattern } = parsed;
    // /me after any colour or effect prefix: "glow1:/me shimmers" is a glowing emote.
    const emote = emoteText(parsed.text);
    if (emote === "") {
        chatHistory.addMessage("game", "Say what you do after /me, like: /me wobbles happily");
        return;
    }
    const payloadText = emote ?? parsed.text;
    if (!payloadText) return;
    const channel = messageType === "friends_chat" ? "friends" : "public";
    pushIntent({ kind: "chat", channel, text: payloadText, colour: colorId, effects: effectId, pattern });
}

/** Friends chat membership, and the friends and ignore lists the CS2 social ops change. */
export function sendFriendsChatAction(payload: FriendsChatAction): void {
    switch (payload?.action) {
        case "join":
        case "kick":
            pushIntent({ kind: "friends_chat", action: payload.action, name: payload.name });
            return;
        case "leave":
            pushIntent({ kind: "friends_chat", action: "leave", name: undefined });
            return;
        case "add_friend":
            pushIntent({ kind: "friend", action: "add", name: payload.name, rank: undefined });
            return;
        case "remove_friend":
            pushIntent({ kind: "friend", action: "remove", name: payload.name, rank: undefined });
            return;
        case "set_friend_rank":
            pushIntent({ kind: "friend", action: "rank", name: payload.name, rank: payload.rank | 0 });
            return;
        case "add_ignore":
            pushIntent({ kind: "ignore", action: "add", name: payload.name });
            return;
        case "remove_ignore":
            pushIntent({ kind: "ignore", action: "remove", name: payload.name });
            return;
    }
}

/** CHAT_SETFILTER: the server applies the private filter to messages and online status. */
export function sendChatFilter(publicMode: number, privateMode: number, tradeMode: number): void {
    const mode = (m: number) => Math.min(3, Math.max(0, m | 0));
    pushIntent({ kind: "chat_filter", public: mode(publicMode), private: mode(privateMode), trade: mode(tradeMode) });
}

/** CHAT_SENDPRIVATE: a private message to a player by name. */
export function sendPrivateMessage(to: string, text: string): void {
    const name = String(to ?? "").trim();
    const line = sanitizeChatText(String(text ?? "")).trim();
    if (!name || !line) return;
    pushIntent({ kind: "private_message", to: name, text: line });
}
