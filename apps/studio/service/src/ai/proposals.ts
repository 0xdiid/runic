// Proposals (spec §6.5): what a "Describe it" request produced, kept server-side under
// build/dev/ai/proposals/<id>.json (with the conversation, so Refine continues it) until accepted, discarded
// or 24 h old. Never in git unless accepted. `view()` is what the editor gets: no conversation.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";

import type Anthropic from "@anthropic-ai/sdk";

import type { Op } from "../../../src/model/ops.ts";
import type { Room } from "../../../src/model/room.ts";
import type { ObjectSpec } from "../../../../../packages/world-authoring/src/objects/dsl.ts";
import type { Mesh } from "../../../../../packages/world-authoring/src/model.ts";
import type { Editor } from "../rooms.ts";
import type { AiOp } from "./tools.ts";
import type { Change } from "./translate.ts";
import type { Verdict } from "./validate.ts";
import type { TokenUsage } from "./usage.ts";

export type AiKind = "changes" | "room" | "object";

export type ProposedObject = {
    /** A, B, C for an object request; "" for objects of a change or room */
    variant: string;
    key: string;
    name: string;
    category: string;
    footprint: { w: number; h: number };
    placement: ObjectSpec["placement"];
    solid: boolean;
    triangles: number;
    budget: number;
    ambient: number;
    contrast: number;
    mesh: Mesh;
    spec: ObjectSpec;
    /** URLs of the 4 review renders (object requests) */
    renders: string[];
};

export type Proposal = {
    id: string;
    requestId: string;
    parentId: string | null;
    kind: AiKind;
    slug: string | null;
    pack: string;
    status: "ready" | "accepted" | "discarded";
    createdAt: number;
    by: Editor;
    prompt: string;
    /** the refinement text when this came from Refine */
    refine: string | null;
    model: string;
    title: string;
    summary: string;
    changes: Change[];
    /** changes: the editor ops Accept applies (one batch), computed against `baseVersion` */
    ops: Op[];
    aiOps: AiOp[];
    baseVersion: number | null;
    room: Room | null;
    objects: ProposedObject[];
    check: { ok: boolean; errors: string[]; warnings: string[] } | null;
    verdict: Verdict | null;
    usage: TokenUsage;
    costUsd: number;
    ms: number;
    rounds: number;
    /** server-only: the conversation so far, and the tool results that answer its last assistant turn */
    conversation: Anthropic.Beta.BetaMessageParam[];
    pendingResults: Anthropic.Beta.BetaToolResultBlockParam[];
    acceptedAt?: number;
    acceptedBy?: Editor;
};

export type ProposalView = Omit<Proposal, "conversation" | "pendingResults" | "aiOps">;

export const newId = (prefix: string): string => `${prefix}_${Date.now().toString(36)}${randomBytes(4).toString("hex")}`;

export const view = (p: Proposal): ProposalView => {
    const { conversation: _c, pendingResults: _r, aiOps: _a, ...rest } = p;
    return rest;
};

export class ProposalStore {
    private readonly dir: string;
    private readonly map = new Map<string, Proposal>();
    private readonly ttlMs: number;
    private readonly now: () => number;

    constructor(dir: string, ttlMs = 24 * 3600_000, now: () => number = Date.now) {
        this.dir = dir;
        this.ttlMs = ttlMs;
        this.now = now;
        mkdirSync(dir, { recursive: true });
        for (const f of readdirSync(dir)) {
            if (!f.endsWith(".json")) continue;
            try {
                const p = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as Proposal;
                this.map.set(p.id, p);
            } catch {
                /* a torn write: ignore */
            }
        }
        this.expire();
    }

    save(p: Proposal): Proposal {
        this.map.set(p.id, p);
        writeFileSync(path.join(this.dir, `${p.id}.json`), JSON.stringify(p) + "\n");
        return p;
    }

    get(id: string): Proposal | undefined {
        this.expire();
        return this.map.get(id);
    }

    list(slug?: string): Proposal[] {
        this.expire();
        return [...this.map.values()].filter((p) => p.status === "ready" && (slug === undefined || p.slug === slug)).sort((a, b) => b.createdAt - a.createdAt);
    }

    rendersDir(id: string): string {
        return path.join(this.dir, "renders", id);
    }

    /** Ready proposals older than the ttl go; accepted/discarded ones stay a day too, for history. */
    expire(): void {
        const cutoff = this.now() - this.ttlMs;
        for (const [id, p] of this.map) {
            if (p.createdAt >= cutoff) continue;
            this.map.delete(id);
            rmSync(path.join(this.dir, `${id}.json`), { force: true });
            if (existsSync(this.rendersDir(id))) rmSync(this.rendersDir(id), { recursive: true, force: true });
        }
    }
}
