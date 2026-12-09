// Runs world-authoring's CLI (`check <slug>`) and streams its output line by line.

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import type { CheckResult, Line } from "../../src/api-types.ts";

export type RunResult = { code: number | null; lines: Line[]; ms: number };

export type Sink = (line: Line) => void;

const CLI = fileURLToPath(new URL("../../../../packages/world-authoring/src/cli.ts", import.meta.url));
const CWD = fileURLToPath(new URL("../../../../packages/world-authoring/", import.meta.url));

/** One heavy build at a time: each run starts after the previous one ends. */
let queue: Promise<unknown> = Promise.resolve();

export function runCli(args: string[], sink: Sink = () => {}, opts: { timeoutMs?: number } = {}): Promise<RunResult> {
    const run = queue.then(() => spawnCli(args, sink, opts));
    queue = run.catch(() => {});
    return run;
}

async function spawnCli(args: string[], sink: Sink, opts: { timeoutMs?: number }): Promise<RunResult> {
    const t0 = Date.now();
    const lines: Line[] = [];
    const push = (stream: Line["stream"], chunk: string) => {
        for (const text of chunk.split(/\r?\n/)) {
            if (!text) continue;
            const l = { stream, text };
            lines.push(l);
            sink(l);
        }
    };
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", CLI, ...args], { cwd: CWD, stdio: ["ignore", "pipe", "pipe"] });
    let out = "", err = "";
    child.stdout.setEncoding("utf8").on("data", (d: string) => {
        out += d;
        const i = out.lastIndexOf("\n");
        if (i >= 0) {
            push("stdout", out.slice(0, i));
            out = out.slice(i + 1);
        }
    });
    child.stderr.setEncoding("utf8").on("data", (d: string) => {
        err += d;
        const i = err.lastIndexOf("\n");
        if (i >= 0) {
            push("stderr", err.slice(0, i));
            err = err.slice(i + 1);
        }
    });
    const timer = opts.timeoutMs ? setTimeout(() => child.kill("SIGTERM"), opts.timeoutMs) : undefined;
    const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
    if (timer) clearTimeout(timer);
    push("stdout", out);
    push("stderr", err);
    return { code, lines, ms: Date.now() - t0 };
}

/**
 * The last JSON object printed on stdout, if any: a single compact line, or a pretty-printed block whose
 * first line is `{` and last line is `}` at column 0 (what `check` prints).
 */
export function lastJson<T = unknown>(r: RunResult): T | undefined {
    const out = r.lines.filter((l) => l.stream === "stdout").map((l) => l.text);
    for (let i = out.length - 1; i >= 0; i--) {
        const t = out[i].trim();
        if (t.startsWith("{") && t.endsWith("}")) {
            try {
                return JSON.parse(t) as T;
            } catch {
                /* not json */
            }
        }
        if (t === "}") {
            for (let j = i - 1; j >= 0; j--) {
                if (out[j] === "{") {
                    try {
                        return JSON.parse(out.slice(j, i + 1).join("\n")) as T;
                    } catch {
                        break;
                    }
                }
            }
        }
    }
    return undefined;
}

/** An issue is a string or `{rule, message, at}`. */
function issueText(i: unknown): string {
    if (typeof i === "string") return i;
    if (i && typeof i === "object") {
        const o = i as { rule?: string; message?: string; at?: string };
        return `${o.rule ? `[${o.rule}] ` : ""}${o.message ?? JSON.stringify(i)}${o.at ? ` (${o.at})` : ""}`;
    }
    return String(i);
}

export function parseCheck(r: RunResult): CheckResult | undefined {
    const j = lastJson<{ ok?: boolean; errors?: unknown[]; warnings?: unknown[]; info?: unknown }>(r);
    if (!j || typeof j.ok !== "boolean") return undefined;
    return { ok: j.ok, errors: Array.isArray(j.errors) ? j.errors.map(issueText) : [], warnings: Array.isArray(j.warnings) ? j.warnings.map(issueText) : [], info: j.info };
}

/** `check <slug>` against a rooms dir (it may allocate the room's region on disk). */
export async function checkRoom(slug: string, sink: Sink, roomsDir: string): Promise<CheckResult> {
    const r = await runCli(["check", slug, "--rooms-dir", roomsDir], sink, { timeoutMs: 120_000 });
    return parseCheck(r) ?? { ok: r.code === 0, errors: r.code === 0 ? [] : [`check exited ${r.code} without a JSON result`], warnings: [] };
}
