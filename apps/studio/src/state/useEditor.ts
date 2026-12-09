// Editor state for one room: the operation log (undo/redo) inside a LiveSession, tool and palette state,
// selection, the service's WebSocket (ops out, acks / remote ops / presence / trail / saved / status in,
// reconnect with backoff; the HTTP room is the fallback while connecting or when the service has no
// `/ws`, where the debounced PUT keeps working), "save now" (⌘S), submit for review, and the streamed check.

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";

import { api, stream, type CheckResult, type Line, type RoomStatus, type RoomSummary, type Session } from "../api.ts";
import type { AiMsg, Proposal } from "../ai/client.ts";
import { withObjects } from "../model/ghosts.ts";
import type { Library, LibraryObject } from "../model/library.ts";
import { describeOp } from "../model/describe.ts";
import { OpLog, type Op } from "../model/ops.ts";
import { roomProblems, type Edge, type Problem } from "../model/rules.ts";
import type { Room, Rot } from "../model/room.ts";
import { LiveSession, nextBackoff, trailPrune, wsUrl, type ClientMsg, type Peer, type ServerMsg, type TrailEntry, type Who } from "./live.ts";

export type Tool = "select" | "place" | "wall" | "floor" | "height" | "spawn" | "exit" | "special";
export type Selection = { kind: "placement"; index: number } | { kind: "exit"; index: number } | { kind: "special"; key: string } | { kind: "spawn" } | null;
/** live: syncing (unacked ops) / synced (acked, uncommitted) / saved (committed) / offline; http fallback: dirty / saving / saved; error either way */
export type SaveState = "saved" | "synced" | "syncing" | "offline" | "dirty" | "saving" | "error";
export type RunState = "idle" | "checking" | "submitting";
/** connecting: no hello yet (HTTP copy shown); live: socket up; offline: dropped after a hello, retrying; http: the API has no /ws */
export type Transport = "connecting" | "live" | "offline" | "http";

/** One line of the History tab's session feed: your edits and everyone else's, newest last. */
export type Activity = { id: number; who: Who | null; mine: boolean; label: string; at: number; kind: "edit" | "undo" | "redo" | "ai"; seq?: number; cost?: number };

export type ToolState = {
    tool: Tool;
    paletteKey: string | null;
    placeRot: Rot;
    wallKey: string;
    wallEdge: Edge;
    floorKey: string;
};

export type Editor = {
    slug: string;
    room: Room | null;
    lib: Library | null;
    rooms: RoomSummary[];
    error: string | null;
    tools: ToolState;
    setTools: (patch: Partial<ToolState>) => void;
    selection: Selection;
    setSelection: (s: Selection) => void;
    dispatch: (op: Op, label?: string) => void;
    undo: () => void;
    redo: () => void;
    canUndo: boolean;
    canRedo: boolean;
    saveState: SaveState;
    saveError: string | null;
    /** live: commit now; http fallback: PUT now */
    saveNow: () => Promise<void>;
    problems: Problem[];
    run: RunState;
    check: CheckResult | null;
    runCheck: () => Promise<void>;
    submit: () => Promise<void>;
    // live
    transport: Transport;
    version: number;
    me: Who | null;
    peers: Peer[];
    trail: TrailEntry[];
    status: RoomStatus | null;
    sendCursor: (x: number | null, y: number | null) => void;
    /** bumps once a second so fades re-render */
    now: number;
    /** this session's edits, yours and the room's other editors' (newest last) */
    activity: Activity[];
    /** round trip of the last acked edit (dispatch → ack), ms, and when it landed */
    lastAck: { ms: number; at: number } | null;
    /** the last time the service rejected one of our edits (a clash) */
    lastReject: { reason: string; at: number } | null;
    /** `ai.*` socket messages (and the late joiner's ready proposals from `hello`); returns the unsubscribe */
    onAi: (fn: (m: AiMsg | { type: "ai.hello"; proposals: Proposal[] }) => void) => () => void;
    /** an accepted proposal's batch (`seq`) becomes your newest undo step and one history line with its cost */
    claimAi: (seq: number, label: string, cost: number) => void;
    /** a history line that is not an op (a new object made with Describe it) */
    note: (label: string, cost?: number) => void;
    /** generated objects join the library (Describe it, `ai.library`) */
    addObjects: (rows: LibraryObject[]) => void;
    /** `draft.*` socket messages (Play's preview world catching up with the room); returns the unsubscribe */
    onDraft: (fn: (m: DraftMsg) => void) => () => void;
};

/** Play's preview world after an edit: updating, live at `version`, or why it needs a rebuild. */
export type DraftMsg = { type: "draft.runic"; slug: string; version: number; state: "updating" | "live" | "rebuild" | "error"; message?: string };

const AUTOSAVE_MS = 800;
const CURSOR_MS = 100;

export function useEditor(slug: string, session: Session | null = null): Editor {
    const live = useRef<LiveSession | null>(null);
    const [, bump] = useReducer((n: number) => n + 1, 0);
    const [lib, setLib] = useState<Library | null>(null);
    const [rooms, setRooms] = useState<RoomSummary[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [tools, setToolsState] = useState<ToolState>({ tool: "select", paletteKey: null, placeRot: 0, wallKey: "drywall", wallEdge: "W", floorKey: "carpet" });
    const [selection, setSelection] = useState<Selection>(null);
    const [httpState, setHttpState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
    const [saveError, setSaveError] = useState<string | null>(null);
    const [run, setRun] = useState<RunState>("idle");
    const [check, setCheck] = useState<CheckResult | null>(null);
    const [transport, setTransport] = useState<Transport>("connecting");
    const [status, setStatus] = useState<RoomStatus | null>(null);
    const [now, setNow] = useState(() => Date.now());
    const [activity, setActivity] = useState<Activity[]>([]);
    const [lastAck, setLastAck] = useState<{ ms: number; at: number } | null>(null);
    const [lastReject, setLastReject] = useState<{ reason: string; at: number } | null>(null);
    const sentAt = useRef(new Map<string, number>());
    const draftListeners = useRef(new Set<(m: DraftMsg) => void>());
    const aiListeners = useRef(new Set<(m: AiMsg | { type: "ai.hello"; proposals: Proposal[] }) => void>());
    /** seq → the history line an accepted proposal's batch should read as */
    const aiSeqs = useRef(new Map<number, { label: string; cost: number }>());
    /** seqs of remote ops already written as history lines */
    const seqSeen = useRef(new Set<number>());
    const actId = useRef(0);
    const libRef = useRef<Library | null>(null);
    const nameOf = useCallback((k: string) => libRef.current?.objects.find((o) => o.key === k)?.name ?? k, []);
    const pushActivity = useCallback((a: Omit<Activity, "id" | "at">) => setActivity((xs) => [...xs.slice(-199), { ...a, id: ++actId.current, at: Date.now() }]), []);
    const savedVersion = useRef(0);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const socket = useRef<WebSocket | null>(null);
    const transportRef = useRef<Transport>("connecting");
    const setTransportBoth = (t: Transport) => {
        transportRef.current = t;
        setTransport(t);
    };

    const pushLine = useCallback((l: Line) => (l.stream === "stderr" ? console.warn : console.info)(`[builder] ${l.text}`), []);
    const note = useCallback((text: string, stream: Line["stream"] = "stdout") => pushLine({ stream, text }), [pushLine]);

    const adoptList = useCallback(
        (list: RoomSummary[]) => {
            setRooms(list);
            const mine = list.find((r) => r.slug === slug);
            if (mine) setStatus(mine.status);
        },
        [slug],
    );

    // the HTTP copy: the whole state while connecting, and the room when the API has no socket
    const load = useCallback(async () => {
        try {
            const [room, library, list] = await Promise.all([api.room(slug), api.library(), api.rooms()]);
            if (!live.current) live.current = new LiveSession(new OpLog(room));
            else if (transportRef.current !== "live") live.current.log.reset(room);
            savedVersion.current = live.current.log.version;
            libRef.current = library;
            setLib(library);
            adoptList(list);
            setToolsState((t) => ({
                ...t,
                wallKey: library.objects.some((o) => o.key === t.wallKey) ? t.wallKey : room.shell,
                floorKey: library.floors.some((f) => f.key === t.floorKey) ? t.floorKey : room.floor.default,
                paletteKey: t.paletteKey ?? library.objects.find((o) => o.category === "furniture")?.key ?? null,
            }));
            setHttpState("saved");
            setError(null);
            bump();
        } catch (e) {
            setError((e as Error).message);
        }
    }, [slug, adoptList]);

    useEffect(() => {
        void load();
    }, [load]);

    const send = useCallback((m: ClientMsg): boolean => {
        const ws = socket.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) return false;
        ws.send(JSON.stringify(m));
        return true;
    }, []);

    /** HTTP fallback (`PUT`): the whole room. */
    const putNow = useCallback(async () => {
        const s = live.current;
        if (!s) return;
        const l = s.log;
        if (l.version === savedVersion.current) return;
        if (timer.current) clearTimeout(timer.current);
        const version = l.version;
        setHttpState("saving");
        try {
            const written = await api.save(slug, l.room);
            savedVersion.current = version;
            if (l.version === version) l.room = written;
            s.flushed();
            setHttpState(l.version === version ? "saved" : "dirty");
            setSaveError(null);
            bump();
        } catch (e) {
            setHttpState("error");
            setSaveError((e as Error & { details?: string[] }).details?.join("; ") ?? (e as Error).message);
        }
    }, [slug]);

    const resync = useCallback(
        async (why: string) => {
            note(`resync (${why})`, "stderr");
            try {
                const fresh = await api.room(slug);
                live.current?.reset(fresh, live.current.version);
                bump();
            } catch (e) {
                note(`resync failed: ${(e as Error).message}`, "stderr");
            }
        },
        [slug, note],
    );

    // the socket: hello → live; a drop before any hello → the http fallback (still retrying in the background)
    useEffect(() => {
        let closed = false;
        let backoff: number | null = null;
        let retry: ReturnType<typeof setTimeout> | null = null;
        let everHello = false;

        const handle = (m: ServerMsg) => {
            // hello may beat the HTTP load; the session then starts from the socket's room
            if (m.type === "hello" && !live.current) live.current = new LiveSession(new OpLog(m.room));
            const s = live.current;
            if (!s) return;
            switch (m.type) {
                case "hello": {
                    everHello = true;
                    backoff = null;
                    const resend = s.hello(m);
                    savedVersion.current = s.log.version;
                    const ready = (m as { ai?: { proposals?: Proposal[] } }).ai?.proposals;
                    if (ready?.length) for (const fn of aiListeners.current) fn({ type: "ai.hello", proposals: ready });
                    for (const r of resend) send(r);
                    if (resend.length) note(`reconnected: re-sent ${resend.length} edit(s)`);
                    setHttpState("saved");
                    setTransportBoth("live");
                    bump();
                    return;
                }
                case "ack": {
                    s.ack(m.id, m.seq);
                    const t = sentAt.current.get(m.id);
                    if (t !== undefined) {
                        sentAt.current.delete(m.id);
                        setLastAck({ ms: Math.round(performance.now() - t), at: Date.now() });
                    }
                    bump();
                    return;
                }
                case "op": {
                    const before = s.log.room;
                    const r = s.remoteOp(m);
                    const claimed = aiSeqs.current.get(m.seq);
                    if (claimed) {
                        aiSeqs.current.delete(m.seq);
                        pushActivity({ who: null, mine: true, label: claimed.label, kind: "ai", seq: m.seq, cost: claimed.cost });
                    } else if (r.kind === "remote" && !(m.op.type === "setNotes" && (before.notes ?? "") === m.op.notes)) {
                        seqSeen.current.add(m.seq);
                        pushActivity({ who: m.by, mine: false, label: describeOp(m.op, before, nameOf), kind: "edit", seq: m.seq });
                    }
                    if (r.resync) void resync(`op ${m.seq} (${r.kind}) did not apply`);
                    bump();
                    return;
                }
                case "reject":
                    setLastReject({ reason: m.reason, at: Date.now() });
                    s.reset(m.room, m.version);
                    note(`edit ${m.id} rejected: ${m.reason}; room reset to the server's copy`, "stderr");
                    setSelection(null);
                    bump();
                    return;
                case "room":
                    s.reset(m.room, m.version);
                    setSelection(null);
                    bump();
                    return;
                case "presence":
                    s.presence(m.peers);
                    bump();
                    return;
                case "saved":
                    s.saved(m.version);
                    bump();
                    return;
                case "status":
                    setStatus(m.status);
                    return;
                case "pong":
                    return;
                default:
                    if (typeof (m as { type?: string }).type === "string" && (m as { type: string }).type.startsWith("ai.")) for (const fn of aiListeners.current) fn(m as unknown as AiMsg);
                    else if (typeof (m as { type?: string }).type === "string" && (m as { type: string }).type.startsWith("draft.")) for (const fn of draftListeners.current) fn(m as unknown as DraftMsg);
                    return;
            }
        };

        const open = () => {
            if (closed) return;
            let ws: WebSocket;
            try {
                ws = new WebSocket(wsUrl(slug));
            } catch {
                setTransportBoth("http");
                return;
            }
            socket.current = ws;
            ws.onmessage = (e) => {
                try {
                    handle(JSON.parse(String(e.data)) as ServerMsg);
                } catch (err) {
                    note(`bad message from the service: ${(err as Error).message}`, "stderr");
                }
            };
            ws.onerror = () => ws.close();
            ws.onclose = () => {
                if (socket.current === ws) socket.current = null;
                if (closed) return;
                if (everHello) {
                    setTransportBoth("offline");
                } else if (transportRef.current !== "http") {
                    // the API answered HTTP but has no live socket: PUT autosave
                    setTransportBoth("http");
                    const s = live.current;
                    if (s && s.pending.size) {
                        if (timer.current) clearTimeout(timer.current);
                        timer.current = setTimeout(() => void putNow(), AUTOSAVE_MS);
                    }
                }
                backoff = nextBackoff(backoff);
                retry = setTimeout(open, backoff);
            };
        };
        open();
        return () => {
            closed = true;
            if (retry) clearTimeout(retry);
            socket.current?.close();
            socket.current = null;
        };
    }, [slug, send, note, resync, putNow, pushActivity, nameOf]);

    // a 1 s clock for presence fades and the trail; prunes the trail too
    useEffect(() => {
        const t = setInterval(() => {
            const n = Date.now();
            setNow(n);
            const s = live.current;
            if (s && s.trail.length) {
                const pruned = trailPrune(s.trail, n);
                if (pruned.length !== s.trail.length) s.trail = pruned;
            }
        }, 1000);
        return () => clearInterval(t);
    }, []);

    // the room list (destinations, statuses) every 15 s
    useEffect(() => {
        const t = setInterval(() => void api.rooms().then(adoptList).catch(() => {}), 15_000);
        return () => clearInterval(t);
    }, [adoptList]);

    const httpChanged = useCallback(() => {
        setHttpState("dirty");
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => void putNow(), AUTOSAVE_MS);
    }, [putNow]);

    const dispatch = useCallback(
        (op: Op, label?: string) => {
            const s = live.current;
            if (!s) return;
            const words = describeOp(op, s.log.room, nameOf);
            const msg = s.dispatch(op, label ?? words);
            sentAt.current.set(msg.id, performance.now());
            pushActivity({ who: null, mine: true, label: words, kind: "edit" });
            if (transportRef.current === "http") {
                httpChanged();
            } else {
                send(msg); // queued in `pending` and re-sent on hello when the socket is not open
            }
            bump();
        },
        [httpChanged, send, nameOf, pushActivity],
    );
    // undo/redo are edits too: they travel as the inverse / the original op
    const undo = useCallback(() => {
        const label = live.current?.log.past.at(-1)?.label;
        const msg = live.current?.undo();
        if (!msg) return;
        sentAt.current.set(msg.id, performance.now());
        pushActivity({ who: null, mine: true, label: `undid: ${label ?? "an edit"}`, kind: "undo" });
        setSelection(null);
        if (transportRef.current === "http") httpChanged();
        else send(msg);
        bump();
    }, [httpChanged, send, pushActivity]);
    const redo = useCallback(() => {
        const label = live.current?.log.future.at(-1)?.label;
        const msg = live.current?.redo();
        if (!msg) return;
        sentAt.current.set(msg.id, performance.now());
        pushActivity({ who: null, mine: true, label: `redid: ${label ?? "an edit"}`, kind: "redo" });
        setSelection(null);
        if (transportRef.current === "http") httpChanged();
        else send(msg);
        bump();
    }, [httpChanged, send, pushActivity]);

    // flush on unload (the http fallback only; live edits are already on the server)
    useEffect(() => {
        const flush = () => {
            const s = live.current;
            if (transportRef.current === "http" && s && s.log.version !== savedVersion.current) {
                void fetch(`/api/rooms/${slug}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(s.log.room), keepalive: true });
            }
        };
        window.addEventListener("beforeunload", flush);
        return () => {
            window.removeEventListener("beforeunload", flush);
            flush();
        };
    }, [slug]);

    /** ⌘S: commit now (live) or PUT now (http fallback). */
    const saveNow = useCallback(async () => {
        if (transportRef.current === "http") return putNow();
        try {
            await api.commit(slug);
            if (live.current) live.current.saved(live.current.version);
            note("saved");
            bump();
        } catch (e) {
            note(`commit failed: ${(e as Error).message}`, "stderr");
        }
    }, [slug, putNow, note]);

    const room = live.current?.log.room ?? null;
    const problems = useMemo(() => (room && lib ? roomProblems(room, lib, rooms.map((r) => r.slug)) : []), [room, lib, rooms]);

    const withSave = useCallback(
        async (state: RunState, body: () => Promise<void>) => {
            if (run !== "idle") return;
            setRun(state);
            try {
                if (transportRef.current === "http") await putNow();
                await body();
            } catch (e) {
                const err = e as Error & { details?: unknown };
                note(`${err.message}`, "stderr");
                const d = err.details as { errors?: string[]; warnings?: string[] } | string[] | undefined;
                if (Array.isArray(d)) d.forEach((t) => pushLine({ stream: "stderr", text: String(t) }));
                else if (d && typeof d === "object" && Array.isArray(d.errors)) setCheck({ ok: false, errors: d.errors, warnings: d.warnings ?? [] });
            } finally {
                setRun("idle");
                void api.rooms().then(adoptList).catch(() => {});
            }
        },
        [run, putNow, note, pushLine, adoptList],
    );

    /** Re-read the room over HTTP (the allocator may have written the region); live sockets get a `room` message instead. */
    const reload = useCallback(async () => {
        if (transportRef.current === "live") return;
        const fresh = await api.room(slug);
        const s = live.current;
        if (s) {
            s.log.room = fresh;
            savedVersion.current = s.log.version;
            bump();
        }
    }, [slug]);

    const runCheck = useCallback(
        () =>
            withSave("checking", async () => {
                note(`check ${slug}`);
                const r = await stream<CheckResult>(`/api/check/${slug}`, pushLine);
                setCheck(r);
                note(`check: ${r.ok ? "ok" : `${r.errors.length} error(s)`}, ${r.warnings.length} warning(s)`, r.ok ? "stdout" : "stderr");
                await reload();
            }),
        [withSave, slug, note, pushLine, reload],
    );

    const submit = useCallback(
        () =>
            withSave("submitting", async () => {
                note(`submit ${slug} for review`);
                const r = await stream<{ check: CheckResult }>(`/api/rooms/${slug}/submit`, pushLine);
                setCheck(r.check);
                note("sent for review");
                setStatus((st) => (st ? { ...st, state: st.state === "draft" ? "review" : st.state } : st));
            }),
        [withSave, slug, note, pushLine],
    );

    // cursor: at most one message per 100 ms, the last position always sent; null on leave
    const cursorLast = useRef(0);
    const cursorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const cursorPos = useRef<{ x: number | null; y: number | null } | null>(null);
    const toolRef = useRef(tools.tool);
    toolRef.current = tools.tool;
    const sendCursor = useCallback(
        (x: number | null, y: number | null) => {
            const prev = cursorPos.current;
            if (prev && prev.x === x && prev.y === y) return;
            cursorPos.current = { x, y };
            const fire = () => {
                cursorTimer.current = null;
                cursorLast.current = Date.now();
                const p = cursorPos.current;
                if (p) send({ type: "cursor", x: p.x, y: p.y, tool: toolRef.current });
            };
            const wait = CURSOR_MS - (Date.now() - cursorLast.current);
            if (wait <= 0) fire();
            else if (!cursorTimer.current) cursorTimer.current = setTimeout(fire, wait);
        },
        [send],
    );

    const onDraft = useCallback((fn: (m: DraftMsg) => void) => {
        draftListeners.current.add(fn);
        return () => void draftListeners.current.delete(fn);
    }, []);
    const onAi = useCallback((fn: (m: AiMsg | { type: "ai.hello"; proposals: Proposal[] }) => void) => {
        aiListeners.current.add(fn);
        return () => void aiListeners.current.delete(fn);
    }, []);
    const claimAi = useCallback((seq: number, label: string, cost: number) => {
        live.current?.claim(seq, label);
        if (seqSeen.current.has(seq)) setActivity((xs) => xs.map((a) => (a.seq === seq ? { ...a, who: null, mine: true, label, kind: "ai", cost } : a)));
        else aiSeqs.current.set(seq, { label, cost }); // the broadcast has not arrived yet: it is written as this line when it does
        bump();
    }, []);
    const aiNote = useCallback((label: string, cost?: number) => pushActivity({ who: null, mine: true, label, kind: "ai", cost }), [pushActivity]);
    const addObjects = useCallback((rows: LibraryObject[]) => {
        setLib((l) => {
            const next = l ? withObjects(l, rows) : l;
            libRef.current = next;
            return next;
        });
    }, []);

    const setTools = useCallback((patch: Partial<ToolState>) => setToolsState((t) => ({ ...t, ...patch })), []);

    const s = live.current;
    const saveState: SaveState = transport === "http" ? httpState : transport === "offline" ? "offline" : httpState === "error" ? "error" : (s?.syncState ?? "saved");

    return {
        slug,
        room,
        lib,
        rooms,
        error,
        tools,
        setTools,
        selection,
        setSelection,
        dispatch,
        undo,
        redo,
        canUndo: !!s?.log.canUndo,
        canRedo: !!s?.log.canRedo,
        saveState,
        saveError,
        saveNow,
        problems,
        run,
        check,
        runCheck,
        submit,
        transport,
        version: s?.version ?? 0,
        me: s?.me ?? (session ? { address: session.address, label: session.label } : null),
        peers: s?.peers ?? [],
        trail: s?.trail ?? [],
        status,
        sendCursor,
        now,
        activity,
        lastAck,
        lastReject,
        onAi,
        onDraft,
        claimAi,
        note: aiNote,
        addObjects,
    };
}
