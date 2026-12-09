import type {
  Frame,
  ServerMessage,
  SlotDelta,
  SlotItem,
} from "@runic/protocol/wire";
import { BANK, INVENTORY, decodeDownstream } from "@runic/protocol/wire";
import { decodeWith } from "@runic/protocol/wireRuntime";

import {
  applyActors,
  applyTick,
  handleSessionReply,
  processServerMessage,
} from "./dispatch";

/** Each container as this connection last saw it; frames carry changed slots only. */
const containers = new Map<
  number,
  { capacity: number; slots: Map<number, SlotItem> }
>();

/**
 * One server WebSocket message: a session reply or a tick frame. A frame is applied section by
 * section; `live` stops it when the connection it came on is replaced mid-frame.
 */
export function handleDownstream(bytes: Uint8Array, live: () => boolean): void {
  const msg = decodeWith(decodeDownstream, bytes);
  if (msg.type !== "frame") {
    if (msg.type === "welcome") containers.clear();
    handleSessionReply(msg);
    return;
  }
  applyFrame(msg.payload, live);
}

// The handshake ack names the local player, the custom items name what the inventory holds and
// the custom widgets back the groups a frame may open, the layout names the roots and the
// appearance schema decodes the tick's player sync: all go ahead of their tick.
const PRE_TICK = new Set<ServerMessage["type"]>([
  "handshake",
  "custom_items",
  "custom_widgets",
  "client_data",
  "client_layout",
  "appearance_schema",
]);

function applyFrame(f: Frame, live: () => boolean): void {
  type Step = [string, () => void];
  const message = (m: ServerMessage): Step => [m.type, () => processServerMessage(m)];
  const steps: Step[] = [
    ...f.events.filter((m) => PRE_TICK.has(m.type)).map(message),
    ["tick", () => applyTick(f.tick, f.time)],
    ...f.vars.map(message),
    ...(f.actors ? [["actors", () => applyActors(f.actors!, f.tick)] as Step] : []),
    ...[...f.ui, ...f.chat, ...f.world].map(message),
    ...f.inventories.map(
      (d): Step => ["inventory", () => processServerMessage(containerMessage(d))],
    ),
    ...f.events.filter((m) => !PRE_TICK.has(m.type)).map(message),
  ];
  // A throwing handler loses its own message only, not the rest of the frame.
  for (const [what, step] of steps) {
    if (!live()) return;
    try {
      step();
    } catch (err) {
      console.warn(`[ws] ${what} failed`, err);
    }
  }
  for (const r of f.receipts) {
    if (!r.accepted)
      console.warn(`[ws] envelope ${r.seq} rejected: ${r.reason ?? "?"}`);
  }
}

/** Applies a slot delta and returns the whole container as the wire's container message. */
function containerMessage(d: SlotDelta): ServerMessage {
  let c = containers.get(d.container);
  if (!c || d.reset) {
    c = { capacity: d.capacity, slots: new Map() };
    containers.set(d.container, c);
  }
  if (d.capacity > 0) c.capacity = d.capacity;
  for (const s of d.slots) {
    if (s.itemId < 0 && s.quantity === 0 && !s.placeholder)
      c.slots.delete(s.slot);
    else c.slots.set(s.slot, s);
  }
  const filled = [...c.slots.values()].sort((a, b) => a.slot - b.slot);
  const item = (s: SlotItem) => ({
    slot: s.slot,
    itemId: s.itemId,
    quantity: s.quantity,
  });
  if (d.container === INVENTORY) {
    const slots = [];
    for (let i = 0; i < c.capacity; i++) {
      const s = c.slots.get(i);
      slots.push(s ? item(s) : { slot: i, itemId: -1, quantity: 0 });
    }
    return { type: "inventory", payload: { kind: "snapshot", slots } };
  }
  if (d.container === BANK) {
    const slots = filled.map((s) => ({
      ...item(s),
      placeholder: s.placeholder,
      tab: s.tab ?? 0,
    }));
    return {
      type: "bank",
      payload: { kind: "snapshot", capacity: c.capacity, slots },
    };
  }
  return {
    type: "item_container",
    payload: {
      containerId: d.container,
      capacity: c.capacity,
      slots: filled.map(item),
    },
  };
}
