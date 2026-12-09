// "Describe it" from the browser: the AI routes and their shapes.
// A start (or a refine) is sent with `Accept: text/event-stream`, so the asker gets `started`, `step`,
// `proposal` or `error`, then `done` on the same POST whatever state the room's socket is in; co-editors
// get the same messages as `ai.*` on the socket. Errors before a start (400, 404, 409, 429 budget, 503) come
// back as a rejected promise carrying `status` and `details`.

import type { LibraryMeshEntry } from "../render/meshes.ts";
import type { MeshJson } from "../render/light.ts";
import type { Who } from "../state/live.ts";
import type { Room } from "../model/room.ts";
import type { Op } from "../model/ops.ts";

export type AiKind = "changes" | "room" | "object";

export type AiStatus = {
    provider: "anthropic" | "fake";
    ready: boolean;
    error: string | null;
    keyFile: string;
    keyHint: string | null;
    models: { room: string; asset: string };
    effort?: Record<string, string>;
    budgets: { perRequestUsd: number; perAdminDailyUsd: number; monthlyUsd: number };
    spentToday: number;
    spentMonth: number;
};

export type AiStarted = {
    type: "ai.started";
    requestId: string;
    proposalId: string;
    kind: AiKind;
    slug: string | null;
    pack: string;
    by: Who;
    prompt: string;
    refine: string | null;
    parentId: string | null;
    model: string;
    provider: string;
    estimateUsd: number;
};
export type AiStep = { type: "ai.step"; requestId: string; step: string; state: "run" | "done"; label: string; round: number; ms?: number };
export type AiErrorCode = "unfittable" | "check_failed" | "budget" | "refused" | "cancelled" | "auth" | "rate_limit" | "network" | "bad_request" | "api" | "internal" | "stale" | "unavailable";
export type AiError = { type: "ai.error"; requestId: string; code: AiErrorCode; message: string; suggestion: string | null; nothingChanged: true; costUsd: number; ms: number };

export type ChangeRow = { op: "add" | "remove" | "move" | "turn" | "floor" | "special" | "narration" | "spawn"; label: string; object?: string; at?: { x: number; y: number }; to?: { x: number; y: number }; newObject?: true };

/** An object in a proposal: the library row (with its mesh) plus the DSL spec and the server's PNG renders. */
export type ProposalObject = {
    variant: string;
    key: string;
    name: string;
    category: string;
    footprint: { w: number; h: number };
    placement: "normal" | "wall" | "wallDecoration";
    solid: boolean;
    triangles: number;
    budget: number;
    ambient: number;
    contrast: number;
    mesh: MeshJson;
    spec: { style?: string; [k: string]: unknown };
    renders: string[];
};

export type Verdict = { fits: boolean; walkable: boolean; triangles: number; notes: string[] };

export type Proposal = {
    id: string;
    requestId: string;
    parentId: string | null;
    kind: AiKind;
    slug: string | null;
    pack: string;
    status: "ready" | "accepted" | "discarded";
    createdAt: number;
    by: Who;
    prompt: string;
    refine: string | null;
    model: string;
    title: string;
    summary: string;
    changes: ChangeRow[];
    ops: Op[];
    baseVersion: number | null;
    room: Room | null;
    objects: ProposalObject[];
    check: { ok: boolean; errors: string[]; warnings: string[] };
    verdict: Verdict;
    usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
    costUsd: number;
    ms: number;
    rounds: number;
};
export type AiProposalMsg = { type: "ai.proposal"; requestId: string; proposal: Proposal };

/** A generated object as a library row: `GET /api/ai/objects`, an accept's `objects`, `ai.library`. */
export type GeneratedRow = LibraryMeshEntry & { placement?: string; set?: string; source?: "main" | "branch" };

export type AiAccepted = { type: "ai.accepted"; proposalId: string; kind: AiKind; by: Who; seq: number | null; version: number | null; slug: string | null; objects: string[] };
export type AiMsg = AiStarted | AiStep | AiProposalMsg | AiError | AiAccepted | { type: "ai.discarded"; proposalId: string; by: Who } | { type: "ai.library"; objects: GeneratedRow[] };

export type RequestView = { id: string; kind: AiKind; slug: string | null; status: "running" | "done" | "failed" | "cancelled"; model: string; prompt: string; proposal: Proposal | null; error: AiError | null; costUsd: number; ms: number };
export type AcceptResult = { proposal: Proposal; seq: number | null; version: number | null; slug: string | null; objects: GeneratedRow[] };

export type HttpFailure = Error & { status?: number; details?: { code?: string; limit?: number; spent?: number; estimate?: number; nothingChanged?: boolean } };

async function json<T>(res: Response): Promise<T> {
    if (!res.ok) {
        let body: { error?: string; details?: HttpFailure["details"] } = {};
        try {
            body = await res.json();
        } catch {
            /* no body */
        }
        throw Object.assign(new Error(body.error ?? `${res.status} ${res.statusText}`), { status: res.status, details: body.details }) as HttpFailure;
    }
    return res.json() as Promise<T>;
}

const send = (path: string, method: string, body?: unknown, sse = false) =>
    fetch(path, { method, headers: { "Content-Type": "application/json", ...(sse ? { Accept: "text/event-stream" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });

/** Read an SSE response: each `event` goes to `on`; resolves with `done` (the request view). */
async function events(res: Response, on: (m: AiMsg) => void): Promise<RequestView> {
    if (!res.ok || !res.body) return json<RequestView>(res);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let done: RequestView | null = null;
    const handle = (chunk: string) => {
        const m = /^event: (\w+)\ndata: (.*)$/s.exec(chunk.trim());
        if (!m) return;
        const data = JSON.parse(m[2]);
        if (m[1] === "done") done = data as RequestView;
        else on(data as AiMsg);
    };
    for (;;) {
        const { value, done: end } = await reader.read();
        if (end) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
            handle(buf.slice(0, i));
            buf = buf.slice(i + 2);
        }
    }
    if (buf.trim()) handle(buf);
    if (!done) throw new Error("the generation stream ended early");
    return done;
}

export const ai = {
    status: () => fetch("/api/ai/status").then((r) => json<AiStatus>(r)),
    /** Start a request; events stream to `on` and the promise resolves when it has finished. */
    start: (kind: AiKind, body: { slug?: string; prompt: string; from?: string }, on: (m: AiMsg) => void) => send(`/api/ai/${kind}`, "POST", body, true).then((r) => events(r, on)),
    refine: (id: string, text: string, on: (m: AiMsg) => void) => send(`/api/ai/proposals/${id}/refine`, "POST", { text }, true).then((r) => events(r, on)),
    cancel: (requestId: string) => send(`/api/ai/requests/${requestId}`, "DELETE").then((r) => json<{ status: string }>(r)),
    accept: (id: string, body: { variant?: string; name?: string } = {}) => send(`/api/ai/proposals/${id}/accept`, "POST", body).then((r) => json<AcceptResult>(r)),
    discard: (id: string) => send(`/api/ai/proposals/${id}`, "DELETE").then((r) => json<Proposal>(r)),
    objects: (slug: string) => fetch(`/api/ai/objects?slug=${encodeURIComponent(slug)}`).then((r) => json<GeneratedRow[]>(r)),
};

/** "$0.12", "<$0.01" */
export const usd = (v: number): string => (v > 0 && v < 0.01 ? "<$0.01" : `$${v.toFixed(2)}`);
/** "0.8 s", "21 s", "1 min 04 s" */
export function secs(ms: number): string {
    const s = ms / 1000;
    if (s < 10) return `${s.toFixed(1)} s`;
    if (s < 60) return `${Math.round(s)} s`;
    return `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, "0")} s`;
}
