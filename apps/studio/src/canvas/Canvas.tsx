// The editor canvas: zoom (wheel), pan (space/middle/right drag), and the tools' mouse handling. Every
// edit goes through `dispatch(op)`; the component owns only transient state (view, hover, drag).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { defaultShape, isDecorationShape, isEdgeShape, isWallShape, Shape } from "../model/library.ts";
import type { Op } from "../model/ops.ts";
import { byKey, footprintTiles, impliedShell, inBounds, isShellTile, outwardEdges, placementProblems, runTiles, shapeOf, unreachable, wallPlacement, rotOfEdge, FACING_OF_EDGE, type Edge } from "../model/rules.ts";
import { REGION_SIZE, tileKey, type Placement, type Rot } from "../model/room.ts";
import { ageText, colourFor, peerAlpha, trailIntensity } from "../state/live.ts";
import type { Editor, Selection } from "../state/useEditor.ts";
import { draw, fitView, nearestEdge, screenToTile, tileSize, type PeerMark, type TrailMark, type View } from "./draw.ts";

type Drag =
    | { kind: "pan"; startX: number; startY: number; panX: number; panY: number }
    | { kind: "run"; x0: number; y0: number; x1: number; y1: number; erase: boolean }
    | { kind: "paint"; tiles: Map<string, string | null>; erase: boolean }
    | { kind: "move"; index: number; dx: number; dy: number; x: number; y: number };

export function Canvas({ ed }: { ed: Editor }) {
    const { room, lib, tools, selection, dispatch } = ed;
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const wrapRef = useRef<HTMLDivElement>(null);
    const [view, setView] = useState<View | null>(null);
    const [hover, setHover] = useState<{ x: number; y: number; fx: number; fy: number } | null>(null);
    const [drag, setDrag] = useState<Drag | null>(null);
    const [space, setSpace] = useState(false);
    const fitted = useRef<string | null>(null);

    // fit on first load / room change in size
    useEffect(() => {
        const el = wrapRef.current;
        if (!el || !room) return;
        const key = `${room.slug}:${room.size.w}x${room.size.h}`;
        const ro = new ResizeObserver(() => {
            const r = el.getBoundingClientRect();
            setView((v) => (v && fitted.current === key ? { ...v, width: r.width, height: r.height } : fitView(room, r.width, r.height)));
            fitted.current = key;
        });
        ro.observe(el);
        return () => ro.disconnect();
    }, [room?.slug, room?.size.w, room?.size.h, room]);

    useEffect(() => {
        const down = (e: KeyboardEvent) => {
            if (e.code === "Space" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
                setSpace(true);
                e.preventDefault();
            }
        };
        const up = (e: KeyboardEvent) => {
            if (e.code === "Space") setSpace(false);
        };
        window.addEventListener("keydown", down);
        window.addEventListener("keyup", up);
        return () => {
            window.removeEventListener("keydown", down);
            window.removeEventListener("keyup", up);
        };
    }, []);

    // debug aid for the headless smoke (test/smoke.ts): the current view, to map tiles to pixels
    useEffect(() => {
        (window as unknown as { __mvdView?: View | null }).__mvdView = view;
    }, [view]);

    const unreachableSet = useMemo(() => (room && lib ? new Set(unreachable(room, lib).filter((k) => !(room.unreachableOk ?? []).includes(k))) : new Set<string>()), [room, lib]);
    const problemTiles = useMemo(() => new Set(ed.problems.filter((p) => p.level === "error" && p.x !== undefined && p.y !== undefined).map((p) => tileKey(p.x!, p.y!))), [ed.problems]);

    /** What the place tool would add at the hovered tile. */
    const ghost = useMemo((): { placements: Placement[]; bad: boolean } | null => {
        if (!room || !lib || !hover || !inBounds(room, hover.x, hover.y)) return null;
        if (tools.tool === "place" && tools.paletteKey) {
            const obj = byKey(lib).get(tools.paletteKey);
            if (!obj) return null;
            const shape = defaultShape(obj);
            if (isWallShape(shape)) {
                const r = wallPlacement(room, lib, obj.key, hover.x, hover.y, nearestEdge(hover.fx, hover.fy));
                return "add" in r ? { placements: [r.add], bad: false } : { placements: [{ object: obj.key, x: hover.x, y: hover.y, rot: rotOfEdge(nearestEdge(hover.fx, hover.fy)) }], bad: true };
            }
            const p: Placement = { object: obj.key, x: hover.x, y: hover.y, rot: isDecorationShape(shape) ? rotOfEdge(nearestEdge(hover.fx, hover.fy)) : tools.placeRot };
            const problems = placementProblems(room, lib, p);
            return { placements: [p], bad: problems.some((q) => q.level === "error") };
        }
        if (tools.tool === "wall" && !drag) {
            const r = wallPlacement(room, lib, tools.wallKey, hover.x, hover.y, tools.wallEdge);
            return "add" in r ? { placements: [r.add], bad: false } : { placements: [{ object: tools.wallKey, x: hover.x, y: hover.y, rot: rotOfEdge(tools.wallEdge) }], bad: true };
        }
        return null;
    }, [room, lib, hover, tools, drag]);

    // presence and the "edited by" trail (ed.now ticks once a second so fades re-render)
    const peerMarks = useMemo((): PeerMark[] => {
        const out: PeerMark[] = [];
        for (const p of ed.peers) {
            if (p.x === null || p.y === null) continue;
            const alpha = peerAlpha(p.lastSeen, ed.now);
            if (alpha === null) continue;
            out.push({ x: p.x, y: p.y, label: p.label, colour: colourFor(p.address), alpha });
        }
        return out;
    }, [ed.peers, ed.now]);
    const trailMarks = useMemo((): TrailMark[] => {
        const out: TrailMark[] = [];
        for (const t of ed.trail) {
            const intensity = trailIntensity(t.at, ed.now);
            if (intensity <= 0) continue;
            const [x, y] = t.key.split(",").map(Number);
            out.push({ x, y, colour: colourFor(t.by.address), intensity });
        }
        return out;
    }, [ed.trail, ed.now]);
    const hoverTrail = useMemo(() => (hover ? ed.trail.find((t) => t.key === tileKey(hover.x, hover.y)) : undefined), [hover, ed.trail]);

    const runPreview = useMemo(() => {
        if (!drag) return null;
        if (drag.kind === "run") return runTiles(drag.x0, drag.y0, drag.x1, drag.y1);
        if (drag.kind === "paint") return [...drag.tiles.keys()].map((k) => ({ x: Number(k.split(",")[0]), y: Number(k.split(",")[1]) }));
        return null;
    }, [drag]);

    useEffect(() => {
        const c = canvasRef.current;
        if (!c || !room || !lib || !view) return;
        const dpr = window.devicePixelRatio || 1;
        c.width = Math.round(view.width * dpr);
        c.height = Math.round(view.height * dpr);
        c.style.width = `${view.width}px`;
        c.style.height = `${view.height}px`;
        const ctx = c.getContext("2d")!;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const sel = selection;
        let shownRoom = room;
        if (drag?.kind === "move" && (drag.dx || drag.dy)) {
            const p = room.placements[drag.index];
            shownRoom = { ...room, placements: room.placements.map((q, i) => (i === drag.index ? { ...p, x: p.x + drag.dx, y: p.y + drag.dy } : q)) };
        }
        draw(ctx, shownRoom, lib, view, {
            hover: tools.tool === "select" && drag?.kind === "pan" ? null : hover,
            selected: sel ? { placement: sel.kind === "placement" ? sel.index : undefined, exit: sel.kind === "exit" ? sel.index : undefined, special: sel.kind === "special" ? sel.key : undefined, spawn: sel.kind === "spawn" } : undefined,
            ghost: ghost?.placements ?? null,
            ghostBad: ghost?.bad,
            runTiles: runPreview,
            unreachable: unreachableSet,
            problemTiles,
            peers: peerMarks,
            trail: trailMarks,
        });
    }, [room, lib, view, hover, selection, ghost, runPreview, unreachableSet, problemTiles, drag, tools.tool, peerMarks, trailMarks]);

    const toTile = useCallback(
        (e: { clientX: number; clientY: number }) => {
            const c = canvasRef.current;
            if (!c || !room || !view) return null;
            const r = c.getBoundingClientRect();
            return screenToTile(view, room, e.clientX - r.left, e.clientY - r.top);
        },
        [room, view],
    );

    /** The thing under a tile for the select tool: furniture first, then walls/decor, then exits/spawn. */
    const pick = useCallback(
        (x: number, y: number): Selection => {
            if (!room || !lib) return null;
            if (room.spawn.x === x && room.spawn.y === y) return { kind: "spawn" };
            const ei = room.exits.findIndex((e) => e.x === x && e.y === y);
            if (ei >= 0) return { kind: "exit", index: ei };
            let edge: number | null = null;
            for (let i = room.placements.length - 1; i >= 0; i--) {
                const p = room.placements[i];
                const shape = shapeOf(p, lib);
                if (isEdgeShape(shape)) {
                    if (p.x === x && p.y === y && edge === null) edge = i;
                    continue;
                }
                if (footprintTiles(p, lib).some((t) => t.x === x && t.y === y)) return { kind: "placement", index: i };
            }
            if (edge !== null) return { kind: "placement", index: edge };
            const sk = Object.entries(room.specials).find(([, s]) => (s.x === x && s.y === y) || s.tiles?.some((t) => t.x === x && t.y === y));
            if (sk) return { kind: "special", key: sk[0] };
            return null;
        },
        [room, lib],
    );

    const onWheel = useCallback(
        (e: React.WheelEvent) => {
            if (!view || !room) return;
            e.preventDefault();
            const c = canvasRef.current!.getBoundingClientRect();
            const mx = e.clientX - c.left, my = e.clientY - c.top;
            const factor = Math.exp(-e.deltaY * 0.0015);
            const zoom = Math.min(4, Math.max(0.15, view.zoom * factor));
            const k = zoom / view.zoom;
            setView({ ...view, zoom, panX: mx - (mx - view.panX) * k, panY: my - (my - view.panY) * k });
        },
        [view, room],
    );

    const onMouseDown = useCallback(
        (e: React.MouseEvent) => {
            if (!room || !lib || !view) return;
            e.preventDefault();
            (e.currentTarget as HTMLElement).focus();
            const t = toTile(e);
            if (!t) return;
            if (e.button === 1 || e.button === 2 || space) {
                setDrag({ kind: "pan", startX: e.clientX, startY: e.clientY, panX: view.panX, panY: view.panY });
                return;
            }
            if (!inBounds(room, t.x, t.y)) {
                if (tools.tool === "select") ed.setSelection(null);
                return;
            }
            const objs = byKey(lib);
            switch (tools.tool) {
                case "select": {
                    const s = pick(t.x, t.y);
                    ed.setSelection(s);
                    if (s?.kind === "placement" && !isEdgeShape(shapeOf(room.placements[s.index], lib))) setDrag({ kind: "move", index: s.index, dx: 0, dy: 0, x: t.x, y: t.y });
                    return;
                }
                case "place": {
                    if (!tools.paletteKey) return;
                    const obj = objs.get(tools.paletteKey);
                    if (!obj) return;
                    const shape = defaultShape(obj);
                    if (isWallShape(shape)) {
                        const r = wallPlacement(room, lib, obj.key, t.x, t.y, nearestEdge(t.fx, t.fy));
                        if ("add" in r) {
                            const ops: Op[] = [];
                            if (r.remove !== undefined) ops.push({ type: "remove", index: r.remove });
                            ops.push({ type: "place", placement: r.add });
                            dispatch(ops.length === 1 ? ops[0] : { type: "batch", ops }, `place ${obj.name}`);
                            ed.setSelection({ kind: "placement", index: room.placements.length - (r.remove !== undefined ? 1 : 0) });
                        }
                        return;
                    }
                    const p: Placement = { object: obj.key, x: t.x, y: t.y, rot: isDecorationShape(shape) ? rotOfEdge(nearestEdge(t.fx, t.fy)) : tools.placeRot };
                    if (placementProblems(room, lib, p).some((q) => q.level === "error")) return;
                    dispatch({ type: "place", placement: p }, `place ${obj.name}`);
                    ed.setSelection({ kind: "placement", index: room.placements.length });
                    return;
                }
                case "wall":
                    setDrag({ kind: "run", x0: t.x, y0: t.y, x1: t.x, y1: t.y, erase: e.altKey });
                    return;
                case "floor": {
                    const tiles = new Map<string, string | null>();
                    tiles.set(tileKey(t.x, t.y), e.altKey ? null : tools.floorKey);
                    setDrag({ kind: "paint", tiles, erase: e.altKey });
                    return;
                }
                case "spawn":
                    dispatch({ type: "setSpawn", spawn: { x: t.x, y: t.y, facing: room.spawn.facing } }, "move spawn");
                    ed.setSelection({ kind: "spawn" });
                    return;
                case "exit": {
                    const existing = room.exits.findIndex((x) => x.x === t.x && x.y === t.y);
                    if (existing >= 0) {
                        ed.setSelection({ kind: "exit", index: existing });
                        return;
                    }
                    if (!isShellTile(room, t.x, t.y)) return;
                    const edges = outwardEdges(room, t.x, t.y);
                    const edge: Edge = edges.length === 2 ? (edges.includes(nearestEdge(t.fx, t.fy)) ? nearestEdge(t.fx, t.fy) : edges[0]) : edges[0];
                    const to = ed.rooms.find((r) => r.slug !== room.slug)?.slug ?? "";
                    dispatch({ type: "addExit", exit: { name: "the door", x: t.x, y: t.y, facing: FACING_OF_EDGE[edge], to, back: `the ${room.name.replace(/^the\s+/i, "").toLowerCase()} door` } }, "add exit");
                    ed.setSelection({ kind: "exit", index: room.exits.length });
                    return;
                }
                case "special": {
                    const hit = Object.entries(room.specials).find(([, s]) => (s.x === t.x && s.y === t.y) || s.tiles?.some((q) => q.x === t.x && q.y === t.y));
                    if (hit) {
                        ed.setSelection({ kind: "special", key: hit[0] });
                        return;
                    }
                    const placed = [...room.placements, ...impliedShell(room, lib)].find((p) => footprintTiles(p, lib).some((q) => q.x === t.x && q.y === t.y));
                    if (!placed) return;
                    // if a special is selected, add this tile to it instead of creating a new one
                    if (selection?.kind === "special" && room.specials[selection.key] && e.shiftKey) {
                        const s = room.specials[selection.key];
                        dispatch({ type: "setSpecial", key: selection.key, special: { ...s, tiles: [...(s.tiles ?? []), { x: t.x, y: t.y }] } }, `special ${selection.key}: add tile`);
                        return;
                    }
                    const obj = objs.get(placed.object);
                    const base = obj?.key === "exitDoor" || obj?.key === "glassDoor" ? "door" : obj?.key === "window" ? "window" : obj?.category === "furniture" && /desk/i.test(obj.name) ? "desk" : (obj?.key ?? "custom").replace(/[^a-zA-Z0-9_-]/g, "");
                    let key = base;
                    for (let n = 2; room.specials[key]; n++) key = `${base}-${n}`;
                    dispatch({ type: "setSpecial", key, special: { x: t.x, y: t.y, say: `You look at the ${obj?.name.toLowerCase() ?? "thing"}.` } }, `special ${key}`);
                    ed.setSelection({ kind: "special", key });
                    return;
                }
            }
        },
        [room, lib, view, toTile, space, tools, pick, ed, dispatch, selection],
    );

    const onMouseMove = useCallback(
        (e: React.MouseEvent) => {
            const t = toTile(e);
            setHover(t);
            if (room) ed.sendCursor(t && inBounds(room, t.x, t.y) ? t.x : null, t && inBounds(room, t.x, t.y) ? t.y : null);
            if (!drag || !room || !view) return;
            if (drag.kind === "pan") {
                setView({ ...view, panX: drag.panX + (e.clientX - drag.startX), panY: drag.panY + (e.clientY - drag.startY) });
            } else if (drag.kind === "run" && t) {
                setDrag({ ...drag, x1: Math.max(0, Math.min(room.size.w - 1, t.x)), y1: Math.max(0, Math.min(room.size.h - 1, t.y)) });
            } else if (drag.kind === "paint" && t && inBounds(room, t.x, t.y)) {
                const k = tileKey(t.x, t.y);
                if (!drag.tiles.has(k)) {
                    const tiles = new Map(drag.tiles);
                    tiles.set(k, drag.erase ? null : tools.floorKey);
                    setDrag({ ...drag, tiles });
                }
            } else if (drag.kind === "move" && t) {
                setDrag({ ...drag, dx: t.x - drag.x, dy: t.y - drag.y });
            }
        },
        [toTile, drag, room, view, tools.floorKey, ed],
    );

    const onMouseUp = useCallback(() => {
        if (!drag || !room || !lib) {
            setDrag(null);
            return;
        }
        if (drag.kind === "run") {
            const ops: Op[] = [];
            let cur = room;
            for (const t of runTiles(drag.x0, drag.y0, drag.x1, drag.y1)) {
                if (drag.erase) {
                    const idx = cur.placements.map((p, i) => ({ p, i })).filter(({ p }) => p.x === t.x && p.y === t.y && isEdgeShape(shapeOf(p, lib)) && wallEdgesHas(p, lib, tools.wallEdge)).map(({ i }) => i);
                    for (const i of idx.sort((a, b) => b - a)) {
                        ops.push({ type: "remove", index: i });
                        cur = { ...cur, placements: cur.placements.filter((_, j) => j !== i) };
                    }
                    continue;
                }
                const r = wallPlacement(cur, lib, tools.wallKey, t.x, t.y, tools.wallEdge);
                if (!("add" in r)) continue;
                if (r.remove !== undefined) {
                    ops.push({ type: "remove", index: r.remove });
                    cur = { ...cur, placements: cur.placements.filter((_, j) => j !== r.remove) };
                }
                ops.push({ type: "place", placement: r.add });
                cur = { ...cur, placements: [...cur.placements, r.add] };
            }
            if (ops.length) dispatch({ type: "batch", ops }, drag.erase ? "erase wall run" : `wall run (${tools.wallKey})`);
        } else if (drag.kind === "paint") {
            const tiles = [...drag.tiles.entries()].map(([key, floor]) => ({ key, floor })).filter((t) => (room.floor.tiles?.[t.key] ?? null) !== t.floor);
            if (tiles.length) dispatch({ type: "setFloor", tiles }, drag.erase ? "clear floor" : `paint ${tools.floorKey}`);
        } else if (drag.kind === "move" && (drag.dx || drag.dy)) {
            const p = room.placements[drag.index];
            const moved = { ...p, x: p.x + drag.dx, y: p.y + drag.dy };
            if (!placementProblems(room, lib, moved, drag.index).some((q) => q.level === "error")) dispatch({ type: "move", index: drag.index, x: moved.x, y: moved.y }, "move");
        }
        setDrag(null);
    }, [drag, room, lib, tools, dispatch]);

    return (
        <div ref={wrapRef} className="canvas-wrap" data-tool={tools.tool}>
            <canvas
                ref={canvasRef}
                tabIndex={0}
                data-testid="room-canvas"
                style={{ cursor: space || drag?.kind === "pan" ? "grabbing" : tools.tool === "select" ? "default" : "crosshair" }}
                onWheel={onWheel}
                onMouseDown={onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                onMouseLeave={() => {
                    setHover(null);
                    ed.sendCursor(null, null);
                    if (drag?.kind !== "pan") onMouseUp();
                }}
                onContextMenu={(e) => e.preventDefault()}
            />
            {view && room && (
                <div className="canvas-hud">
                    <span>{Math.round(view.zoom * 100)}%</span>
                    <button onClick={() => wrapRef.current && setView(fitView(room, wrapRef.current.clientWidth, wrapRef.current.clientHeight))} title="Fit (0)">
                        fit
                    </button>
                    {hover && inBounds(room, hover.x, hover.y) && (
                        <span className="mono">
                            {hover.x},{hover.y}
                            {room.region ? ` → ${room.region.mapX * REGION_SIZE + room.region.originX + hover.x},${room.region.mapY * REGION_SIZE + room.region.originY + hover.y}` : ""}
                        </span>
                    )}
                    {hoverTrail && (
                        <span className="hud-trail" style={{ color: colourFor(hoverTrail.by.address) }} data-testid="hud-trail">
                            edited by {hoverTrail.by.label} {ageText(hoverTrail.at, ed.now)}
                        </span>
                    )}
                    <span className="hud-tile">tile {Math.round(tileSize(view))}px</span>
                    {ed.transport !== "live" && <span className={`hud-link ${ed.transport}`}>{ed.transport === "http" ? "no live socket" : ed.transport}</span>}
                </div>
            )}
        </div>
    );
}

function wallEdgesHas(p: Placement, lib: Parameters<typeof shapeOf>[1], edge: Edge): boolean {
    const shape = shapeOf(p, lib);
    const rot = p.rot & 3;
    const edges: Edge[] = ["W", "N", "E", "S"];
    if (shape === Shape.WALL_CORNER) return edges[rot] === edge || edges[(rot + 1) & 3] === edge;
    return edges[rot] === edge;
}

export type { Rot };
