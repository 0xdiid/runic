// Small pieces every console section uses, drawn with the editor's own chrome: the floating sheets (a main
// sheet, a side card), the sheet head with its search box and chips, cards, stat tiles, bars and a column
// chart, time formatting, a matcher for search boxes and a fetch-once hook with an error state.

import { useEffect, useState } from "react";

import type { Sanction } from "../../api.ts";
import { Icon } from "../icons.tsx";

/** account timestamps are epoch seconds or ISO strings, saves' are ISO */
export function when(v: string | number | null | undefined): string {
    if (v === null || v === undefined || v === "" || v === 0) return "never";
    const ms = typeof v === "number" ? v : /^\d+$/.test(v) ? Number(v) * 1000 : Date.parse(v);
    if (Number.isNaN(ms)) return String(v);
    return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function span(ms: number): string {
    const m = Math.round(ms / 60_000);
    if (m < 60) return `${m} min`;
    if (m < 60 * 48) return `${Math.round(m / 60)} h`;
    return `${Math.round(m / 1440)} days`;
}

/** seconds of play as "12 s", "3 min", "2.5 h" */
export function playtime(s: number): string {
    if (s < 90) return `${Math.round(s)} s`;
    if (s < 5400) return `${Math.round(s / 60)} min`;
    return `${(s / 3600).toFixed(1)} h`;
}

/** "forever", or the time left at the world's tick rate */
export function left(until: Sanction, tick: number, tickMs: number): string {
    if (until === null) return "";
    return until === "forever" ? "until lifted" : `${span((until - tick) * tickMs)} left`;
}

export const short = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** the matcher for a search box: every word must appear in one of the fields */
export function matches(q: string, ...fields: Array<string | number | null | undefined>): boolean {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = fields.map((f) => String(f ?? "").toLowerCase()).join(" ");
    return words.every((w) => hay.includes(w));
}

/** fetch once per `deps` change; `null` while loading, with an error string when it failed */
export function useFetch<T>(load: () => Promise<T>, deps: unknown[]): { data: T | null; error: string; reload: () => void } {
    const [data, setData] = useState<T | null>(null);
    const [error, setError] = useState("");
    const [n, setN] = useState(0);
    useEffect(() => {
        let on = true;
        load()
            .then((d) => on && (setData(d), setError("")))
            .catch((e: Error) => on && setError(e.message));
        return () => {
            on = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [...deps, n]);
    return { data, error, reload: () => setN((x) => x + 1) };
}

/* ------------------------------------------------------------------------------------------- sheets */

/** The section's main floating sheet over the stage; `narrow` is the library's width (the Rooms list). */
export function Main({ title, count, aside, head, narrow = false, children, testid }: { title: string; count?: number | string; aside?: React.ReactNode; head?: React.ReactNode; narrow?: boolean; children: React.ReactNode; testid?: string }) {
    return (
        <aside className={`fcard con-main float${narrow ? " narrow" : ""}`} aria-label={title} data-testid={testid ?? "con-main"}>
            <div className="panel-inner">
                <div className="lib-head">
                    <div className="fcard-head lib-title">
                        <h2 className="fcard-title">
                            {title}
                            {count !== undefined && <span className="muted tnum">{count}</span>}
                        </h2>
                        {aside}
                    </div>
                    {head}
                </div>
                <div className="lib-scroll con-scroll">{children}</div>
            </div>
        </aside>
    );
}

/** The side card (the editor's inspector): open while there is something picked. */
export function Side({ title, onClose, children, testid }: { title: string; onClose?: () => void; children: React.ReactNode; testid?: string }) {
    const open = children !== null && children !== undefined && children !== false;
    return (
        <aside className="fcard side-card float" aria-label={title} data-open={open} inert={!open} data-testid={testid ?? "con-side"}>
            <div className="panel-inner">
                <div className="fcard-head">
                    <h2 className="fcard-title">{title}</h2>
                    {onClose && (
                        <button className="btn icon xs" onClick={onClose} aria-label={`Close ${title}`} title="Close (Esc)">
                            <Icon.close />
                        </button>
                    )}
                </div>
                <div className="insp-body">{children}</div>
            </div>
        </aside>
    );
}

export function Search({ value, onChange, placeholder = "Search" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
    return (
        <label className="search">
            <Icon.search />
            <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} aria-label={placeholder} autoComplete="off" />
        </label>
    );
}

/** the library's category chips with counts; `all` is the first chip */
export function Chips({ items, value, onChange, label = "Categories" }: { items: Array<readonly [string, string, number]>; value: string; onChange: (v: string) => void; label?: string }) {
    return (
        <div className="chips" role="group" aria-label={label}>
            {items.map(([k, name, n]) => (
                <button key={k} className="chip" aria-pressed={value === k} onClick={() => onChange(k)}>
                    {name}
                    <span className="n">{n}</span>
                </button>
            ))}
        </div>
    );
}

/** a card inside a sheet: the editor's status card with a heading */
export function Card({ title, aside, children, className = "", wide = false }: { title?: React.ReactNode; aside?: React.ReactNode; children: React.ReactNode; className?: string; wide?: boolean }) {
    return (
        <section className={`con-card ${wide ? "wide " : ""}${className}`}>
            {(title || aside) && (
                <div className="con-card-head">
                    {title && <h3>{title}</h3>}
                    {aside}
                </div>
            )}
            {children}
        </section>
    );
}

export function Empty({ children }: { children: React.ReactNode }) {
    return <p className="muted con-empty">{children}</p>;
}

export function Err({ children }: { children: React.ReactNode }) {
    return (
        <div className="note error" role="alert">
            {children}
        </div>
    );
}

export function Stat({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: "up" | "down" }) {
    return (
        <div className={`con-stat${tone ? ` ${tone}` : ""}`}>
            <span className="h-label">{label}</span>
            <b>{value}</b>
            {hint && <span className="muted">{hint}</span>}
        </div>
    );
}

/** labelled meters, the longest filling the row */
export function Bars({ rows, format = String, empty = "Nothing yet." }: { rows: Array<{ label: string; value: number; hint?: string }>; format?: (v: number) => string; empty?: string }) {
    const max = Math.max(1, ...rows.map((r) => r.value));
    if (!rows.length) return <Empty>{empty}</Empty>;
    return (
        <div className="con-bars">
            {rows.map((r) => (
                <div key={r.label} className="con-bar" title={r.hint}>
                    <span className="lb">{r.label}</span>
                    <span className="meter">
                        <i style={{ width: `${(100 * r.value) / max}%` }} />
                    </span>
                    <span className="mono tnum">{format(r.value)}</span>
                </div>
            ))}
        </div>
    );
}

/** an SVG column chart for a short series (days) */
export function Columns({ points, height = 72 }: { points: Array<{ label: string; value: number }>; height?: number }) {
    const max = Math.max(1, ...points.map((p) => p.value));
    const w = 14;
    const gap = 4;
    return (
        <svg className="con-cols" viewBox={`0 0 ${points.length * (w + gap)} ${height + 14}`} width={points.length * (w + gap)} height={height + 14} role="img" aria-label={points.map((p) => `${p.label}: ${p.value}`).join(", ")}>
            {points.map((p, i) => {
                const h = Math.round((height - 4) * (p.value / max));
                return (
                    <g key={p.label}>
                        <title>
                            {p.label}: {p.value}
                        </title>
                        <rect x={i * (w + gap)} y={height - h} width={w} height={h} rx={2} className={p.value ? "col" : "col zero"} />
                        {p.value > 0 && (
                            <text x={i * (w + gap) + w / 2} y={height - h - 3} textAnchor="middle">
                                {p.value}
                            </text>
                        )}
                        {i % 2 === 0 && (
                            <text x={i * (w + gap) + w / 2} y={height + 11} textAnchor="middle" className="muted">
                                {p.label.slice(8)}
                            </text>
                        )}
                    </g>
                );
            })}
        </svg>
    );
}
