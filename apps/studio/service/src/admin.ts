// The admin dashboard: the game worlds under the runtime data root (`<data>/gamemodes/<id>/game.sqlite`), their
// accounts, saves and operator log read straight from SQLite, and operator actions and rank changes made through
// `kit-server operator` (the running world takes actions on its next tick). Reads need a session; changes need
// `owner`, or the local `--no-auth` admin.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { HttpError, type CharacterRow, type OperatorEntry, type Overview, type PackUpgrade, type Epoch, type PlayerRow, type RoomBounds, type Sanction, type SaveFacts, type WorldSummary } from "../../src/api-types.ts";
import { runtimeDataRoot } from "../../../../tools/runtime-paths.mjs";
import { requireOwner, type Who } from "./auth.ts";
import { roomAt, type GameCatalog } from "./catalog.ts";
import { ACCOUNT_KEY_SQL, accountKey, BANNED_UNTIL, MUTED_UNTIL, operatorHead, type OperatorAction, worldDb, worldsDir } from "./kit-server.ts";
import type { Logger, LogLine } from "./log.ts";

type Helpers = {
    json: (res: ServerResponse, status: number, body: unknown) => void;
    body: <T>(req: IncomingMessage) => Promise<T>;
};
export type AdminRoute = {
    method: string;
    re: RegExp;
    handle: (
        req: IncomingMessage,
        res: ServerResponse,
        m: RegExpExecArray,
        who: Who,
    ) => Promise<void>;
};

/** The actions the dashboard offers: kit-server's operator actions, `erase` and a pack `upgrade`. */
const ACTIONS = ["mute", "unmute", "kick", "ban", "restore", "rollback", "rename", "erase", "upgrade", "announce"];
/** Actions on the whole world, which name no account. */
const WORLDWIDE = ["upgrade", "announce"];

/** kit-server tick.rs `write_status`; `staleMs` is how old it may get before the server counts as down. */
type LiveStatus = { updatedMs: number; staleMs: number; bootMs?: number; tick: number; online: Array<Row & { key: string }> };
type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown) =>
    typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : null;
/** `u64::MAX`, kit-server's "until lifted", parses past every safe integer */
function sanction(until: unknown, tick: number): Sanction {
    const u = num(until);
    if (u === null || u <= tick) return null;
    return u > Number.MAX_SAFE_INTEGER ? "forever" : u;
}

/** kit-server reads a character's art from these templates, `{item}` being its first equipped item or `default` */
function artUrl(setting: string, item: number | null): string | null {
    const t = process.env[setting];
    if (!t) return null;
    return t.replace("{item}", item === null ? "default" : String(item));
}

/** What a save says to the console; a game without a `saveFacts` says nothing beyond the engine's fields. */
export type Facts = (save: Row) => SaveFacts;
const noFacts: Facts = () => ({ time: {}, visits: {}, columns: {}, details: [], totals: {} });
const favourite = (time: Record<string, number>): string | null => Object.entries(time).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
/** accounts.created_at is epoch seconds (a digit string) or ISO */
export function createdMs(v: unknown): number | null {
    if (v === null || v === undefined || v === "") return null;
    const s = String(v);
    const ms = /^\d+$/.test(s) ? Number(s) * 1000 : Date.parse(s);
    return Number.isNaN(ms) ? null : ms;
}

export class GameWorlds {
    readonly dir: string;
    private readonly dataRoot: string;
    readonly rooms: () => RoomBounds[];
    private readonly log: Logger;
    private readonly facts: Facts;
    /** game.json `gamemodes` ids, a world each; <data>/gamemodes also holds other games and preview worlds */
    private readonly gamemodes: string[];
    constructor(root: string, gamemodes: string[], rooms: () => RoomBounds[] = () => [], log: Logger = () => {}, facts: Facts = noFacts) {
        this.gamemodes = gamemodes;
        this.dataRoot = runtimeDataRoot(root);
        this.dir = worldsDir(this.dataRoot);
        this.rooms = rooms;
        this.log = log;
        this.facts = facts;
    }

    /** A save's JSON; a corrupt one is logged and reads as empty, so its account still lists. */
    private save(world: string, account: unknown, json: unknown): Row | null {
        if (json === null || json === undefined) return null;
        try {
            return JSON.parse(String(json)) as Row;
        } catch (e) {
            this.log({ msg: "corrupt save", world, account: String(account), err: (e as Error).message });
            return null;
        }
    }

    /** the game worlds that have a database */
    ids(): string[] {
        return this.gamemodes.filter((id) => existsSync(this.db(id))).sort();
    }

    db(id: string): string {
        return worldDb(this.dataRoot, id);
    }

    /** the running server's status.json, or null when it is missing or stale */
    live(id: string, now = Date.now()): LiveStatus | null {
        try {
            const s = JSON.parse(readFileSync(path.join(this.dir, id, "status.json"), "utf8")) as LiveStatus;
            return now - s.updatedMs < s.staleMs ? s : null;
        } catch {
            return null;
        }
    }

    private open<T>(id: string, fn: (db: DatabaseSync) => T, readOnly = true): T {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id) || !existsSync(this.db(id)))
            throw new HttpError(404, `no world ${id}`);
        const db = new DatabaseSync(this.db(id), { readOnly });
        try {
            db.exec("PRAGMA busy_timeout = 5000");
            return fn(db);
        } finally {
            db.close();
        }
    }

    summary(id: string): WorldSummary {
        return this.open(id, (db) => {
            const has = (t: string) =>
                !!db
                    .prepare(
                        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
                    )
                    .get(t);
            const count = (sql: string) =>
                num((db.prepare(sql).get() as Row | undefined)?.n) ?? 0;
            const w = (
                has("world_state")
                    ? db
                            .prepare(
                                "SELECT tick, tick_ms, genesis_ms FROM world_state WHERE world_id = ?",
                            )
                            .get(id)
                    : undefined
            ) as Row | undefined;
            const live = this.live(id);
            return {
                id,
                server: { up: !!live, updatedMs: live?.updatedMs ?? null, online: live?.online.length ?? 0 },
                tick: live?.tick ?? num(w?.tick) ?? 0,
                tickMs: num(w?.tick_ms) ?? 0,
                genesisMs: num(w?.genesis_ms) ?? 0,
                accounts: has("accounts")
                    ? count("SELECT count(*) AS n FROM accounts")
                    : 0,
                saves: has("player_states")
                    ? count("SELECT count(*) AS n FROM player_states")
                    : 0,
                pendingActions: has("operator_requests")
                    ? count(
                            "SELECT count(*) AS n FROM operator_requests WHERE taken_tick IS NULL",
                        )
                    : 0,
                lastSave: has("player_states")
                    ? str(
                            (
                                db
                                    .prepare("SELECT max(updated_at) AS t FROM player_states")
                                    .get() as Row | undefined
                            )?.t,
                        )
                    : null,
            };
        });
    }

    players(id: string): PlayerRow[] {
        return this.open(id, (db) => {
            const accounts = db
                .prepare("SELECT * FROM accounts ORDER BY id")
                .all() as Row[];
            const saves = new Map(
                (
                    db
                        .prepare(
                            "SELECT account_name, state_json, updated_at FROM player_states",
                        )
                        .all() as Row[]
                ).map((r) => [String(r.account_name), r]),
            );
            const live = this.live(id);
            const online = new Map(live?.online.map((p) => [p.key, p]));
            const tick = live?.tick ?? num((db.prepare("SELECT tick FROM world_state WHERE world_id = ?").get(id) as Row | undefined)?.tick) ?? 0;
            const rooms = this.rooms();
            return accounts.map((a) => {
                const key = a.id == null ? String(a.username) : accountKey(num(a.id)!);
                const on = online.get(key);
                const s = saves.get(key);
                const save = this.save(id, key, s?.state_json) ?? {};
                const loc = (on ?? save.location) as Row | undefined;
                const props = ((save.content as Row | undefined)?.props ?? {}) as Row;
                const facts = this.facts(save);
                return {
                    key,
                    id: num(a.id),
                    account: String(a.username),
                    name: str(on?.name) ?? str(save.name) ?? String(a.username),
                    rank: str(a.permission_level) ?? "player",
                    signInWallet: str(a.privy_did),
                    chainAddress: str(a.chain_address),
                    createdAt: str(a.created_at),
                    updatedAt: str(s?.updated_at),
                    location: loc
                        ? {
                                x: num(loc.x) ?? 0,
                                y: num(loc.y) ?? 0,
                                level: num(loc.level) ?? 0,
                            }
                        : null,
                    hitpoints: num(save.hitpoints),
                    online: !!on,
                    mutedUntil: sanction(on ? on.mutedUntil : props[MUTED_UNTIL], tick),
                    bannedUntil: sanction(on ? on.bannedUntil : props[BANNED_UNTIL], tick),
                    room: loc ? roomAt(rooms, num(loc.x) ?? 0, num(loc.y) ?? 0) : null,
                    favouriteRoom: favourite(facts.time),
                    playSeconds: Object.values(facts.time).reduce((a, b) => a + b, 0),
                    columns: facts.columns,
                };
            });
        });
    }

    /** one account's save, the ticks a rollback can return to, and what the game reads out of the save */
    player(id: string, key: string): { save: unknown; history: number[]; facts: SaveFacts } {
        return this.open(id, (db) => {
            const s = db
                .prepare("SELECT state_json FROM player_states WHERE account_name = ?")
                .get(key) as Row | undefined;
            const history = (
                db
                    .prepare(
                        "SELECT tick FROM save_history WHERE world_id = ? AND account = ? ORDER BY tick DESC LIMIT 50",
                    )
                    .all(id, key) as Row[]
            ).map((r) => num(r.tick) ?? 0);
            const save = this.save(id, key, s?.state_json);
            return { save, history, facts: this.facts(save ?? {}) };
        });
    }

    /** the Overview section: who is here, who joined when, where everyone is and which rooms hold them longest */
    overview(id: string, now = Date.now()): Overview {
        return this.open(id, (db) => {
            const has = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
            const accounts = has("accounts") ? (db.prepare("SELECT * FROM accounts").all() as Row[]) : [];
            const saves = has("player_states") ? (db.prepare("SELECT account_name, state_json FROM player_states").all() as Row[]) : [];
            const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
            const days = Array.from({ length: 14 }, (_, i) => day(now - (13 - i) * 86_400_000));
            const perDay = new Map(days.map((d) => [d, 0]));
            for (const a of accounts) {
                const ms = createdMs(a.created_at);
                if (ms !== null && perDay.has(day(ms))) perDay.set(day(ms), perDay.get(day(ms))! + 1);
            }
            const rooms = this.rooms();
            const byRoom = new Map<string | null, number>();
            for (const p of this.live(id)?.online ?? []) {
                const r = roomAt(rooms, num(p.x) ?? 0, num(p.y) ?? 0);
                byRoom.set(r, (byRoom.get(r) ?? 0) + 1);
            }
            const time = new Map<string, { seconds: number; visits: number }>();
            const totals: Record<string, number> = {};
            for (const s of saves) {
                const save = this.save(id, s.account_name, s.state_json);
                if (!save) continue;
                const facts = this.facts(save);
                for (const [room, sec] of Object.entries(facts.time)) {
                    const t = time.get(room) ?? { seconds: 0, visits: 0 };
                    t.seconds += sec;
                    time.set(room, t);
                }
                for (const [room, n] of Object.entries(facts.visits)) {
                    const t = time.get(room) ?? { seconds: 0, visits: 0 };
                    t.visits += n;
                    time.set(room, t);
                }
                for (const [label, n] of Object.entries(facts.totals)) totals[label] = (totals[label] ?? 0) + n;
            }
            return {
                online: this.live(id)?.online.length ?? 0,
                accounts: accounts.length,
                guests: accounts.filter((a) => str(a.guest_key_hash) && !str(a.privy_did)).length,
                signedIn: accounts.filter((a) => str(a.privy_did) || str(a.password_hash)).length,
                newPerDay: days.map((d) => ({ day: d, count: perDay.get(d) ?? 0 })),
                byRoom: [...byRoom].map(([room, count]) => ({ room, count })).sort((a, b) => b.count - a.count),
                topRooms: [...time].map(([room, t]) => ({ room, ...t })).sort((a, b) => b.seconds - a.seconds),
                totals,
            };
        });
    }

    /** the Operations section's tables: the world's epochs and the pack upgrades queued for it */
    ops(id: string): { epochs: Epoch[]; upgrades: PackUpgrade[] } {
        return this.open(id, (db) => {
            const has = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
            return {
                epochs: has("epochs")
                    ? (db.prepare("SELECT id, start_tick, pack, reason FROM epochs WHERE world_id = ? ORDER BY id DESC LIMIT 100").all(id) as Row[]).map((r) => ({ id: num(r.id) ?? 0, startTick: num(r.start_tick) ?? 0, pack: String(r.pack), reason: String(r.reason) }))
                    : [],
                upgrades: has("pack_upgrades")
                    ? (db.prepare("SELECT id, pack, taken_tick FROM pack_upgrades WHERE world_id = ? ORDER BY id DESC LIMIT 100").all(id) as Row[]).map((r) => ({ id: num(r.id) ?? 0, pack: String(r.pack), takenTick: num(r.taken_tick) }))
                    : [],
            };
        });
    }

    /** every character token the listener has seen, with the metadata kit-server composes for it */
    characters(id: string): CharacterRow[] {
        return this.open(id, (db) => {
            if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'characters'").get()) return [];
            const tick = this.live(id)?.tick ?? num((db.prepare("SELECT tick FROM world_state WHERE world_id = ?").get(id) as Row | undefined)?.tick) ?? 0;
            const hasToken = !!db.prepare("SELECT 1 FROM pragma_table_info('accounts') WHERE name = 'character_token_id'").get();
            const rows = db
                .prepare(
                    hasToken
                        ? `SELECT c.token_id, c.owner, c.account, a.username, s.state_json FROM characters c LEFT JOIN accounts a ON a.character_token_id = c.token_id LEFT JOIN player_states s ON s.account_name = ${ACCOUNT_KEY_SQL} ORDER BY c.token_id`
                        : "SELECT token_id, owner, account, NULL AS username, NULL AS state_json FROM characters ORDER BY token_id",
                )
                .all() as Row[];
            return rows.map((r) => {
                const save = this.save(id, r.account ?? r.username, r.state_json) ?? {};
                const tokenId = num(r.token_id) ?? 0;
                const equipment = Array.isArray(save.equipment) ? (save.equipment as Row[]) : [];
                const item = num(equipment.find((e) => e.slot === 0)?.itemId);
                const banned = sanction(((save.content as Row | undefined)?.props as Row | undefined)?.[BANNED_UNTIL], tick);
                return {
                    tokenId,
                    owner: String(r.owner),
                    account: str(r.account) ?? str(r.username),
                    name: str(save.name) ?? str(r.username) ?? `Character #${tokenId}`,
                    status: banned === null ? "Active" : "Banned",
                    item,
                    image: artUrl("RUNIC_CHARACTER_IMAGE", item),
                    model: artUrl("RUNIC_CHARACTER_MODEL", item),
                };
            });
        });
    }

    operatorLog(id: string, limit = 100): OperatorEntry[] {
        return this.open(id, (db) =>
            (
                db
                    .prepare(
                        "SELECT id, record, taken_tick FROM operator_requests WHERE world_id = ? ORDER BY id DESC LIMIT ?",
                    )
                    .all(id, limit) as Row[]
            ).map((r) => {
                let record: Row = {};
                try {
                    record = JSON.parse(
                        Buffer.from(r.record as Uint8Array).toString("utf8"),
                    ) as Row;
                } catch {
                    /* not a console record */
                }
                return {
                    id: num(r.id) ?? 0,
                    takenTick: num(r.taken_tick),
                    operator: str(record.operator),
                    action: (record.action as OperatorEntry["action"] | undefined) ?? null,
                };
            }),
        );
    }
}

/** runs `kit-server operator <args>`; resolves to its last stderr line */
export type Operator = (args: string[]) => Promise<string>;

export function kitServerOperator(root: string, { cmd, pre }: { cmd: string; pre: string[] }): Operator {
    const run = promisify(execFile);
    return async (args) => {
        try {
            const r = await run(cmd, [...pre, "operator", ...args], { cwd: root, timeout: 600_000 });
            return (r.stderr.trim().split("\n").pop() ?? "").replace(/^kit-server: /, "");
        } catch (e) {
            const err = e as Error & { stderr?: string };
            throw new HttpError(
                400,
                (err.stderr?.trim().split("\n").pop() ?? err.message).replace(
                    /^kit-server: /,
                    "",
                ),
            );
        }
    };
}

/** the operator command line for one action, after checking its arguments */
export function operatorArgs(
    world: string,
    db: string,
    by: string,
    action: string,
    account: string,
    args: Record<string, unknown>,
    /** the checkout an `upgrade` bundle must live in */
    root = "/",
): string[] {
    if (!ACTIONS.includes(action))
        throw new HttpError(
            400,
            `action: one of ${ACTIONS.join(", ")}`,
        );
    const head = operatorHead(world, db, by);
    if (action === "upgrade") {
        // The bundle is a built pack under the checkout; the operator command stores it and queues the switch.
        const bundle = path.resolve(String(args.bundle ?? ""));
        if (!bundle.endsWith(".js") || !bundle.startsWith(path.resolve(root) + path.sep) || !existsSync(bundle)) throw new HttpError(400, "bundle: a built pack.js inside the checkout");
        return [...head, "upgrade", bundle];
    }
    if (action === "announce") {
        const text = typeof args.text === "string" ? args.text.trim() : "";
        // One line in the chat box, from the game.
        if (!text || text.length > 200 || /[\u0000-\u001f\u007f]/.test(text)) throw new HttpError(400, "text: 1 to 200 characters on one line");
        return [...head, "actions", JSON.stringify([{ kind: "announce", text } satisfies OperatorAction])];
    }
    const target = loginName(account);
    if (action === "erase") return [...head, "erase", target];
    const whole = (name: string, fallback?: number): number => {
        const n = Number(args[name] ?? fallback ?? NaN);
        if (!Number.isInteger(n) || n < 0)
            throw new HttpError(400, `${name}: a whole number`);
        return n;
    };
    const name = (): string => {
        const v = args.name;
        if (typeof v !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9 _-]{0,11}$/.test(v.trim()))
            throw new HttpError(400, "name: 1 to 12 letters, digits, spaces, _ or -");
        return v.trim();
    };
    const op: OperatorAction =
        action === "mute" || action === "ban"
            ? { kind: action, target, ticks: whole("ticks", 0) }
            : action === "unmute" || action === "kick"
              ? { kind: action, target }
              : action === "restore"
                ? { kind: "restore_item", target, item: whole("item"), quantity: whole("quantity") }
                : action === "rollback"
                  ? { kind: "rollback", target, tick: whole("tick") }
                  : { kind: "rename", target, name: name() };
    return [...head, "actions", JSON.stringify([op])];
}

/** the operator command line that sets an account's rank, read at its next login */
export function rankArgs(world: string, db: string, by: string, account: string, rank: string): string[] {
    return [...operatorHead(world, db, by), "rank", loginName(account), rank];
}

/** No leading "-": the operator command reads its flags from anywhere in the line. */
function loginName(account: string): string {
    if (!/^[a-z0-9_][a-z0-9 _-]{0,11}$/.test(account))
        throw new HttpError(400, "account: a login name");
    return account;
}

export type AdminDeps = {
    log: Logger;
    /** the checkout: where an upgrade's pack.js must live */
    root: string;
    /** the game's catalogs (src/catalog.ts); absent: the catalog routes answer empty */
    catalog?: GameCatalog;
    /** the service's last log lines, for the Operations tail */
    recent?: () => LogLine[];
    /** a running kit-server's public URL (BUILDER_GAME_URL): token metadata is fetched from it when set */
    gameUrl?: string;
    /** the game's built pack, an upgrade's default bundle */
    pack?: string;
    /** game.json `defaultGamemode`: the world the console opens on */
    defaultWorld?: string;
};

export function adminRoutes(
    worlds: GameWorlds,
    operator: Operator,
    d: AdminDeps,
    h: Helpers,
): AdminRoute[] {
    const r: AdminRoute[] = [];
    const add = (method: string, re: RegExp, handle: AdminRoute["handle"]) =>
        r.push({ method, re, handle });
    const world = "([a-z0-9][a-z0-9-]*)";
    add("GET", /^\/api\/admin\/worlds$/, async (_req, res) =>
        h.json(res, 200, {
            dir: worlds.dir,
            defaultWorld: d.defaultWorld ?? null,
            worlds: worlds.ids().map((id) => worlds.summary(id)),
        }),
    );
    add("GET", new RegExp(`^/api/admin/worlds/${world}/overview$`), async (_req, res, m) => h.json(res, 200, worlds.overview(m[1])));
    add("GET", new RegExp(`^/api/admin/worlds/${world}/ops$`), async (_req, res, m) => h.json(res, 200, { ...worlds.ops(m[1]), log: d.recent?.() ?? [], pack: d.pack ? path.relative(d.root, d.pack) : null }));
    add("GET", new RegExp(`^/api/admin/worlds/${world}/chain$`), async (_req, res, m) => {
        const characters = worlds.characters(m[1]);
        const art = d.catalog?.art() ?? null;
        // Without the env templates the art comes from the game's built art files, when they exist.
        const local = (item: number | null, ext: string) => (art && existsSync(path.join(art, `${item ?? "default"}.${ext}`)) ? `/api/admin/art/${item ?? "default"}.${ext}` : null);
        const rows = await Promise.all(
            characters.map(async (c) => {
                let live: Record<string, unknown> | null = null;
                if (d.gameUrl) {
                    try {
                        const res = await fetch(`${d.gameUrl.replace(/\/$/, "")}/api/character/${c.tokenId}`, { signal: AbortSignal.timeout(3000) });
                        if (res.ok) live = (await res.json()) as Record<string, unknown>;
                    } catch {
                        /* the live server is down: the composed metadata stands */
                    }
                }
                return { ...c, image: c.image ?? local(c.item, "png"), model: c.model ?? local(c.item, "glb"), live };
            }),
        );
        h.json(res, 200, { deployments: d.catalog?.deployments() ?? [], gameUrl: d.gameUrl ?? null, characters: rows });
    });
    add("GET", /^\/api\/admin\/art\/(default|\d+)\.(png|glb)$/, async (_req, res, m) => {
        const art = d.catalog?.art();
        const file = art ? path.join(art, `${m[1]}.${m[2]}`) : "";
        if (!file || !existsSync(file)) throw new HttpError(404, "no art for that item");
        res.writeHead(200, { "Content-Type": m[2] === "png" ? "image/png" : "model/gltf-binary", "Cache-Control": "public, max-age=60" });
        res.end(readFileSync(file));
    });
    add("GET", /^\/api\/admin\/catalog\/rooms$/, async (_req, res) => h.json(res, 200, d.catalog?.roomCards() ?? []));
    add("GET", /^\/api\/admin\/catalog\/objects$/, async (_req, res) => h.json(res, 200, d.catalog?.objects() ?? { objects: [], usage: {} }));
    add("GET", /^\/api\/admin\/catalog\/items$/, async (_req, res) => h.json(res, 200, d.catalog?.items() ?? { objs: [], items: {} }));
    add("GET", /^\/api\/admin\/catalog\/effects$/, async (_req, res) => h.json(res, 200, (await d.catalog?.effects()) ?? { particles: {}, effects: {}, periods: [], palette: [], looks: {} }));
    add("GET", new RegExp(`^/api/admin/worlds/${world}$`), async (_req, res, m) =>
        h.json(res, 200, {
            ...worlds.summary(m[1]),
            players: worlds.players(m[1]),
            log: worlds.operatorLog(m[1]),
        }),
    );
    add(
        "GET",
        // The key arrives URL-encoded (`#1` as `%231`); it is a bound parameter, never part of the SQL.
        new RegExp(`^/api/admin/worlds/${world}/saves/([^/]+)$`),
        async (_req, res, m) =>
            h.json(res, 200, worlds.player(m[1], decodeURIComponent(m[2]))),
    );
    add(
        "POST",
        new RegExp(`^/api/admin/worlds/${world}/actions$`),
        async (req, res, m, who) => {
            requireOwner(who);
            const b = await h.body<{
                action?: string;
                account?: string;
                args?: Record<string, unknown>;
            }>(req);
            // An upgrade's bundle defaults to the game's built pack.
            const upgrade = b?.action === "upgrade";
            const worldwide = WORLDWIDE.includes(String(b?.action));
            const args = operatorArgs(
                m[1],
                worlds.db(m[1]),
                who.label,
                String(b?.action),
                worldwide ? "world" : String(b?.account),
                upgrade && d.pack ? { bundle: d.pack, ...b?.args } : (b?.args ?? {}),
                d.root,
            );
            // The operator command queues actions for any name; only known accounts get one.
            if (!worldwide && !worlds.players(m[1]).some((p) => p.account === b.account)) throw new HttpError(404, `no account ${b.account}`);
            const out = await operator(args);
            d.log({
                msg: "admin action",
                world: m[1],
                action: b.action,
                account: b.account,
                args: b.args,
                by: who.label,
            });
            h.json(res, 200, { ok: true, message: out });
        },
    );
    add(
        "POST",
        new RegExp(`^/api/admin/worlds/${world}/rank$`),
        async (req, res, m, who) => {
            requireOwner(who);
            const b = await h.body<{ account?: string; rank?: string }>(req);
            await operator(rankArgs(m[1], worlds.db(m[1]), who.label, String(b?.account), String(b?.rank)));
            d.log({
                msg: "admin rank",
                world: m[1],
                account: b.account,
                rank: b.rank,
                by: who.label,
            });
            h.json(res, 200, { ok: true });
        },
    );
    return r;
}
