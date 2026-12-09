// The server's messages into the client: session replies, then each frame's messages in its
// sections' order (handlers/frame.ts). World effects go to the installed client sink.
import { RUN_ENERGY_MAX, type Actors, type Downstream, type ServerMessage } from "@runic/protocol/wire";
import { deriveRegionsFromTemplates } from "@runic/protocol/templateChunks";
import { setAppearanceSchema } from "../../../game/sync/AppearanceSchema";
import { setClientLayout } from "../../../common/gamemode/ClientLayout";
import {
  registerCustomItems,
  setClientData,
} from "../../../common/gamemode/GamemodeContentStore";
import { ClientState } from "../../../game/ClientState";
import { setCustomWidgetGroups } from "../../../widgets/custom/CustomWidgetGroups";
import type { ProjectileLaunch } from "../../../common/projectiles/ProjectileLaunch";
import { clientSink } from "../clientSink";
import { handleCustomMessage } from "../customMessages";
import { clearCachedSessionState } from "../domain/session";
import { emitItemContainer } from "../domain/itemContainers";
import { emitInventory } from "../domain/inventory";
import { emitPlayerSync, emitSkills } from "../domain/skills";
import { handleTradePayload } from "../domain/trade";
import { setOpenPrompt } from "../outgoing/bank";
import { reconnectReply } from "../reconnect";
import { cloneRunEnergyState, notify, state } from "../state";
import { getClientCycle } from "../timing";
import type { RunEnergyState, SpotAnimationPayload } from "../types";
import {
  applyGroundItemsDelta,
  cloneGroundItemsPayload,
} from "../utils/groundItems";

/** A session reply outside a frame: the connection's welcome or the login's answer. */
export function handleSessionReply(
  msg: Exclude<Downstream, { type: "frame" }>,
): void {
  if (msg.type === "welcome") {
    console.log(
      `[ws] welcome tickMs=${msg.payload.tickMs} serverTime=${msg.payload.serverTime}`,
    );
    state.lastWelcome = msg.payload;
    state.serverTickMs = Math.max(1, msg.payload.tickMs | 0);
    if (msg.payload.serverTime > 0)
      state.serverClockOffsetMs = performance.now() - msg.payload.serverTime;
    notify(state.welcomeListeners, "[ws] welcome", msg.payload);
    return;
  }
  console.log(`[ws] login_response success=${msg.payload.success}`);
  if (reconnectReply(msg.payload)) return;
  state.resumable = msg.payload.success;
  if (msg.payload.success) clearCachedSessionState();
  state.sessionToken = msg.payload.success
    ? (msg.payload.sessionToken ?? null)
    : null;
  // Returning players log in with an empty name; a reconnect must name the account.
  if (msg.payload.success && msg.payload.displayName)
    state.sessionUsername = msg.payload.displayName;
  notify(state.loginResponseListeners, "[ws] login response", msg.payload);
}

/** The frame's tick and the server clock it was built at. */
export function applyTick(tick: number, time: number): void {
  state.currentTick = tick;
  const now = performance.now();
  if (time > 0) {
    state.serverClockOffsetMs =
      state.serverClockOffsetMs * 0.9 + (now - time) * 0.1;
    state.lastTickServerTimeMs = time;
    state.lastTickLocalRecvMs = now;
  }
  notify(state.tickListeners, "tick", tick, time);
}

/** The frame's player and NPC info blocks. */
export function applyActors(a: Actors, tick: number): void {
  if (
    state.playerSyncContext &&
    state.playerUpdateDecoder &&
    a.players.length > 0
  ) {
    if (a.localIndex < 0 || a.localIndex >= 2048) {
      console.warn(
        "[ws] player_sync invalid localIndex",
        a.localIndex,
        "dropping frame",
      );
    } else {
      applyPlayerSync(a, tick);
    }
  }
  if (a.npcs.length > 0)
    notify(state.npcInfoListeners, "npc_info", { loopCycle: tick, large: a.npcsLarge, packet: a.npcs });
}

function applyPlayerSync(a: Actors, loopCycle: number): void {
  const context = state.playerSyncContext!;
  try {
    context.setBase(a.baseX, a.baseY);
    context.setLocalIndex(a.localIndex);
    // The scene base in tiles (8-aligned); local coords are 0..103 and world = base + local.
    ClientState.baseX = a.baseX | 0;
    ClientState.baseY = a.baseY | 0;
    const frame = state.playerUpdateDecoder!.decode(a.players, context, {
      packetSize: a.players.length,
      loopCycle,
      clientCycle: getClientCycle(),
    });
    emitPlayerSync(frame);
  } catch (err) {
    console.warn("failed to process player_sync payload", err);
    // BitStream and the decoder throw RangeError on a malformed player update stream, which
    // desynchronises player sync; reconnect to rebuild it. Script may only close with 1000 or
    // 3000..4999 (anything else throws InvalidAccessError).
    if (err instanceof RangeError) state.socket?.close(4002, "player_sync_desync");
  }
}

export function processServerMessage(m: ServerMessage): void {
  const sink = clientSink();
  switch (m.type) {
    case "custom":
      handleCustomMessage(m.payload);
      return;
    case "logout_response":
      console.log(`[ws] logout_response success=${m.payload.success}`);
      if (m.payload.success) clearCachedSessionState();
      notify(state.logoutResponseListeners, "[ws] logout response", m.payload);
      return;
    case "destination": {
      const { worldX, worldY } = m.payload;
      ClientState.destinationWorldX = worldX;
      ClientState.destinationWorldY = worldY;
      if (worldX === 0 && worldY === 0) {
        ClientState.destinationX = 0;
        ClientState.destinationY = 0;
      } else {
        ClientState.setDestination(
          worldX - ClientState.baseX,
          worldY - ClientState.baseY,
        );
      }
      return;
    }
    case "rebuild_region":
      ClientState.inInstance = true;
      ClientState.instanceTemplateChunks = m.payload.templateChunks;
      ClientState.regionX = m.payload.regionX;
      ClientState.regionY = m.payload.regionY;
      notify(state.rebuildRegionListeners, "rebuild_region", {
        ...m.payload,
        mapRegions: deriveRegionsFromTemplates(m.payload.templateChunks),
      });
      return;
    case "rebuild_normal":
      ClientState.inInstance = false;
      ClientState.instanceTemplateChunks = null;
      ClientState.regionX = m.payload.regionX;
      ClientState.regionY = m.payload.regionY;
      notify(state.rebuildNormalListeners, "rebuild_normal", m.payload);
      return;
    case "rebuild_worldentity":
      // World entity overlays leave the instance state alone; they draw over the normal world.
      notify(state.rebuildWorldEntityListeners, "rebuild_worldentity", {
        ...m.payload,
        mapRegions: deriveRegionsFromTemplates(m.payload.templateChunks),
      });
      return;
    case "worldentity_info":
      notify(state.worldEntityInfoListeners, "worldentity_info", m.payload);
      return;
    case "projectiles":
      // The engine writes actor kinds "player" and "npc", which ProjectileLaunch narrows.
      for (const p of m.payload.list)
        notify(state.projectileListeners, "projectile", p as ProjectileLaunch);
      return;
    case "spot": {
      const { spotId, tile, height, delay } = m.payload;
      const payload: SpotAnimationPayload = { spotId, tile, height, delay };
      notify(state.spotListeners, "spot", payload);
      return;
    }
    case "anim":
      state.lastAnim = m.payload;
      notify(state.animListeners, "anim", m.payload);
      return;
    case "handshake":
      state.lastHandshake = m.payload;
      if (m.payload.world > 0) ClientState.worldId = m.payload.world;
      notify(state.handshakeListeners, "handshake", m.payload);
      return;
    case "item_container":
      emitItemContainer(m.payload);
      return;
    case "inventory":
      emitInventory(m.payload);
      return;
    case "bank": {
      const update = m.payload;
      if (update.kind === "snapshot") {
        state.lastBankState = {
          capacity: update.capacity,
          slots: update.slots.map((s) => ({ ...s })),
        };
      } else if (state.lastBankState) {
        const slots = state.lastBankState.slots;
        const idx = slots.findIndex((s) => s.slot === update.slot.slot);
        if (idx >= 0) slots[idx] = { ...update.slot };
        else slots.push({ ...update.slot });
      }
      notify(state.bankListeners, "bank", update);
      return;
    }
    case "ground_items": {
      const update = cloneGroundItemsPayload(m.payload);
      state.lastGroundItems =
        update.kind === "snapshot"
          ? update
          : applyGroundItemsDelta(state.lastGroundItems, update);
      for (const cb of state.groundItemListeners) notify([cb], "ground item", cloneGroundItemsPayload(update));
      return;
    }
    case "trade":
      handleTradePayload(m.payload);
      return;
    case "skills":
      emitSkills(m.payload);
      return;
    case "combat":
      state.combatStateStore.ingest(m.payload);
      return;
    case "run_energy": {
      const percent = Math.max(0, Math.min(100, m.payload.percent | 0));
      const run: RunEnergyState = {
        percent,
        units: Math.round((percent / 100) * RUN_ENERGY_MAX),
        running: m.payload.running,
        weight: state.lastRunEnergyState?.weight ?? 0,
      };
      state.lastRunEnergyState = cloneRunEnergyState(run);
      for (const cb of state.runEnergyListeners) notify([cb], "run energy", cloneRunEnergyState(run));
      return;
    }
    case "widget":
      if (m.payload.action !== "set_text")
        console.log("[ServerConnection] recv widget", m.payload);
      notify(state.widgetListeners, "widget", m.payload);
      return;
    case "chat":
      notify(state.chatMessageListeners, "chat", m.payload);
      return;
    case "friends_chat":
      state.lastFriendsChat = m.payload;
      notify(state.friendsChatListeners, "friends chat", m.payload);
      return;
    case "custom_items":
      registerCustomItems(m.payload.items);
      return;
    case "client_data":
      setClientData(m.payload);
      sink?.refreshGamemodeWorldLocs();
      return;
    case "prompt":
      setOpenPrompt(m.payload.kind, m.payload.id);
      return;
    case "player_op": {
      const i = m.payload.index - 1;
      if (i >= 0 && i < ClientState.playerOps.length)
        ClientState.playerOps[i] = m.payload.text ?? null;
      return;
    }
    case "client_layout":
      setClientLayout(m.payload);
      return;
    case "appearance_schema":
      setAppearanceSchema(m.payload);
      return;
    case "custom_widgets":
      setCustomWidgetGroups(m.payload.groups);
      return;
    case "notification":
      notify(state.notificationListeners, "notification", m.payload);
      return;
    case "minimap_state":
      ClientState.minimapState = m.payload.state & 255;
      return;
    case "camera":
      sink?.applyServerCamera(m.payload);
      return;
    case "loc_change": {
      const p = m.payload;
      sink?.onLocChange(p.oldId, p.newId, p.tile, p.level, {
        oldTile: p.tile,
        newTile: p.newTile ?? p.tile,
        oldRotation: p.oldRotation,
        newRotation: p.newRotation,
        newShape: p.newShape,
        sourceKey: p.sourceKey,
      });
      return;
    }
    case "loc_add_change":
      sink?.onLocAddChange(
        m.payload.locId,
        m.payload.tile,
        m.payload.level,
        m.payload.shape,
        m.payload.rotation,
      );
      return;
    case "loc_del":
      sink?.onLocDel(
        m.payload.tile,
        m.payload.level,
        m.payload.shape,
        m.payload.rotation,
      );
      return;
    case "zone_reset":
      sink?.onZoneReset(m.payload.zoneX, m.payload.zoneY, m.payload.level);
      return;
    case "loc_anim": {
      const p = m.payload;
      sink?.onLocAnim(
        p.locId,
        p.tile,
        p.level,
        p.shape,
        p.rotation,
        p.animId,
        p.worldViewId ?? -1,
        p.persistent,
        p.sourceKey,
        p.clock,
      );
      return;
    }
    case "sound":
      notify(state.soundListeners, "sound", m.payload);
      return;
    case "play_song":
      notify(state.playSongListeners, "play_song", m.payload);
      return;
    case "play_jingle":
      notify(state.playJingleListeners, "play_jingle", m.payload);
      return;
    case "varp":
      sink?.applyServerVarp(m.payload.varpId, m.payload.value);
      return;
    case "varbit":
      sink?.applyServerVarbit(m.payload.varbitId, m.payload.value);
      return;
    case "runClientScript":
      sink?.runServerClientScript(m.payload.scriptId, m.payload.args);
      return;
  }
}
