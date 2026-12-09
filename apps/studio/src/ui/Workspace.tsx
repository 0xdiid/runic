// The world editor (docs/mvd/WORLD-EDITOR-V2-SPEC.md §7, W1): one screen, three modes (Build / Play /
// Publish). Full-bleed: the stage (Build) and the game (Play) fill the window, and every tool floats over
// them: three pills at the top (the room; the mode rocker; who is here, undo/redo, the save state and the
// theme), the tool dock and the library card on the left, the inspector rail and its card on the right,
// Describe it at the bottom. Cards open and close from the dock and the rail, by hotkey (O, I, comma, Y) and
// Esc, and the room is framed into whatever they leave uncovered. Publish is a card on the right. All
// editing goes through useEditor's ops over the service's WebSocket (live co-editing, history).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { ai, type GeneratedRow } from "../ai/client.ts";
import type { Session } from "../api.ts";
import { ghostsOf, ghostsOfRoom, libraryRowOf, meshEntryOf, withObjects } from "../model/ghosts.ts";
import { EDGES, byKey, placementProblems, shapeOf } from "../model/rules.ts";
import { GROUND_FLOOR, Shape } from "../model/library.ts";
import { FACINGS, type Rot } from "../model/room.ts";
import { fetchMeshes, type LibraryMeshEntry } from "../render/meshes.ts";
import { colourFor, peerAlpha } from "../state/live.ts";
import { useDescribe } from "../state/useDescribe.ts";
import { useEditor, type Editor } from "../state/useEditor.ts";
import { AssetStudio } from "./AssetStudio.tsx";
import { Boundary } from "./Boundary.tsx";
import { Icon } from "./icons.tsx";
import { InspectorPanel, type InspectorTab } from "./InspectorPanel.tsx";
import { LibraryPanel } from "./LibraryPanel.tsx";
import { PublishSheet } from "./PublishSheet.tsx";
import { badgeWord, NewRoomDialog, RoomMenu } from "./RoomMenu.tsx";
import type { Chrome } from "./Shell.tsx";
import { Stage, TOOLS, type Cover, type Mode, type StageHandle, type Tool, type View } from "./Stage.tsx";
import { usePlay } from "../state/usePlay.ts";
import type { GhostLayer } from "../stage/StageScene.ts";

type Toast = { text: string; action?: { label: string; run: () => void }; at: number } | null;
const SIDE: Array<{ tab: InspectorTab; key: string; label: string; icon: () => React.ReactElement }> = [
    { tab: "selected", key: "I", label: "Selection", icon: Icon.inspect },
    { tab: "room", key: ",", label: "Room settings", icon: Icon.room },
    { tab: "history", key: "Y", label: "History", icon: Icon.history },
];
const NO_COVER: Cover = { top: 0, right: 0, bottom: 0, left: 0 };

const stored = <T extends string>(k: string, fallback: T, ok: readonly T[]): T => {
    try {
        const v = localStorage.getItem(k) as T | null;
        return v && ok.includes(v) ? v : fallback;
    } catch {
        return fallback;
    }
};
const store = (k: string, v: string) => {
    try {
        localStorage.setItem(k, v);
    } catch {
        /* private mode */
    }
};

export function applyStoredTheme(): void {
    const t = stored("we-theme", "" as "" | "light" | "dark", ["light", "dark"]);
    if (t) document.documentElement.dataset.theme = t;
}

export function Workspace({ slug, session, initialMode, onAuthError, chrome }: { slug: string; session: Session; initialMode: Mode; onAuthError: (e: unknown) => void; chrome: Chrome }) {
    const ed = useEditor(slug, session);
    const [meshes, setMeshes] = useState<Map<string, LibraryMeshEntry> | null>(null);
    const [meshError, setMeshError] = useState<string | null>(null);
    const [mode, setModeState] = useState<Mode>(initialMode);
    useEffect(() => {
        const want = `#/rooms/${slug}${mode === "build" ? "" : `/${mode}`}`;
        if (location.hash !== want) history.replaceState(null, "", want);
    }, [slug, mode]);
    // Play's preview world: opened by Play, kept running (picture-in-picture) in Build until stopped
    const play = usePlay(ed, mode === "play");
    // the floating cards: the library (left; open and pinned are remembered per browser) and the inspector
    // (right; one of Selection / Room / History, or closed)
    const [libOpen, setLibOpenState] = useState(() => stored("we-lib", "open", ["open", "closed"]) === "open");
    const [libPinned, setLibPinnedState] = useState(() => stored("we-lib-pin", "pinned", ["pinned", "float"]) === "pinned");
    const [side, setSide] = useState<InspectorTab | null>(null);
    const setLibOpen = useCallback((open: boolean) => {
        setLibOpenState(open);
        store("we-lib", open ? "open" : "closed");
    }, []);
    const setLibPinned = (pin: boolean) => {
        setLibPinnedState(pin);
        store("we-lib-pin", pin ? "pinned" : "float");
    };
    const toggleSide = (t: InspectorTab) => setSide((s) => (s === t ? null : t));
    const [view, setViewState] = useState<View>(() => stored("we-view", "3d", ["3d", "plan"]));
    const [tool, setToolState] = useState<Tool>("select");
    const [armed, setArmedState] = useState<string | null>(null);
    const [armedRot, setArmedRot] = useState<Rot>(0);
    const [dropKey, setDropKey] = useState<string | null>(null);
    const [floorKey, setFloorKey] = useState("grass");
    const [grid, setGrid] = useState(true);
    const [toastState, setToast] = useState<Toast>(null);
    const lastToast = useRef<Toast>(null); // keeps the text while the toast fades out
    if (toastState) lastToast.current = toastState;
    const shownToast = toastState ?? lastToast.current;
    const [menu, setMenu] = useState<DOMRect | null>(null);
    const [newRoom, setNewRoom] = useState(false);
    const stage = useRef<StageHandle>(null);
    const [generated, setGenerated] = useState<GeneratedRow[]>([]);
    const [libFocus, setLibFocus] = useState<{ key: string; at: number } | null>(null);

    useEffect(() => {
        fetchMeshes()
            .then((m) => setMeshes(new Map(m.objects.map((o) => [o.key, o]))))
            .catch((e: Error) => setMeshError(e.message));
    }, []);
    useEffect(() => {
        if (ed.lib && !ed.lib.floors.some((f) => f.key === floorKey && f.key !== GROUND_FLOOR)) setFloorKey(ed.lib.floors.find((f) => f.kind === "overlay")?.key ?? "carpet");
    }, [ed.lib, floorKey]);
    useEffect(() => {
        document.title = ed.room ? `${ed.room.name} · ${__GAME_TITLE__} studio` : `${__GAME_TITLE__} studio`;
    }, [ed.room?.name]);

    const toast = useCallback((text: string, action?: { label: string; run: () => void }) => setToast({ text, action, at: Date.now() }), []);

    // generated objects (Describe it): main's and this room's branch's, then any accepted while we are here
    const addGenerated = useCallback((rows: GeneratedRow[]) => setGenerated((have) => [...have.filter((h) => !rows.some((r) => r.key === h.key)), ...rows]), []);
    useEffect(() => {
        ai.objects(slug)
            .then(addGenerated)
            .catch(() => {});
    }, [slug, addGenerated]);
    useEffect(() => ed.onAi((m) => m.type === "ai.library" && addGenerated(m.objects)), [ed, addGenerated]);
    useEffect(() => {
        if (ed.lib && generated.some((g) => !ed.lib!.objects.some((o) => o.key === g.key))) ed.addObjects(generated.map((g) => libraryRowOf(g)));
    }, [ed, generated]);
    const allMeshes = useMemo(() => {
        if (!meshes || !generated.length) return meshes;
        const m = new Map(meshes);
        for (const g of generated) if (!m.has(g.key)) m.set(g.key, meshEntryOf(g));
        return m;
    }, [meshes, generated]);

    const describe = useDescribe(ed, {
        toast,
        objectAdded: (row) => {
            addGenerated([row]);
            ed.addObjects([libraryRowOf(row)]);
            setLibFocus({ key: row.key, at: Date.now() });
            setArmed(row.key);
            toast(`${row.name} is in your library. Click in the room to place it.`);
        },
        roomCreated: (newSlug, label, cost) => {
            try {
                sessionStorage.setItem("we-flash", JSON.stringify({ slug: newSlug, label, cost }));
            } catch {
                /* private mode */
            }
            location.hash = `#/rooms/${newSlug}`;
        },
    });
    // a room Describe it just made: say so once it is open
    const flashed = useRef(false);
    useEffect(() => {
        if (flashed.current || !ed.room) return;
        flashed.current = true;
        try {
            const f = JSON.parse(sessionStorage.getItem("we-flash") ?? "null") as { slug: string; label: string; cost: number } | null;
            if (f && f.slug === slug) {
                sessionStorage.removeItem("we-flash");
                ed.note(f.label, f.cost);
                toast(`${ed.room.name} is ready: a new draft room.`);
            }
        } catch {
            /* nothing to say */
        }
    }, [ed, slug, toast]);

    // the proposal on screen, as ghosts (and a whole proposed room in place of this one)
    const proposal = describe.gen?.proposal && describe.gen.kind !== "object" && describe.gen.phase !== "error" ? describe.gen.proposal : null;
    const preview = useMemo(() => (proposal?.kind === "room" && proposal.room ? { ...proposal.room, placements: [] } : null), [proposal]);
    const ghostBase = useMemo(() => {
        if (!proposal || !ed.lib || !allMeshes) return null;
        const lib = withObjects(
            ed.lib,
            proposal.objects.map((o) => libraryRowOf(o, proposal.pack)),
        );
        const m = new Map(allMeshes);
        for (const o of proposal.objects) m.set(o.key, meshEntryOf(o, `${o.key}@${proposal.id}`));
        const items = proposal.kind === "room" && proposal.room ? ghostsOfRoom(proposal.room, lib) : ed.room ? ghostsOf(ed.room, lib, proposal.ops) : [];
        return { id: proposal.id, items, lib, meshes: m };
    }, [proposal, ed.lib, ed.room, allMeshes]);
    const ghosts = useMemo((): GhostLayer | null => (ghostBase ? { ...ghostBase, highlight: describe.highlight, hidden: describe.comparing } : null), [ghostBase, describe.highlight, describe.comparing]);
    useEffect(() => {
        if (!toastState) return;
        const t = setTimeout(() => setToast((x) => (x === toastState ? null : x)), toastState.action ? 5200 : 3600);
        return () => clearTimeout(t);
    }, [toastState]);
    useEffect(() => {
        if (ed.lastReject) toast("Your last change clashed with someone else's; the room was updated.");
    }, [ed.lastReject, toast]);

    const setMode = useCallback(
        (m: Mode) => {
            setModeState(m);
            setArmedState(null);
        },
        [],
    );
    const setView = (v: View) => {
        setViewState(v);
        store("we-view", v);
    };
    const setArmed = useCallback(
        (k: string | null) => {
            setArmedState(k);
            setArmedRot(0);
            if (k) {
                ed.setSelection(null);
                if (mode !== "build") setMode("build");
            }
        },
        [ed, mode, setMode],
    );
    const setTool = (t: Tool) => {
        setArmedState(null);
        setToolState(t);
        if (t === "wall" && view === "3d") {
            setView("plan");
            toast("Walls draw in the plan for now: drag along a row or column.");
        }
        if (t === "height" && view === "plan") setView("3d");
    };
    const onSelected = useCallback(() => setSide("selected"), []);
    // a selection made anywhere (the stage, the plan, a door in the Room card) brings the Selection card;
    // letting go of it puts the card away again
    const prevSel = useRef(ed.selection);
    useEffect(() => {
        const was = prevSel.current;
        prevSel.current = ed.selection;
        if (ed.selection && !was) setSide((s) => s ?? "selected");
        if (!ed.selection && was) setSide((s) => (s === "selected" ? null : s));
    }, [ed.selection]);
    // the unpinned library is a popover: picking something puts it away so the whole room shows
    const arm = (k: string | null) => {
        setArmed(k);
        if (k && !libPinned) setLibOpen(false);
    };
    const dragKey = (k: string | null) => {
        setDropKey(k);
        if (!k && !libPinned) setLibOpen(false);
    };

    // the room is framed into what the docked chrome leaves uncovered (measured, so CSS owns the sizes). Only
    // cards you put there on purpose reframe it (a pinned library, Room, History); the Selection card and the
    // unpinned library float over it, so the room never slides away from under the cursor that just clicked it
    const appRef = useRef<HTMLDivElement>(null);
    // `frame`: what the scene frames the room clear of; `chrome`: everything showing, for the overlays (CSS vars)
    const [cover, setCover] = useState<{ frame: Cover; chrome: Cover }>({ frame: NO_COVER, chrome: NO_COVER });
    useLayoutEffect(() => {
        const measure = () => {
            const el = appRef.current;
            if (!el) return;
            const W = el.clientWidth;
            const at = (sel: string) => el.querySelector<HTMLElement>(sel);
            const right = (e: HTMLElement | null) => (e ? e.offsetLeft + e.offsetWidth : 0);
            const frame = { ...NO_COVER };
            const phone = W <= 820;
            const top = at(".top");
            if (top && mode !== "play") frame.top = top.offsetTop + top.offsetHeight;
            const chrome = { ...frame };
            if (mode === "build" && !phone) {
                frame.left = chrome.left = right(at(".dock"));
                const lib = right(at(".lib-card"));
                if (libOpen) chrome.left = Math.max(chrome.left, lib);
                if (libOpen && libPinned) frame.left = Math.max(frame.left, lib);
                const rail = at(".rail");
                if (rail) frame.right = chrome.right = W - rail.offsetLeft;
                const card = at(".side-card");
                if (side && card) chrome.right = W - card.offsetLeft;
                if (side && side !== "selected" && card) frame.right = W - card.offsetLeft;
            }
            if (mode === "build" && phone) {
                const sheet = at(side ? ".side-card" : ".lib-card");
                const under = side || libOpen ? sheet : at(".mtabs");
                if (under) frame.bottom = chrome.bottom = el.clientHeight - under.offsetTop;
            }
            if (mode === "publish") {
                const card = at(".side-card");
                if (card) frame.right = chrome.right = phone ? 0 : W - card.offsetLeft;
            }
            const same = (a: Cover, b: Cover) => a.top === b.top && a.right === b.right && a.bottom === b.bottom && a.left === b.left;
            setCover((c) => (same(c.frame, frame) && same(c.chrome, chrome) ? c : { frame, chrome }));
        };
        measure();
        window.addEventListener("resize", measure);
        return () => window.removeEventListener("resize", measure);
    }, [mode, libOpen, libPinned, side]);
    const duplicate = (key: string, rot: Rot) => {
        setArmed(key);
        setArmedRot(rot);
    };
    const paint = (k: string) => {
        setFloorKey(k);
        setTool("floor");
    };

    // keyboard (spec §7.3): modes, tools, R/⌫, Q/E, G, ⌘K, ⌘Z/⇧⌘Z, ⌘S, Esc
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            const t = e.target as HTMLElement;
            const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable;
            const mod = e.metaKey || e.ctrlKey;
            const k = e.key.toLowerCase();
            if (mod && k === "k") {
                e.preventDefault();
                if (mode !== "build") setMode("build");
                setTimeout(() => stage.current?.describe()?.focus(), 0);
                return;
            }
            if (mod && k === "z" && !typing) {
                e.preventDefault();
                if (e.shiftKey) ed.redo();
                else ed.undo();
                return;
            }
            if (mod && k === "y" && !typing) {
                e.preventDefault();
                ed.redo();
                return;
            }
            if (mod && k === "s") {
                e.preventDefault();
                void ed.saveNow();
                return;
            }
            if (k === "escape") {
                const g = describe.gen;
                if (g && g.kind !== "object" && (g.phase === "running" || g.phase === "error")) {
                    if (typing) t.blur();
                    return describe.close();
                }
                if (typing) return t.blur();
                if (newRoom || menu) return;
                if (armed) return setArmedState(null);
                if (tool === "height" || tool === "floor") return setToolState("select");
                // then the top card goes: the selection (and its card), another inspector card, an unpinned library
                if (ed.selection) return ed.setSelection(null);
                if (side) return setSide(null);
                if (libOpen && !libPinned && mode === "build") return setLibOpen(false);
                return;
            }
            if (typing || mod || e.altKey) return;
            if (k === "b") return setMode("build");
            if (k === "p") return setMode(mode === "play" ? "build" : "play");
            if (mode !== "build") return;
            if (k === "o") return setLibOpen(!libOpen);
            if (k === "i") return toggleSide("selected");
            if (k === ",") return toggleSide("room");
            if (k === "y") return toggleSide("history");
            const room = ed.room, lib = ed.lib, sel = ed.selection;
            if (k === "r" && room && lib) {
                const d = e.shiftKey ? 3 : 1;
                if (armed) return setArmedRot(((armedRot + d) % 4) as Rot);
                if (view === "plan" && tool === "wall") return ed.setTools({ wallEdge: EDGES[(EDGES.indexOf(ed.tools.wallEdge) + d) % 4] });
                if (sel?.kind === "placement" && room.placements[sel.index]) {
                    const p = room.placements[sel.index];
                    const rot = ((p.rot + d) % 4) as Rot;
                    if (shapeOf(p, lib) === Shape.NORMAL && placementProblems(room, lib, { ...p, rot }, sel.index).some((q) => q.level === "error")) return toast("It doesn't fit turned that way.");
                    return ed.dispatch({ type: "rotate", index: sel.index, rot }, `turn ${byKey(lib).get(p.object)?.name ?? p.object}`);
                }
                if (sel?.kind === "spawn" || tool === "spawn") return ed.dispatch({ type: "setSpawn", spawn: { ...room.spawn, facing: FACINGS[(FACINGS.indexOf(room.spawn.facing) + d) % 4] } }, "turn the arrival point");
                return;
            }
            if ((k === "delete" || k === "backspace") && room && lib && sel) {
                e.preventDefault();
                if (sel.kind === "placement" && room.placements[sel.index]) {
                    const name = byKey(lib).get(room.placements[sel.index].object)?.name ?? "it";
                    ed.dispatch({ type: "remove", index: sel.index }, `remove ${name}`);
                    toast(`Removed ${name}`, { label: "Undo", run: ed.undo });
                } else if (sel.kind === "exit") {
                    ed.dispatch({ type: "removeExit", index: sel.index }, "remove the door");
                    toast("Removed the door", { label: "Undo", run: ed.undo });
                }
                ed.setSelection(null);
                return;
            }
            const tools: Record<string, Tool> = { v: "select", f: "floor", h: "height", w: "wall", s: "spawn", x: "exit" };
            if (tools[k]) return setTool(tools[k]);
            if (k === "q" || k === "e") return stage.current?.turn(k === "q" ? -1 : 1);
            if (k === "g") return setGrid((g) => !g);
            if (k === "/") {
                e.preventDefault();
                stage.current?.describe()?.focus();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    if (ed.error) {
        return (
            <div className="gate">
                <div className="gate-card">
                    <h1>Can't open “{slug}”</h1>
                    <div className="err">{ed.error}</div>
                    <button className="btn solid" onClick={() => (location.hash = "#/")}>
                        Open another room
                    </button>
                </div>
            </div>
        );
    }

    const modeIndex = { build: 0, play: 1, publish: 2 }[mode];
    const st = ed.status?.state ?? ed.room?.status ?? "draft";

    return (
        <div
            ref={appRef}
            className="app"
            data-mode={mode}
            data-lib={libOpen ? "open" : "closed"}
            data-side={side ?? "none"}
            data-testid="editor"
            data-slug={slug}
            data-transport={ed.transport}
            data-activity={ed.activity.length}
            data-gen={describe.gen && describe.gen.kind !== "object" ? "on" : "off"}
            style={{ "--cover-t": `${cover.chrome.top}px`, "--cover-r": `${cover.chrome.right}px`, "--cover-b": `${cover.chrome.bottom}px`, "--cover-l": `${cover.chrome.left}px`, "--frame-t": `${cover.frame.top}px`, "--frame-r": `${cover.frame.right}px`, "--frame-l": `${cover.frame.left}px` } as React.CSSProperties}
        >
            <section className="stage-wrap">
                <Stage
                    ref={stage}
                    ed={ed}
                    meshes={allMeshes}
                    meshError={meshError}
                    mode={mode}
                    setMode={setMode}
                    view={view}
                    setView={setView}
                    tool={tool}
                    setTool={setTool}
                    armed={armed}
                    armedRot={armedRot}
                    setArmed={setArmed}
                    dropKey={dropKey}
                    floorKey={floorKey}
                    grid={grid}
                    setGrid={setGrid}
                    toast={toast}
                    onSelected={onSelected}
                    describe={describe}
                    ghosts={ghosts}
                    preview={preview}
                    play={play}
                    cover={cover.frame}
                />
            </section>

            {chrome({
                sub: (
                    <>
                        <button className="btn room-switch" aria-haspopup="menu" aria-expanded={!!menu} onClick={(e) => setMenu(menu ? null : e.currentTarget.getBoundingClientRect())} data-testid="room-switch">
                            <span className="rname" data-testid="room-title">
                                {ed.room?.name ?? slug}
                            </span>
                            <span className={`pill ${st}`} data-testid="editor-status" title={st === "live" || st === "edited" ? "In the game" : "Not in the game yet"}>
                                <span className="dot" />
                                <span>{badgeWord(st)}</span>
                            </span>
                            <Icon.chevron />
                        </button>
                        <nav className="modes" aria-label="Mode">
                            <span className="thumb" style={{ transform: `translateX(${modeIndex * 100}%)` }} />
                            <button aria-pressed={mode === "build"} onClick={() => setMode("build")} title="Build (B)" data-testid="mode-build">
                                <Icon.build />
                                Build
                            </button>
                            <button aria-pressed={mode === "play"} onClick={() => setMode("play")} title="Play (P)" data-testid="mode-play">
                                <Icon.play />
                                Play
                            </button>
                            <button aria-pressed={mode === "publish"} onClick={() => setMode("publish")} title="Publish" data-testid="mode-publish">
                                <Icon.publish />
                                Publish
                            </button>
                        </nav>
                    </>
                ),
                actions: (
                    <>
                        <Presence ed={ed} session={session} />
                        <button className="btn icon" onClick={ed.undo} disabled={!ed.canUndo} title="Undo (⌘Z)" aria-label="Undo" data-testid="undo">
                            <Icon.undo />
                        </button>
                        <button className="btn icon" onClick={ed.redo} disabled={!ed.canRedo} title="Redo (⇧⌘Z)" aria-label="Redo" data-testid="redo">
                            <Icon.redo />
                        </button>
                        <SaveChip ed={ed} />
                    </>
                ),
            })}

            {mode === "build" && (
                <nav className="dock float" aria-label="Tools">
                    <button className="btn" aria-pressed={libOpen} aria-label="Objects" onClick={() => setLibOpen(!libOpen)} data-testid="dock-library">
                        <Icon.objects />
                        <Tip text="Objects" k="O" />
                    </button>
                    <span className="sep" />
                    {TOOLS.map((t) => (
                        <button key={t.tool} className="btn" aria-pressed={tool === t.tool && !armed} aria-label={t.tip} onClick={() => setTool(t.tool)} data-testid={`tool-${t.tool}`}>
                            <t.icon />
                            <Tip text={t.tip} k={t.key} />
                        </button>
                    ))}
                </nav>
            )}
            <aside className="fcard lib-card float" aria-label="Library" data-open={mode === "build" && libOpen} inert={mode !== "build" || !libOpen} data-testid="library-card">
                <LibraryPanel
                    lib={ed.lib}
                    meshes={allMeshes}
                    focus={libFocus}
                    armed={armed}
                    onArm={arm}
                    onDragKey={dragKey}
                    pinned={libPinned}
                    onPin={setLibPinned}
                    onClose={() => setLibOpen(false)}
                    onDescribe={(text) => (text ? stage.current?.describe()?.fill(text, "object") : stage.current?.describe()?.focus("object"))}
                />
            </aside>

            {mode === "build" && (
                <nav className="rail float" aria-label="Panels">
                    {SIDE.map((p) => (
                        <button key={p.tab} className="btn" aria-pressed={side === p.tab} aria-label={p.label} onClick={() => toggleSide(p.tab)} data-testid={`tab-${p.tab}`}>
                            <p.icon />
                            {p.tab === "history" && ed.activity.length > 0 && <span className="count tnum">{ed.activity.length}</span>}
                            <Tip text={p.label} k={p.key} left />
                        </button>
                    ))}
                </nav>
            )}
            <aside className="fcard side-card float" aria-label={mode === "publish" ? "Publish" : "Inspector"} data-open={mode === "publish" || (mode === "build" && !!side)} data-tab={mode === "publish" ? "publish" : (side ?? "none")} inert={!(mode === "publish" || (mode === "build" && !!side))} data-testid="side-card">
                {mode === "publish" ? (
                    <div className="panel-inner">
                        <Boundary name="publish sheet">
                            <PublishSheet ed={ed} session={session} />
                        </Boundary>
                    </div>
                ) : (
                    ed.room &&
                    ed.lib &&
                    side && (
                        <Boundary name="inspector">
                            <InspectorPanel ed={ed} meshes={allMeshes} aiStatus={describe.status} tab={side} setTab={setSide} onClose={() => setSide(null)} toast={toast} duplicate={duplicate} paint={paint} floorKey={floorKey} toPublish={() => setMode("publish")} />
                        </Boundary>
                    )
                )}
            </aside>

            {mode === "build" && (
                <div className="mtabs float" role="group" aria-label="Panels">
                    <button aria-pressed={libOpen && !side} onClick={() => (libOpen && !side ? setLibOpen(false) : (setSide(null), setLibOpen(true)))}>
                        Objects
                    </button>
                    {SIDE.map((p) => (
                        <button key={p.tab} aria-pressed={side === p.tab} onClick={() => toggleSide(p.tab)}>
                            {p.tab === "selected" ? "Selected" : p.tab === "room" ? "Room" : "History"}
                        </button>
                    ))}
                </div>
            )}

            {menu && (
                <RoomMenu
                    rooms={ed.rooms}
                    current={slug}
                    anchor={menu}
                    onClose={() => setMenu(null)}
                    onOpen={(s) => {
                        setMenu(null);
                        location.hash = `#/rooms/${s}`;
                    }}
                    onNew={() => {
                        setMenu(null);
                        setNewRoom(true);
                    }}
                />
            )}
            {newRoom && (
                <NewRoomDialog
                    onClose={() => setNewRoom(false)}
                    onCreated={(s) => {
                        setNewRoom(false);
                        location.hash = `#/rooms/${s}`;
                    }}
                />
            )}
            {describe.gen?.kind === "object" && (
                <Boundary name="asset studio">
                    <AssetStudio describe={describe} />
                </Boundary>
            )}
            <div className={`toast ${toastState ? "on" : ""}`} role="status" aria-live="polite" data-testid="toast">
                <span>{shownToast?.text}</span>
                {shownToast?.action && (
                    <button
                        className="btn"
                        tabIndex={toastState ? 0 : -1}
                        onClick={() => {
                            shownToast.action!.run();
                            setToast(null);
                        }}
                    >
                        {shownToast.action.label}
                    </button>
                )}
            </div>
        </div>
    );
}

/** A dock or rail tooltip: what the button does and its key. */
function Tip({ text, k, left = false }: { text: string; k: string; left?: boolean }) {
    return (
        <span className={`tip ${left ? "left" : ""}`} aria-hidden="true">
            {text}
            <span className="kbd">{k}</span>
        </span>
    );
}

export function toggleTheme(): void {
    const root = document.documentElement;
    const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    store("we-theme", root.dataset.theme);
}

function Presence({ ed, session }: { ed: Editor; session: Session }) {
    const me = ed.me;
    // one avatar per person (an admin with two tabs open is one peer)
    const seen = new Map<string, (typeof ed.peers)[number]>();
    for (const p of ed.peers) if (peerAlpha(p.lastSeen, ed.now) !== null && (!seen.has(p.address) || seen.get(p.address)!.lastSeen < p.lastSeen)) seen.set(p.address, p);
    const peers = [...seen.values()];
    const label = (s: string) => s.replace(/^#/, "").slice(0, 1).toUpperCase();
    const meName = me ? me.label : session.label;
    return (
        <div className="presence" data-testid="presence" title={[`${meName} (you)`, ...peers.map((p) => p.label)].join(", ")}>
            {peers.map((p) => (
                <span key={p.address} className="avatar" style={{ background: colourFor(p.address), color: "#10131a", opacity: peerAlpha(p.lastSeen, ed.now) ?? 1 }} title={p.label} data-testid="peer">
                    {label(p.label)}
                </span>
            ))}
            <span className="sr" data-testid="peers">
                {peers.length} other{peers.length === 1 ? "" : "s"} here
            </span>
        </div>
    );
}

export function AccountPop({ session, anchor, onClose, signOut }: { session: Session; anchor: DOMRect; onClose: () => void; signOut: () => void }) {
    useEffect(() => {
        const away = (e: PointerEvent) => !(e.target as HTMLElement).closest?.(".pop, [data-testid=account]") && onClose();
        window.addEventListener("pointerdown", away);
        return () => window.removeEventListener("pointerdown", away);
    }, [onClose]);
    const name = session.label;
    return (
        <div className="pop" role="dialog" aria-label="Account" style={{ right: Math.max(8, window.innerWidth - anchor.right), top: anchor.bottom + 8, left: "auto", transformOrigin: "top right" }}>
            <div style={{ padding: "8px 10px" }}>
                <div style={{ fontWeight: 600 }}>{name}</div>
                <div className="mono muted" style={{ marginTop: 2 }}>
                    {session.noAuth ? "local admin (no wallet)" : session.address}
                </div>
                <div className="muted" style={{ marginTop: 6, fontSize: 12 }}>
                    {session.owner ? "Owner: can publish" : "Admin: can build and ask for reviews"}
                </div>
            </div>
            {!session.noAuth && (
                <>
                    <hr />
                    <button className="opt" onClick={signOut} data-testid="sign-out">
                        <span className="n">Sign out</span>
                    </button>
                </>
            )}
        </div>
    );
}

export function SaveChip({ ed }: { ed: Editor }) {
    const s = ed.saveState;
    const v = ed.version;
    const text = s === "saved" ? `Saved · v${v}` : s === "synced" ? `Synced · v${v}` : s === "syncing" ? "Saving…" : s === "offline" ? "Offline, retrying" : s === "dirty" ? "Unsaved" : s === "saving" ? "Saving…" : "Not saved";
    const title =
        s === "error"
            ? (ed.saveError ?? "")
            : s === "synced"
                ? "Safe on the service. It becomes a saved version after a few quiet seconds (⌘S saves now)."
                : s === "offline"
                  ? "The connection dropped. Your edits are kept and sent when it is back."
                  : "Every change is kept as a version of this draft";
    return (
        <span className="save" data-testid="save-state" data-state={s} title={title} role="status">
            {s === "syncing" || s === "saving" ? <span className="spin" /> : s === "offline" ? <Icon.cloudOff /> : <Icon.check />}
            <span className="txt">{text}</span>
        </span>
    );
}
