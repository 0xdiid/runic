// The Rooms section: every room file as a card in the narrow sheet, each with its top-down tile map (floors by
// the library's colours, placements as glyphs by category, the players standing in it right now) and its status
// (Live, Live + edits, Review, Draft); a card opens the room in the editor, where it is built, played and
// published. Hovering a card draws it on the stage.

import { useEffect, useMemo, useState } from "react";

import { api, type PlayerRow, type RoomCard, type RoomSummary } from "../../api.ts";
import type { Library } from "../../model/library.ts";
import { badgeWord, NewRoomDialog } from "../RoomMenu.tsx";
import { Empty, Err, Main } from "./shared.tsx";

const hex = (rgb: number) => `#${rgb.toString(16).padStart(6, "0")}`;
/** one glyph per library category */
const GLYPH: Record<string, string> = { wall: "▬", "wall-decoration": "▪", furniture: "■", appliance: "◆", plant: "✿", seat: "▲", water: "~", light: "✦" };

type Props = {
    rooms: RoomCard[] | null;
    error: string;
    lib: Library | null;
    online: PlayerRow[];
    picked: string | null;
    onPick: (slug: string | null) => void;
};

const open = (slug: string) => (window.location.hash = `#/rooms/${slug}`);

export function World({ rooms, error, lib, online, picked, onPick }: Props) {
    const [statuses, setStatuses] = useState<RoomSummary[]>([]);
    const [creating, setCreating] = useState(false);
    useEffect(() => {
        api.rooms()
            .then(setStatuses)
            .catch(() => setStatuses([]));
    }, []);
    const badge = useMemo(() => new Map(statuses.map((s) => [s.slug, s.status.state])), [statuses]);
    const here = (slug: string) => online.filter((p) => p.room === slug);
    return (
        <>
            <Main title="Rooms" count={rooms?.length} narrow testid="con-rooms">
                {error && <Err>{error}</Err>}
                {rooms && !rooms.length && <Empty>No rooms in the game directory yet.</Empty>}
                <div className="lib-grid">
                    <button className="card new" onClick={() => setCreating(true)} data-testid="rooms-new">
                        <span className="thumb">+</span>
                        <span className="meta">
                            <span className="nm">New room</span>
                            <span className="sub">a draft, not in the game</span>
                        </span>
                    </button>
                    {rooms?.map((r) => {
                        const n = here(r.slug).length;
                        const b = badge.get(r.slug) ?? (r.inGame ? "live" : "draft");
                        return (
                            <button key={r.slug} className="card" aria-pressed={r.slug === picked} onMouseEnter={() => onPick(r.slug)} onFocus={() => onPick(r.slug)} onClick={() => open(r.slug)} title={`Open ${r.name} in the editor`} data-testid={`room-${r.slug}`}>
                                <span className="thumb map">
                                    <RoomMap room={r} lib={lib} players={here(r.slug)} />
                                </span>
                                <span className="meta">
                                    <span className="nm">{r.name}</span>
                                    <span className="sub">
                                        <span className={`pill ${b}`} data-testid="room-badge">
                                            <span className="dot" />
                                            {badgeWord(b)}
                                        </span>{" "}
                                        {r.size.w} × {r.size.h}
                                        {r.inGame ? ` · ${n ? `${n} here` : "nobody here"}` : ""}
                                    </span>
                                </span>
                            </button>
                        );
                    })}
                </div>
            </Main>
            {creating && <NewRoomDialog onClose={() => setCreating(false)} onCreated={(slug) => open(slug)} />}
        </>
    );
}

export function RoomMap({ room, lib, players, tile = 10 }: { room: RoomCard; lib: Library | null; players: PlayerRow[]; tile?: number }) {
    const floors = useMemo(() => new Map(lib?.floors.map((f) => [f.key, hex(f.rgb)]) ?? []), [lib]);
    const categories = useMemo(() => new Map(lib?.objects.map((o) => [o.key, o.category]) ?? []), [lib]);
    const { w, h } = room.size;
    const W = w * tile;
    const H = h * tile;
    return (
        <svg className="room-map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${room.name} map`}>
            <rect width={W} height={H} fill={floors.get(room.floor.default) ?? "#555"} />
            {Object.entries(room.floor.tiles).map(([k, f]) => {
                const [x, y] = k.split(",").map(Number);
                return <rect key={k} x={x * tile} y={y * tile} width={tile} height={tile} fill={floors.get(f) ?? "#777"} />;
            })}
            {room.placements.map((p, i) => {
                const cat = categories.get(p.object) ?? "";
                return (
                    <text key={i} x={p.x * tile + tile / 2} y={p.y * tile + tile * 0.8} fontSize={tile * 0.8} textAnchor="middle" className={`glyph ${cat || "unknown"}`}>
                        <title>
                            {p.object} ({cat || "not in the library"}) at {p.x}, {p.y}
                        </title>
                        {GLYPH[cat] ?? "•"}
                    </text>
                );
            })}
            {room.features.map((f) => (
                <circle key={f.kind} cx={f.x * tile + tile / 2} cy={f.y * tile + tile / 2} r={tile * 0.35} className="feature">
                    <title>{f.kind}</title>
                </circle>
            ))}
            {room.exits.map((e, i) => (
                <rect key={i} x={e.x * tile} y={e.y * tile} width={tile} height={tile} className="exit">
                    <title>
                        {e.name} → {e.to}
                    </title>
                </rect>
            ))}
            {room.spawn && (
                <circle cx={(room.spawn.x - room.origin.x) * tile + tile / 2} cy={(room.spawn.y - room.origin.y) * tile + tile / 2} r={tile * 0.3} className="spawn">
                    <title>spawn</title>
                </circle>
            )}
            {players.map((p) => (
                <circle key={p.key} cx={(p.location!.x - room.origin.x) * tile + tile / 2} cy={(p.location!.y - room.origin.y) * tile + tile / 2} r={tile * 0.45} className="player">
                    <title>{p.name}</title>
                </circle>
            ))}
        </svg>
    );
}
