// The library (spec §7.2, left): search, category chips with counts, live turntable cards (one shared
// WebGL renderer) and "Describe a new object". Click a card to arm it for placing (click again or Esc to
// stop), or drag it onto the stage.

import { useEffect, useMemo, useState } from "react";

import { byOrder, categoryLabel, isDecorObject, isWallObject, objectWalkable, setLabel, setOf, type Library, type LibraryObject } from "../model/library.ts";
import { STOREY } from "../model/rules.ts";
import type { LibraryMeshEntry } from "../render/meshes.ts";
import { Icon } from "./icons.tsx";
import { hoverCard, Turntable } from "./Turntable.tsx";

/** A short text for the fx badge's tooltip, e.g. `emissive 0.6, sway 3s`. */
export function fxSummary(fx: NonNullable<LibraryObject["fx"]>): string {
    const parts: string[] = [];
    if (fx.emissive !== undefined) parts.push(`emissive ${fx.emissive}`);
    if (fx.glow) parts.push(`glow ${fx.glow}`);
    if (fx.effect && fx.effect !== "none") parts.push(fx.effect + (fx.period ? ` ${fx.period}s` : ""));
    if (fx.particles) parts.push(`particles ${fx.particles}`);
    return parts.join(", ") || "fx";
}

export function subtitle(o: LibraryObject): string {
    const kind = isDecorObject(o) ? "on a wall" : isWallObject(o) ? "wall piece" : `${o.footprint.w}×${o.footprint.h}`;
    const extra = (o.height ?? 0) > STOREY ? " · tall" : !isWallObject(o) && !isDecorObject(o) && objectWalkable(o) ? " · walk through" : "";
    return `${kind}${extra} · ${o.triangles ?? "?"} ▲`;
}

type Props = {
    lib: Library | null;
    meshes: Map<string, LibraryMeshEntry> | null;
    armed: string | null;
    onArm: (key: string | null) => void;
    onDragKey: (key: string | null) => void;
    onDescribe: (text?: string) => void;
    /** an object just added (Describe it): show its set and scroll it into view */
    focus?: { key: string; at: number } | null;
    /** the floating card's controls: pinned stays open while you place, unpinned closes once you pick */
    pinned?: boolean;
    onPin?: (pinned: boolean) => void;
    onClose?: () => void;
};

export function LibraryPanel({ lib, meshes, armed, onArm, onDragKey, onDescribe, focus, pinned, onPin, onClose }: Props) {
    const [q, setQ] = useState("");
    const [cat, setCat] = useState("all");
    const [set, setSet] = useState("all");
    const all = lib?.objects ?? [];
    useEffect(() => {
        if (!focus) return;
        const o = all.find((x) => x.key === focus.key);
        if (!o) return;
        setQ("");
        setCat("all");
        setSet((s) => (s === "all" || s === setOf(o) ? s : setOf(o)));
        requestAnimationFrame(() => document.querySelector(`[data-testid="card-${focus.key}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [focus, all.length]);
    const sets = useMemo(() => [...new Set(all.map(setOf))].sort((a, b) => a.localeCompare(b)), [all]);
    const inSet = set === "all" ? all : all.filter((o) => setOf(o) === set);
    const cats = useMemo(() => {
        const present = [...new Set(inSet.map((o) => o.category))].sort(byOrder);
        return [["all", "All", inSet.length] as const, ...present.map((c) => [c, categoryLabel(c), inSet.filter((o) => o.category === c).length] as const)];
    }, [inSet]);
    const catOk = cat === "all" || inSet.some((o) => o.category === cat);
    const shown = inSet.filter((o) => (!catOk || cat === "all" || o.category === cat) && (!q.trim() || `${o.name} ${o.key} ${o.note ?? ""}`.toLowerCase().includes(q.trim().toLowerCase())));
    const objects = all;
    const loading = !lib || !meshes;

    return (
        <div className="panel-inner" data-testid="library">
            <div className="lib-head">
                <div className="fcard-head lib-title">
                    <h2 className="fcard-title">
                        Objects <span className="muted tnum">{lib ? objects.length : ""}</span>
                    </h2>
                    {onPin && (
                        <button className="btn icon xs" aria-pressed={!!pinned} onClick={() => onPin(!pinned)} title={pinned ? "Pinned: stays open while you place. Click to let it close after you pick." : "Pin: keep it open while you place"} aria-label="Keep the library open" data-testid="library-pin">
                            <Icon.pin />
                        </button>
                    )}
                    {onClose && (
                        <button className="btn icon xs" onClick={onClose} title="Close (O)" aria-label="Close the library" data-testid="library-close">
                            <Icon.close />
                        </button>
                    )}
                </div>
                <label className="search">
                    <Icon.search />
                    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search objects" autoComplete="off" aria-label="Search objects" data-testid="library-search" />
                </label>
                {sets.length > 0 && (
                    <label className="setpick">
                        <span className="h-label">Set</span>
                        <select value={set} onChange={(e) => setSet(e.target.value)} aria-label="Object set" data-testid="library-set">
                            <option value="all">All sets</option>
                            {sets.map((k) => (
                                <option key={k} value={k}>
                                    {setLabel(k)} · {all.filter((o) => setOf(o) === k).length}
                                </option>
                            ))}
                        </select>
                    </label>
                )}
                <div className="chips" role="group" aria-label="Categories">
                    {cats.map(([k, label, n]) => (
                        <button key={k} className="chip" aria-pressed={(catOk ? cat : "all") === k} onClick={() => setCat(k)}>
                            {label}
                            <span className="n">{n}</span>
                        </button>
                    ))}
                </div>
            </div>
            <div className="lib-scroll">
                <div className="lib-grid">
                    {loading ? (
                        Array.from({ length: 8 }, (_, i) => (
                            <div key={i} className="card skel" aria-hidden="true">
                                <div className="thumb" />
                                <div className="meta">
                                    <i />
                                    <i />
                                </div>
                            </div>
                        ))
                    ) : (
                        <>
                            <button className="card new" onClick={() => onDescribe()} data-testid="describe-object">
                                <Icon.plus />
                                <span>
                                    <b>Describe a new object</b>Made to the house style
                                </span>
                            </button>
                            {shown.map((o) => (
                                <button
                                    key={o.key}
                                    className={`card ${o.generated ? "made" : ""} ${focus?.key === o.key && Date.now() - focus.at < 2500 ? "arrived" : ""}`}
                                    aria-pressed={armed === o.key}
                                    title={`${o.name}: click, then click in the room. R turns it.`}
                                    draggable
                                    onDragStart={(e) => {
                                        e.dataTransfer.setData("text/plain", o.key);
                                        e.dataTransfer.effectAllowed = "copy";
                                        onDragKey(o.key);
                                    }}
                                    onDragEnd={() => onDragKey(null)}
                                    onClick={() => onArm(armed === o.key ? null : o.key)}
                                    onPointerEnter={(e) => hoverCard(e.currentTarget, true)}
                                    onPointerLeave={(e) => hoverCard(e.currentTarget, false)}
                                    data-testid={`card-${o.key}`}
                                >
                                    <span className="thumb">
                                        <Turntable entry={meshes.get(o.key)} width={256} height={256} />
                                    </span>
                                    {o.generated && (
                                        <span className="badge-new" title="Made with Describe it">
                                            New
                                        </span>
                                    )}
                                    {o.fx && (
                                        <span className="badge-fx" title={`Effects: ${fxSummary(o.fx)}`}>
                                            fx
                                        </span>
                                    )}
                                    <span className="meta">
                                        <span className="nm">{o.name}</span>
                                        <span className="sub">{subtitle(o)}</span>
                                    </span>
                                </button>
                            ))}
                            {!shown.length && (
                                <p className="muted lib-empty">
                                    Nothing called “{q}”.{" "}
                                    <button onClick={() => onDescribe(q)}>Describe it instead</button>
                                </p>
                            )}
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
