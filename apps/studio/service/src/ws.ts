// Live editing: one hub per room; ops come in, are sequenced by the
// store and broadcast in order; presence (cursor tile, label, last-seen) every second;
// a late joiner gets the current room, trail and peers in `hello`.

import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";

import type { Who } from "./auth.ts";
import type { Logger } from "./log.ts";
import type { Applied, Editor, OpRequest, RoomStore } from "./rooms.ts";

type Peer = { ws: WebSocket; who: Who; x: number | null; y: number | null; tool: string | null; lastSeen: number; joinedAt: number };

export type HelloExtras = (slug: string) => Promise<Record<string, unknown>> | Record<string, unknown>;

export class LiveHub {
    private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
    private readonly rooms = new Map<string, Set<Peer>>();
    private readonly presenceTimer: ReturnType<typeof setInterval>;

    private readonly store: RoomStore;
    private readonly log: Logger;
    private readonly extras: HelloExtras;

    constructor(store: RoomStore, log: Logger, extras: HelloExtras = () => ({}), presenceMs = 1_000) {
        this.store = store;
        this.log = log;
        this.extras = extras;
        // The store emits "op" inside applyOps, before the hub has sent the sender its "ack"; the protocol's order
        // is ack first, then the broadcast (the client matches its echo by the acked seq), so defer the
        // broadcast to a microtask: it runs after the synchronous ack send of the same message.
        store.on("op", (a: Applied) => queueMicrotask(() => this.broadcast(a.slug, { type: "op", seq: a.seq, version: a.version, op: a.op, by: a.by, at: a.at, touched: a.touched })));
        store.on("saved", (s: { slug: string; version: number }) => this.broadcast(s.slug, { type: "saved", version: s.version }));
        store.on("room", (r: { slug: string; room: unknown; version: number }) => this.broadcast(r.slug, { type: "room", room: r.room, version: r.version }));
        this.presenceTimer = setInterval(() => this.tickPresence(), presenceMs);
        this.presenceTimer.unref?.();
    }

    /** Called from the http server's `upgrade` once the session is known. */
    accept(req: IncomingMessage, socket: Duplex, head: Buffer, who: Who, slug: string): void {
        this.wss.handleUpgrade(req, socket, head, (ws) => void this.join(ws, who, slug));
    }

    private peersOf(slug: string): Set<Peer> {
        let s = this.rooms.get(slug);
        if (!s) this.rooms.set(slug, (s = new Set()));
        return s;
    }

    private async join(ws: WebSocket, who: Who, slug: string): Promise<void> {
        const entry = this.store.get(slug);
        const peer: Peer = { ws, who, x: null, y: null, tool: null, lastSeen: Date.now(), joinedAt: Date.now() };
        const peers = this.peersOf(slug);
        peers.add(peer);
        const by: Editor = { address: who.address, label: who.label };
        const extra = await this.extras(slug);
        this.send(peer, {
            type: "hello",
            you: by,
            room: entry.room,
            version: entry.version,
            seq: entry.seq,
            peers: this.peerList(slug, peer),
            trail: this.store.trail(slug),
            ...extra,
        });
        this.log({ msg: "ws join", slug, who: who.label, peers: peers.size });
        ws.on("message", (data) => {
            peer.lastSeen = Date.now();
            try {
                this.onMessage(slug, peer, by, JSON.parse(String(data)));
            } catch (e) {
                this.log({ msg: "ws message refused", slug, who: who.label, err: (e as Error).message });
                this.send(peer, { type: "error", message: (e as Error).message });
            }
        });
        ws.on("close", () => {
            peers.delete(peer);
            this.log({ msg: "ws leave", slug, who: who.label, peers: peers.size });
            this.broadcast(slug, { type: "presence", peers: this.peerList(slug) });
        });
        ws.on("error", () => peers.delete(peer));
        this.broadcast(slug, { type: "presence", peers: this.peerList(slug) });
    }

    private onMessage(slug: string, peer: Peer, by: Editor, msg: { type?: string; [k: string]: unknown }): void {
        switch (msg.type) {
            case "op": {
                const req: OpRequest = { id: msg.id as string | undefined, op: msg.op as OpRequest["op"], base: msg.base as number | undefined, target: msg.target };
                const { results, version } = this.store.applyOps(slug, [req], by);
                const r = results[0];
                if ("seq" in r) this.send(peer, { type: "ack", id: req.id, seq: r.seq, version });
                else this.send(peer, { type: "reject", id: req.id, reason: r.reason, room: this.store.get(slug).room, version });
                break;
            }
            case "ops": {
                const reqs = (msg.ops as OpRequest[]) ?? [];
                const { results, version } = this.store.applyOps(slug, reqs, by);
                for (const r of results) {
                    if ("seq" in r) this.send(peer, { type: "ack", id: r.id, seq: r.seq, version });
                    else this.send(peer, { type: "reject", id: r.id, reason: r.reason, room: this.store.get(slug).room, version });
                }
                break;
            }
            case "cursor":
                peer.x = typeof msg.x === "number" ? msg.x : null;
                peer.y = typeof msg.y === "number" ? msg.y : null;
                peer.tool = typeof msg.tool === "string" ? msg.tool : null;
                break;
            case "ping":
                this.send(peer, { type: "pong", at: Date.now() });
                break;
            default:
                throw new Error(`unknown message type ${JSON.stringify(msg.type)}`);
        }
    }

    private peerList(slug: string, except?: Peer): Array<Record<string, unknown>> {
        return [...this.peersOf(slug)]
            .filter((p) => p !== except)
            .map((p) => ({ address: p.who.address, label: p.who.label, x: p.x, y: p.y, tool: p.tool, lastSeen: p.lastSeen }));
    }

    private tickPresence(): void {
        for (const [slug, peers] of this.rooms) {
            if (!peers.size) continue;
            for (const p of peers) this.send(p, { type: "presence", peers: this.peerList(slug, p) });
        }
    }

    broadcast(slug: string, msg: Record<string, unknown>): void {
        const peers = this.rooms.get(slug);
        if (!peers?.size) return;
        const text = JSON.stringify(msg);
        for (const p of peers) if (p.ws.readyState === p.ws.OPEN) p.ws.send(text);
    }

    broadcastAll(msg: Record<string, unknown>): void {
        for (const slug of this.rooms.keys()) this.broadcast(slug, msg);
    }

    private send(p: Peer, msg: Record<string, unknown>): void {
        if (p.ws.readyState === p.ws.OPEN) p.ws.send(JSON.stringify(msg));
    }

    peersIn(slug: string): number {
        return this.rooms.get(slug)?.size ?? 0;
    }

    close(): void {
        clearInterval(this.presenceTimer);
        for (const peers of this.rooms.values()) for (const p of peers) p.ws.close(1001, "server closing");
        this.wss.close();
    }
}
