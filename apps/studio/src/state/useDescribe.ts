// "Describe it" in the editor (spec §6.5, §7.3, W3/W4): one generation at a time, from the prompt to a
// proposal or an error, then Accept / Refine / Discard. The asker follows its own request over SSE (steps
// with timings, the model, the cost); everyone else in the room sees `ai.*` on the socket. Accepting a
// change to this room is one batch through the sequencer, claimed as your newest undo step and written as
// one history line with its cost; a new room opens once it exists; a new object joins the library, armed.

import { useCallback, useEffect, useRef, useState } from "react";

import { ai, usd, type AcceptResult, type AiError, type AiKind, type AiMsg, type AiStatus, type GeneratedRow, type HttpFailure, type Proposal } from "../ai/client.ts";
import type { Editor } from "./useEditor.ts";

export type Scope = "room" | "object" | "newroom";
export const KIND_OF: Record<Scope, AiKind> = { room: "changes", object: "object", newroom: "room" };
export const SCOPE_OF: Record<AiKind, Scope> = { changes: "room", object: "object", room: "newroom" };

export type StepRow = { step: string; label: string; state: "run" | "done"; ms?: number };
export type GenError = { code: AiError["code"]; message: string; suggestion: string | null; costUsd: number };
export type Gen = {
    kind: AiKind;
    prompt: string;
    refine: string | null;
    phase: "running" | "proposal" | "error" | "accepting";
    requestId: string | null;
    model: string | null;
    provider: string | null;
    /** when the request was sent (performance.now()), for the elapsed timer */
    t0: number;
    steps: StepRow[];
    proposal: Proposal | null;
    error: GenError | null;
    /** the room moved on since the proposal was made (409 stale on Accept): offer Refine */
    stale: string | null;
};

export type Describe = {
    gen: Gen | null;
    status: AiStatus | null;
    submit: (scope: Scope, prompt: string) => Promise<void>;
    refine: (text: string) => Promise<void>;
    cancel: () => Promise<void>;
    accept: (opts?: { variant?: string; name?: string }) => Promise<AcceptResult | null>;
    discard: () => Promise<void>;
    close: () => void;
    /** the change row being hovered (its ghost is highlighted) */
    highlight: { x: number; y: number } | null;
    setHighlight: (at: { x: number; y: number } | null) => void;
    /** Hold to compare: the room without the proposal */
    comparing: boolean;
    setComparing: (on: boolean) => void;
};

type Hooks = {
    toast: (text: string, action?: { label: string; run: () => void }) => void;
    /** an accepted new object (the library adds it, the room arms it) */
    objectAdded: (row: GeneratedRow) => void;
    /** an accepted new room exists: open it */
    roomCreated: (slug: string, label: string, cost: number) => void;
};

const quote = (s: string, n = 60) => `“${s.length > n ? s.slice(0, n - 1) + "…" : s}”`;

/** Steps as rows: a `run` opens a row, its `done` closes the newest open row of that step (rounds repeat steps). */
export function foldStep(rows: StepRow[], m: { step: string; state: "run" | "done"; label: string; ms?: number }): StepRow[] {
    const out = rows.slice();
    if (m.state === "run") {
        out.push({ step: m.step, label: m.label, state: "run" });
        return out;
    }
    for (let i = out.length - 1; i >= 0; i--) {
        if (out[i].step === m.step && out[i].state === "run") {
            out[i] = { ...out[i], label: m.label || out[i].label, state: "done", ms: m.ms };
            return out;
        }
    }
    if (!out.some((r) => r.step === m.step && r.label === m.label)) out.push({ step: m.step, label: m.label, state: "done", ms: m.ms });
    return out;
}

export function useDescribe(ed: Editor, hooks: Hooks): Describe {
    const [gen, setGen] = useState<Gen | null>(null);
    const [status, setStatus] = useState<AiStatus | null>(null);
    const [highlight, setHighlight] = useState<{ x: number; y: number } | null>(null);
    const [comparing, setComparing] = useState(false);
    const genRef = useRef<Gen | null>(null);
    genRef.current = gen;
    const hooksRef = useRef(hooks);
    hooksRef.current = hooks;
    /** the request this editor is following (stale stream events of an abandoned request are ignored) */
    const following = useRef<string | null>(null);
    /** Cancel pressed before the service named the request: cancel it as soon as it does */
    const cancelWanted = useRef(false);

    const refreshStatus = useCallback(() => {
        ai.status()
            .then(setStatus)
            .catch(() => setStatus(null));
    }, []);
    useEffect(refreshStatus, [refreshStatus]);

    const patch = useCallback((f: (g: Gen) => Gen | null) => setGen((g) => (g ? f(g) : g)), []);

    /** one event of our own request */
    const onEvent = useCallback(
        (m: AiMsg) => {
            if (m.type === "ai.started") {
                following.current = m.requestId;
                patch((g) => ({ ...g, requestId: m.requestId, model: m.model, provider: m.provider }));
                if (cancelWanted.current) {
                    cancelWanted.current = false;
                    void ai.cancel(m.requestId).catch(() => {});
                }
                return;
            }
            if (!("requestId" in m) || (following.current && m.requestId !== following.current)) return;
            if (m.type === "ai.step") patch((g) => ({ ...g, steps: foldStep(g.steps, m) }));
            else if (m.type === "ai.proposal") patch((g) => ({ ...g, phase: "proposal", proposal: m.proposal, steps: g.steps.map((s) => (s.state === "run" ? { ...s, state: "done" } : s)) }));
            else if (m.type === "ai.error") {
                if (m.code === "cancelled") {
                    setGen(null);
                    hooksRef.current.toast("Cancelled. Nothing was changed.");
                } else patch((g) => ({ ...g, phase: "error", error: { code: m.code, message: m.message, suggestion: m.suggestion, costUsd: m.costUsd } }));
            }
        },
        [patch],
    );

    /** a request that could not start (budget, no room, the key file) shows as the error card */
    const failed = useCallback((e: unknown) => {
        const err = e as HttpFailure;
        const code: GenError["code"] = err.details?.code === "budget" || err.status === 429 ? "budget" : err.status === 503 ? "unavailable" : err.status === 400 ? "bad_request" : "internal";
        const message = code === "unavailable" ? `Describe it is switched off on this service: ${err.message}` : code === "budget" ? err.message : err.message || "The request did not go through.";
        setGen((g) => (g ? { ...g, phase: "error", error: { code, message, suggestion: null, costUsd: 0 } } : g));
    }, []);

    const run = useCallback(
        async (kind: AiKind, prompt: string, go: () => Promise<unknown>, refine: string | null = null) => {
            following.current = null;
            cancelWanted.current = false;
            setHighlight(null);
            setComparing(false);
            setGen({ kind, prompt, refine, phase: "running", requestId: null, model: null, provider: null, t0: performance.now(), steps: [], proposal: null, error: null, stale: null });
            try {
                await go();
            } catch (e) {
                failed(e);
            } finally {
                refreshStatus();
            }
        },
        [failed, refreshStatus],
    );

    const submit = useCallback(
        async (scope: Scope, prompt: string) => {
            const text = prompt.trim();
            if (!text || (genRef.current && (genRef.current.phase === "running" || genRef.current.phase === "accepting"))) return;
            // a proposal still on screen is set aside: a new request replaces it
            const old = genRef.current?.proposal;
            if (old && old.status === "ready") void ai.discard(old.id).catch(() => {});
            const kind = KIND_OF[scope];
            const body = kind === "room" ? { prompt: text, from: ed.slug } : { slug: ed.slug, prompt: text };
            await run(kind, text, () => ai.start(kind, body, onEvent));
        },
        [ed.slug, run, onEvent],
    );

    const refine = useCallback(
        async (text: string) => {
            const g = genRef.current;
            const p = g?.proposal;
            if (!g || !p || !text.trim()) return;
            await run(g.kind, g.prompt, () => ai.refine(p.id, text.trim(), onEvent), text.trim());
        },
        [run, onEvent],
    );

    const cancel = useCallback(async () => {
        const g = genRef.current;
        if (!g) return;
        if (g.phase !== "running") {
            setGen(null);
            return;
        }
        if (!g.requestId) {
            cancelWanted.current = true;
            return;
        }
        try {
            await ai.cancel(g.requestId);
        } catch {
            // it had already finished: the proposal or error is on its way, or it is gone
            setGen(null);
            hooksRef.current.toast("Cancelled. Nothing was changed.");
        }
    }, []);

    const accept = useCallback(
        async (opts: { variant?: string; name?: string } = {}) => {
            const g = genRef.current;
            const p = g?.proposal;
            if (!g || !p || g.phase !== "proposal") return null;
            setGen({ ...g, phase: "accepting" });
            try {
                const r = await ai.accept(p.id, opts);
                const cost = p.costUsd;
                const what = g.refine ? `${g.prompt} → ${g.refine}` : g.prompt;
                if (p.kind === "changes") {
                    const label = `Describe it: ${quote(what)} · ${p.changes.length} change${p.changes.length === 1 ? "" : "s"}`;
                    if (r.seq !== null) ed.claimAi(r.seq, label, cost);
                    hooksRef.current.toast(`${p.title}: accepted.`, { label: "Undo", run: ed.undo });
                } else if (p.kind === "room" && r.slug) {
                    hooksRef.current.roomCreated(r.slug, `Describe it: made this room from ${quote(what)}`, cost);
                } else if (p.kind === "object") {
                    const row = r.objects[0];
                    if (row) {
                        ed.note(`Describe it: made a new object, ${row.name}`, cost);
                        hooksRef.current.objectAdded(row);
                    }
                }
                setGen(null);
                refreshStatus();
                return r;
            } catch (e) {
                const err = e as HttpFailure;
                if (err.status === 409 && err.details?.code === "stale") setGen({ ...g, phase: "proposal", stale: err.message });
                else {
                    setGen({ ...g, phase: "proposal" });
                    hooksRef.current.toast(`Accept failed: ${err.message}`);
                }
                return null;
            }
        },
        [ed, refreshStatus],
    );

    const discard = useCallback(async () => {
        const p = genRef.current?.proposal;
        setGen(null);
        if (p && p.status === "ready") {
            try {
                await ai.discard(p.id);
            } catch {
                /* already gone */
            }
            hooksRef.current.toast("Proposal discarded. Nothing changed.");
        }
    }, []);

    const close = useCallback(() => {
        const g = genRef.current;
        if (!g) return;
        if (g.phase === "running") void cancel();
        else if (g.phase === "proposal") void discard();
        else setGen(null);
    }, [cancel, discard]);

    // co-editors: who else is describing something here
    useEffect(
        () =>
            ed.onAi((m) => {
                if (m.type === "ai.started" && m.requestId !== following.current && ed.me && m.by.address !== ed.me.address)
                    hooksRef.current.toast(`${m.by.label} is describing ${m.kind === "object" ? "a new object" : m.kind === "room" ? "a new room" : "a change"}: ${quote(m.prompt, 48)}`);
                if (m.type === "ai.accepted" && ed.me && m.by.address !== ed.me.address && m.kind === "changes") hooksRef.current.toast(`${m.by.label} accepted a Describe it proposal.`);
                // back after a reload: your own proposal for this room is still waiting
                if (m.type === "ai.hello" && !genRef.current && ed.me) {
                    const mine = m.proposals.filter((p) => p.status === "ready" && p.kind === "changes" && p.by.address === ed.me!.address).sort((a, b) => b.createdAt - a.createdAt)[0];
                    if (mine)
                        setGen({
                            kind: mine.kind,
                            prompt: mine.prompt,
                            refine: mine.refine,
                            phase: "proposal",
                            requestId: mine.requestId,
                            model: mine.model,
                            provider: null,
                            t0: performance.now() - mine.ms,
                            steps: [],
                            proposal: mine,
                            error: null,
                            stale: null,
                        });
                }
            }),
        [ed],
    );

    return { gen, status, submit, refine, cancel, accept, discard, close, highlight, setHighlight, comparing, setComparing };
}
