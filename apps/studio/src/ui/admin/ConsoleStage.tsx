// The console's stage: the picked room drawn by the editor's own renderer (stage/StageScene.ts, read only),
// with the players standing in it right now as tags over their tiles. A room without a room.json gets the
// flat tile map instead. The sheets float over it like the editor's cards, and the room is framed clear of them.

import { useEffect, useRef } from "react";

import type { PlayerRow, RoomCard } from "../../api.ts";
import type { Library } from "../../model/library.ts";
import type { Room } from "../../model/room.ts";
import type { LibraryMeshEntry } from "../../render/meshes.ts";
import { StageScene } from "../../stage/StageScene.ts";
import { colourFor } from "../../state/live.ts";
import { RoomMap } from "./World.tsx";

type Insets = { top: number; right: number; bottom: number; left: number };

const NOOP = { select: () => {}, dispatch: () => {}, hover: () => {}, toast: () => {}, disarm: () => {} };

export function ConsoleStage({ card, room, lib, meshes, players, insets, error }: { card: RoomCard | null; room: Room | null; lib: Library | null; meshes: Map<string, LibraryMeshEntry> | null; players: PlayerRow[]; insets: Insets; error: string | null }) {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const labelsRef = useRef<HTMLDivElement>(null);
    const tagsRef = useRef<HTMLDivElement>(null);
    const scene = useRef<StageScene | null>(null);
    const threeD = !!card?.hasRoomFile && !error;

    useEffect(() => {
        if (!threeD || !canvasRef.current || !labelsRef.current) return;
        const s = new StageScene(canvasRef.current, labelsRef.current, NOOP);
        scene.current = s;
        return () => {
            s.dispose();
            scene.current = null;
        };
    }, [threeD]);

    useEffect(() => {
        const s = scene.current;
        if (!s || !room || !lib || !meshes) return;
        s.update({ room, lib, meshes, selection: null, tool: "select", armed: null, armedRot: 0, floorKey: "", grid: false, editable: false, peers: [], trail: [], unreachable: new Set(), doorTo: null, ghosts: null });
    }, [room, lib, meshes, threeD]);
    useEffect(() => scene.current?.setInsets(insets), [insets, threeD, room]);

    // the players' tags follow their tiles through every camera move
    useEffect(() => {
        const s = scene.current, wrap = tagsRef.current;
        if (!s || !wrap || !players.length) return;
        let raf = 0;
        const place = () => {
            const r = wrap.getBoundingClientRect();
            for (const el of wrap.children as HTMLCollectionOf<HTMLElement>) {
                const { cx, cy } = s.tileToClient(Number(el.dataset.x), Number(el.dataset.y), 1.4);
                el.style.transform = `translate(${cx - r.left}px, ${cy - r.top}px) translate(-50%, -100%)`;
            }
            raf = requestAnimationFrame(place);
        };
        raf = requestAnimationFrame(place);
        return () => cancelAnimationFrame(raf);
    }, [players, room, threeD]);

    const loading = threeD && (!room || !lib || !meshes);
    return (
        <div className="stage con-stage" data-testid="con-stage" data-view={threeD ? "3d" : "plan"}>
            {threeD && (
                <>
                    <canvas ref={canvasRef} className="gl" aria-label={`${card.name} in 3D`} data-testid="con-canvas" />
                    <div ref={labelsRef} className="labels" />
                    <div ref={tagsRef} className="labels con-tags" data-testid="con-tags">
                        {players.map((p) => (
                            <span key={p.key} className="peer-tag" style={{ background: colourFor(p.key) }} data-x={p.location!.x - card.origin.x} data-y={p.location!.y - card.origin.y} title={`${p.name} at ${p.location!.x}, ${p.location!.y}`}>
                                {p.name}
                            </span>
                        ))}
                    </div>
                </>
            )}
            {card && !threeD && (
                <div className="con-flat" style={{ top: insets.top, right: insets.right, bottom: insets.bottom, left: insets.left }}>
                    <RoomMap room={card} lib={lib} players={players} tile={16} />
                </div>
            )}
            {loading && (
                <div className="ov glass center-card" role="status" data-testid="con-loading">
                    <h3 style={{ fontSize: 15 }}>Opening {card.name}</h3>
                    <div className="progress">
                        <i />
                    </div>
                    <p style={{ margin: "0 auto" }}>{!room ? "Reading the room" : "Fetching the library"}</p>
                </div>
            )}
            {error && (
                <div className="ov glass center-card" role="alert">
                    <h3 style={{ fontSize: 15 }}>The room could not be drawn</h3>
                    <p>{error}</p>
                </div>
            )}
            {!card && (
                <div className="ov glass center-card" role="status" data-testid="con-no-room">
                    <h3 style={{ fontSize: 15 }}>No rooms yet</h3>
                    <p>The game directory has no rooms.json. The galleries still read the game's files.</p>
                </div>
            )}
        </div>
    );
}
