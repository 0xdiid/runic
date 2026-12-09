// The console areas of the studio (Overview, Players, Rooms, Chain, Operations and the galleries): one place to see
// everything the game has built and what players do with it. Full-bleed: the picked room is drawn on the stage by
// the editor's renderer with the players standing in it, and every area floats over it as a sheet. `useConsole`
// holds what they share (the worlds and the picked world's detail polled every 10 s, the library, the rooms, the
// toasts); the app keeps it across areas so the world pill in the shell and the areas agree. Changes need an owner
// session, or the local --no-auth admin.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, type RoomCard, type Session, type WorldDetail, type WorldSummary } from "../api.ts";
import { Boundary } from "./Boundary.tsx";
import { GAME_AREAS, pickWorld, rememberedWorld, rememberWorld, type Area, type Chrome } from "./Shell.tsx";
import type { Library } from "../model/library.ts";
import type { Room } from "../model/room.ts";
import { fetchMeshes, type LibraryMeshEntry } from "../render/meshes.ts";
import { Chain } from "./admin/Chain.tsx";
import { ConsoleStage } from "./admin/ConsoleStage.tsx";
import { Effects } from "./admin/Effects.tsx";
import { Objects } from "./admin/Objects.tsx";
import { Operations } from "./admin/Operations.tsx";
import { Overview } from "./admin/Overview.tsx";
import { Players, type Act } from "./admin/Players.tsx";
import { World } from "./admin/World.tsx";

/** sections that need the world's detail before they can draw */
const NEEDS_WORLD: Area[] = ["overview", "players", "operations"];
/** px of the window the floating chrome covers: the top bar, and in Rooms the two cards at the sides */
const BAR = 12 + 44 + 8;
const INSETS = { top: BAR, right: 0, bottom: 0, left: 0 };
const ROOMS_INSETS = { top: BAR, right: 12 + 328 + 8, bottom: 0, left: 12 + 304 + 8 };

type Toast = { text: string; kind: "notice" | "error" } | null;

export type Console = ReturnType<typeof useConsole>;

/** what the console areas share: the worlds and the picked one, its detail, the game's library and rooms, toasts */
export function useConsole(session: Session) {
    const canChange = session.owner || !!session.noAuth;
    const [worlds, setWorlds] = useState<WorldSummary[] | null>(null);
    const [dir, setDir] = useState("");
    const [worldId, setWorldIdState] = useState<string | null>(rememberedWorld);
    const [detail, setDetail] = useState<WorldDetail | null>(null);
    const [toast, setToast] = useState<Toast>(null);
    const lastToast = useRef<Toast>(null); // keeps the text while the toast fades out
    if (toast) lastToast.current = toast;

    // the game's library and meshes: the stage, the room maps and the Objects gallery share one copy
    const [lib, setLib] = useState<Library | null>(null);
    const [meshes, setMeshes] = useState<Map<string, LibraryMeshEntry> | null>(null);
    const [libError, setLibError] = useState<string | null>(null);
    const [rooms, setRooms] = useState<RoomCard[] | null>(null);
    const [roomsError, setRoomsError] = useState("");
    const [picked, setPicked] = useState<string | null>(null);
    const [room, setRoom] = useState<{ slug: string; room: Room | null; error: string | null }>({ slug: "", room: null, error: null });

    const setWorldId = useCallback((id: string) => {
        rememberWorld(id);
        setWorldIdState(id);
    }, []);
    useEffect(() => {
        api.adminWorlds()
            .then((r) => {
                setWorlds(r.worlds);
                setDir(r.dir);
                const id = pickWorld(r);
                if (id && id !== rememberedWorld()) setWorldId(id);
            })
            .catch((e) => setToast({ text: (e as Error).message, kind: "error" }));
        api.library().then(setLib).catch((e: Error) => setLibError(e.message));
        fetchMeshes()
            .then((m) => setMeshes(new Map(m.objects.map((o) => [o.key, o]))))
            .catch((e: Error) => setLibError(e.message));
        api.catalogRooms().then(setRooms).catch((e: Error) => setRoomsError(e.message));
    }, [setWorldId]);

    const load = useCallback(async () => {
        if (!worldId) return;
        try {
            setDetail(await api.adminWorld(worldId));
        } catch (e) {
            setToast({ text: (e as Error).message, kind: "error" });
        }
    }, [worldId]);
    useEffect(() => {
        setDetail(null);
        void load();
        const t = setInterval(() => void load(), 10_000);
        return () => clearInterval(t);
    }, [load]);
    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast((x) => (x === toast ? null : x)), toast.kind === "error" ? 8000 : 4000);
        return () => clearTimeout(t);
    }, [toast]);

    // the room on the stage: the one picked in Rooms, else the busiest, else the first drawn one
    const online = useMemo(() => detail?.players.filter((p) => p.online && p.location) ?? [], [detail]);
    const shown = useMemo(() => {
        if (!rooms?.length) return null;
        if (picked) return rooms.find((r) => r.slug === picked) ?? null;
        const busiest = [...rooms].sort((a, b) => online.filter((p) => p.room === b.slug).length - online.filter((p) => p.room === a.slug).length)[0];
        return (online.some((p) => p.room === busiest.slug) ? busiest : rooms.find((r) => r.hasRoomFile)) ?? rooms[0];
    }, [rooms, picked, online]);
    useEffect(() => {
        if (!shown?.hasRoomFile) return;
        const slug = shown.slug;
        api.room(slug)
            .then((r) => setRoom({ slug, room: r, error: null }))
            .catch((e: Error) => setRoom({ slug, room: null, error: e.message }));
    }, [shown?.slug, shown?.hasRoomFile]);
    const here = useMemo(() => online.filter((p) => p.room === shown?.slug), [online, shown?.slug]);

    const world = worlds?.find((w) => w.id === worldId) ?? null;
    const act: Act = async (label, run) => {
        try {
            const r = await run();
            setToast({ text: r.message ? `${label}: ${r.message}` : `${label}: done`, kind: "notice" });
            await load();
        } catch (e) {
            setToast({ text: `${label}: ${(e as Error).message}`, kind: "error" });
        }
    };
    return { canChange, worlds, dir, worldId, setWorldId, world, detail, load, toast, shownToast: toast ?? lastToast.current, lib, meshes, libError, rooms, roomsError, picked, setPicked, room, shown, online, here, act };
}

/** one console area: the picked room on the stage, the shell's header, and the area's sheet over it */
export function ConsoleArea({ section, con, chrome, onAuthError }: { section: Area; con: Console; chrome: Chrome; onAuthError: (e: unknown) => void }) {
    const { canChange, worlds, dir, worldId, detail, load, toast, shownToast, lib, meshes, libError, rooms, roomsError, shown, online, here, room, act } = con;
    const insets = section === "rooms" ? ROOMS_INSETS : INSETS;
    const body = () => {
        if (NEEDS_WORLD.includes(section)) {
            if (worlds?.length === 0) {
                return (
                    <div className="ov glass center-card" role="status" data-testid="no-worlds">
                        <h3>No game worlds yet</h3>
                        <p>
                            Nothing in <span className="mono">{dir}</span>. Start the game's server to make one. The galleries and rooms still read the game's files.
                        </p>
                    </div>
                );
            }
            if (!detail) {
                return (
                    <div className="ov glass center-card" role="status" data-testid="world-loading">
                        <h3>{worldId ? `Opening ${worldId}` : "Pick a world"}</h3>
                        {worldId && (
                            <div className="progress">
                                <i />
                            </div>
                        )}
                    </div>
                );
            }
            if (section === "overview") return <Overview detail={detail} />;
            if (section === "players") return <Players detail={detail} canChange={canChange} act={act} />;
            return <Operations detail={detail} canChange={canChange} act={act} />;
        }
        if (section === "rooms") return <World rooms={rooms} error={roomsError} lib={lib} online={online} picked={shown?.slug ?? null} onPick={con.setPicked} />;
        if (section === "chain") return <Chain world={worldId} />;
        if (section === "objects") return <Objects lib={lib} meshes={meshes} error={libError} />;
        if (section === "effects") return <Effects />;
        return GAME_AREAS.find((a) => a.id === section)?.render({ chrome, onAuthError }) ?? null;
    };
    return (
        <div className="app console" data-testid="admin" data-section={section} style={{ "--cover-t": `${BAR}px`, "--cover-l": `${insets.left}px`, "--cover-r": `${insets.right}px` } as React.CSSProperties}>
            <section className="stage-wrap">
                <ConsoleStage card={shown} room={shown && room.slug === shown.slug ? room.room : null} lib={lib} meshes={meshes} players={here} insets={insets} error={shown && room.slug === shown.slug ? room.error : null} />
            </section>
            {chrome()}
            <Boundary name="console section" key={section}>
                {body()}
            </Boundary>
            <div className={`toast ${toast ? "on" : ""}`} role={shownToast?.kind === "error" ? "alert" : "status"} aria-live="polite" data-kind={shownToast?.kind} data-testid="toast">
                <span>{shownToast?.text}</span>
            </div>
        </div>
    );
}
