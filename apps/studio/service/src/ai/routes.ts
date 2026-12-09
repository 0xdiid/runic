// The "Describe it" HTTP routes. Same session rules as every /api route. Starting a
// request answers 202 at once; progress and the result go out on the room's WebSocket (`ai.*` messages),
// as SSE on the same POST when the client sends `Accept: text/event-stream`, and by polling
// GET /api/ai/requests/:id.

import type { IncomingMessage, ServerResponse } from "node:http";

import type { Who } from "../auth.ts";
import type { AiEventMessage, AiService } from "./service.ts";
import type { AiKind } from "./proposals.ts";

export type AiRoute = { method: string; re: RegExp; handle: (req: IncomingMessage, res: ServerResponse, m: RegExpExecArray, who: Who) => Promise<void> };
type Helpers = { json: (res: ServerResponse, status: number, body: unknown) => void; body: <T>(req: IncomingMessage) => Promise<T> };

const wantsSse = (req: IncomingMessage): boolean => /text\/event-stream/.test(String(req.headers.accept ?? "")) || new URL(req.url ?? "/", "http://x").searchParams.get("stream") === "1";

/** Stream a request's events as SSE until it ends (`step`, `proposal`, `error`, then `done`). */
function streamRequest(ai: AiService, requestId: string, res: ServerResponse): void {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    const keep = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
    let ended = false;
    const end = () => {
        if (ended) return;
        ended = true;
        clearInterval(keep);
        off();
        send("done", ai.requestView(requestId));
        res.end();
    };
    const onMsg = (m: AiEventMessage) => {
        const event = m.type.replace(/^ai\./, "");
        send(event, m);
        if (event === "proposal" || event === "error") queueMicrotask(end);
    };
    const off = ai.subscribe(requestId, onMsg);
    res.on("close", () => {
        clearInterval(keep);
        off();
    });
}

export function aiRoutes(ai: AiService, h: Helpers): AiRoute[] {
    const r: AiRoute[] = [];
    const add = (method: string, re: RegExp, handle: AiRoute["handle"]) => r.push({ method, re, handle });

    add("GET", /^\/api\/ai\/status$/, async (_req, res, _m, who) => h.json(res, 200, ai.status(who)));

    const start = (kind: AiKind) => async (req: IncomingMessage, res: ServerResponse, _m: RegExpExecArray, who: Who) => {
        const b = (await h.body<{ slug?: string; prompt?: string; from?: string }>(req)) ?? {};
        const started = ai.start(kind, b, who);
        if (wantsSse(req)) return streamRequest(ai, started.requestId, res);
        h.json(res, 202, started);
    };
    add("POST", /^\/api\/ai\/changes$/, start("changes"));
    add("POST", /^\/api\/ai\/room$/, start("room"));
    add("POST", /^\/api\/ai\/object$/, start("object"));

    add("GET", /^\/api\/ai\/requests\/([A-Za-z0-9_]+)$/, async (_req, res, m) => h.json(res, 200, ai.requestView(m[1])));
    add("DELETE", /^\/api\/ai\/requests\/([A-Za-z0-9_]+)$/, async (_req, res, m, who) => h.json(res, 200, ai.cancel(m[1], who)));

    add("GET", /^\/api\/ai\/proposals$/, async (req, res) => {
        const slug = new URL(req.url ?? "/", "http://x").searchParams.get("slug") ?? undefined;
        h.json(res, 200, ai.list(slug));
    });
    add("GET", /^\/api\/ai\/proposals\/([A-Za-z0-9_]+)$/, async (_req, res, m) => h.json(res, 200, ai.get(m[1])));
    add("POST", /^\/api\/ai\/proposals\/([A-Za-z0-9_]+)\/accept$/, async (req, res, m, who) => {
        const b = (await h.body<{ variant?: string; name?: string }>(req).catch(() => ({}))) ?? {};
        h.json(res, 200, await ai.accept(m[1], b, who));
    });
    add("POST", /^\/api\/ai\/proposals\/([A-Za-z0-9_]+)\/refine$/, async (req, res, m, who) => {
        const b = (await h.body<{ text?: string }>(req)) ?? {};
        const started = ai.refine(m[1], String(b.text ?? ""), who);
        if (wantsSse(req)) return streamRequest(ai, started.requestId, res);
        h.json(res, 202, started);
    });
    add("DELETE", /^\/api\/ai\/proposals\/([A-Za-z0-9_]+)$/, async (_req, res, m, who) => h.json(res, 200, ai.discard(m[1], who)));
    add("GET", /^\/api\/ai\/proposals\/([A-Za-z0-9_]+)\/renders\/([ABC])\/([0-3])\.png$/, async (_req, res, m) => {
        const png = ai.renderFile(m[1], m[2], Number(m[3]));
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, max-age=86400", "Content-Length": png.length });
        res.end(png);
    });

    add("GET", /^\/api\/ai\/objects$/, async (req, res) => {
        const slug = new URL(req.url ?? "/", "http://x").searchParams.get("slug");
        h.json(res, 200, ai.objects(slug));
    });
    add("GET", /^\/api\/ai\/styles$/, async (_req, res) => h.json(res, 200, ai.styles()));
    return r;
}

