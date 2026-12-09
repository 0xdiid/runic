// The inspector (spec §7.2, right): Selected (a live turntable of the selection, its facing, what players
// read when they look at it, tile, footprint, walkability, the triangle budget, duplicate and remove; or a
// door, or the arrival point), Room (name, size, floor paint, arrival text, doors, status) and History (this
// session's edits by everyone in the room, then the saved versions from the service). Every change is an op.

import { useEffect, useState } from "react";

import { usd, type AiStatus } from "../ai/client.ts";
import { api, type PlayerRow, type RoomCard } from "../api.ts";
import { floorGroups, groundFloors, isEdgeShape, isDecorationShape, objectWalkable, Shape, paintableFloors, type Library, type LibraryFloor } from "../model/library.ts";
import type { Op } from "../model/ops.ts";
import { blockedTiles, boundaryOf, byKey, exitProblems, footprintOf, footprintTiles, placementProblems, shapeOf, solidOf, solidTiles, walkableOf, STOREY } from "../model/rules.ts";
import { estimateCost, fitToContent, newVista } from "../model/size.ts";
import { serializeRoom } from "../model/serialize.ts";
import { biomesOf } from "../model/vista.ts";
import { FACINGS, INTERIOR_MAX, LIGHTS, SAY_MAX, sizeCeiling, type Boundary, type Facing, type Light, type Room, type Rot, type Special } from "../model/room.ts";
import type { LibraryMeshEntry } from "../render/meshes.ts";
import { rgbCss } from "../render/palette.ts";
import { ageText, colourFor } from "../state/live.ts";
import type { Editor } from "../state/useEditor.ts";
import { Icon } from "./icons.tsx";
import { pickWorld } from "./Shell.tsx";
import { Turntable } from "./Turntable.tsx";

export type InspectorTab = "selected" | "room" | "history";
const FRONT = ["S", "W", "N", "E"];
const FRONT_WORD = ["south", "west", "north", "east"];
const SIDE = ["W", "N", "E", "S"];
const SIDE_WORD = ["west", "north", "east", "south"];

type Props = {
    ed: Editor;
    meshes: Map<string, LibraryMeshEntry> | null;
    tab: InspectorTab;
    setTab: (t: InspectorTab) => void;
    /** closes the card (the rail button, the hotkey and Esc do too) */
    onClose?: () => void;
    toast: (text: string, action?: { label: string; run: () => void }) => void;
    duplicate: (key: string, rot: Rot) => void;
    paint: (floorKey: string) => void;
    floorKey: string;
    toPublish: () => void;
    /** Describe it: the generator and today's spend (History shows it quietly) */
    aiStatus?: AiStatus | null;
};

const TITLE: Record<InspectorTab, string> = { selected: "Selection", room: "Room", history: "History" };

/** One floating card over the stage; which part it shows is chosen from the rail beside it (Workspace). */
export function InspectorPanel(props: Props) {
    const { tab, onClose } = props;
    return (
        <div className="panel-inner" data-testid="inspector">
            <div className="fcard-head">
                <h2 className="fcard-title">{TITLE[tab]}</h2>
                {onClose && (
                    <button className="btn icon xs" onClick={onClose} aria-label={`Close ${TITLE[tab]}`} title="Close (Esc)" data-testid="side-close">
                        <Icon.close />
                    </button>
                )}
            </div>
            <div className="insp-body" role="region" aria-label={TITLE[tab]}>
                {tab === "selected" && <Selected {...props} />}
                {tab === "room" && <RoomTab {...props} />}
                {tab === "history" && <HistoryTab {...props} />}
            </div>
        </div>
    );
}

/** A text field that edits locally and commits on blur (or Enter for single lines). */
function CommitText({ value, onCommit, multiline = false, ...rest }: { value: string; onCommit: (v: string) => void; multiline?: boolean } & Record<string, unknown>) {
    const [v, setV] = useState(value);
    useEffect(() => setV(value), [value]);
    const commit = () => {
        if (v !== value) onCommit(v);
    };
    if (multiline) return <textarea className="input" value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} {...rest} />;
    return <input className="input" value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} {...rest} />;
}

/** A labelled on/off switch (role="switch"); `changed` marks a per-placement override of the object's own setting. */
function Toggle({ id, label, hint, on, onChange, changed = false, testid }: { id: string; label: string; hint?: string; on: boolean; onChange: (v: boolean) => void; changed?: boolean; testid?: string }) {
    return (
        <div className="toggle-row">
            <span className="tl">
                <label htmlFor={id}>
                    {label}
                    {changed && (
                        <span className="ovr" title="Set here, not the object's own setting">
                            here
                        </span>
                    )}
                </label>
                {hint && <span className="th">{hint}</span>}
            </span>
            <button id={id} type="button" className="switch" role="switch" aria-checked={on} onClick={() => onChange(!on)} data-testid={testid} />
        </div>
    );
}

/* ------------------------------------------------------------------------------------------- selected */

function Selected(props: Props) {
    const { ed } = props;
    const sel = ed.selection;
    if (!ed.room || !ed.lib) return null;
    if (sel?.kind === "placement" && ed.room.placements[sel.index]) return <PlacementView {...props} index={sel.index} />;
    if (sel?.kind === "exit" && ed.room.exits[sel.index]) return <ExitView {...props} index={sel.index} />;
    if (sel?.kind === "spawn") return <SpawnView {...props} />;
    return (
        <div className="empty">
            <div className="glyph">
                <svg width="24" height="24" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <path d="M3.5 2.2 12.6 8l-4 .9 2.3 4.3-1.6.8-2.2-4.3-3 2.7z" />
                </svg>
            </div>
            <h4>Nothing selected</h4>
            <p>Click something in the room to change it.</p>
            <ul>
                <li>
                    Add from the library<span className="muted">click, then click a tile</span>
                </li>
                <li>
                    Turn the selection<span className="kbd">R</span>
                </li>
                <li>
                    Remove it<span className="kbd">⌫</span>
                </li>
                <li>
                    Turn the camera<span className="kbd">Q E</span>
                </li>
                <li>
                    Walk around in it<span className="kbd">P</span>
                </li>
            </ul>
        </div>
    );
}

function specialFor(specials: Record<string, Special>, tiles: Array<{ x: number; y: number }>): [string, Special] | null {
    for (const [k, s] of Object.entries(specials)) {
        const its = [{ x: s.x, y: s.y }, ...(s.tiles ?? [])];
        if (its.some((a) => tiles.some((b) => a.x === b.x && a.y === b.y))) return [k, s];
    }
    return null;
}

function PlacementView({ ed, meshes, index, toast, duplicate }: Props & { index: number }) {
    const room = ed.room!, lib = ed.lib!;
    const p = room.placements[index];
    const o = byKey(lib).get(p.object);
    const shape = shapeOf(p, lib);
    const edge = isEdgeShape(shape);
    const tiles = footprintTiles(p, lib);
    const special = specialFor(room.specials, tiles);
    const name = o?.name ?? p.object;
    const tris = shape === Shape.WALL_CORNER ? (o?.cornerTriangles ?? o?.triangles ?? 0) * 2 : (o?.triangles ?? 0);
    const budget = (o?.budget ?? 1) * (shape === Shape.WALL_CORNER ? 2 : 1);
    const pct = Math.min(100, Math.round((tris / budget) * 100));
    const turn = (rot: Rot) => {
        if (rot === p.rot) return;
        if (!edge && placementProblems(room, lib, { ...p, rot }, index).some((q) => q.level === "error")) return toast("It doesn't fit turned that way.");
        ed.dispatch({ type: "rotate", index, rot }, `turn ${name}`);
    };
    const say = (text: string) => {
        const t = text.trim().slice(0, SAY_MAX);
        if (special) ed.dispatch({ type: "setSpecial", key: special[0], special: t ? { ...special[1], say: t } : null }, `what ${name} says`);
        else if (t) {
            const base = (p.object === "exitDoor" || p.object === "glassDoor" ? "door" : p.object === "window" ? "window" : p.object).replace(/[^a-zA-Z0-9_-]/g, "") || "thing";
            let key = base;
            for (let n = 2; room.specials[key]; n++) key = `${base}-${n}`;
            ed.dispatch({ type: "setSpecial", key, special: { x: p.x, y: p.y, say: t } }, `what ${name} says`);
        }
    };
    const fp = o ? footprintOf(o, p.rot) : { w: 1, h: 1 };
    const decor = isDecorationShape(shape);
    const walk = walkableOf({ ...p, lib: o });
    const solid = solidOf({ ...p, lib: o });
    const setFlags = (patch: { solid?: boolean; walkable?: boolean }, label: string) => {
        if (!o) return;
        const nextSolid = patch.solid !== undefined ? (patch.solid === (o.solid !== false) ? null : patch.solid) : (p.solid ?? null);
        const nextWalk = patch.walkable !== undefined ? (patch.walkable === objectWalkable(o) ? null : patch.walkable) : (p.walkable ?? null);
        if (patch.solid === true && !edge) {
            const clash = placementProblems(room, lib, { ...p, solid: true }, index).find((q) => q.level === "error");
            if (clash) return toast("Something solid already shares a tile with it.");
        }
        ed.dispatch({ type: "setFlags", index, solid: nextSolid, walkable: nextWalk }, label);
    };
    return (
        <div data-testid="selected-placement">
            <div className="turn" title="Drag to turn">
                <Turntable entry={meshes?.get(p.object)} width={480} height={360} always draggable />
                <span className="hint">live render</span>
            </div>
            <h3 className="ttl" data-testid="selected-name">
                {name}
            </h3>
            <div className="ttl-sub">
                <span className="mono">{p.object}</span>
            </div>
            <div className="field">
                <div className="lab">
                    {edge ? "Side of the tile" : "Faces"} <span className="muted">R to turn</span>
                </div>
                <div className="seg" role="group" aria-label={edge ? "Side" : "Faces"}>
                    {(edge ? SIDE : FRONT).map((l, i) => (
                        <button key={l} aria-pressed={p.rot === i} title={edge ? `On the ${SIDE_WORD[i]} side` : `Faces ${FRONT_WORD[i]}`} onClick={() => turn(i as Rot)}>
                            {l}
                        </button>
                    ))}
                </div>
            </div>
            <div className="field">
                <label htmlFor="say">
                    When someone looks at it <span className="muted">optional</span>
                </label>
                <CommitText key={`${index}:${special?.[0] ?? ""}`} id="say" multiline rows={2} maxLength={SAY_MAX} value={special?.[1].say ?? ""} placeholder={`It's a ${name.toLowerCase()}. It has seen things.`} onCommit={say} data-testid="say" />
            </div>
            <dl className="kv">
                <dt>Tile</dt>
                <dd className="mono">
                    {p.x}, {p.y}
                </dd>
                <dt>Takes up</dt>
                <dd>{isDecorationShape(shape) ? "a wall" : edge ? (shape === Shape.WALL_CORNER ? "two edges (a corner)" : "one edge") : `${fp.w} × ${fp.h} tile${fp.w * fp.h > 1 ? "s" : ""}`}</dd>
                <dt>Blocks walking</dt>
                <dd data-testid="blocks-walking">{walk || decor ? "No" : edge ? "Closes its edge" : "Yes"}</dd>
                {o?.height !== undefined && (
                    <>
                        <dt>Height</dt>
                        <dd className="tnum">
                            {o.height > STOREY ? `${(o.height / STOREY).toFixed(1).replace(/\.0$/, "")} storeys` : o.height >= STOREY * 0.8 ? "a storey" : `${Math.round((o.height / STOREY) * 100)}% of a storey`}
                        </dd>
                    </>
                )}
                <dt>Detail</dt>
                <dd className="tnum">
                    {tris} of {budget} triangles
                </dd>
            </dl>
            {!decor && o && (
                <div className="flags" data-testid="placement-flags">
                    <Toggle
                        id="flag-walk"
                        label="Walk through"
                        hint={edge ? (walk ? "a gap: players pass this edge" : "closes its edge") : walk ? "players walk over it, like flowers" : "players go round it"}
                        on={walk}
                        changed={p.walkable !== undefined}
                        onChange={(v) => setFlags({ walkable: v }, v ? `make ${name} walk-through` : `make ${name} block walking`)}
                        testid="flag-walkable"
                    />
                    {!edge && (
                        <Toggle
                            id="flag-solid"
                            label="Solid"
                            hint={solid ? "nothing else solid on its tiles" : "other things may share its tiles"}
                            on={solid}
                            changed={p.solid !== undefined}
                            onChange={(v) => setFlags({ solid: v }, v ? `make ${name} solid` : `let things share ${name}'s tiles`)}
                            testid="flag-solid"
                        />
                    )}
                </div>
            )}
            <div className={`meter ${pct > 90 ? "warn" : ""}`} role="meter" aria-valuemin={0} aria-valuemax={budget} aria-valuenow={tris} aria-label="Triangle budget">
                <i style={{ width: `${pct}%` }} />
            </div>
            <div className="row-actions">
                <button className="btn solid" onClick={() => duplicate(p.object, p.rot)} title="Place another one">
                    Duplicate
                </button>
                <button
                    className="btn danger"
                    onClick={() => {
                        ed.dispatch({ type: "remove", index }, `remove ${name}`);
                        ed.setSelection(null);
                        toast(`Removed ${name}`, { label: "Undo", run: ed.undo });
                    }}
                    data-testid="remove-selected"
                >
                    Remove
                </button>
            </div>
        </div>
    );
}

function ExitView({ ed, index, toast }: Props & { index: number }) {
    const room = ed.room!;
    const e = room.exits[index];
    const set = (patch: Partial<typeof e>) => ed.dispatch({ type: "setExit", index, exit: { ...e, ...patch } }, "edit the door");
    const problems = exitProblems(room, e, ed.rooms.map((r) => r.slug), index);
    return (
        <div data-testid="selected-exit">
            <span className="h-label">Door to another room</span>
            <h3 className="ttl">{e.name || "A door"}</h3>
            <div className="ttl-sub">
                <span className="mono">
                    {e.x}, {e.y} · faces {e.facing}
                </span>
            </div>
            <div className="field">
                <label htmlFor="exname">Name, seen from here</label>
                <CommitText id="exname" value={e.name} onCommit={(v) => set({ name: v })} data-testid="exit-name" />
            </div>
            <div className="field">
                <label htmlFor="exto">Leads to</label>
                <select id="exto" className="input" value={e.to} onChange={(ev) => set({ to: ev.target.value })} data-testid="exit-to">
                    <option value="">Choose a room</option>
                    {ed.rooms
                        .filter((r) => r.slug !== room.slug)
                        .map((r) => (
                            <option key={r.slug} value={r.slug}>
                                {r.name}
                            </option>
                        ))}
                </select>
            </div>
            <div className="field">
                <label htmlFor="exback">
                    Name of the way back <span className="muted">in the other room</span>
                </label>
                <CommitText id="exback" value={e.back ?? ""} onCommit={(v) => set({ back: v })} data-testid="exit-back" />
            </div>
            {problems.map((p, i) => (
                <div key={i} className={`note ${p.level}`}>
                    {p.message}
                </div>
            ))}
            <div className="row-actions">
                <button
                    className="btn danger"
                    onClick={() => {
                        ed.dispatch({ type: "removeExit", index }, "remove the door");
                        ed.setSelection(null);
                        toast("Removed the door", { label: "Undo", run: ed.undo });
                    }}
                >
                    Remove the door
                </button>
            </div>
        </div>
    );
}

function SpawnView({ ed }: Props) {
    const room = ed.room!;
    const order: Facing[] = ["north", "east", "south", "west"];
    return (
        <div data-testid="selected-spawn">
            <span className="h-label">Arrival point</span>
            <h3 className="ttl">Where players arrive</h3>
            <div className="ttl-sub">
                <span className="mono">
                    {room.spawn.x}, {room.spawn.y}
                </span>
            </div>
            <div className="field">
                <div className="lab">
                    Facing <span className="muted">R to turn</span>
                </div>
                <div className="seg" role="group" aria-label="Facing">
                    {order.map((f) => (
                        <button key={f} aria-pressed={room.spawn.facing === f} onClick={() => ed.dispatch({ type: "setSpawn", spawn: { ...room.spawn, facing: f } }, "turn the arrival point")}>
                            {f[0].toUpperCase()}
                        </button>
                    ))}
                </div>
            </div>
            <p className="muted" style={{ marginTop: 16 }}>
                Move it with the arrival tool <span className="kbd">S</span>: click a free tile.
            </p>
        </div>
    );
}

/* ----------------------------------------------------------------------------------------------- room */

function RoomTab(props: Props) {
    const { ed, setTab, paint, floorKey, toPublish } = props;
    const room = ed.room!, lib = ed.lib!;
    const taken = new Set([...solidTiles(room.placements, lib).keys(), ...blockedTiles(room, lib).keys()]);
    const free = room.size.w * room.size.h - taken.size;
    const floors = paintableFloors(lib);
    const state = ed.status?.state ?? room.status;
    return (
        <div data-testid="room-tab">
            <div className="field" style={{ marginTop: 0 }}>
                <label htmlFor="rname">Name</label>
                <CommitText id="rname" value={room.name} onCommit={(v) => v.trim() && ed.dispatch({ type: "setName", name: v.trim() }, "rename the room")} data-testid="room-name" />
            </div>
            <InGame slug={ed.slug} />
            <dl className="kv">
                <dt>Objects</dt>
                <dd>{room.placements.length}</dd>
                {room.fx !== undefined && (
                    <>
                        <dt>Effects</dt>
                        <dd className="mono" data-testid="room-fx" title={typeof room.fx === "string" ? room.fx : JSON.stringify(room.fx)}>
                            <span className="badge-fx">fx</span> {typeof room.fx === "string" ? room.fx : Object.keys(room.fx).join(", ") || "custom"}
                        </dd>
                    </>
                )}
                <dt>Free tiles</dt>
                <dd>{free}</dd>
                <dt>Arrival point</dt>
                <dd className="mono">
                    {room.spawn.x}, {room.spawn.y}
                </dd>
            </dl>
            <SizeField {...props} />
            <BoundaryField {...props} />
            <OutdoorField {...props} />
            <div className="field">
                <div className="lab">
                    Floor paint <span className="muted">F, then drag · Alt clears</span>
                </div>
                {floorGroups(lib).map((g) => (
                    <div key={g.id} className="floor-group" data-testid={`floors-${g.id}`}>
                        <div className="fg-head">
                            {g.label} <span className="muted">{g.hint}</span>
                        </div>
                        <div className="swatches labelled">
                            {g.floors.map((f) => (
                                <FloorSwatch key={f.key} f={f} pressed={floorKey === f.key} onClick={() => paint(f.key)} />
                            ))}
                        </div>
                    </div>
                ))}
                <div className="field" style={{ marginTop: 10 }}>
                    <label htmlFor="fdef">The whole floor</label>
                    <select id="fdef" className="input" value={room.floor.default} onChange={(e) => ed.dispatch({ type: "setFloorDefault", floor: e.target.value }, "change the floor")}>
                        {floors.map((f) => (
                            <option key={f.key} value={f.key}>
                                {f.name}
                            </option>
                        ))}
                    </select>
                </div>
            </div>
            <div className="field">
                <label htmlFor="narr">What players read on arrival</label>
                <CommitText
                    id="narr"
                    multiline
                    rows={4}
                    value={room.narration.enter.join("\n")}
                    onCommit={(v) => ed.dispatch({ type: "setNarration", narration: { enter: v.split("\n").map((l) => l.trim()).filter(Boolean), look: room.narration.look } }, "edit the arrival text")}
                    data-testid="narration"
                />
            </div>
            <div className="field">
                <div className="lab">
                    Doors to other rooms <span className="muted">X, then a tile on the edge</span>
                </div>
                <div className="list">
                    {room.exits.length === 0 && (
                        <div className="it">
                            <span className="s wait" />
                            <span className="muted">No doors yet.</span>
                            <span />
                        </div>
                    )}
                    {room.exits.map((e, i) => {
                        const to = ed.rooms.find((r) => r.slug === e.to)?.name ?? (e.to || "nowhere yet");
                        return (
                            <button
                                key={i}
                                className="it"
                                onClick={() => {
                                    ed.setSelection({ kind: "exit", index: i });
                                    setTab("selected");
                                }}
                            >
                                <span className="s ok">
                                    <Icon.door />
                                </span>
                                <span>
                                    {e.name}
                                    <div className="d">
                                        to {to} · tile {e.x}, {e.y}
                                    </div>
                                </span>
                                <span />
                            </button>
                        );
                    })}
                </div>
            </div>
            <div className="field">
                <div className="lab">
                    Checks <span className="muted">the same ones publishing runs</span>
                </div>
                <div className="list">
                    {ed.check ? (
                        <>
                            <div className="it" data-testid="check-summary">
                                <span className={`s ${ed.check.ok ? "ok" : "bad"}`}>{ed.check.ok ? <Icon.check /> : <Icon.close />}</span>
                                <span>
                                    {ed.check.ok ? "Everything checks out" : `${ed.check.errors.length} thing${ed.check.errors.length === 1 ? "" : "s"} to fix`}
                                    {ed.check.warnings.length > 0 && <div className="d">{ed.check.warnings.length} note{ed.check.warnings.length === 1 ? "" : "s"}</div>}
                                </span>
                                <span />
                            </div>
                            {[...ed.check.errors.map((t) => ["bad", t] as const), ...ed.check.warnings.slice(0, 6).map((t) => ["wait", t] as const)].map(([k, t], i) => (
                                <div key={i} className="it">
                                    <span className={`s ${k}`} />
                                    <span className="d" style={{ overflowWrap: "anywhere" }}>
                                        {t}
                                    </span>
                                    <span />
                                </div>
                            ))}
                        </>
                    ) : (
                        <div className="it">
                            <span className="s wait" />
                            <span className="muted">Fits, walkable, within the detail budget, doors lead somewhere.</span>
                            <span />
                        </div>
                    )}
                </div>
                <div className="row-actions" style={{ marginTop: 8 }}>
                    <button className="btn solid" onClick={() => void ed.runCheck()} disabled={ed.run !== "idle"} data-testid="check">
                        {ed.run === "checking" ? (
                            <>
                                <span className="spin" /> Checking…
                            </>
                        ) : (
                            "Check the room"
                        )}
                    </button>
                </div>
            </div>
            <div className="statuscard" data-testid="status-card">
                <div className="line">
                    <b>{state === "live" ? "Players can walk in" : "Not published yet"}</b>
                    <span className={`pill ${state}`}>
                        <span className="dot" />
                        {state[0].toUpperCase() + state.slice(1)}
                    </span>
                </div>
                <button className="btn go" onClick={toPublish}>
                    Review and publish
                </button>
            </div>
        </div>
    );
}

/** A floor swatch with its name; floors no one walks on carry a wave mark and say so. */
function FloorSwatch({ f, pressed, onClick }: { f: LibraryFloor; pressed: boolean; onClick: () => void }) {
    return (
        <button className={`swl${f.blocked ? " noway" : ""}`} aria-pressed={pressed} title={`${f.note ?? f.name}${f.blocked ? " (not walkable)" : ""}`} aria-label={`Paint ${f.name}${f.blocked ? ", not walkable" : ""}`} onClick={onClick} data-testid={`floor-${f.key}`}>
            <span className={`sw${f.kind === "underlay" ? " soft" : ""}`} style={{ background: rgbCss(f.rgb) }}>
                {f.blocked && (
                    <svg viewBox="0 0 16 16" aria-hidden="true">
                        <path d="M2 6.5c2-1.4 4-1.4 6 0s4 1.4 6 0M2 10.5c2-1.4 4-1.4 6 0s4 1.4 6 0" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    </svg>
                )}
            </span>
            <span className="nm">{f.name}</span>
            {f.blocked && <span className="nw">no walking</span>}
        </button>
    );
}

const SIDE_ORDER: Facing[] = ["north", "east", "south", "west"];
const wallObjects = (lib: Library) => lib.objects.filter((o) => o.shapes.includes(Shape.WALL) && o.solid !== false);
/** The wall an outdoor room is closed with by default: a fence; indoors the drywall. */
function defaultShell(room: Room, lib: Library): string {
    const walls = wallObjects(lib);
    const want = room.outdoor ? ["fence", "drywall"] : ["drywall", "fence"];
    return want.find((k) => walls.some((o) => o.key === k)) ?? walls[0]?.key ?? "drywall";
}

/** Boundary (the room file's `boundary`): walls all round, some sides (a little plan with the sides to click), or open. */
function BoundaryField({ ed, toast }: Props) {
    const room = ed.room!, lib = ed.lib!;
    const b = boundaryOf(room);
    const sides = new Set(b === "partial" ? (room.shellSides ?? []) : b === "walls" ? SIDE_ORDER : []);
    const shell = room.shell && room.shell !== "none" && byKey(lib).has(room.shell) ? room.shell : defaultShell(room, lib);
    const set = (next: Boundary, nextSides: Facing[] | null, label: string) => {
        const ops: Op[] = [];
        if (next === "none") {
            if (room.shell !== "none") ops.push({ type: "setShell", shell: "none" });
            ops.push({ type: "setBoundary", boundary: "none", shellSides: null });
        } else {
            if (room.shell !== shell) ops.push({ type: "setShell", shell });
            ops.push(next === "walls" ? { type: "setBoundary", boundary: null, shellSides: null } : { type: "setBoundary", boundary: "partial", shellSides: SIDE_ORDER.filter((f) => nextSides?.includes(f)) });
        }
        ed.dispatch(ops.length === 1 ? ops[0] : { type: "batch", ops }, label);
    };
    const toggleSide = (f: Facing) => {
        const next = sides.has(f) ? [...sides].filter((x) => x !== f) : [...sides, f];
        if (!next.length) return toast("Leave one side walled, or choose Open.");
        set("partial", next, `${sides.has(f) ? "open" : "wall"} the ${f} side`);
    };
    return (
        <div className="field" data-testid="boundary-field">
            <div className="lab">
                Boundary <span className="muted">what closes the room in</span>
            </div>
            <div className="seg three" role="group" aria-label="Boundary" data-testid="boundary">
                {(
                    [
                        ["walls", "Walls", "Walls all round"],
                        ["partial", "Some sides", "Walls on the sides you choose"],
                        ["none", "Open", "No walls: the edge of the room still bounds the walk"],
                    ] as const
                ).map(([k, label, tip]) => (
                    <button
                        key={k}
                        aria-pressed={b === k}
                        title={tip}
                        data-testid={`boundary-${k}`}
                        onClick={() => b !== k && set(k, k === "partial" ? (room.shellSides?.length ? room.shellSides : ["north"]) : null, k === "none" ? "open the room" : k === "walls" ? "wall the room all round" : "wall some sides")}
                    >
                        {label}
                    </button>
                ))}
            </div>
            {b !== "none" && (
                <div className="bound-row">
                    <div className={`sidepick${b === "partial" ? " live" : ""}`} role="group" aria-label="Walled sides" data-testid="sidepick">
                        <span className="floorplate" aria-hidden="true" />
                        {SIDE_ORDER.map((f) => (
                            <button key={f} className={`side ${f}`} aria-pressed={sides.has(f)} aria-label={`${f[0].toUpperCase()}${f.slice(1)} side`} title={b === "partial" ? `${sides.has(f) ? "Open" : "Wall"} the ${f} side` : "Choose Some sides to open a side"} disabled={b !== "partial"} onClick={() => toggleSide(f)} data-testid={`side-${f}`} />
                        ))}
                    </div>
                    <div className="bound-wall">
                        <label htmlFor="shell" className="muted">
                            Built from
                        </label>
                        <select id="shell" className="input" value={shell} onChange={(e) => ed.dispatch({ type: "setShell", shell: e.target.value }, "change the outer walls")} data-testid="room-shell">
                            {wallObjects(lib).map((o) => (
                                <option key={o.key} value={o.key}>
                                    {o.name}
                                </option>
                            ))}
                        </select>
                    </div>
                </div>
            )}
            {b === "none" && <p className="muted fine">Open to the world. The room's edge still bounds the walk; doors go on the edge.</p>}
        </div>
    );
}

const SKIES: Array<[string, string]> = [
    ["#9db3c4", "Clear"],
    ["#b9c2c8", "Grey"],
    ["#d9a77f", "Sunset"],
    ["#33405e", "Night"],
];
const LIGHT_WORD: Record<Light, string> = { day: "Day", overcast: "Overcast", dusk: "Dusk", night: "Night" };

const kb = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : `${Math.round(n / 1000)} KB`);
const mgas = (n: number) => `${(n / 1_000_000).toFixed(1)}M gas`;

/**
 * Size (ADR 0016): no preset size. The room grows when you paint, place or shape the ground past an edge;
 * Fit to content trims it back. The bar is the size against its ceiling (48, or 64 with a vista), and the
 * estimate is what the bundle would cost to store on chain.
 */
function SizeField({ ed, toast }: Props) {
    const room = ed.room!, lib = ed.lib!;
    const cap = sizeCeiling(room);
    const cost = estimateCost(room, lib, serializeRoom(room).length);
    const fit = fitToContent(room, lib);
    const big = Math.max(room.size.w, room.size.h);
    return (
        <div className="field" data-testid="size-field">
            <div className="lab">
                Size <span className="muted">grows as you build past an edge</span>
            </div>
            <div className="size-row">
                <span className="mono" data-testid="room-size">
                    {room.size.w} × {room.size.h}
                </span>
                <span className="muted"> of {cap} × {cap}</span>
                <button
                    className="btn solid"
                    disabled={!fit}
                    title={fit ? "Trim the empty margins round what you have built" : "Nothing to trim"}
                    onClick={() => {
                        if (!fit) return;
                        try {
                            ed.dispatch(fit, "fit the room to its content");
                        } catch (e) {
                            toast((e as Error).message);
                        }
                    }}
                    data-testid="fit-content"
                >
                    Fit to content
                </button>
            </div>
            <div className={`meter${cost.warn ? " warn" : ""}`} aria-hidden="true">
                <i style={{ width: `${Math.min(100, (big / cap) * 100)}%` }} />
            </div>
            <p className="muted fine" data-testid="room-cost" title={Object.entries(cost.files).map(([f, b]) => `${f} ${b.toLocaleString()} B`).join("\n")}>
                About {kb(cost.bytes)} on chain to publish (≈ {mgas(cost.gas)}). The map square is most of it, whatever the size.
            </p>
            {cost.warn && (
                <p className="note warning fine" data-testid="size-warn">
                    {cost.warn === `at the ceiling (${cap} x ${cap})` ? `The room is at its ceiling, ${cap} × ${cap}.${room.vista ? "" : " An open-air room with a vista can reach 64 × 64."}` : `A big room: ${cost.warn}.`} Larger places are several rooms joined by doors.
                </p>
            )}
        </div>
    );
}

/** The room in the running game (the console's catalog and the remembered world): who is here, its features. */
function InGame({ slug }: { slug: string }) {
    const [card, setCard] = useState<RoomCard | null>(null);
    const [players, setPlayers] = useState<PlayerRow[]>([]);
    useEffect(() => {
        let gone = false;
        const poll = async () => {
            const cards = await api.catalogRooms().catch(() => [] as RoomCard[]);
            const worlds = await api.adminWorlds().catch(() => null);
            const world = worlds && pickWorld(worlds);
            const detail = world ? await api.adminWorld(world).catch(() => null) : null;
            if (gone) return;
            setCard(cards.find((c) => c.slug === slug) ?? null);
            setPlayers(detail?.players.filter((p) => p.online && p.room === slug) ?? []);
        };
        void poll();
        const t = setInterval(() => void poll(), 10_000);
        return () => {
            gone = true;
            clearInterval(t);
        };
    }, [slug]);
    if (!card?.inGame) return null;
    return (
        <div className="field" data-testid="room-in-game">
            <div className="lab">
                Here now <span className="muted">{players.length}</span>
            </div>
            {players.length ? (
                <div className="con-pills">
                    {players.map((p) => (
                        <span key={p.key} className="pill live">
                            <span className="dot" />
                            {p.name}
                        </span>
                    ))}
                </div>
            ) : (
                <span className="muted">nobody</span>
            )}
            {card.features.length > 0 && (
                <>
                    <div className="lab">Features</div>
                    <div className="con-pills">
                        {card.features.map((f) => (
                            <span key={f.kind} className="pill draft" title={`${f.x}, ${f.y}`}>
                                {f.kind}
                            </span>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
}

/** Vista (ADR 0016): an exterior room's generated surroundings, a biome per side; scenery only, never walkable. */
function VistaField({ ed }: { ed: Editor }) {
    const room = ed.room!, lib = ed.lib!;
    const biomes = biomesOf(lib);
    const v = room.vista;
    if (!biomes.length) return <p className="muted fine">The style pack has no vista rules.</p>;
    const set = (next: Room["vista"] | null, label: string) => ed.dispatch({ type: "setVista", vista: next ?? null }, label);
    return (
        <div className="od-row vista" data-testid="vista-field">
            <Toggle
                id="vista"
                label="Vista"
                hint={v ? "the world goes on past the edge: scenery you see, never walk" : "the room ends at its edge"}
                on={!!v}
                onChange={(on) => {
                    if (!on && Math.max(room.size.w, room.size.h) > INTERIOR_MAX) return;
                    set(on ? newVista(biomes[0].key) : null, on ? "give the room a vista" : "remove the vista");
                }}
                testid="vista-switch"
            />
            {v && (
                <div className="vista-sides">
                    {(["north", "east", "south", "west"] as Facing[]).map((side) => (
                        <label key={side} className="vista-side">
                            <span className="od-lab">{side[0].toUpperCase() + side.slice(1)}</span>
                            <select className="input" value={v.sides[side]} onChange={(e) => set({ ...v, sides: { ...v.sides, [side]: e.target.value } }, `make the ${side} ${e.target.value}`)} data-testid={`vista-${side}`}>
                                {biomes.map((b) => (
                                    <option key={b.key} value={b.key} title={b.note}>
                                        {b.name}
                                    </option>
                                ))}
                            </select>
                        </label>
                    ))}
                    <button className="btn solid" onClick={() => set({ ...v, seed: newVista().seed }, "re-roll the vista")} title={`seed ${v.seed}`} data-testid="vista-seed">
                        New layout
                    </button>
                </div>
            )}
        </div>
    );
}

/** Open air (the room file's `outdoor`): the switch, then the sky, the light and the ground. */
function OutdoorField({ ed }: Props) {
    const room = ed.room!, lib = ed.lib!;
    const od = room.outdoor;
    const set = (next: Room["outdoor"] | null, label: string) => {
        // an exterior room's vista goes with the open air (a vista needs it)
        if (next === null && room.vista) {
            if (Math.max(room.size.w, room.size.h) > INTERIOR_MAX) return;
            return ed.dispatch({ type: "batch", ops: [{ type: "setVista", vista: null }, { type: "setOutdoor", outdoor: null }] }, label);
        }
        ed.dispatch({ type: "setOutdoor", outdoor: next ?? null }, label);
    };
    const grounds = groundFloors(lib);
    const ground = od?.ground ?? (grounds.some((g) => g.key === room.floor.default) ? room.floor.default : "meadow");
    return (
        <div className="field" data-testid="outdoor-field">
            <div className={`outdoor${od ? " on" : ""}`}>
                <Toggle id="outdoor" label="Open air" hint={od ? "sky above, ground running to the horizon" : "indoors: a ceiling and the dusk outside"} on={!!od} onChange={(v) => set(v ? { sky: SKIES[0][0], light: "day" } : null, v ? "make the room outdoor" : "make the room indoor")} testid="outdoor-switch" />
                {od && (
                    <div className="od-body">
                        <div className="od-row">
                            <span className="od-lab">Sky</span>
                            <div className="skies" role="group" aria-label="Sky colour">
                                {SKIES.map(([hex, nm]) => (
                                    <button key={hex} className="sky" aria-pressed={(od.sky ?? "").toLowerCase() === hex} title={nm} aria-label={`${nm} sky`} style={{ background: hex }} onClick={() => set({ ...od, sky: hex }, "change the sky")} data-testid={`sky-${nm.toLowerCase()}`} />
                                ))}
                                <label className="sky pick" title="Any colour">
                                    <input type="color" value={od.sky ?? SKIES[0][0]} onChange={(e) => set({ ...od, sky: e.target.value }, "change the sky")} aria-label="Sky colour" data-testid="sky-custom" />
                                </label>
                            </div>
                        </div>
                        <div className="od-row">
                            <span className="od-lab">Light</span>
                            <div className="seg" role="group" aria-label="Light" data-testid="light">
                                {LIGHTS.map((l) => (
                                    <button key={l} aria-pressed={(od.light ?? "day") === l} onClick={() => set({ ...od, light: l }, `light the room for ${l}`)} data-testid={`light-${l}`}>
                                        {LIGHT_WORD[l]}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <div className="od-row">
                            <span className="od-lab">Ground</span>
                            <div className="swatches grounds" role="group" aria-label="Ground beyond the room">
                                {grounds.map((g) => (
                                    <button
                                        key={g.key}
                                        className="sw soft"
                                        aria-pressed={ground === g.key}
                                        title={`${g.name}: the ground round the room and under its paths`}
                                        aria-label={`${g.name} ground`}
                                        style={{ background: rgbCss(g.rgb) }}
                                        onClick={() => {
                                            const { ground: _g, ...rest } = od;
                                            set(g.key === room.floor.default ? rest : { ...od, ground: g.key }, "change the ground");
                                        }}
                                        data-testid={`ground-${g.key}`}
                                    />
                                ))}
                            </div>
                        </div>
                        <VistaField ed={ed} />
                    </div>
                )}
            </div>
        </div>
    );
}

/* -------------------------------------------------------------------------------------------- history */

function Avatar({ address, label }: { address: string | null; label: string }) {
    return (
        <span className="av" style={{ background: address ? colourFor(address) : "var(--ink-3)", color: "#10131a" }} aria-hidden="true">
            {label.replace(/^#/, "").slice(0, 1).toUpperCase()}
        </span>
    );
}

function HistoryTab({ ed, aiStatus }: Props) {
    const me = ed.me;
    const items = [...ed.activity].reverse();
    const busy = ed.run !== "idle";
    return (
        <div data-testid="history">
            <div className="hist-actions">
                <button className="btn solid" onClick={() => void ed.saveNow()} disabled={busy || ed.transport === "http"} title="Save a version of the draft now (⌘S)" data-testid="commit-now">
                    Save a version
                </button>
                <button className="btn solid" onClick={() => void ed.submit()} disabled={busy || ed.transport === "http"} title="Check the room and mark it for an owner to publish" data-testid="submit-review">
                    {ed.run === "submitting" ? "Sending…" : "Ask for a review"}
                </button>
            </div>
            {aiStatus && (
                <p
                    className="spend"
                    data-testid="ai-spend"
                    title={`Describe it spend: ${usd(aiStatus.spentToday)} today of ${usd(aiStatus.budgets.perAdminDailyUsd)} a day per admin; ${usd(aiStatus.spentMonth)} this month of ${usd(aiStatus.budgets.monthlyUsd)}. At most ${usd(aiStatus.budgets.perRequestUsd)} a request.`}
                >
                    <span>Describe it today</span>
                    <span className="meter">
                        <i style={{ width: `${Math.min(100, (aiStatus.spentToday / Math.max(0.01, aiStatus.budgets.perAdminDailyUsd)) * 100)}%` }} />
                    </span>
                    <span className="tnum">
                        {usd(aiStatus.spentToday)} of {usd(aiStatus.budgets.perAdminDailyUsd)}
                    </span>
                    {aiStatus.provider === "fake" && <span className="demo">demo</span>}
                </p>
            )}
            <ol className="hist">
                <span className="grp">This session</span>
                {items.length === 0 && (
                    <li>
                        <span className="av sys" aria-hidden="true">
                            ·
                        </span>
                        <div className="what muted">No edits yet. Everything anyone changes here shows up in this list.</div>
                        <span />
                    </li>
                )}
                {items.slice(0, 60).map((a, i) => {
                    const who = a.mine ? (me ? me.label : "You") : a.who ? a.who.label : "Someone";
                    const addr = a.mine ? (me?.address ?? null) : (a.who?.address ?? null);
                    return (
                        <li key={a.id} className={`${Date.now() - a.at < 1500 ? "fresh" : ""} ${a.kind === "undo" || a.kind === "redo" ? "muted-row" : ""} ${a.kind === "ai" ? "ai-row" : ""}`} data-kind={a.kind}>
                            {a.kind === "ai" ? (
                                <span className="av ai" aria-hidden="true">
                                    ✦
                                </span>
                            ) : (
                                <Avatar address={addr} label={a.mine ? (me?.label ?? "Y") : (a.who?.label ?? "?")} />
                            )}
                            <div>
                                <div className="what">
                                    {a.kind === "ai" ? (
                                        <>
                                            <b>Describe it</b> {a.label.replace(/^Describe it: /, "")}
                                        </>
                                    ) : (
                                        <>
                                            <b>{a.mine ? "You" : who}</b> {a.label}
                                        </>
                                    )}
                                </div>
                                <div className="when">
                                    {a.kind === "ai" ? `${a.mine ? "you" : who} · ` : ""}
                                    {ageText(a.at, ed.now)}
                                    {a.cost !== undefined && <span className="cost"> · ≈ {usd(a.cost)}</span>}
                                </div>
                            </div>
                            {i === 0 && a.mine && ed.canUndo ? (
                                <button className="btn" onClick={ed.undo}>
                                    Undo
                                </button>
                            ) : (
                                <span />
                            )}
                        </li>
                    );
                })}
            </ol>
        </div>
    );
}
