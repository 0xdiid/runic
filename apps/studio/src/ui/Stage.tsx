// The stage (spec §7.2, centre): in Build the 3D authoring view (stage/StageScene.ts) or the v1 "Plan"
// canvas, with the glass overlays over the dusk: the live chip, the tool rail, the view controls, the armed
// hint, the empty and loading cards and the Describe it bar; in Play the game client of the room's preview world in an
// iframe (it shrinks to a picture-in-picture in Build); in Publish the room, read only.

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";

import { Canvas } from "../canvas/Canvas.tsx";
import { byKey, unreachable } from "../model/rules.ts";
import type { Room, Rot } from "../model/room.ts";
import type { LibraryMeshEntry } from "../render/meshes.ts";
import { StageScene, type GhostLayer, type PeerTag, type StageTool, type TrailTint } from "../stage/StageScene.ts";
import type { Describe } from "../state/useDescribe.ts";
import { ageText, colourFor, peerAlpha, trailIntensity } from "../state/live.ts";
import type { Editor } from "../state/useEditor.ts";
import type { Play } from "../state/usePlay.ts";
import { DescribeBar, type DescribeHandle } from "./DescribeBar.tsx";
import { Icon } from "./icons.tsx";

export type Mode = "build" | "play" | "publish";
export type Tool = StageTool | "wall";
export type View = "3d" | "plan";

export type StageHandle = { turn: (d: 1 | -1) => void; describe: () => DescribeHandle | null };

type Props = {
    ed: Editor;
    meshes: Map<string, LibraryMeshEntry> | null;
    meshError: string | null;
    mode: Mode;
    setMode: (m: Mode) => void;
    view: View;
    setView: (v: View) => void;
    tool: Tool;
    setTool: (t: Tool) => void;
    armed: string | null;
    armedRot: Rot;
    setArmed: (k: string | null) => void;
    dropKey: string | null;
    floorKey: string;
    grid: boolean;
    setGrid: (g: boolean) => void;
    toast: (text: string, action?: { label: string; run: () => void }) => void;
    onSelected: () => void;
    describe: Describe;
    /** a Describe it proposal's ghosts */
    ghosts: GhostLayer | null;
    /** a proposed new room shown in place of this one until it is accepted or discarded */
    preview: Room | null;
    /** Play's preview world: the game frame (full stage in Play, the picture-in-picture in Build) */
    play: Play;
    /** px of the window covered by the floating chrome at each edge: the room is framed in what is left */
    cover: Cover;
};

export type Cover = { top: number; right: number; bottom: number; left: number };

export const TOOLS: Array<{ tool: Tool; key: string; tip: string; icon: () => React.ReactElement }> = [
    { tool: "select", key: "V", tip: "Select and move", icon: Icon.select },
    { tool: "floor", key: "F", tip: "Paint floor", icon: Icon.floor },
    { tool: "height", key: "H", tip: "Raise the ground (Alt lowers)", icon: Icon.height },
    { tool: "wall", key: "W", tip: "Draw walls (in Plan)", icon: Icon.wall },
    { tool: "spawn", key: "S", tip: "Where players arrive", icon: Icon.spawn },
    { tool: "exit", key: "X", tip: "Door to another room", icon: Icon.exit },
];

export const Stage = forwardRef<StageHandle, Props>(function Stage(props, ref) {
    const { ed, meshes, meshError, mode, setMode, view, setView, tool, setTool, armed, armedRot, setArmed, dropKey, floorKey, grid, setGrid, toast, onSelected, describe: describeState, ghosts, preview, play, cover } = props;
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const labelsRef = useRef<HTMLDivElement>(null);
    const scene = useRef<StageScene | null>(null);
    const describe = useRef<DescribeHandle>(null);
    const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
    const latest = useRef(props);
    latest.current = props;
    const show3d = view === "3d" || mode !== "build";

    useImperativeHandle(ref, () => ({ turn: (d) => scene.current?.turn(d), describe: () => describe.current }), []);

    // the scene lives while the 3D view is shown
    useEffect(() => {
        if (!show3d || mode === "play" || !canvasRef.current || !labelsRef.current) return;
        const s = new StageScene(canvasRef.current, labelsRef.current, {
            select: (sel) => {
                latest.current.ed.setSelection(sel);
                if (sel) latest.current.onSelected();
            },
            dispatch: (op, label) => latest.current.ed.dispatch(op, label),
            hover: (t) => {
                setHover(t);
                latest.current.ed.sendCursor(t?.x ?? null, t?.y ?? null);
            },
            toast: (text) => latest.current.toast(text),
            disarm: () => latest.current.setArmed(null),
        });
        scene.current = s;
        return () => {
            s.dispose();
            scene.current = null;
        };
    }, [show3d, mode]);

    const room = ed.room, lib = ed.lib;
    const unreach = useMemo(() => (room && lib ? new Set(unreachable(room, lib).filter((k) => !(room.unreachableOk ?? []).includes(k))) : new Set<string>()), [room, lib]);
    const peers = useMemo((): PeerTag[] => {
        const out: PeerTag[] = [];
        for (const p of ed.peers) {
            if (p.x === null || p.y === null) continue;
            const alpha = peerAlpha(p.lastSeen, ed.now);
            if (alpha !== null && !out.some((o) => o.key === p.address)) out.push({ key: p.address, x: p.x, y: p.y, label: p.label, colour: colourFor(p.address), alpha });
        }
        return out;
    }, [ed.peers, ed.now]);
    const trail = useMemo((): TrailTint[] => ed.trail.map((t) => ({ x: Number(t.key.split(",")[0]), y: Number(t.key.split(",")[1]), colour: colourFor(t.by.address), intensity: trailIntensity(t.at, ed.now) })).filter((t) => t.intensity > 0), [ed.trail, ed.now]);

    useEffect(() => {
        const s = scene.current;
        if (!s || !room || !lib || !meshes) return;
        const shown = preview ?? room;
        s.update({ room: shown, lib, meshes, selection: preview ? null : ed.selection, tool: tool === "wall" ? "select" : tool, armed: preview ? null : armed, armedRot, floorKey, grid, editable: mode === "build" && !preview, peers, trail, unreachable: preview ? new Set() : unreach, doorTo: ed.rooms.find((r) => r.slug !== room.slug)?.slug ?? null, ghosts });
    }, [ed.rooms, room, lib, meshes, ed.selection, tool, armed, armedRot, floorKey, grid, mode, peers, trail, unreach, show3d, ghosts, preview]);
    useEffect(() => scene.current?.setDropKey(dropKey), [dropKey]);
    // the Describe it card covers the bottom of the stage (the top on a phone): the room is drawn clear of it, and
    // of the floating chrome around the edges
    const stageEl = useRef<HTMLDivElement>(null);
    const playbarEl = useRef<HTMLDivElement>(null);
    const [playInset, setPlayInset] = useState(120);
    // The game owns its whole viewport, including a HUD at the top. Keep the editor's
    // controls above that viewport, even when status text wraps on narrow screens.
    useEffect(() => {
        const stage = stageEl.current, bar = playbarEl.current;
        if (mode !== "play" || !stage || !bar) return;
        const measure = () => setPlayInset(Math.ceil(bar.getBoundingClientRect().bottom - stage.getBoundingClientRect().top + 8));
        const observer = new ResizeObserver(measure);
        observer.observe(stage);
        observer.observe(bar);
        measure();
        return () => observer.disconnect();
    }, [mode]);
    const [card, setCard] = useState({ at: "bottom" as "top" | "bottom", px: 0 });
    useEffect(() => {
        const wrap = stageEl.current?.querySelector<HTMLElement>(".describe-wrap");
        if (!wrap) return;
        const ro = new ResizeObserver(() => {
            const at = wrap.offsetTop < (stageEl.current?.clientHeight ?? 0) / 2 ? "top" : "bottom";
            const px = Math.max(0, wrap.offsetHeight - 92);
            setCard((c) => (c.at === at && Math.abs(c.px - px) < 4 ? c : { at, px }));
        });
        ro.observe(wrap);
        return () => ro.disconnect();
    }, [show3d, mode]);
    useEffect(() => {
        scene.current?.setInsets({ ...cover, top: cover.top + (card.at === "top" ? card.px : 0), bottom: Math.max(cover.bottom, card.at === "bottom" ? card.px : 0) });
    }, [cover, card, show3d, mode]);

    // the plan view drives the v1 canvas through the editor's tool state
    useEffect(() => {
        if (view !== "plan" || mode !== "build") return;
        ed.setTools({ tool: armed ? "place" : tool, paletteKey: armed ?? ed.tools.paletteKey, placeRot: armedRot, floorKey });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [view, mode, armed, tool, armedRot, floorKey]);

    const hoverTrail = hover ? ed.trail.find((t) => t.key === `${hover.x},${hover.y}`) : undefined;
    const armedObj = armed && lib ? byKey(lib).get(armed) : undefined;
    const loading = !room || !lib || (!meshes && !meshError);

    return (
        <div className="stage" ref={stageEl} data-testid="stage" data-view={show3d ? "3d" : "plan"}>
            {play.url && (
                // one frame for both sizes: going back to Build never reloads the game
                <iframe
                    ref={play.frameRef}
                    className={mode === "play" ? "playframe" : "playframe pip"}
                    style={mode === "play" ? { top: playInset, height: `calc(100% - ${playInset}px)` } : undefined}
                    src={play.url}
                    title="The game"
                    allow="autoplay; fullscreen; clipboard-write"
                    data-testid="play-frame"
                    data-state={play.state}
                    tabIndex={mode === "play" ? 0 : -1}
                />
            )}
            {mode === "play" ? (
                <>
                    {!play.url && (
                        <div className="ov glass center-card" role={play.state === "error" ? "alert" : "status"} data-testid="play-starting">
                            <h3 style={{ fontSize: 15 }}>{play.state === "off" ? "Preview stopped" : play.state === "error" ? "The game could not start" : `Opening ${room?.name ?? "the room"} in the game`}</h3>
                            {play.state === "off" ? (
                                <button className="btn" onClick={play.start}>Start preview</button>
                            ) : play.state === "error" ? (
                                <>
                                    <p>{play.error}</p>
                                    <div className="sugg">
                                        <button className="sug" onClick={() => play.start()}>
                                            Try again
                                        </button>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <div className="progress">
                                        <i />
                                    </div>
                                    <p style={{ margin: "0 auto" }}>Exporting the room · starting the preview world</p>
                                </>
                            )}
                        </div>
                    )}
                    <div ref={playbarEl} className="ov glass playbar" role="status" data-testid="playbar">
                        <span>
                            {play.error ? (
                                <span role="alert">{play.error}</span>
                            ) : play.rebasing ? (
                                "Updating the preview…"
                            ) : (
                                <>
                                    Runic preview <span className="soft">· furniture edits update automatically; terrain changes need a rebuild</span>
                                </>
                            )}
                        </span>
                        {play.url && play.state === "live" && (
                            <a className="btn" href={play.url} target="_blank" rel="noopener noreferrer" title="Open the running preview in a new tab" data-testid="open-preview">
                                Open game ↗
                            </a>
                        )}
                        <button className="btn" disabled={play.state === "starting"} onClick={play.rebuild}>
                            Rebuild preview
                        </button>
                        {play.last && (
                            <span className="ms" title="Last revision acknowledged by the game server" data-testid="play-ms">
                                Revision {play.last.rev}
                            </span>
                        )}
                        <button className="btn" onClick={() => play.stop()} title="Close the game">
                            Stop
                        </button>
                        <button className="btn" onClick={() => setMode("build")}>
                            Edit <span className="kbd">B</span>
                        </button>
                    </div>
                </>
            ) : (
                <>
                    {show3d ? (
                        <>
                            <canvas ref={canvasRef} className="gl" tabIndex={0} aria-label="The room in 3D" data-testid="stage-canvas" />
                            <div ref={labelsRef} className="labels" />
                        </>
                    ) : (
                        <div className="plan" data-testid="plan">
                            <Canvas ed={ed} />
                        </div>
                    )}
                    <div className="ov status-tl">
                        {preview ? (
                            <span className="glass preview-tag" role="status" data-testid="preview-tag">
                                <span className="dot" />
                                Proposed room · <b>{preview.name}</b> <span className="mono">{preview.slug}</span> · {preview.size.w} × {preview.size.h}
                            </span>
                        ) : (
                            <LiveChip ed={ed} />
                        )}
                        {hoverTrail && (
                            <span className="float trailchip" data-testid="hud-trail">
                                <i style={{ background: colourFor(hoverTrail.by.address) }} />
                                edited by {hoverTrail.by.label} {ageText(hoverTrail.at, ed.now)}
                            </span>
                        )}
                    </div>
                    {mode === "build" && (
                        <div className="ov float view-tr" role="toolbar" aria-label="View">
                            <div className="viewseg" role="group" aria-label="View">
                                <button className="btn" aria-pressed={view === "3d"} onClick={() => setView("3d")} data-testid="view-3d">
                                    3D
                                </button>
                                <button className="btn" aria-pressed={view === "plan"} onClick={() => setView("plan")} data-testid="view-plan" title="The flat plan: walls, doors and lines players read">
                                    Plan
                                </button>
                            </div>
                            {view === "3d" && (
                                <>
                                    <span className="sep" />
                                    <button className="btn icon" onClick={() => scene.current?.turn(-1)} title="Turn the camera (Q)" aria-label="Turn the camera left">
                                        <Icon.turnL />
                                    </button>
                                    <button className="btn icon" onClick={() => scene.current?.turn(1)} title="Turn the camera (E)" aria-label="Turn the camera right">
                                        <Icon.turnR />
                                    </button>
                                    <button className="btn icon opt-sm" aria-pressed={grid} onClick={() => setGrid(!grid)} title="Tile grid (G)" aria-label="Tile grid">
                                        <Icon.grid />
                                    </button>
                                </>
                            )}
                        </div>
                    )}
                    {mode === "build" && !armedObj && tool === "height" && view === "3d" && (
                        <div className="ov glass armed-hint" role="status" data-testid="height-hint">
                            <span>
                                <b>Raise the ground</b>: drag over tiles · hold <span className="kbd">Alt</span> to lower
                            </span>
                            <button className="btn" onClick={() => setTool("select")}>
                                Done <span className="kbd">Esc</span>
                            </button>
                        </div>
                    )}
                    {mode === "build" && armedObj && (
                        <div className="ov glass armed-hint" role="status">
                            <span>
                                Placing <b>{armedObj.name}</b>: click in the room · <span className="kbd">R</span> turns
                            </span>
                            <button className="btn" onClick={() => setArmed(null)}>
                                Done <span className="kbd">Esc</span>
                            </button>
                        </div>
                    )}
                    {loading && (
                        <div className="ov glass center-card" role="status" data-testid="stage-loading">
                            <h3 style={{ fontSize: 15 }}>Opening {room?.name ?? "the room"}</h3>
                            <div className="progress">
                                <i />
                            </div>
                            <p style={{ margin: "0 auto" }}>{!room ? "Reading the draft" : "Fetching the library · drawing thumbnails"}</p>
                        </div>
                    )}
                    {meshError && show3d && (
                        <div className="ov glass center-card" role="alert">
                            <h3>The 3D view could not load the library</h3>
                            <p>{meshError}</p>
                            <div className="sugg">
                                <button className="sug" onClick={() => setView("plan")}>
                                    Use the plan
                                </button>
                            </div>
                        </div>
                    )}
                    {!loading && mode === "build" && room && room.placements.length === 0 && !armed && tool === "select" && !describeState.gen && (
                        <div className="ov glass center-card" data-testid="empty-room">
                            <h3>An empty room</h3>
                            <p>Describe what should be in it, or pick something from the library and click a tile.</p>
                            <div className="sugg">
                                {[
                                    ["Forest clearing", "A forest clearing with a campfire, a fallen log and a path out to the east"],
                                    ["Village square", "A small village square with a well, a market stall and a notice board"],
                                    ["Dungeon cell", "A damp dungeon cell with straw on the floor, a barred door and one torch"],
                                ].map(([label, text]) => (
                                    <button key={label} className="sug" onClick={() => describe.current?.run(text, "newroom")} data-testid="suggestion">
                                        {label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                    {mode === "build" && <DescribeBar ref={describe} describe={describeState} empty={!!room && room.placements.length === 0} />}
                    {play.url && (
                        <button className="ov glass pipcap" onClick={() => setMode("play")} title="Play (P)" data-testid="pip">
                            <span className="dot" data-state={play.state} />
                            Game · {play.error ? "needs attention" : play.rebasing ? "updating" : play.state === "live" ? "live" : "starting"}
                            {play.last && <span className="ms">v{play.last.rev}</span>}
                        </button>
                    )}
                </>
            )}
        </div>
    );
});

function LiveChip({ ed }: { ed: Editor }) {
    const recent = ed.lastAck && ed.now - ed.lastAck.at < 2500 ? ed.lastAck : null;
    const last = ed.activity.at(-1);
    const remote = last && !last.mine && Date.now() - last.at < 3000 ? last : null;
    const link = ed.transport;
    const text = link === "offline" ? "Offline, retrying" : link === "connecting" ? "Connecting" : link === "http" ? "Saving over HTTP" : remote ? `${remote.who ? remote.who.label : "Someone"} ${remote.label}` : recent ? "Applied" : "Live draft";
    return (
        <span
            className={`float livechip ${recent || remote ? "flash" : ""}`}
            data-link={link}
            title="Every edit goes to the draft at once, and everyone editing this room sees it; with Play open it appears in the running game too. Nothing is sent to the chain."
            data-testid="live-chip"
        >
            <span className="dot" key={recent?.at ?? remote?.id ?? 0} />
            <span>{text}</span>
            {recent && !remote && link === "live" && <span className="ms">{recent.ms} ms</span>}
        </span>
    );
}
