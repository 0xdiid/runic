// "Describe it", docked in the stage (spec §6.5, §7.3, §7.4; ⌘K focuses it): the scope (This room / New
// object / New room), the prompt, and above it the generation card: the live steps with an elapsed timer
// and the model, then the proposal (title, summary, the changes (hover one to find its ghost), the verdict,
// time and cost; Accept, Refine, Hold to compare, Discard) or the error in plain words with a retry. A new
// object's request opens the asset studio instead (AssetStudio.tsx).

import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";

import { secs, usd, type ChangeRow, type Proposal } from "../ai/client.ts";
import { SCOPE_OF, type Describe, type Gen, type Scope, type StepRow } from "../state/useDescribe.ts";
import { Icon } from "./icons.tsx";

export type { Scope };
export type DescribeHandle = { focus: (scope?: Scope) => void; fill: (text: string, scope?: Scope) => void; run: (text: string, scope: Scope) => void; blur: () => void; focused: () => boolean };

const PLACEHOLDER: Record<Scope, string> = {
    room: "Describe a change… a campfire ringed with stones",
    object: "Describe an object… a mossy waymarker stone",
    newroom: "Describe a room… a forest clearing with an old well",
};

export const DescribeBar = forwardRef<DescribeHandle, { describe: Describe; empty: boolean }>(function DescribeBar({ describe, empty }, ref) {
    const [scope, setScope] = useState<Scope>(empty ? "newroom" : "room");
    const [text, setText] = useState("");
    const input = useRef<HTMLInputElement>(null);
    const gen = describe.gen;
    const busy = !!gen && (gen.phase === "running" || gen.phase === "accepting");
    useEffect(() => setScope((s) => (empty ? "newroom" : s === "newroom" ? "room" : s)), [empty]);
    const go = (t: string, s: Scope) => {
        if (!t.trim()) return;
        setScope(s);
        setText(t);
        void describe.submit(s, t);
    };
    useImperativeHandle(ref, () => ({
        focus: (s) => {
            if (s) setScope(s);
            input.current?.focus();
        },
        fill: (t, s) => {
            if (s) setScope(s);
            setText(t);
            input.current?.focus();
        },
        run: (t, s) => go(t, s),
        blur: () => input.current?.blur(),
        focused: () => document.activeElement === input.current,
    }));
    const st = describe.status;
    const demo = st?.provider === "fake";
    return (
        <div className="describe-wrap">
            {gen && gen.kind !== "object" && (
                <GenCard
                    gen={gen}
                    describe={describe}
                    retry={(t) => go(t, SCOPE_OF[gen.kind])}
                    edit={() => {
                        setScope(SCOPE_OF[gen.kind]);
                        setText(gen.prompt);
                        describe.close();
                        setTimeout(() => input.current?.focus(), 0);
                    }}
                />
            )}
            <form
                className="glass describe"
                autoComplete="off"
                onSubmit={(e) => {
                    e.preventDefault();
                    go(text, scope);
                }}
                data-testid="describe"
                data-busy={busy}
            >
                <div className="describe-row">
                    <div className="scope" role="radiogroup" aria-label="What to make">
                        {(
                            [
                                ["room", "This room"],
                                ["object", "New object"],
                                ["newroom", "New room"],
                            ] as const
                        ).map(([s, label]) => (
                            <button key={s} type="button" role="radio" aria-checked={scope === s} aria-pressed={scope === s} data-scope={s} onClick={() => setScope(s)}>
                                {label}
                            </button>
                        ))}
                    </div>
                    <input ref={input} value={text} onChange={(e) => setText(e.target.value)} placeholder={PLACEHOLDER[scope]} aria-label="Describe it" data-testid="describe-input" maxLength={2000} />
                    <button className="btn send" type="submit" title="Describe it (Enter)" aria-label="Describe it" disabled={!text.trim() || busy} data-testid="describe-send">
                        {busy ? <span className="spin" /> : <Icon.send />}
                    </button>
                </div>
                <div className="hint">
                    <span>
                        {demo ? "Proposals show in the room first." : "Proposals show up in the room first; nothing changes until you accept."}
                        {demo && (
                            <span className="demo" title={`No key file at ${st.keyFile}: requests run on the built-in demo generator, which makes simple scripted proposals from the library.`} data-testid="ai-demo">
                                {" "}
                                Demo generator: add an Anthropic key to use Claude.
                            </span>
                        )}
                    </span>
                    <span className="kbd">⌘K</span>
                </div>
            </form>
        </div>
    );
});

/* ------------------------------------------------------------------------------------- generation card */

const TITLE: Record<Gen["kind"], string> = { changes: "Describing a change", room: "Making a room", object: "Making an object" };

export function Elapsed({ gen }: { gen: Gen }) {
    const [, tick] = useState(0);
    const live = gen.phase === "running";
    useEffect(() => {
        if (!live) return;
        const t = setInterval(() => tick((n) => n + 1), 100);
        return () => clearInterval(t);
    }, [live]);
    const ms = gen.proposal ? gen.proposal.ms : performance.now() - gen.t0;
    return (
        <span className="model-chip tnum" data-testid="gen-time">
            {secs(Math.max(0, ms))}
        </span>
    );
}

export function Steps({ rows, testid = "gen-steps" }: { rows: StepRow[]; testid?: string }) {
    return (
        <ol className="steps" data-testid={testid}>
            {rows.length === 0 && (
                <li className="run">
                    <span className="ic" />
                    <span>Sending the request</span>
                    <span className="tm" />
                </li>
            )}
            {rows.map((r, i) => (
                <li key={i} className={r.state} data-step={r.step}>
                    <span className="ic">{r.state === "done" && <Icon.check />}</span>
                    <span>{r.label}</span>
                    <span className="tm">{r.ms !== undefined ? secs(r.ms) : ""}</span>
                </li>
            ))}
        </ol>
    );
}

function GenCard({ gen, describe, retry, edit }: { gen: Gen; describe: Describe; retry: (t: string) => void; edit: () => void }) {
    const p = gen.proposal;
    const title = gen.phase === "error" ? (gen.refine ? "Refining" : TITLE[gen.kind]) : p && gen.phase !== "running" ? (p.kind === "room" ? "A new room" : "A proposal") : gen.refine ? "Refining" : TITLE[gen.kind];
    const model = gen.model ?? (gen.kind === "object" ? describe.status?.models.asset : describe.status?.models.room) ?? "";
    return (
        <div className="glass gen" aria-live="polite" data-testid="gen-card" data-phase={gen.phase} data-request={gen.requestId ?? ""}>
            <div className="gen-head">
                <span className="t">{title}</span>
                {model && (
                    <span className="model-chip" title={gen.provider === "fake" ? "The demo generator, standing in for this model" : "The model answering"} data-testid="gen-model">
                        {gen.provider === "fake" ? "demo · " : ""}
                        {model}
                    </span>
                )}
                <Elapsed gen={gen} />
                <button
                    className="btn icon xs"
                    onClick={() => (gen.phase === "running" ? void describe.cancel() : describe.close())}
                    title={gen.phase === "running" ? "Cancel (Esc)" : "Close"}
                    aria-label={gen.phase === "running" ? "Cancel" : "Close"}
                    data-testid="gen-close"
                >
                    <Icon.close />
                </button>
            </div>
            <p className="quote">“{gen.refine ?? gen.prompt}”</p>
            {gen.phase === "running" && <Steps rows={gen.steps} />}
            {(gen.phase === "proposal" || gen.phase === "accepting") && p && <ProposalCard p={p} gen={gen} describe={describe} />}
            {gen.phase === "error" && gen.error && <ErrorCard error={gen.error} retry={retry} edit={edit} close={describe.close} />}
        </div>
    );
}

/* ------------------------------------------------------------------------------------------ proposal */

const GLYPH: Record<ChangeRow["op"], string> = { add: "+", remove: "−", move: "→", turn: "↻", floor: "▦", special: "“", narration: "¶", spawn: "◎" };

/** A whole new room lists what is in it (counted); a change lists each change. */
function rowsOf(p: Proposal): Array<ChangeRow & { n?: number }> {
    if (p.kind !== "room") return p.changes;
    const counts = new Map<string, ChangeRow & { n: number }>();
    for (const c of p.changes) {
        const k = `${c.op}|${c.label}|${c.newObject ? 1 : 0}`;
        const have = counts.get(k);
        if (have) have.n++;
        else counts.set(k, { ...c, at: undefined, n: 1 });
    }
    return [...counts.values()];
}

export function Verdict({ p }: { p: Proposal }) {
    const notes = [...p.verdict.notes, ...p.check.warnings];
    const budgetBad = p.check.errors.some((e) => /budget|triangle/i.test(e));
    return (
        <div className="verdict" data-testid="verdict">
            <span className={p.verdict.fits ? "" : "bad"} title="No two solid things share a tile, everything inside the walls (rule: overlap)">
                <b>{p.verdict.fits ? "✓ Fits" : "✗ Doesn't fit"}</b>
            </span>
            <span className={p.verdict.walkable ? "" : "warn"} title="Every free tile can be walked to from the arrival point (rule: reachability)">
                <b>{p.verdict.walkable ? "✓ Walkable" : "! Some tiles can't be reached"}</b>
            </span>
            <span className={budgetBad ? "bad" : ""} title="Triangles in the room, against the detail budget (rule: budget)">
                <b>
                    {budgetBad ? "✗" : "✓"} {p.verdict.triangles.toLocaleString("en-GB")} ▲
                </b>{" "}
                detail
            </span>
            {notes.length > 0 && (
                <span className="warn" title={notes.join("\n")}>
                    <b>
                        ! {notes.length} note{notes.length === 1 ? "" : "s"}
                    </b>
                </span>
            )}
            <span className="cost tnum" data-testid="proposal-cost">
                {secs(p.ms)} · ≈ {usd(p.costUsd)}
            </span>
        </div>
    );
}

function ProposalCard({ p, gen, describe }: { p: Proposal; gen: Gen; describe: Describe }) {
    const [refining, setRefining] = useState(!!gen.stale);
    const [refineText, setRefineText] = useState("");
    const refineInput = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (gen.stale) {
            setRefining(true);
            setTimeout(() => refineInput.current?.focus(), 0);
        }
    }, [gen.stale]);
    const rows = rowsOf(p);
    const accepting = gen.phase === "accepting";
    const hold = (on: boolean) => describe.setComparing(on);
    return (
        <div className="proposal" data-testid="proposal">
            <h4>{p.title}</h4>
            <p className="sum">{p.summary}</p>
            <ul className="changes" data-testid="changes" onPointerLeave={() => describe.setHighlight(null)}>
                {rows.map((c, i) => {
                    const at = c.to ?? c.at;
                    return (
                        <li key={i} data-op={c.op} onPointerEnter={() => describe.setHighlight(at ?? null)} onFocus={() => describe.setHighlight(at ?? null)} tabIndex={at ? 0 : -1} data-testid="change-row">
                            <span className={`op ${c.op === "move" || c.op === "turn" ? "mv" : c.op === "remove" ? "rm" : ""}`} aria-hidden="true">
                                {GLYPH[c.op]}
                            </span>
                            <span>
                                {c.n && c.n > 1 ? `${c.n} × ` : ""}
                                {c.label}
                                {c.newObject && <span className="new">NEW OBJECT</span>}
                            </span>
                            <span className="at">{at ? `${at.x}, ${at.y}` : ""}</span>
                        </li>
                    );
                })}
            </ul>
            <Verdict p={p} />
            {gen.stale && (
                <div className="why caution" role="alert" data-testid="stale">
                    <span>
                        <b>The room changed since this was proposed.</b> {gen.stale}
                    </span>
                </div>
            )}
            <div className="proposal-foot">
                <div className="actions">
                    <button className="btn go" onClick={() => void describe.accept()} disabled={accepting || !!gen.stale} data-testid="accept">
                        {accepting ? <span className="spin" /> : <Icon.check />}
                        {p.kind === "room" ? "Make this room" : "Accept"}
                    </button>
                    <button
                        className="btn"
                        aria-expanded={refining}
                        onClick={() => {
                            setRefining(!refining);
                            setTimeout(() => refineInput.current?.focus(), 0);
                        }}
                        disabled={accepting}
                        data-testid="refine"
                    >
                        Refine
                    </button>
                    <button
                        className="btn"
                        title="Hold to see the room without the proposal"
                        aria-pressed={describe.comparing}
                        onPointerDown={(e) => {
                            e.currentTarget.setPointerCapture(e.pointerId);
                            hold(true);
                        }}
                        onPointerUp={() => hold(false)}
                        onPointerCancel={() => hold(false)}
                        onKeyDown={(e) => (e.key === " " || e.key === "Enter") && (e.preventDefault(), hold(true))}
                        onKeyUp={() => hold(false)}
                        onBlur={() => hold(false)}
                        data-testid="compare"
                    >
                        Hold to compare
                    </button>
                    <span className="grow" />
                    <button className="btn" onClick={() => void describe.discard()} disabled={accepting} data-testid="discard">
                        Discard
                    </button>
                </div>
                {refining && (
                    <form
                        className="refine"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (refineText.trim()) void describe.refine(refineText);
                        }}
                    >
                        <input
                            ref={refineInput}
                            value={refineText}
                            onChange={(e) => setRefineText(e.target.value)}
                            placeholder="What should change? e.g. fewer chairs, nearer the window"
                            aria-label="Refine the proposal"
                            data-testid="refine-input"
                            maxLength={2000}
                        />
                        <button className="btn go" type="submit" disabled={!refineText.trim()} data-testid="refine-go">
                            Try again
                        </button>
                    </form>
                )}
            </div>
        </div>
    );
}

/* --------------------------------------------------------------------------------------------- error */

const HEAD: Partial<Record<string, string>> = {
    unfittable: "That didn't fit.",
    check_failed: "It couldn't be made to fit the room's rules.",
    budget: "That would go over the Describe it budget.",
    refused: "That request was declined.",
    auth: "The generator turned the key down.",
    rate_limit: "The generator is busy.",
    network: "The generator could not be reached.",
    api: "The generator had a problem.",
    unavailable: "Describe it is switched off.",
    bad_request: "That request could not be sent.",
};

export function ErrorCard({ error, retry, edit, close }: { error: NonNullable<Gen["error"]>; retry: (t: string) => void; edit: () => void; close: () => void }) {
    const nothing = /nothing (was )?changed/i.test(error.message);
    return (
        <div className="gen-error" data-testid="gen-error" data-code={error.code}>
            <div className="why" role="alert">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                    <circle cx="8" cy="8" r="6" />
                    <path d="M8 4.8v3.6M8 10.8v.4" />
                </svg>
                <div>
                    <b>{HEAD[error.code] ?? "Something went wrong."}</b> {error.message}
                    {!nothing && " Nothing was changed."}
                    {error.costUsd > 0 && <span className="cost"> (≈ {usd(error.costUsd)} spent)</span>}
                </div>
            </div>
            <div className="actions">
                {error.suggestion && (
                    <button className="btn go" onClick={() => retry(error.suggestion!)} data-testid="error-retry">
                        Try “{error.suggestion.length > 40 ? error.suggestion.slice(0, 39) + "…" : error.suggestion}”
                    </button>
                )}
                <button className={`btn ${error.suggestion ? "" : "go"}`} onClick={edit} data-testid="error-edit">
                    Edit the request
                </button>
                <span className="grow" />
                <button className="btn" onClick={close} data-testid="error-close">
                    Close
                </button>
            </div>
        </div>
    );
}
