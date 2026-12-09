// The Objects gallery: the editor's library, wide. Every object on the shared turntable renderer with the
// library's own search, set picker and category chips, plus the console's extras (solid, triangles, fx, how
// many placements use it across the game's rooms, the note players read).

import { useMemo, useState } from "react";

import { api } from "../../api.ts";
import { byOrder, categoryLabel, setLabel, setOf, type Library } from "../../model/library.ts";
import type { LibraryMeshEntry } from "../../render/meshes.ts";
import { fxSummary, subtitle } from "../LibraryPanel.tsx";
import { hoverCard, Turntable } from "../Turntable.tsx";
import { Chips, Empty, Err, Main, matches, Search, useFetch } from "./shared.tsx";

export function Objects({ lib, meshes, error }: { lib: Library | null; meshes: Map<string, LibraryMeshEntry> | null; error: string | null }) {
    const usage = useFetch(() => api.catalogObjects(), []);
    const [q, setQ] = useState("");
    const [cat, setCat] = useState("all");
    const [set, setSet] = useState("all");
    const all = useMemo(() => lib?.objects ?? [], [lib]);
    const notes = useMemo(() => new Map(usage.data?.objects.map((o) => [o.key, o]) ?? []), [usage.data]);
    const sets = useMemo(() => [...new Set(all.map(setOf))].sort((a, b) => a.localeCompare(b)), [all]);
    const inSet = useMemo(() => (set === "all" ? all : all.filter((o) => setOf(o) === set)), [all, set]);
    const cats = useMemo(() => {
        const present = [...new Set(inSet.map((o) => o.category))].sort(byOrder);
        return [["all", "All", inSet.length] as const, ...present.map((c) => [c, categoryLabel(c), inSet.filter((o) => o.category === c).length] as const)];
    }, [inSet]);
    const rows = useMemo(() => inSet.filter((o) => (cat === "all" || o.category === cat) && matches(q, o.key, o.name, o.category, o.set, o.note, notes.get(o.key)?.note, o.fx?.effect, o.fx?.particles)), [inSet, q, cat, notes]);
    return (
        <Main
            title="Objects"
            count={lib ? `${rows.length} of ${all.length}` : undefined}
            testid="con-objects"
            head={
                <>
                    <div className="con-filters">
                        <Search value={q} onChange={setQ} placeholder="Search key, name, note, fx" />
                        {sets.length > 1 && (
                            <label className="setpick">
                                <span className="h-label">Set</span>
                                <select value={set} onChange={(e) => setSet(e.target.value)} aria-label="Object set">
                                    <option value="all">All sets</option>
                                    {sets.map((k) => (
                                        <option key={k} value={k}>
                                            {setLabel(k)} · {all.filter((o) => setOf(o) === k).length}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                    </div>
                    <Chips items={cats} value={cats.some(([k]) => k === cat) ? cat : "all"} onChange={setCat} />
                </>
            }
        >
            {error && <Err>{error}</Err>}
            {usage.error && <Err>{usage.error}</Err>}
            {!lib && !error && <Empty>Loading the library…</Empty>}
            <div className="con-grid">
                {rows.map((o) => {
                    const use = usage.data?.usage[o.key];
                    const entry = meshes?.get(o.key);
                    const note = o.note ?? notes.get(o.key)?.note;
                    return (
                        <div key={o.key} className="card" onPointerEnter={(e) => hoverCard(e.currentTarget, true)} onPointerLeave={(e) => hoverCard(e.currentTarget, false)} data-testid={`card-${o.key}`}>
                            <span className="thumb">{entry ? <Turntable entry={entry} width={256} height={256} /> : <span className="muted">{meshes ? "no mesh" : "…"}</span>}</span>
                            {o.fx && (
                                <span className="badge-fx" title={`Effects: ${fxSummary(o.fx)}`}>
                                    fx
                                </span>
                            )}
                            <span className="meta">
                                <span className="nm">
                                    {o.name} <span className="mono muted">{o.key}</span>
                                </span>
                                <span className="sub">
                                    {categoryLabel(o.category)} · {subtitle(o)}
                                </span>
                                <span className="sub">{use ? <span title={use.rooms.join(", ")}>{use.count} placed in {use.rooms.length} room{use.rooms.length === 1 ? "" : "s"}</span> : "unused"}</span>
                                {o.fx && <span className="sub">fx: {fxSummary(o.fx)}</span>}
                                {note && <span className="sub note">{note}</span>}
                            </span>
                        </div>
                    );
                })}
                {lib && !rows.length && <Empty>No object matches.</Empty>}
            </div>
        </Main>
    );
}
