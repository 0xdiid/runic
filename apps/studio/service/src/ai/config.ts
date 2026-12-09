// The Anthropic key file (docs/mvd/WORLD-EDITOR-V2-SPEC.md §6.1): `~/.runic/anthropic.json` (or
// BUILDER_ANTHROPIC_FILE), mode 600, outside the repo:
//   { "apiKey": "sk-ant-…", "models": {"room", "asset"}, "effort": {"room", "asset"},
//     "budgets": {"perRequestUsd", "perAdminDailyUsd", "monthlyUsd"} }
// Server-side only. No file → the service runs every AI route against the deterministic fake provider. A
// group- or world-readable file → the AI routes refuse (503) until it is chmod 600. The key itself never
// leaves this module except into the SDK client: `publicConfig` carries its last 4 characters only.

import { existsSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
export type AiModels = { room: string; asset: string };
export type AiBudgets = { perRequestUsd: number; perAdminDailyUsd: number; monthlyUsd: number };

export type AiConfig = {
    file: string;
    /** "anthropic" when a usable key file exists, else "fake" */
    provider: "anthropic" | "fake";
    /** why the AI routes refuse (bad permissions, unreadable file); null when they work */
    error: string | null;
    apiKey: string | null;
    models: AiModels;
    effort: { room: Effort; asset: Effort };
    budgets: AiBudgets;
};

export const DEFAULT_MODELS: AiModels = { room: "claude-opus-5-5", asset: "claude-sonnet-5-5" };
export const DEFAULT_EFFORT = { room: "high", asset: "medium" } as const satisfies { room: Effort; asset: Effort };
export const DEFAULT_BUDGETS: AiBudgets = { perRequestUsd: 2, perAdminDailyUsd: 10, monthlyUsd: 100 };
const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export const defaultKeyFile = (env: NodeJS.ProcessEnv = process.env): string => (env.BUILDER_ANTHROPIC_FILE ?? path.join(os.homedir(), ".runic/anthropic.json")).replace(/^~(?=\/)/, os.homedir());

const posNum = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);
const str = (v: unknown, d: string): string => (typeof v === "string" && v.trim() ? v.trim() : d);
const effort = (v: unknown, d: Effort): Effort => (EFFORTS.includes(v as Effort) ? (v as Effort) : d);

export function loadAiConfig(file: string = defaultKeyFile()): AiConfig {
    const base: AiConfig = { file, provider: "fake", error: null, apiKey: null, models: { ...DEFAULT_MODELS }, effort: { ...DEFAULT_EFFORT }, budgets: { ...DEFAULT_BUDGETS } };
    if (!existsSync(file)) return base;
    const mode = statSync(file).mode & 0o777;
    let j: { apiKey?: unknown; models?: Partial<AiModels>; effort?: Partial<Record<"room" | "asset", unknown>>; budgets?: Partial<AiBudgets> };
    try {
        j = JSON.parse(readFileSync(file, "utf8"));
    } catch {
        return { ...base, provider: "anthropic", error: `${file} is not valid JSON` };
    }
    const cfg: AiConfig = {
        ...base,
        provider: "anthropic",
        apiKey: typeof j.apiKey === "string" && j.apiKey.trim() ? j.apiKey.trim() : null,
        models: { room: str(j.models?.room, DEFAULT_MODELS.room), asset: str(j.models?.asset, DEFAULT_MODELS.asset) },
        effort: { room: effort(j.effort?.room, DEFAULT_EFFORT.room), asset: effort(j.effort?.asset, DEFAULT_EFFORT.asset) },
        budgets: {
            perRequestUsd: posNum(j.budgets?.perRequestUsd, DEFAULT_BUDGETS.perRequestUsd),
            perAdminDailyUsd: posNum(j.budgets?.perAdminDailyUsd, DEFAULT_BUDGETS.perAdminDailyUsd),
            monthlyUsd: posNum(j.budgets?.monthlyUsd, DEFAULT_BUDGETS.monthlyUsd),
        },
    };
    if (mode & 0o077) cfg.error = `${file} is readable by group or others (mode ${mode.toString(8)}); run chmod 600 on it`;
    else if (!cfg.apiKey) cfg.error = `${file} has no "apiKey"`;
    return cfg;
}

/** Last 4 characters of the key, for logs and status. */
export const keyHint = (cfg: AiConfig): string | null => (cfg.apiKey ? `…${cfg.apiKey.slice(-4)}` : null);

/** What may be shown: never the key. */
export function publicConfig(cfg: AiConfig): Record<string, unknown> {
    return { provider: cfg.provider, ready: cfg.error === null, error: cfg.error, keyFile: cfg.file, keyHint: keyHint(cfg), models: cfg.models, effort: cfg.effort, budgets: cfg.budgets };
}
