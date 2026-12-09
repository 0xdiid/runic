// The studio service (service/README.md) from the browser: wallet sign-in routes, the rooms API and the admin
// dashboard. Long operations are server-sent events: `line` for each CLI line, then `done` or `error`. The
// session is a cookie, so every call is a plain same-origin fetch.

import type { CharacterRow, CheckResult, Line, Ops, RoomCard, RoomSummary, SaveFacts, WorldDetail, WorldSummary, Overview } from "./api-types.ts";
import type { Library } from "./model/library.ts";
import type { MeshJson } from "./render/light.ts";
import type { Room } from "./model/room.ts";

export type { CharacterRow, CheckResult, Line, OperatorEntry, Overview, PlayerRow, PublishResult, RoomCard, RoomState, RoomStatus, RoomSummary, Sanction, SaveFacts, WorldDetail, WorldSummary } from "./api-types.ts";

/** `/auth/me`, `/auth/wallet`: who is signed in. `noAuth` is the service's `--no-auth` local admin. */
export type Session = { address: string; label: string; owner: boolean; noAuth?: boolean };

export type Deployment = { chainId: number; file: string; explorer: string | null; contracts: Array<{ name: string; address: string }>; extra: Record<string, unknown> };
export type ChainCharacter = CharacterRow & { live: { name?: string; image?: string; animation_url?: string; attributes?: Array<{ trait_type: string; value: unknown }> } | null };
export type ChainView = { deployments: Deployment[]; gameUrl: string | null; characters: ChainCharacter[] };
export type ObjectsCatalog = { objects: Array<{ id: number; key: string; name: string; note?: string }>; usage: Record<string, { count: number; rooms: string[] }> };
export type ItemsCatalog = { objs: Array<{ id: number; name: string; model?: number }>; items: Record<string, unknown> };
export type EffectsCatalog = { particles: Record<string, Record<string, unknown>>; effects: Record<string, number>; periods: number[]; palette: number[]; looks: Record<string, unknown> };

export type ApiError = { status: number; message: string; details?: unknown };

async function j<T>(res: Response): Promise<T> {
    if (!res.ok) {
        let body: { error?: string; message?: string; details?: unknown } = {};
        try {
            body = await res.json();
        } catch {
            /* no body */
        }
        throw Object.assign(new Error(body.error ?? body.message ?? `${res.status} ${res.statusText}`), { status: res.status, details: body.details });
    }
    if (res.status === 204) return undefined as T;
    return res.json() as Promise<T>;
}

const post = (path: string, body?: unknown) => fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
    // auth
    me: () => fetch("/auth/me").then((r) => j<Session>(r)),
    authConfig: () => fetch("/auth/config").then((r) => j<{ noAuth: boolean; chainId: number }>(r)),
    wallet: (identityToken: string) => post("/auth/wallet", { identityToken }).then((r) => j<Session>(r)),
    logout: () => post("/auth/logout").then((r) => j<void>(r)),
    // admin dashboard (apps/studio/service/src/admin.ts)
    adminWorlds: () => fetch("/api/admin/worlds").then((r) => j<{ dir: string; defaultWorld: string | null; worlds: WorldSummary[] }>(r)),
    adminWorld: (id: string) => fetch(`/api/admin/worlds/${id}`).then((r) => j<WorldDetail>(r)),
    adminSave: (id: string, key: string) => fetch(`/api/admin/worlds/${id}/saves/${encodeURIComponent(key)}`).then((r) => j<{ save: unknown; history: number[]; facts: SaveFacts }>(r)),
    adminOverview: (id: string) => fetch(`/api/admin/worlds/${id}/overview`).then((r) => j<Overview>(r)),
    adminOps: (id: string) => fetch(`/api/admin/worlds/${id}/ops`).then((r) => j<Ops>(r)),
    adminChain: (id: string) => fetch(`/api/admin/worlds/${id}/chain`).then((r) => j<ChainView>(r)),
    catalogRooms: () => fetch("/api/admin/catalog/rooms").then((r) => j<RoomCard[]>(r)),
    catalogObjects: () => fetch("/api/admin/catalog/objects").then((r) => j<ObjectsCatalog>(r)),
    catalogItems: () => fetch("/api/admin/catalog/items").then((r) => j<ItemsCatalog>(r)),
    catalogEffects: () => fetch("/api/admin/catalog/effects").then((r) => j<EffectsCatalog>(r)),
    adminAction: (id: string, body: { action: string; account: string; args?: Record<string, unknown> }) => post(`/api/admin/worlds/${id}/actions`, body).then((r) => j<{ ok: true; message: string }>(r)),
    adminRank: (id: string, account: string, rank: string) => post(`/api/admin/worlds/${id}/rank`, { account, rank }).then((r) => j<{ ok: true }>(r)),
    // rooms
    rooms: () => fetch("/api/rooms").then((r) => j<RoomSummary[]>(r)),
    room: (slug: string) => fetch(`/api/rooms/${slug}`).then((r) => j<Room>(r)),
    save: (slug: string, room: Room) => fetch(`/api/rooms/${slug}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(room) }).then((r) => j<Room>(r)),
    create: (body: { slug: string; name: string; w: number; h: number }) => post("/api/rooms", body).then((r) => j<Room>(r)),
    commit: (slug: string) => post(`/api/rooms/${slug}/commit`).then((r) => j<void>(r)),
    library: () => fetch("/api/library").then((r) => j<Library>(r)),
};

/** POST an SSE endpoint; resolves with the `done` payload, rejects with the `error` payload. */
export function stream<T>(path: string, onLine: (l: Line) => void, body?: unknown): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        post(path, body)
            .then(async (res) => {
                if (!res.ok || !res.body) {
                    let msg = `${res.status} ${res.statusText}`;
                    try {
                        const b = (await res.json()) as { error?: string; message?: string };
                        msg = b.error ?? b.message ?? msg;
                    } catch {
                        /* no body */
                    }
                    reject(Object.assign(new Error(msg), { status: res.status }));
                    return;
                }
                const reader = res.body.getReader();
                const dec = new TextDecoder();
                let buf = "";
                let settled = false;
                const handle = (chunk: string) => {
                    const m = /^event: (\w+)\ndata: (.*)$/s.exec(chunk.trim());
                    if (!m) return;
                    const data = JSON.parse(m[2]);
                    if (m[1] === "line") onLine(data as Line);
                    else if (m[1] === "done") {
                        settled = true;
                        resolve(data as T);
                    } else if (m[1] === "error") {
                        settled = true;
                        reject(Object.assign(new Error((data as ApiError).message), data as ApiError));
                    }
                };
                for (;;) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buf += dec.decode(value, { stream: true });
                    let i;
                    while ((i = buf.indexOf("\n\n")) >= 0) {
                        handle(buf.slice(0, i));
                        buf = buf.slice(i + 2);
                    }
                }
                if (buf.trim()) handle(buf);
                if (!settled) reject(new Error("stream ended without a result"));
            })
            .catch(reject);
    });
}
