// Routes", "Rooms API"). Auth first: /auth/* is open, everything else needs a session (401) by an
// allow-listed address (403). Long operations stream server-sent events (`line`, then `done` or `error`).

import type { IncomingMessage, ServerResponse } from "node:http";

import { HttpError, type EditRequest } from "../../src/api-types.ts";
import { NEW_ROOM_SIZE, type Room } from "../../src/model/room.ts";
import { adminRoutes, type GameWorlds, type Operator } from "./admin.ts";
import type { AdminList } from "./admins.ts";
import { aiRoutes } from "./ai/routes.ts";
import type { AiService } from "./ai/service.ts";
import { clearSessionCookie, LOCAL_WHO, requireOwner, sessionToken, setSessionCookie, type SessionStore, type Who } from "./auth.ts";
import { checkRoom } from "./authoring-cli.ts";
import type { GameCatalog } from "./catalog.ts";
import type { Config } from "./config.ts";
import { CSP_REPORT_PATH, cspReports } from "./csp-report.ts";
import type { Route, Sse, StudioGame } from "./game.ts";
import { loadLibrary, loadLibraryMeshes } from "./library.ts";
import type { LiveWorld } from "./live.ts";
import type { Logger, LogLine } from "./log.ts";
import type { Editor, RoomStore } from "./rooms.ts";
import type { RunicUpdates } from "./runic-updates.ts";
import type { Previews } from "./runic.ts";
import { SignInError, verifySignIn } from "./wallet.ts";

export type Deps = {
    cfg: Config;
    store: RoomStore;
    sessions: SessionStore;
    admins: AdminList;
    log: Logger;
    /** the service's recent log lines (main.ts keeps a ring); the console's Operations tail */
    recent?: () => LogLine[];
    /** "Describe it" (src/ai); absent: the /api/ai routes 404 */
    ai?: AiService;
    /** the running game world by id (in-world building and publish); absent: those routes 404 */
    live?: (world: string) => LiveWorld;
    /** the world in-world building edits go to (the game's default gamemode) */
    liveWorld?: string;
    /** Play's preview worlds, and the one kept up to date as its room changes */
    previews: Previews;
    runicUpdates?: RunicUpdates;
    /** the game's own studio service (game.json `studio.service`); absent: its routes 404 */
    game?: StudioGame;
    /** the admin dashboard: the game's worlds, their `kit-server operator` and catalogs; absent: those routes 404 */
    worlds?: GameWorlds;
    operator?: Operator;
    catalog?: GameCatalog;
};

export function json(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
    const s = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...extra });
    res.end(s);
}

async function body<T = unknown>(req: IncomingMessage, max = 4 * 1024 * 1024): Promise<T> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req) {
        size += (c as Buffer).length;
        if (size > max) throw new HttpError(413, `body over ${max} bytes`);
        chunks.push(c as Buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    return (text ? JSON.parse(text) : undefined) as T;
}

function sse(res: ServerResponse): Sse {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}\n\n`);
    const keep = setInterval(() => res.write(": keep-alive\n\n"), 15_000);
    const end = () => {
        clearInterval(keep);
        res.end();
    };
    return {
        line: (l) => send("line", l),
        done: (v) => {
            send("done", v);
            end();
        },
        error: (e) => {
            const he = e instanceof HttpError ? e : undefined;
            send("error", { status: he?.status ?? 500, message: (e as Error).message, details: he?.details });
            end();
        },
    };
}

export const editorOf = (who: Who): Editor => ({ address: who.address, label: who.label });

/** Bearer sessions: the game client sends its wallet sign-in token; each token is verified once. */
const bearers = new Map<string, { who: Who; expires: number }>();

async function bearerWho(token: string, d: Deps): Promise<Who | null> {
    const hit = bearers.get(token);
    if (hit && hit.expires > Date.now()) return hit.who;
    let wallet: string;
    try {
        wallet = await verifySignIn(token, d.cfg.signInHosts);
    } catch (e) {
        if (!(e instanceof SignInError)) throw e;
        return null;
    }
    const admin = d.admins.find(wallet);
    if (!admin) throw new HttpError(403, `${wallet} is not an admin wallet`);
    const who: Who = { address: admin.address, label: admin.label, owner: admin.owner };
    if (bearers.size > 256) bearers.clear();
    bearers.set(token, { who, expires: Date.now() + 10 * 60_000 });
    return who;
}

/** The session behind a request (or the local admin in --no-auth); null when there is none. */
export async function whoIs(req: IncomingMessage, d: Deps): Promise<Who | null> {
    if (d.cfg.noAuth) return LOCAL_WHO;
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    const s = bearer ? await bearerWho(bearer, d) : d.sessions.get(sessionToken(req));
    if (!s) return null;
    const admin = d.admins.find(s.address);
    if (!admin) {
        d.sessions.revokeAddress(s.address);
        throw new HttpError(403, "not an admin (removed from the admin list)");
    }
    return { address: s.address, label: admin.label, owner: admin.owner };
}

export function routes(d: Deps): Route[] {
    let previewGeneration = 0;
    let previewRoom: string | undefined;
    const { store, cfg } = d;
    const r: Route[] = [];
    const add = (method: string, re: RegExp, handle: Route["handle"]) => r.push({ method, re, handle });


    // ------------------------------------------------------------ rooms
    add("GET", /^\/api\/rooms$/, async (_req, res) => json(res, 200, store.list()));
    add("POST", /^\/api\/rooms$/, async (req, res, _m, who) => {
        const b = await body<{ slug?: string; name?: string; w?: number; h?: number; floor?: string; shell?: string }>(req);
        const lib = await loadLibrary();
        const floor = b.floor ?? lib.floors[0]?.key ?? "carpet";
        const shell = b.shell ?? (lib.objects.find((o) => o.key === "drywall") ?? lib.objects.find((o) => o.category === "wall"))?.key ?? "drywall";
        json(res, 201, await store.create({ slug: String(b.slug ?? ""), name: String(b.name ?? ""), w: b.w === undefined ? NEW_ROOM_SIZE : Number(b.w), h: b.h === undefined ? NEW_ROOM_SIZE : Number(b.h), floor, shell }, editorOf(who)));
    });
    add("GET", /^\/api\/rooms\/([a-z0-9-]+)$/, async (_req, res, m) => json(res, 200, store.get(m[1]).room));
    add("PUT", /^\/api\/rooms\/([a-z0-9-]+)$/, async (req, res, m, who) => json(res, 200, store.replace(m[1], await body<Room>(req), editorOf(who))));
    add("POST", /^\/api\/rooms\/([a-z0-9-]+)\/commit$/, async (_req, res, m) => {
        await store.flush(m[1]);
        res.writeHead(204);
        res.end();
    });
    // Ask for a review: the room is checked and marked "review" for an owner to publish.
    add("POST", /^\/api\/rooms\/([a-z0-9-]+)\/submit$/, async (_req, res, m, who) => {
        const slug = m[1];
        const e = store.get(slug);
        const s = sse(res);
        try {
            await store.flush(slug);
            const check = await checkRoom(slug, s.line, cfg.roomsDir);
            await store.adoptDisk(slug);
            if (e.room.status !== "review") {
                store.setStatus(slug, "review", editorOf(who));
                s.line({ stream: "stdout", text: "[submit] status → review" });
            }
            await store.flush(slug);
            s.done({ check });
        } catch (err) {
            s.error(err);
        }
    });
    // An owner approves a room in review: it becomes the game's copy, then the world is rebuilt from the
    // approved copies (live while the server runs, else at its next boot).
    add("POST", /^\/api\/rooms\/([a-z0-9-]+)\/publish$/, async (_req, res, m, who) => {
        requireOwner(who);
        const s = sse(res);
        try {
            await store.publish(m[1], editorOf(who));
            s.line({ stream: "stdout", text: `[publish] ${m[1]} approved into the game` });
            s.done(d.live && d.liveWorld ? await d.live(d.liveWorld).publish(m[1], who.label, s.line) : null);
        } catch (err) {
            s.error(err);
        }
    });

    // ------------------------------------------------------------ library, schema, runs
    add("GET", /^\/api\/library$/, async (req, res) => json(res, 200, await loadLibrary(new URL(req.url ?? "/", "http://x").searchParams.has("reload"))));
    // the meshes the editor renders (world editor v2, spec §5): ETag = the library hash, 304 when unchanged
    add("GET", /^\/api\/library\/meshes$/, async (req, res) => {
        const { lib, body } = await loadLibraryMeshes(new URL(req.url ?? "/", "http://x").searchParams.has("reload"));
        const etag = `"${lib.hash}"`;
        if (req.headers["if-none-match"] === etag) {
            res.writeHead(304, { ETag: etag, "Cache-Control": "no-cache" });
            res.end();
            return;
        }
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", ETag: etag, "Cache-Control": "no-cache" });
        res.end(body);
    });
    add("POST", /^\/api\/check\/([a-z0-9-]+)$/, async (_req, res, m) => {
        store.get(m[1]);
        const s = sse(res);
        try {
            await store.flush(m[1]);
            const r = await checkRoom(m[1], s.line, cfg.roomsDir);
            await store.adoptDisk(m[1]);
            s.done(r);
        } catch (e) {
            s.error(e);
        }
    });
    // ------------------------------------------------------------ Play: the room in a preview world
    add("POST", /^\/api\/draft\/([a-z0-9-]+)\/session$/, async (_req, res, m) => {
        const generation = ++previewGeneration;
        previewRoom = m[1];
        d.runicUpdates?.close();
        const version = store.get(m[1]).version;
        await store.flush(m[1]);
        const check = await checkRoom(m[1], () => {}, cfg.roomsDir);
        if (generation !== previewGeneration) throw new HttpError(409, "Preview request cancelled");
        if (!check.ok) throw new HttpError(409, "Fix room errors before playing", check);
        const r = await d.previews.start({ room: m[1], roomsDir: cfg.roomsDir }, () => {});
        if (generation !== previewGeneration) throw new HttpError(409, "Preview request cancelled");
        d.runicUpdates?.open(m[1], version);
        d.runicUpdates?.changed(m[1], store.get(m[1]).version);
        json(res, 200, { ...r, slug: m[1] });
    });
    add("DELETE", /^\/api\/draft\/([a-z0-9-]+)\/session$/, async (_req, res, m) => {
        if (previewRoom === m[1]) {
            previewGeneration++;
            previewRoom = undefined;
        }
        d.runicUpdates?.close(m[1]);
        await d.previews.stop(m[1]);
        json(res, 200, { closed: true });
    });

    // ------------------------------------------------------------ the live world (in-world building)
    if (d.live && d.liveWorld) {
        const world = d.liveWorld;
        add("GET", /^\/api\/live\/rooms$/, async (_req, res) => json(res, 200, { world, rooms: d.live!(world).catalog() }));
        add("POST", /^\/api\/live\/rooms\/([a-z0-9-]+)\/edit$/, async (req, res, m, who) => {
            const b = await body<EditRequest>(req);
            if (!b || !["place", "rotate", "remove"].includes(String(b.op)) || !Number.isInteger(b.x) || !Number.isInteger(b.y)) throw new HttpError(400, "body: {op: place|rotate|remove, x, y, object?, rot?}");
            json(res, 200, await d.live!(world).edit(m[1], { op: b.op, object: b.object === undefined ? undefined : String(b.object), x: b.x, y: b.y, rot: b.rot === undefined ? undefined : Number(b.rot) }, editorOf(who)));
        });
        add("POST", /^\/api\/admin\/worlds\/([a-z0-9][a-z0-9-]*)\/publish$/, async (req, res, m, who) => {
            requireOwner(who);
            const b = await body<{ slug?: string }>(req);
            const slug = b?.slug === undefined ? undefined : String(b.slug);
            const s = sse(res);
            try {
                s.done(await d.live!(m[1]).publish(slug, who.label, s.line));
            } catch (e) {
                s.error(e);
            }
        });
    }

    // ------------------------------------------------------------ Describe it (src/ai)
    if (d.ai) r.push(...aiRoutes(d.ai, { json, body }));

    // ------------------------------------------------------------ the game's own areas (game.json studio.service)
    if (d.game?.service.routes) r.push(...d.game.service.routes({ dir: d.game.dir, root: cfg.root, log: d.log, h: { json, body, sse }, preview: d.previews.start }));

    // ------------------------------------------------------------ the admin dashboard (src/admin.ts)
    if (d.worlds && d.operator) r.push(...adminRoutes(d.worlds, d.operator, { log: d.log, root: cfg.root, catalog: d.catalog, recent: d.recent, gameUrl: cfg.gameUrl ?? undefined, pack: d.game?.pack, defaultWorld: d.game?.manifest.defaultGamemode }, { json, body }));
    return r;
}

// ------------------------------------------------------------------ auth routes

export async function handleAuth(req: IncomingMessage, res: ServerResponse, url: URL, d: Deps): Promise<boolean> {
    if (!url.pathname.startsWith("/auth/")) return false;
    const { cfg } = d;
    if (req.method === "GET" && url.pathname === "/auth/config") {
        json(res, 200, { noAuth: cfg.noAuth, chainId: cfg.chainId });
        return true;
    }
    if (req.method === "POST" && url.pathname === "/auth/wallet") {
        if (cfg.noAuth) return json(res, 200, LOCAL_WHO), true;
        const b = await body<{ identityToken?: string }>(req);
        if (typeof b?.identityToken !== "string") throw new HttpError(400, "body: {identityToken}");
        let wallet: string;
        try {
            wallet = await verifySignIn(b.identityToken, cfg.signInHosts);
        } catch (e) {
            if (!(e instanceof SignInError)) throw e;
            d.log({ msg: "sign-in refused", err: e.message });
            throw new HttpError(401, e.message);
        }
        const admin = d.admins.find(wallet);
        if (!admin) {
            d.log({ msg: "login refused: not an admin", wallet });
            throw new HttpError(403, `${wallet} is not an admin wallet`);
        }
        const s = d.sessions.create({ address: admin.address, label: admin.label, owner: admin.owner });
        setSessionCookie(res, s.token, cfg.sessionHours * 3600);
        d.log({ msg: "login", address: admin.address, label: admin.label, owner: admin.owner });
        json(res, 200, { address: admin.address, label: admin.label, owner: admin.owner });
        return true;
    }
    if (req.method === "GET" && url.pathname === "/auth/me") {
        const who = await whoIs(req, d);
        if (!who) throw new HttpError(401, "not signed in");
        json(res, 200, who);
        return true;
    }
    if (req.method === "POST" && url.pathname === "/auth/logout") {
        d.sessions.delete(sessionToken(req));
        clearSessionCookie(res);
        res.writeHead(204);
        res.end();
        return true;
    }
    throw new HttpError(404, `no route ${req.method} ${url.pathname}`);
}

export function makeHandler(d: Deps): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
    const table = routes(d);
    const reports = cspReports(d.log);
    return async (req, res) => {
        const url = new URL(req.url ?? "/", "http://x");
        const t0 = Date.now();
        // The game client calls from its own origin with a bearer token (its wallet sign-in token).
        const origin = req.headers.origin;
        if (origin && d.cfg.gameOrigins?.includes(origin)) {
            res.setHeader("Access-Control-Allow-Origin", origin);
            res.setHeader("Vary", "Origin");
            res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
            res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
            if (req.method === "OPTIONS") {
                res.writeHead(204);
                res.end();
                return;
            }
        }
        try {
            if (await reports(req, res, url)) return;
            if (await handleAuth(req, res, url, d)) return;
            const who = await whoIs(req, d);
            if (!who) throw new HttpError(401, "not signed in");
            for (const r of table) {
                const m = r.re.exec(url.pathname);
                if (m && r.method === req.method) {
                            await r.handle(req, res, m, who);
                    return;
                }
            }
            throw new HttpError(404, `no route ${req.method} ${url.pathname}`);
        } catch (e) {
            if (res.headersSent) {
                res.end();
                return;
            }
            if (e instanceof HttpError) json(res, e.status, { error: e.message, details: e.details });
            else if (e instanceof SyntaxError) json(res, 400, { error: e.message });
            else {
                d.log({ msg: "request failed", path: url.pathname, err: (e as Error).message, stack: (e as Error).stack?.split("\n").slice(1, 3).join(" | ") });
                json(res, 500, { error: (e as Error).message });
            }
        } finally {
            if (url.pathname !== "/api/rooms" && url.pathname !== CSP_REPORT_PATH && !url.pathname.startsWith("/auth/me")) d.log({ msg: "http", m: req.method, path: url.pathname, status: res.statusCode, ms: Date.now() - t0 });
        }
    };
}
