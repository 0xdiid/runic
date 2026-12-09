// Prices, the usage log and budgets (spec §6.5 "Usage log", §6.6). One JSONL line per model call in
// build/dev/ai/usage.jsonl (admin, kind, model, prompt, tokens, $), plus an `accept` line when a proposal is
// accepted. Budgets are policy from the key file: per request, per admin per UTC day, per calendar month;
// they are checked before a call with an estimate and after it with the actual usage.

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { AiBudgets } from "./config.ts";

/** Claude API first-party $ per million tokens (claude-api skill table, cached 2026-10-06). Cache writes are 1.25x input (5-minute TTL). */
export const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
    "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
    "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.2 },
    "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
    "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
    "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
    "claude-fable-5-1": { input: 10, output: 50, cacheRead: 0.25 },
};
const CACHE_WRITE = 1.25;

export const priceOf = (model: string) => PRICES[model] ?? PRICES["claude-opus-5-5"];

export type TokenUsage = { input: number; output: number; cacheRead: number; cacheWrite: number };
export const ZERO_USAGE: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
export const addUsage = (a: TokenUsage, b: TokenUsage): TokenUsage => ({ input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite });

export function costUsd(model: string, u: TokenUsage): number {
    const p = priceOf(model);
    return (u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.input * CACHE_WRITE) / 1e6;
}

export const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

export type UsageLine = {
    t: string;
    event: "call" | "accept" | "refused";
    requestId: string;
    proposalId?: string;
    kind: string;
    model: string;
    admin: { address: string; label: string };
    prompt: string;
    round?: number;
    usage?: TokenUsage;
    usd: number;
    ms?: number;
    stop?: string | null;
    note?: string;
};

export class UsageLog {
    readonly file: string;
    private readonly now: () => number;
    constructor(dir: string, now: () => number = Date.now) {
        mkdirSync(dir, { recursive: true });
        this.file = path.join(dir, "usage.jsonl");
        this.now = now;
    }

    append(line: Omit<UsageLine, "t">): void {
        appendFileSync(this.file, JSON.stringify({ t: new Date(this.now()).toISOString(), ...line }) + "\n");
    }

    /** Every complete line; a malformed one throws, so the budgets never undercount. */
    lines(): UsageLine[] {
        if (!existsSync(this.file)) return [];
        // The text after the last newline is an append still in progress (or cut short by a crash).
        const complete = readFileSync(this.file, "utf8").split("\n").slice(0, -1);
        return complete.flatMap((l, i) => {
            if (!l) return [];
            try {
                return [JSON.parse(l) as UsageLine];
            } catch (e) {
                throw new Error(`${this.file}:${i + 1}: ${(e as Error).message}`);
            }
        });
    }

    /** $ spent by an admin since UTC midnight. */
    spentToday(address: string): number {
        const day = new Date(this.now()).toISOString().slice(0, 10);
        return this.lines().filter((l) => l.event === "call" && l.t.startsWith(day) && l.admin.address.toLowerCase() === address.toLowerCase()).reduce((n, l) => n + l.usd, 0);
    }

    /** $ spent by everyone this calendar month (UTC). */
    spentMonth(): number {
        const month = new Date(this.now()).toISOString().slice(0, 7);
        return this.lines().filter((l) => l.event === "call" && l.t.startsWith(month)).reduce((n, l) => n + l.usd, 0);
    }
}

export type BudgetVerdict = { ok: true } | { ok: false; code: "budget"; message: string; limit: keyof AiBudgets; spent: number; estimate: number };

/** May a call estimated at `estimate` $ start, given what this request and this admin already spent? */
export function checkBudget(b: AiBudgets, s: { request: number; today: number; month: number }, estimate: number): BudgetVerdict {
    const fmt = (n: number) => `$${n.toFixed(2)}`;
    if (s.request + estimate > b.perRequestUsd) return { ok: false, code: "budget", limit: "perRequestUsd", spent: s.request, estimate, message: `This would cost about ${fmt(s.request + estimate)}, over the ${fmt(b.perRequestUsd)} limit per request. Try a smaller change.` };
    if (s.today + estimate > b.perAdminDailyUsd) return { ok: false, code: "budget", limit: "perAdminDailyUsd", spent: s.today, estimate, message: `You have used ${fmt(s.today)} of your ${fmt(b.perAdminDailyUsd)} for today; this needs about ${fmt(estimate)} more. It resets at midnight UTC.` };
    if (s.month + estimate > b.monthlyUsd) return { ok: false, code: "budget", limit: "monthlyUsd", spent: s.month, estimate, message: `The builder has used ${fmt(s.month)} of its ${fmt(b.monthlyUsd)} for this month.` };
    return { ok: true };
}
