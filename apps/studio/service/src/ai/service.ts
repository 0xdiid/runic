// "Describe it" (docs/mvd/WORLD-EDITOR-V2-SPEC.md §6, W3/W4): one service object that turns an admin's words
// into a proposal and a proposal into one batch through the sequencer.
//
//   start(kind) → budget gate → context (cached prefix + the request) → the model → submit_* →
//     validate (objects: the DSL checks; changes/rooms: translate, schema, the real check) →
//     errors? tool_result {is_error} → repair, at most 3 rounds → objects: 4 renders each → one self-review
//     round → a proposal (ghost layer in the editor) → accept (one `batch` op = one undo step, one history
//     line, generated objects committed with the room) | refine (same conversation, a new user turn) |
//     discard.
//
// Progress goes out as events (`ai.step`, `ai.proposal`, `ai.error`, …) that main.ts broadcasts on the
// room's WebSocket and the routes can stream as SSE. Every model call is a usage-log line with tokens and $;
// budgets are checked before each call (estimate) and after it (actual).

import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type Anthropic from "@anthropic-ai/sdk";

import { HttpError } from "../../../src/api-types.ts";
import type { Room } from "../../../src/model/room.ts";
import { validateSpec, readGenerated, type Issue, type ObjectSpec } from "../../../../../packages/world-authoring/src/objects/dsl.ts";
import { libraryObjects, type LibraryObject } from "../../../../../packages/world-authoring/src/objects/library.ts";
import { loadPack, loadPolicy, packIdFor, packIds } from "../../../../../packages/world-authoring/src/styles.ts";
import { Library as CbLibrary } from "../../../../../packages/world-authoring/src/room.ts";
import type { Logger } from "../log.ts";
import { validateRoom, type Editor, type RoomStore } from "../rooms.ts";
import type { Who } from "../auth.ts";
import { publicConfig, type AiConfig } from "./config.ts";
import { estimateTokens, readContextFiles, requestText, systemBlocks, type ContextFiles } from "./context.ts";
import { branchSpecs, generatedRel, writeGenerated } from "./objects.ts";
import { newId, ProposalStore, view, type AiKind, type Proposal, type ProposalView, type ProposedObject } from "./proposals.ts";
import { FakeProvider } from "./fake.ts";
import { AnthropicProvider, describeProviderError, type Provider, type ProviderReply } from "./provider.ts";
import { renderViews } from "../../../../../packages/world-authoring/src/render.ts";
import { hslToRgb, packHsl } from "../../../../../packages/world-authoring/src/model.ts";
import { conformInput, objectTools, roomTools, type SubmitChanges, type SubmitObject, type SubmitRoom } from "./tools.ts";
import { editorLibrary, opsForNewRoom, roomFromDraft, translateOps, type Change } from "./translate.ts";
import { addUsage, checkBudget, costUsd, priceOf, round4, UsageLog, ZERO_USAGE, type TokenUsage } from "./usage.ts";
import { runCheck, type CheckOutcome, type Verdict } from "./validate.ts";

export const MAX_REPAIRS = 3;
const MAX_TOKENS: Record<AiKind, number> = { changes: 32_000, room: 64_000, object: 32_000 };
/** expected output tokens per call, thinking included (spec §6.6), for the pre-call estimate */
const EXPECTED_OUTPUT: Record<AiKind, number> = { changes: 9_500, room: 25_000, object: 13_500 };
const PROMPT_MAX = 2_000;

export class AiError extends Error {
    readonly code: string;
    readonly suggestion: string | null;
    readonly status: number;
    constructor(code: string, message: string, suggestion: string | null = null, status = 422) {
        super(message);
        this.code = code;
        this.suggestion = suggestion;
        this.status = status;
    }
}

export type StepId = "read" | "plan" | "objects" | "check" | "repair" | "review";
export type AiEventMessage = Record<string, unknown> & { type: string };

type Conversation = { system: Anthropic.Beta.BetaTextBlockParam[]; tools: Anthropic.Beta.BetaTool[]; messages: Anthropic.Beta.BetaMessageParam[] };

type AiRequest = {
    id: string;
    proposalId: string;
    kind: AiKind;
    slug: string | null;
    pack: string;
    /** the room whose socket hears the progress */
    channel: string | null;
    by: Editor;
    prompt: string;
    refine: string | null;
    parentId: string | null;
    model: string;
    status: "running" | "done" | "failed" | "cancelled";
    log: AiEventMessage[];
    usage: TokenUsage;
    costUsd: number;
    overBudget: boolean;
    rounds: number;
    startedAt: number;
    abort: AbortController;
    events: EventEmitter;
};

type Handled = { done: boolean; results: Anthropic.Beta.BetaToolResultBlockParam[]; extra?: Anthropic.Beta.BetaContentBlockParam[]; nudge?: string };

export type AiServiceOptions = {
    config: AiConfig;
    store: RoomStore;
    /** build/dev/ai: usage.jsonl, proposals/ */
    devDir: string;
    /** the repo root the context files are read from */
    root: string;
    /** where accepted objects are written (default: root) */
    checkoutRoot?: string;
    /** the model client; default: Anthropic when the key file is usable, else the fake */
    provider?: Provider;
    /** the fake provider's delay per model call, ms (BUILDER_AI_FAKE_MS; demos and UI tests see the steps) */
    fakeLatencyMs?: number;
    log: Logger;
    now?: () => number;
};

/** the reply's tool calls, each input conformed to its tool's schema (the tools are not strict: tools.ts) */
const toolUses = (r: ProviderReply): Anthropic.Beta.BetaToolUseBlock[] =>
    r.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use").map((u) => ({ ...u, input: conformInput(u.name, u.input) }));
const errResult = (id: string, content: unknown): Anthropic.Beta.BetaToolResultBlockParam => ({ type: "tool_result", tool_use_id: id, is_error: true, content: typeof content === "string" ? content : JSON.stringify(content) });
const okResult = (id: string, content: string): Anthropic.Beta.BetaToolResultBlockParam => ({ type: "tool_result", tool_use_id: id, content });
const issueLine = (i: Issue) => `[${i.rule}] ${i.message}${i.at ? ` (${i.at})` : ""}`;
const short = (s: string, n = 80) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export class AiService extends EventEmitter {
    readonly cfg: AiConfig;
    readonly provider: Provider;
    readonly usage: UsageLog;
    readonly proposals: ProposalStore;
    private readonly store: RoomStore;
    private readonly root: string;
    private readonly checkoutRoot: string;
    private readonly log: Logger;
    private readonly now: () => number;
    private readonly requests = new Map<string, AiRequest>();
    private files: ContextFiles | null = null;
    /** fake/override providers run even when the key file is unusable */
    private readonly overridden: boolean;

    constructor(o: AiServiceOptions) {
        super();
        this.cfg = o.config;
        this.store = o.store;
        this.root = o.root;
        this.checkoutRoot = o.checkoutRoot ?? o.root;
        this.log = o.log;
        this.now = o.now ?? Date.now;
        this.overridden = !!o.provider;
        this.provider = o.provider ?? (o.config.provider === "anthropic" && o.config.apiKey && !o.config.error ? new AnthropicProvider(o.config.apiKey) : new FakeProvider({ latencyMs: o.fakeLatencyMs }));
        this.usage = new UsageLog(o.devDir, this.now);
        this.proposals = new ProposalStore(path.join(o.devDir, "proposals"), undefined, this.now);
    }

    status(who: Who): Record<string, unknown> {
        return { ...publicConfig(this.cfg), provider: this.provider.name, ready: this.usable, spentToday: round4(this.usage.spentToday(who.address)), spentMonth: round4(this.usage.spentMonth()) };
    }

    private get usable(): boolean {
        return this.overridden || this.cfg.error === null;
    }

    // ------------------------------------------------------------------ libraries and context

    private checkoutOf(slug: string | null): string | null {
        return slug ? this.checkoutRoot : null;
    }

    /** The cache-build library a room sees: the checkout's (hand-written + generated/) + its branch's + extras. */
    private libraryFor(slug: string | null, extra: ObjectSpec[] = []): { cb: CbLibrary; branch: ObjectSpec[] } {
        const base = libraryObjects();
        const branch = branchSpecs(this.checkoutOf(slug));
        const have = new Set(base.map((o) => o.key));
        const add: LibraryObject[] = [];
        for (const s of [...branch, ...extra]) {
            if (have.has(s.key)) continue;
            const v = validateSpec(s);
            if (v.object) {
                add.push(v.object);
                have.add(s.key);
            }
        }
        return { cb: new CbLibrary([...base, ...add]), branch };
    }

    private contextFiles(): ContextFiles {
        return (this.files ??= readContextFiles(this.root));
    }

    private regionsFile(): string | null {
        const f = path.join(this.store.o.roomsDir, "regions.json");
        return existsSync(f) ? f : null;
    }

    private otherRooms(slug: string | null): Room[] {
        return [...this.store.rooms.values()].filter((e) => e.slug !== slug).map((e) => e.room);
    }

    // ------------------------------------------------------------------ events

    private emitTo(req: AiRequest, msg: AiEventMessage): void {
        req.log.push(msg);
        req.events.emit("msg", msg);
        this.emit("event", { slug: req.channel, msg });
    }

    private step(req: AiRequest, step: StepId, label: string): () => void {
        const t0 = this.now();
        this.emitTo(req, { type: "ai.step", requestId: req.id, step, state: "run", label, round: req.rounds });
        return () => this.emitTo(req, { type: "ai.step", requestId: req.id, step, state: "done", label, round: req.rounds, ms: this.now() - t0 });
    }

    /** A request's events so far plus a listener for the rest (SSE). */
    subscribe(requestId: string, fn: (m: AiEventMessage) => void): () => void {
        const req = this.requests.get(requestId);
        if (!req) throw new HttpError(404, `no request ${requestId}`);
        for (const m of req.log) fn(m);
        if (req.status !== "running") return () => {};
        req.events.on("msg", fn);
        return () => req.events.off("msg", fn);
    }

    requestView(id: string): Record<string, unknown> {
        const r = this.requests.get(id);
        if (!r) throw new HttpError(404, `no request ${id}`);
        const proposal = this.proposals.get(r.proposalId);
        const err = r.log.find((m) => m.type === "ai.error");
        return { id: r.id, kind: r.kind, slug: r.slug, status: r.status, model: r.model, prompt: r.prompt, steps: r.log.filter((m) => m.type === "ai.step"), proposal: proposal ? view(proposal) : null, error: err ?? null, costUsd: round4(r.costUsd), ms: this.now() - r.startedAt };
    }

    cancel(id: string, who: Who): Record<string, unknown> {
        const r = this.requests.get(id);
        if (!r) throw new HttpError(404, `no request ${id}`);
        if (r.by.address.toLowerCase() !== who.address.toLowerCase() && !who.owner) throw new HttpError(403, "only the admin who asked can cancel");
        if (r.status === "running") r.abort.abort();
        return { id, status: r.status === "running" ? "cancelling" : r.status };
    }

    start(kind: AiKind, input: { slug?: string; prompt?: string; from?: string }, who: Who): { requestId: string; proposalId: string; model: string; estimateUsd: number } {
        const prompt = String(input.prompt ?? "").trim();
        if (!prompt) throw new HttpError(400, "describe what you want (prompt)");
        if (prompt.length > PROMPT_MAX) throw new HttpError(400, `the description is over ${PROMPT_MAX} characters`);
        const slug = kind === "room" ? null : String(input.slug ?? "");
        if (slug !== null) this.store.get(slug); // 404 when unknown
        const from = kind === "room" && input.from && this.store.has(input.from) ? input.from : null;
        return this.launch({ kind, slug, channel: slug ?? from, prompt, refine: null, parent: null }, who);
    }

    refine(id: string, text: string, who: Who): { requestId: string; proposalId: string; model: string; estimateUsd: number } {
        const p = this.proposals.get(id);
        if (!p) throw new HttpError(404, `no proposal ${id}`);
        if (p.status !== "ready") throw new HttpError(409, `the proposal was ${p.status}`);
        const t = String(text ?? "").trim();
        if (!t) throw new HttpError(400, "say what should change (text)");
        if (t.length > PROMPT_MAX) throw new HttpError(400, `the refinement is over ${PROMPT_MAX} characters`);
        if (p.slug && p.kind !== "room") this.store.get(p.slug);
        // a new-room proposal's slug names the room it would create, which does not exist yet: its refinement
        // stays on the channel (the room the admin asked from) of the request that made it
        const from = this.requests.get(p.requestId)?.channel ?? null;
        const channel = p.kind === "room" ? (from && this.store.has(from) ? from : null) : p.slug;
        const res = this.launch({ kind: p.kind, slug: p.kind === "room" ? null : p.slug, channel, prompt: p.prompt, refine: t, parent: p }, who);
        // the parent is superseded by the refinement
        p.status = "discarded";
        this.proposals.save(p);
        return res;
    }

    private launch(a: { kind: AiKind; slug: string | null; channel: string | null; prompt: string; refine: string | null; parent: Proposal | null }, who: Who): { requestId: string; proposalId: string; model: string; estimateUsd: number } {
        if (!this.usable) throw new HttpError(503, this.cfg.error ?? "AI is not configured");
        const model = a.kind === "object" ? this.cfg.models.asset : this.cfg.models.room;
        const by: Editor = { address: who.address, label: who.label };
        const pack = a.parent?.pack ?? packIdFor(a.kind === "room" ? null : a.slug, this.store.o.roomsDir);
        const estimate = this.estimateFirstCall(a.kind, model, pack);
        const verdict = checkBudget(this.cfg.budgets, { request: 0, today: this.usage.spentToday(by.address), month: this.usage.spentMonth() }, estimate);
        if (!verdict.ok) {
            this.usage.append({ event: "refused", requestId: "-", kind: a.kind, model, admin: { address: by.address, label: by.label }, prompt: short(a.refine ?? a.prompt, 400), usd: 0, note: verdict.limit });
            throw new HttpError(429, verdict.message, { code: "budget", limit: verdict.limit, spent: round4(verdict.spent), estimate: round4(verdict.estimate), nothingChanged: true });
        }
        const req: AiRequest = {
            id: newId("req"),
            proposalId: newId("prop"),
            kind: a.kind,
            slug: a.slug,
            pack,
            channel: a.channel,
            by,
            prompt: a.prompt,
            refine: a.refine,
            parentId: a.parent?.id ?? null,
            model,
            status: "running",
            log: [],
            usage: { ...ZERO_USAGE },
            costUsd: 0,
            overBudget: false,
            rounds: 0,
            startedAt: this.now(),
            abort: new AbortController(),
            events: new EventEmitter(),
        };
        this.requests.set(req.id, req);
        this.emitTo(req, { type: "ai.started", requestId: req.id, proposalId: req.proposalId, kind: req.kind, slug: req.slug, pack, by, prompt: req.prompt, refine: req.refine, parentId: req.parentId, model, provider: this.provider.name, estimateUsd: round4(estimate) });
        void this.run(req, a.parent);
        return { requestId: req.id, proposalId: req.proposalId, model, estimateUsd: round4(estimate) };
    }

    /** Pre-call estimate of the first call: the whole prompt at the uncached input price plus the expected output. */
    private estimateFirstCall(kind: AiKind, model: string, pack: string, extraChars = 4_000): number {
        const files = this.contextFiles();
        const system = systemBlocks(files, loadPack(pack)).map((b) => b.text).join("\n");
        const tools = JSON.stringify(kind === "object" ? objectTools() : roomTools());
        const p = priceOf(model);
        const input = estimateTokens(system + tools) + Math.ceil(extraChars / 3.5);
        return (input * p.input + EXPECTED_OUTPUT[kind] * p.output) / 1e6;
    }

    private estimateCall(req: AiRequest, conv: Conversation): number {
        const p = priceOf(req.model);
        const prefix = estimateTokens(conv.system.map((b) => b.text).join("\n") + JSON.stringify(conv.tools));
        const rest = estimateTokens(JSON.stringify(conv.messages));
        // after the first call the prefix is a cache read
        const prefixPrice = req.rounds > 0 ? p.cacheRead : p.input;
        return (prefix * prefixPrice + rest * p.input + EXPECTED_OUTPUT[req.kind] * p.output) / 1e6;
    }

    // ------------------------------------------------------------------ the loop

    private async call(req: AiRequest, conv: Conversation): Promise<ProviderReply> {
        if (req.abort.signal.aborted) throw new AiError("cancelled", "Cancelled. Nothing was changed.");
        if (req.overBudget) throw new AiError("budget", `This request reached the $${this.cfg.budgets.perRequestUsd.toFixed(2)} limit before it was right. Nothing was changed.`, "Try a smaller change.");
        const estimate = this.estimateCall(req, conv);
        const verdict = checkBudget(this.cfg.budgets, { request: req.costUsd, today: this.usage.spentToday(req.by.address), month: this.usage.spentMonth() }, estimate);
        if (!verdict.ok) throw new AiError("budget", `${verdict.message} Nothing was changed.`, null, 429);
        const t0 = this.now();
        let reply: ProviderReply;
        try {
            reply = await this.provider.send({ model: req.model, effort: req.kind === "object" ? this.cfg.effort.asset : this.cfg.effort.room, maxTokens: MAX_TOKENS[req.kind], system: conv.system, tools: conv.tools, messages: conv.messages }, req.abort.signal);
        } catch (e) {
            if (req.abort.signal.aborted) throw new AiError("cancelled", "Cancelled. Nothing was changed.");
            const d = describeProviderError(e, this.cfg.file);
            throw new AiError(d.code, `${d.message} Nothing was changed.`, null, 502);
        }
        req.rounds++;
        const usd = costUsd(req.model, reply.usage);
        req.usage = addUsage(req.usage, reply.usage);
        req.costUsd += usd;
        this.usage.append({ event: "call", requestId: req.id, proposalId: req.proposalId, kind: req.kind, model: reply.model || req.model, admin: { address: req.by.address, label: req.by.label }, prompt: short(req.refine ? `${req.prompt} → ${req.refine}` : req.prompt, 400), round: req.rounds, usage: reply.usage, usd: round4(usd), ms: this.now() - t0, stop: reply.stopReason });
        if (req.costUsd > this.cfg.budgets.perRequestUsd) req.overBudget = true;
        if (reply.stopReason === "refusal") throw new AiError("refused", "Claude declined this request. Try describing it differently. Nothing was changed.");
        return reply;
    }

    /** Rounds until the handler is done; the conversation stays append-only (thinking blocks passed back unchanged). */
    private async converse(req: AiRequest, conv: Conversation, maxRounds: number, handle: (r: ProviderReply, round: number) => Promise<Handled>, onExhausted: () => AiError): Promise<Anthropic.Beta.BetaToolResultBlockParam[]> {
        for (let round = 0; round < maxRounds; round++) {
            const reply = await this.call(req, conv);
            conv.messages.push({ role: "assistant", content: reply.content as unknown as Anthropic.Beta.BetaContentBlockParam[] });
            let h: Handled;
            if (reply.stopReason === "max_tokens") {
                h = { done: false, results: toolUses(reply).map((u) => errResult(u.id, "your reply was cut off at the output limit; submit a smaller, complete version")), nudge: "Your last reply was cut off. Submit again, more compactly." };
            } else h = await handle(reply, round);
            if (h.done) return h.results;
            if (round === maxRounds - 1) break;
            const content: Anthropic.Beta.BetaContentBlockParam[] = [...h.results, ...(h.extra ?? [])];
            if (h.nudge) content.push({ type: "text", text: h.nudge });
            conv.messages.push({ role: "user", content });
        }
        throw onExhausted();
    }

    private async run(req: AiRequest, parent: Proposal | null): Promise<void> {
        try {
            const p = req.kind === "object" ? await this.runObject(req, parent) : req.kind === "room" ? await this.runRoom(req, parent) : await this.runChanges(req, parent);
            req.status = "done";
            this.emitTo(req, { type: "ai.proposal", requestId: req.id, proposal: view(p) });
            this.log({ msg: "ai proposal", id: p.id, kind: p.kind, slug: p.slug, by: req.by.label, rounds: p.rounds, usd: p.costUsd, ms: p.ms });
        } catch (e) {
            const err = e instanceof AiError ? e : new AiError("internal", `Something went wrong: ${(e as Error).message}. Nothing was changed.`, null, 500);
            req.status = err.code === "cancelled" ? "cancelled" : "failed";
            this.emitTo(req, { type: "ai.error", requestId: req.id, code: err.code, message: err.message, suggestion: err.suggestion, nothingChanged: true, costUsd: round4(req.costUsd), ms: this.now() - req.startedAt });
            this.log({ msg: "ai request failed", id: req.id, kind: req.kind, code: err.code, err: err.message, by: req.by.label });
            // a failed refinement supersedes nothing: the proposal it refined is offered again
            if (parent && parent.status === "discarded") {
                parent.status = "ready";
                this.proposals.save(parent);
            }
        } finally {
            req.events.emit("end");
            req.events.removeAllListeners();
        }
    }

    /** The conversation for a request: a fresh one, or the parent's plus a refinement turn. */
    private conversation(req: AiRequest, parent: Proposal | null, tools: Anthropic.Beta.BetaTool[], text: string): Conversation {
        const system = systemBlocks(this.contextFiles(), loadPack(req.pack));
        if (!parent) return { system, tools, messages: [{ role: "user", content: [{ type: "text", text }] }] };
        const messages = parent.conversation.map((m) => m);
        const refine = `Refine your proposal (nothing of it was applied; submit the whole revised proposal, it replaces the previous one): ${req.refine}`;
        const extra: Anthropic.Beta.BetaContentBlockParam[] = req.kind === "changes" ? [{ type: "text", text: "The room as it is now (others may have edited it):\n" + text }] : [];
        messages.push({ role: "user", content: [...parent.pendingResults, ...extra, { type: "text", text: refine }] });
        return { system, tools, messages };
    }

    private baseProposal(req: AiRequest, conv: Conversation, pending: Anthropic.Beta.BetaToolResultBlockParam[]): Proposal {
        return {
            id: req.proposalId,
            requestId: req.id,
            parentId: req.parentId,
            kind: req.kind,
            slug: req.slug,
            pack: req.pack,
            status: "ready",
            createdAt: this.now(),
            by: req.by,
            prompt: req.prompt,
            refine: req.refine,
            model: this.provider.name === "fake" ? "demo-scripted" : req.model,
            title: "",
            summary: "",
            changes: [],
            ops: [],
            aiOps: [],
            baseVersion: null,
            room: null,
            objects: [],
            check: null,
            verdict: null,
            usage: req.usage,
            costUsd: round4(req.costUsd),
            ms: this.now() - req.startedAt,
            rounds: req.rounds,
            conversation: conv.messages,
            pendingResults: pending,
        };
    }

    private proposed(spec: ObjectSpec, obj: LibraryObject, triangles: number, variant = "", renders: string[] = []): ProposedObject {
        return { variant, key: spec.key, name: spec.name, category: spec.category, footprint: { ...spec.footprint }, placement: spec.placement, solid: spec.solid, triangles, budget: spec.budget, ambient: obj.ambient ?? 30, contrast: obj.contrast ?? 500, mesh: obj.mesh, spec, renders };
    }

    /** New objects of a change or room: each through the DSL checks; issues are tagged with their index. */
    private checkNewObjects(specs: ObjectSpec[], keys: Set<string>, max: number, pack: string): { issues: Issue[]; built: Array<{ spec: ObjectSpec; object: LibraryObject; triangles: number }> } {
        const issues: Issue[] = [];
        const built: Array<{ spec: ObjectSpec; object: LibraryObject; triangles: number }> = [];
        if (specs.length > max) issues.push({ rule: "objects", message: `at most ${max} new objects` });
        const seen = new Set<string>();
        specs.forEach((s, i) => {
            if (seen.has(s.key)) issues.push({ rule: "key", message: `two new objects share the key "${s.key}"`, at: `newObjects[${i}]` });
            seen.add(s.key);
            const v = validateSpec(s, keys, pack);
            for (const x of v.issues) issues.push({ ...x, at: `newObjects[${i}] ${s.key}${x.at ? ` ${x.at}` : ""}` });
            if (v.ok && v.object) built.push({ spec: s, object: v.object, triangles: v.triangles });
        });
        return { issues, built };
    }

    /** Check issues the base room does not already have (the model is asked to fix only what it caused). */
    private newErrors(after: CheckOutcome, before: CheckOutcome | null): Issue[] {
        const had = new Set((before?.errors ?? []).map((e) => `${e.rule}|${e.message}`));
        return after.errors.filter((e) => !had.has(`${e.rule}|${e.message}`));
    }

    // ------------------------------------------------------------------ changes (W3)

    private async runChanges(req: AiRequest, parent: Proposal | null): Promise<Proposal> {
        const slug = req.slug!;
        let done = this.step(req, "read", "Reading this room and the library");
        const entry = this.store.get(slug);
        const base = entry.room;
        const baseVersion = entry.version;
        const lib0 = this.libraryFor(slug);
        const ed0 = editorLibrary(lib0.cb);
        const text = requestText({ kind: "changes", pack: req.pack, prompt: req.prompt, room: base, lib: ed0, neighbours: this.otherRooms(slug), branchObjects: lib0.branch });
        const conv = this.conversation(req, parent, roomTools(), text);
        const baseCheck = runCheck(base, this.otherRooms(slug), this.regionsFile(), lib0.cb);
        done();
        type Outcome = { input: SubmitChanges; ops: Proposal["ops"]; changes: Change[]; check: CheckOutcome; built: Array<{ spec: ObjectSpec; object: LibraryObject; triangles: number }> };
        let outcome: Outcome | null = null;
        let lastIssue = "";
        done = this.step(req, "plan", parent ? "Adjusting the layout" : "Laying it out");
        const pending = await this.converse(
            req,
            conv,
            1 + MAX_REPAIRS,
            async (reply) => {
                const uses = toolUses(reply);
                const mine = uses.filter((u) => u.name === "submit_changes");
                const results = uses.filter((u) => u.name !== "submit_changes").map((u) => errResult(u.id, "this request changes the current room: call submit_changes"));
                if (!mine.length) return { done: false, results, nudge: "Finish by calling submit_changes with your proposal." };
                for (const u of mine.slice(0, -1)) results.push(errResult(u.id, "superseded by your later submit_changes call"));
                const use = mine[mine.length - 1];
                done();
                const input = use.input as SubmitChanges;
                if (!input || !Array.isArray(input.ops) || !Array.isArray(input.newObjects)) {
                    results.push(errResult(use.id, "the input does not match the submit_changes schema"));
                    done = this.step(req, "repair", "Fixing the submission");
                    return { done: false, results };
                }
                if (!input.feasible) throw new AiError("unfittable", input.reason || "That doesn't fit in this room.", input.suggestion || null);
                const objDone = input.newObjects.length ? this.step(req, "objects", `Making ${input.newObjects.length} new object${input.newObjects.length > 1 ? "s" : ""}: ${input.newObjects.map((o) => o.name).join(", ")}`) : null;
                const keys = new Set(lib0.cb.objects.map((o) => o.key));
                const objs = this.checkNewObjects(input.newObjects, keys, 3, req.pack);
                objDone?.();
                const checkDone = this.step(req, "check", "Checking: fits, walkable, detail budget");
                const lib = this.libraryFor(slug, objs.built.map((b) => b.spec));
                const ed = editorLibrary(lib.cb);
                const tr = translateOps(base, input.ops, ed, new Set(objs.built.map((b) => b.spec.key)));
                const issues: Issue[] = [...objs.issues, ...tr.issues];
                if (!input.ops.length) issues.push({ rule: "op", message: "no operations: submit at least one, or feasible: false with a reason" });
                let check: CheckOutcome | null = null;
                if (!issues.length) {
                    for (const m of validateRoom(tr.room)) issues.push({ rule: "schema", message: m });
                    if (!issues.length) {
                        check = runCheck(tr.room, this.otherRooms(slug), this.regionsFile(), lib.cb);
                        issues.push(...this.newErrors(check, baseCheck));
                    }
                }
                checkDone();
                if (issues.length) {
                    lastIssue = issues[0].message;
                    results.push(errResult(use.id, { ok: false, issues: issues.slice(0, 30).map((i) => ({ rule: i.rule, message: i.message, at: i.at ?? null })), hint: "Fix exactly these and call submit_changes again with the whole corrected proposal." }));
                    if (req.rounds < 1 + MAX_REPAIRS) done = this.step(req, "repair", `Fixing: ${short(issues[0].message, 90)}`);
                    return { done: false, results };
                }
                outcome = { input, ops: tr.ops, changes: tr.changes, check: check!, built: objs.built };
                results.push(okResult(use.id, `Shown to the admin as a proposal ("${short(input.title, 60)}"); nothing is applied until they accept.`));
                return { done: true, results };
            },
            () => new AiError("check_failed", `I couldn't make this fit the room's rules after ${MAX_REPAIRS} tries (${short(lastIssue || "no valid submission", 160)}). Nothing was changed.`, "Try a smaller or simpler change."),
        );
        const o = outcome as unknown as Outcome;
        const p = this.baseProposal(req, conv, pending);
        p.title = short(o.input.title || "Proposed change", 60);
        p.summary = short(o.input.summary, 240);
        p.changes = o.changes;
        p.ops = o.ops;
        p.aiOps = o.input.ops;
        p.baseVersion = baseVersion;
        p.objects = o.built.map((b) => this.proposed(b.spec, b.object, b.triangles));
        p.check = { ok: o.check.ok, errors: o.check.errors.map(issueLine), warnings: o.check.warnings.map(issueLine) };
        p.verdict = o.check.verdict;
        return this.proposals.save(p);
    }

    // ------------------------------------------------------------------ new room (W3)

    private async runRoom(req: AiRequest, parent: Proposal | null): Promise<Proposal> {
        let done = this.step(req, "read", "Reading the house style and the library");
        const lib0 = this.libraryFor(req.channel);
        const ed0 = editorLibrary(lib0.cb);
        const others = this.otherRooms(null);
        const text = requestText({ kind: "room", pack: req.pack, prompt: req.prompt, room: req.channel ? this.store.get(req.channel).room : undefined, lib: ed0, neighbours: others, branchObjects: lib0.branch });
        const conv = this.conversation(req, parent, roomTools(), text);
        done();
        type Outcome = { input: SubmitRoom; room: Room; changes: Change[]; check: CheckOutcome; built: Array<{ spec: ObjectSpec; object: LibraryObject; triangles: number }> };
        let outcome: Outcome | null = null;
        let lastIssue = "";
        done = this.step(req, "plan", parent ? "Adjusting the room" : "Laying it out");
        const pending = await this.converse(
            req,
            conv,
            1 + MAX_REPAIRS,
            async (reply) => {
                const uses = toolUses(reply);
                const mine = uses.filter((u) => u.name === "submit_room");
                const results = uses.filter((u) => u.name !== "submit_room").map((u) => errResult(u.id, "this request makes a new room: call submit_room"));
                if (!mine.length) return { done: false, results, nudge: "Finish by calling submit_room with the new room." };
                for (const u of mine.slice(0, -1)) results.push(errResult(u.id, "superseded by your later submit_room call"));
                const use = mine[mine.length - 1];
                done();
                const input = use.input as SubmitRoom;
                if (!input || !Array.isArray(input.placements) || !Array.isArray(input.newObjects)) {
                    results.push(errResult(use.id, "the input does not match the submit_room schema"));
                    return { done: false, results };
                }
                if (!input.feasible) throw new AiError("unfittable", input.reason || "That room doesn't work out.", input.suggestion || null);
                const objDone = this.step(req, "objects", input.newObjects.length ? `Making ${input.newObjects.length} new object${input.newObjects.length > 1 ? "s" : ""}: ${input.newObjects.map((o) => o.name).join(", ")}` : "Placing existing objects only");
                const keys = new Set(lib0.cb.objects.map((o) => o.key));
                const objs = this.checkNewObjects(input.newObjects, keys, 4, req.pack);
                objDone();
                const checkDone = this.step(req, "check", "Checking: fits, walkable, detail budget");
                const lib = this.libraryFor(req.channel, objs.built.map((b) => b.spec));
                const ed = editorLibrary(lib.cb);
                const taken = new Set([...this.store.rooms.keys()]);
                const r = roomFromDraft(input, ed, taken);
                const issues: Issue[] = [...objs.issues, ...r.issues];
                let check: CheckOutcome | null = null;
                if (!issues.length && r.room) {
                    for (const m of validateRoom(r.room)) issues.push({ rule: "schema", message: m });
                    if (!issues.length) {
                        check = runCheck(r.room, others, this.regionsFile(), lib.cb);
                        issues.push(...check.errors);
                    }
                }
                checkDone();
                if (issues.length || !r.room) {
                    lastIssue = issues[0]?.message ?? "invalid room";
                    results.push(errResult(use.id, { ok: false, issues: issues.slice(0, 30).map((i) => ({ rule: i.rule, message: i.message, at: i.at ?? null })), hint: "Fix exactly these and call submit_room again with the whole corrected room." }));
                    if (req.rounds < 1 + MAX_REPAIRS) done = this.step(req, "repair", `Fixing: ${short(lastIssue, 90)}`);
                    return { done: false, results };
                }
                outcome = { input, room: r.room, changes: r.changes, check: check!, built: objs.built };
                results.push(okResult(use.id, `Shown to the admin as a proposal ("${short(input.title, 60)}"); nothing exists until they accept.`));
                return { done: true, results };
            },
            () => new AiError("check_failed", `I couldn't make a room that passes the checks after ${MAX_REPAIRS} tries (${short(lastIssue || "no valid submission", 160)}). Nothing was changed.`, "Try a smaller room or fewer things in it."),
        );
        const o = outcome as unknown as Outcome;
        const p = this.baseProposal(req, conv, pending);
        p.slug = o.room.slug;
        p.title = short(o.input.title || o.room.name, 60);
        p.summary = short(o.input.summary, 240);
        p.room = o.room;
        p.changes = o.changes;
        p.objects = o.built.map((b) => this.proposed(b.spec, b.object, b.triangles));
        p.check = { ok: o.check.ok, errors: o.check.errors.map(issueLine), warnings: o.check.warnings.map(issueLine) };
        p.verdict = o.check.verdict;
        return this.proposals.save(p);
    }

    // ------------------------------------------------------------------ new object (W4)

    private async runObject(req: AiRequest, parent: Proposal | null): Promise<Proposal> {
        let done = this.step(req, "read", "Reading the house style");
        const slug = req.slug;
        const lib0 = this.libraryFor(slug);
        const ed0 = editorLibrary(lib0.cb);
        const text = requestText({ kind: "object", pack: req.pack, prompt: req.prompt, room: slug ? this.store.get(slug).room : undefined, lib: ed0, neighbours: [], branchObjects: lib0.branch });
        const conv = this.conversation(req, parent, objectTools(), text);
        const keys = new Set(lib0.cb.objects.map((o) => o.key));
        done();
        type Built = { spec: ObjectSpec; object: LibraryObject; triangles: number };
        const variants = new Map<string, Built>();
        if (parent) for (const o of parent.objects) {
            const v = validateSpec(o.spec, keys, req.pack);
            if (v.ok && v.object) variants.set(o.variant, { spec: o.spec, object: v.object, triangles: v.triangles });
        }
        let reviewed = false;
        let lastIssue = "";
        done = this.step(req, "plan", parent ? "Reshaping the variants" : "Shaping primitives (3 variants)");
        const pending = await this.converse(
            req,
            conv,
            1 + MAX_REPAIRS + 1,
            async (reply, round) => {
                const uses = toolUses(reply).filter((u) => u.name === "submit_object");
                const results: Anthropic.Beta.BetaToolResultBlockParam[] = toolUses(reply).filter((u) => u.name !== "submit_object").map((u) => errResult(u.id, "call submit_object"));
                done();
                if (!uses.length) {
                    if (reviewed || (parent && variants.size)) return { done: true, results };
                    return { done: false, results, nudge: "Finish by calling submit_object three times (variants A, B and C)." };
                }
                const objDone = this.step(req, "objects", reviewed ? "Applying the fixes from the review" : "Building meshes, checking budgets");
                for (const u of uses) {
                    const input = u.input as SubmitObject;
                    if (!input?.spec || !["A", "B", "C"].includes(input.variant)) {
                        results.push(errResult(u.id, "the input does not match the submit_object schema"));
                        continue;
                    }
                    const v = validateSpec(input.spec, keys, req.pack);
                    if (v.ok && v.object) {
                        variants.set(input.variant, { spec: input.spec, object: v.object, triangles: v.triangles });
                        results.push(okResult(u.id, `Variant ${input.variant} passes: ${v.triangles} triangles of ${input.spec.budget}.${v.warnings?.length ? ` Style warnings (the pack's measured OSRS targets; fix them unless the object breaks the rule on purpose): ${v.warnings.map((w) => w.message).join("; ")}` : ""}`));
                    } else {
                        lastIssue = v.issues[0]?.message ?? "invalid";
                        results.push(errResult(u.id, { ok: false, variant: input.variant, issues: v.issues.slice(0, 20), hint: `Fix these and call submit_object again for variant ${input.variant}.` }));
                    }
                }
                objDone();
                if (reviewed) return { done: true, results };
                const missing = ["A", "B", "C"].filter((l) => !variants.has(l));
                const lastRepair = round >= MAX_REPAIRS;
                if (missing.length && !lastRepair) {
                    done = this.step(req, "repair", `Fixing variant${missing.length > 1 ? "s" : ""} ${missing.join(", ")}: ${short(lastIssue, 80)}`);
                    return { done: false, results, nudge: `Variant${missing.length > 1 ? "s" : ""} ${missing.join(", ")} still need${missing.length > 1 ? "" : "s"} a valid submission.` };
                }
                if (!variants.size) return { done: false, results };
                // the self-review round: every variant's four views as images, once
                reviewed = true;
                done = this.step(req, "review", "Looking at the renders");
                const extra: Anthropic.Beta.BetaContentBlockParam[] = [];
                for (const [letter, b] of [...variants].sort(([a], [c]) => a.localeCompare(c))) {
                    extra.push({ type: "text", text: `Variant ${letter} (${b.spec.key}, "${b.spec.name}", ${b.triangles} triangles): front three-quarter, front, side, back three-quarter.` });
                    for (const png of renderViews(b.object.mesh, { footprint: b.spec.footprint, ambient: b.object.ambient, contrast: b.object.contrast })) extra.push({ type: "image", source: { type: "base64", media_type: "image/png", data: png.toString("base64") } });
                }
                return { done: false, results, extra, nudge: `Here are the renders. Does each variant read as "${short(req.refine ?? req.prompt, 120)}" in the house style? If one looks wrong (floating parts, wrong proportions, muddy colours), call submit_object again for that variant letter with the fix. Otherwise reply ACCEPT. This is the only review round.` };
            },
            () => new AiError("check_failed", `I couldn't make an object that passes the checks after ${MAX_REPAIRS} tries (${short(lastIssue || "no valid submission", 160)}). Nothing was changed.`, "Try a simpler object."),
        );
        if (!variants.size) throw new AiError("check_failed", "No variant passed the checks. Nothing was changed.", "Try a simpler object.");
        const p = this.baseProposal(req, conv, pending);
        const dir = this.proposals.rendersDir(p.id);
        mkdirSync(dir, { recursive: true });
        p.objects = [...variants].sort(([a], [b]) => a.localeCompare(b)).map(([letter, b]) => {
            const pngs = renderViews(b.object.mesh, { footprint: b.spec.footprint, ambient: b.object.ambient, contrast: b.object.contrast });
            pngs.forEach((png, i) => writeFileSync(path.join(dir, `${letter}-${i}.png`), png));
            return this.proposed(b.spec, b.object, b.triangles, letter, pngs.map((_, i) => `/api/ai/proposals/${p.id}/renders/${letter}/${i}.png`));
        });
        const first = p.objects[0];
        p.title = first.name;
        p.summary = `${p.objects.length} variant${p.objects.length > 1 ? "s" : ""} of ${first.name}: ${p.objects.map((o) => `${o.variant} ${o.triangles} triangles`).join(", ")}.`;
        p.changes = p.objects.map((o) => ({ op: "add", label: `${o.variant} · ${o.name}`, object: o.key, newObject: true }));
        p.verdict = { fits: true, walkable: true, triangles: first.triangles, notes: [] };
        p.check = { ok: true, errors: [], warnings: [] };
        return this.proposals.save(p);
    }

    renderFile(id: string, variant: string, viewIndex: number): Buffer {
        const p = this.proposals.get(id);
        if (!p || !/^[ABC]$/.test(variant) || !(viewIndex >= 0 && viewIndex < 4)) throw new HttpError(404, "no such render");
        const f = path.join(this.proposals.rendersDir(id), `${variant}-${viewIndex}.png`);
        if (!existsSync(f)) throw new HttpError(404, "no such render");
        return readFileSync(f);
    }

    // ------------------------------------------------------------------ list, accept, discard

    get(id: string): ProposalView {
        const p = this.proposals.get(id);
        if (!p) throw new HttpError(404, `no proposal ${id}`);
        return view(p);
    }

    list(slug?: string): ProposalView[] {
        return this.proposals.list(slug).map(view);
    }

    private async storeObjects(slug: string, objs: ProposedObject[], p: Proposal, by: Editor): Promise<string[]> {
        if (!objs.length) return [];
        const checkout = this.checkoutRoot;
        const rels: string[] = [];
        for (const o of objs) {
            const have = readGenerated(path.join(checkout, generatedRel())).some((g) => g.spec.key === o.key) || readGenerated().some((g) => g.spec.key === o.key);
            if (have) continue;
            rels.push(...writeGenerated(checkout, o.spec, { model: p.model, requestId: p.requestId, prompt: p.prompt + (p.refine ? ` (refined: ${p.refine})` : ""), admin: by.label, date: new Date(this.now()).toISOString() }, o.triangles));
        }
        const rows = editorLibrary(this.libraryFor(slug).cb).objects.filter((r) => objs.some((o) => o.key === r.key));
        this.store.addLibraryObjects(rows);
        return [...new Set(rels)];
    }

    async accept(id: string, body: { variant?: string; name?: string }, who: Who): Promise<Record<string, unknown>> {
        const p = this.proposals.get(id);
        if (!p) throw new HttpError(404, `no proposal ${id}`);
        if (p.status !== "ready") throw new HttpError(409, `the proposal was ${p.status}`);
        const by: Editor = { address: who.address, label: who.label };
        const label = `Describe it: “${short(p.refine ?? p.prompt, 60)}”`;
        let seq: number | null = null;
        let version: number | null = null;
        let objects: ProposedObject[] = [];
        if (p.kind === "changes") {
            const slug = p.slug!;
            const e = this.store.get(slug);
            let ops = p.ops;
            if (e.version !== p.baseVersion) {
                // others edited meanwhile: the model's ops name tiles, so translate them again against the room as it is
                const specs = p.objects.map((o) => o.spec);
                const lib = this.libraryFor(slug, specs);
                const tr = translateOps(e.room, p.aiOps, editorLibrary(lib.cb), new Set(specs.map((s) => s.key)));
                if (tr.issues.length) throw new HttpError(409, `The room changed since this proposal (${tr.issues[0].message}). Refine it to try again.`, { code: "stale" });
                const before = runCheck(e.room, this.otherRooms(slug), this.regionsFile(), lib.cb);
                const after = runCheck(tr.room, this.otherRooms(slug), this.regionsFile(), lib.cb);
                const fresh = this.newErrors(after, before);
                if (fresh.length) throw new HttpError(409, `The room changed since this proposal and it no longer fits (${fresh[0].message}). Refine it to try again.`, { code: "stale" });
                ops = tr.ops;
            }
            objects = p.objects;
            const rels = await this.storeObjects(slug, objects, p, by);
            const r = this.store.applyOps(slug, [{ id: `ai-${p.id}`, op: { type: "batch", ops } }], by, label);
            const res = r.results[0];
            if (!res || !("seq" in res)) throw new HttpError(409, `the change could not be applied: ${(res as { reason?: string })?.reason ?? "rejected"}`, { code: "rejected" });
            if (rels.length) this.store.touch(slug, by);
            seq = res.seq;
            version = r.version;
        } else if (p.kind === "room") {
            const room = p.room!;
            if (this.store.has(room.slug)) throw new HttpError(409, `a room "${room.slug}" exists now; refine the proposal for another name`, { code: "stale" });
            await this.store.create({ slug: room.slug, name: room.name, w: room.size.w, h: room.size.h, floor: room.floor.default, shell: room.shell }, by);
            objects = p.objects;
            const rels = await this.storeObjects(room.slug, objects, p, by);
            const r = this.store.applyOps(room.slug, [{ id: `ai-${p.id}`, op: { type: "batch", ops: opsForNewRoom(room) } }], by, label);
            const res = r.results[0];
            if (!res || !("seq" in res)) throw new HttpError(409, `the room could not be filled: ${(res as { reason?: string })?.reason ?? "rejected"}`, { code: "rejected" });
            if (rels.length) this.store.touch(room.slug, by);
            seq = res.seq;
            version = r.version;
        } else {
            const letter = String(body.variant ?? p.objects[0]?.variant ?? "A");
            const chosen = p.objects.find((o) => o.variant === letter);
            if (!chosen) throw new HttpError(400, `no variant ${letter} (${p.objects.map((o) => o.variant).join(", ")})`);
            let obj = chosen;
            if (body.name !== undefined) {
                const name = String(body.name).trim();
                if (!name || name.length > 32) throw new HttpError(400, "name must be 1..32 characters");
                obj = { ...chosen, name, spec: { ...chosen.spec, name } };
            }
            const slug = p.slug!;
            this.store.get(slug);
            objects = [obj];
            const rels = await this.storeObjects(slug, objects, p, by);
            if (rels.length) this.store.touch(slug, by, `Describe it: new object ${obj.name}`);
        }
        p.status = "accepted";
        p.acceptedAt = this.now();
        p.acceptedBy = by;
        this.proposals.save(p);
        this.usage.append({ event: "accept", requestId: p.requestId, proposalId: p.id, kind: p.kind, model: p.model, admin: { address: by.address, label: by.label }, prompt: short(p.refine ? `${p.prompt} → ${p.refine}` : p.prompt, 400), usd: 0 });
        const channel = p.slug;
        const library = objects.map((o) => ({ key: o.key, name: o.name, category: o.category, footprint: o.footprint, placement: o.placement, solid: o.solid, triangles: o.triangles, budget: o.budget, mesh: o.mesh, ambient: o.ambient, contrast: o.contrast, shapes: shapesOf(o.placement), set: o.spec.style, generated: true }));
        this.emit("event", { slug: channel, msg: { type: "ai.accepted", proposalId: p.id, kind: p.kind, by, seq, version, slug: p.slug, objects: objects.map((o) => o.key) } });
        if (library.length) this.emit("event", { slug: channel, msg: { type: "ai.library", objects: library } });
        this.log({ msg: "ai accepted", id: p.id, kind: p.kind, slug: p.slug, by: by.label, seq });
        return { proposal: view(p), seq, version, slug: p.slug, objects: library };
    }

    discard(id: string, who: Who): ProposalView {
        const p = this.proposals.get(id);
        if (!p) throw new HttpError(404, `no proposal ${id}`);
        if (p.status !== "ready") throw new HttpError(409, `the proposal was ${p.status}`);
        p.status = "discarded";
        this.proposals.save(p);
        const by: Editor = { address: who.address, label: who.label };
        this.emit("event", { slug: p.slug, msg: { type: "ai.discarded", proposalId: p.id, by } });
        return view(p);
    }

    /** The game's style packs with swatches, and which rooms use which (the rooms' styles.json). */
    styles(): Record<string, unknown> {
        const policy = loadPolicy(this.store.o.roomsDir);
        const packs = packIds().map((id) => {
            const p = loadPack(id);
            return {
                id,
                name: p.name,
                description: p.description,
                default: policy.default === id,
                rooms: Object.entries(policy.rooms).filter(([, v]) => v === id).map(([k]) => k),
                floors: p.floors,
                motifs: p.motifs,
                palette: Object.entries(p.palette).map(([name, hsl]) => ({ name, hsl, rgb: "#" + hslToRgb(packHsl(...hsl)).toString(16).padStart(6, "0") })),
            };
        });
        return { default: policy.default, rooms: policy.rooms, packs };
    }

    /** Generated objects a room can use: main's generated/ plus its branch's, with meshes (the library cards). */
    objects(slug: string | null): Array<Record<string, unknown>> {
        const main = readGenerated();
        const branch = branchSpecs(this.checkoutOf(slug));
        const out: Array<Record<string, unknown>> = [];
        for (const [spec, where] of [...main.map((g) => [g.spec, "main"] as const), ...branch.map((s) => [s, "branch"] as const)]) {
            const v = validateSpec(spec);
            if (!v.object) continue;
            out.push({ key: spec.key, name: spec.name, category: spec.category, footprint: spec.footprint, placement: spec.placement, shapes: v.object.shapes, solid: spec.solid, budget: spec.budget, triangles: v.triangles, mesh: v.object.mesh, ambient: v.object.ambient, contrast: v.object.contrast, set: spec.style, generated: true, source: where });
        }
        return out;
    }
}

/** LocModelType values a generated object is placed with (world-authoring objects/dsl.ts), for library rows. */
const shapesOf = (placement: string): number[] => (placement === "wall" ? [0] : placement === "wallDecoration" ? [4] : [10]);

export type { Verdict };
