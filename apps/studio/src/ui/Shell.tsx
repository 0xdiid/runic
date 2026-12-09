// The one shell every area of the studio sits in: the world pill at the left (with the world menu), the areas as a
// single segmented control in the middle, and at the right the area's own actions, the account and the theme.
// An area renders the header through the `chrome` function the app hands it, adding
// its second row (the editor's room switch and Build / Play / Publish) and its actions (undo, save, try in game).
// Routes are `#/<area>[...]`, with `#/rooms/<slug>[/play|/publish]` for a room in the editor; the game's own areas
// (game.ts) follow the studio's.

import { useEffect, useRef, type ReactNode } from "react";

import { areas as GAME_AREAS } from "@game/studio";
import type { Session, WorldSummary } from "../api.ts";
import { colourFor } from "../state/live.ts";
import { Icon } from "./icons.tsx";

export { GAME_AREAS };
export const AREAS: ReadonlyArray<readonly [string, string]> = [
    ["overview", "Overview"],
    ["players", "Players"],
    ["rooms", "Rooms"],
    ["chain", "Chain"],
    ["operations", "Operations"],
    ["objects", "Objects"],
    ["effects", "Effects"],
    ...GAME_AREAS.map((a) => [a.id, a.label] as const),
];
export type Area = string;
const AREA_IDS = AREAS.map(([id]) => id);

export type Mode = "build" | "play" | "publish";
export type Route = { area: Area; slug?: string; mode?: Mode };

/** the route in the hash; anything else is the overview */
export function routeFromHash(): Route {
    const h = location.hash;
    let m: RegExpExecArray | null;
    if ((m = /^#\/rooms\/([a-z0-9-]+)(?:\/(play|publish))?/.exec(h))) return { area: "rooms", slug: m[1], mode: (m[2] as Mode | undefined) ?? "build" };
    if ((m = /^#\/([a-z]+)/.exec(h)) && AREA_IDS.includes(m[1])) return { area: m[1] };
    return redirect("#/overview");
}
function redirect(to: string): Route {
    history.replaceState(null, "", to);
    return routeFromHash();
}
export const hashFor = (area: Area, rest = ""): string => `#/${area}${rest}`;

const WORLD_KEY = "studio-world";
export function rememberWorld(id: string): void {
    try {
        localStorage.setItem(WORLD_KEY, id);
    } catch {
        /* private mode */
    }
}
export function rememberedWorld(): string | null {
    try {
        return localStorage.getItem(WORLD_KEY);
    } catch {
        return null;
    }
}

/** The remembered world when it still exists, else the game's default gamemode, else the first. */
export function pickWorld(r: { defaultWorld: string | null; worlds: { id: string }[] }): string | null {
    const ids = r.worlds.map((w) => w.id);
    return [rememberedWorld(), r.defaultWorld].find((id) => id && ids.includes(id)) ?? ids[0] ?? null;
}

export type Chrome = (parts?: { sub?: ReactNode; actions?: ReactNode }) => ReactNode;

export type HeaderProps = {
    area: Area;
    session: Session;
    canChange: boolean;
    worlds: WorldSummary[] | null;
    world: WorldSummary | null;
    menu: DOMRect | null;
    onMenu: (r: DOMRect | null) => void;
    account: DOMRect | null;
    onAccount: (r: DOMRect | null) => void;
    onTheme: () => void;
    sub?: ReactNode;
    actions?: ReactNode;
};

/** the top bar; `sub` is the editor's second row, `actions` the area's buttons before the account */
export function Header({ area, session, canChange, world, menu, onMenu, account, onAccount, onTheme, sub, actions }: HeaderProps) {
    return (
        <header className="top" data-sub={sub ? "on" : "off"}>
            <div className="tb tb-room float">
                <div className="mark" aria-hidden="true">
                    <Icon.mark />
                </div>
                <button className="btn room-switch" aria-haspopup="menu" aria-expanded={!!menu} onClick={(e) => onMenu(menu ? null : e.currentTarget.getBoundingClientRect())} data-testid="world-switch" title="Pick a world">
                    <span className="rname">{world?.id ?? __GAME_TITLE__}</span>
                    {world && (
                        <span className={`pill ${world.server.up ? "live" : "retired"}`} data-testid="world-status" title={world.server.up ? "kit-server is answering" : "no status from kit-server in 15 s"}>
                            <span className="dot" />
                            <span>{world.server.up ? `${world.server.online} online` : "Down"}</span>
                        </span>
                    )}
                    <Icon.chevron />
                </button>
            </div>
            <nav className="modes areas float" aria-label="Area">
                {AREAS.map(([id, label]) => (
                    <a key={id} href={hashFor(id)} aria-current={area === id ? "page" : undefined} data-testid={`area-${id}`}>
                        {label}
                    </a>
                ))}
            </nav>
            <div className="tb tb-right float">
                {actions}
                {actions ? <span className="divider hide-sm" /> : null}
                <div className="presence">
                    <button className="avatar" style={{ background: colourFor(session.address), color: "#10131a" }} onClick={(e) => onAccount(account ? null : e.currentTarget.getBoundingClientRect())} aria-label={`${session.label} (you)`} data-testid="account" title={canChange ? session.label : `${session.label} (read only)`}>
                        {session.label.replace(/^#/, "").slice(0, 1).toUpperCase()}
                    </button>
                </div>
                {!canChange && <span className="save">read only</span>}
                <button className="btn icon" onClick={onTheme} title="Light / dark" aria-label="Switch between light and dark" data-testid="theme">
                    <Icon.theme />
                </button>
            </div>
            {sub && (
                <div className="subbar float" data-testid="subbar">
                    {sub}
                </div>
            )}
        </header>
    );
}

/** the world menu under the pill: the game's worlds */
export function WorldMenu({ worlds, current, anchor, onClose, onOpen }: { worlds: WorldSummary[]; current: string | null; anchor: DOMRect; onClose: () => void; onOpen: (id: string) => void }) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.("[data-testid=world-switch]") && onClose();
        const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("pointerdown", away);
        window.addEventListener("keydown", esc);
        ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
        return () => {
            window.removeEventListener("pointerdown", away);
            window.removeEventListener("keydown", esc);
        };
    }, [onClose]);
    const row = (w: WorldSummary) => (
        <button key={w.id} className="opt" role="menuitem" aria-current={w.id === current} onClick={() => onOpen(w.id)} data-world={w.id}>
            <span>
                <span className="n">{w.id}</span>
                <br />
                <span className="s">{w.accounts} accounts</span>
            </span>
            <span className={`pill ${w.server.up ? "live" : "retired"}`}>
                <span className="dot" />
                {w.server.up ? `${w.server.online} online` : "down"}
            </span>
        </button>
    );
    return (
        <div ref={ref} className="pop" role="menu" style={{ left: Math.max(8, anchor.left), top: anchor.bottom + 6 }} data-testid="world-menu">
            {worlds.map(row)}
            {!worlds.length && (
                <div className="opt muted" role="presentation">
                    No game worlds yet
                </div>
            )}
        </div>
    );
}

/** the tab's title: the area, or what the area says */
export function useTitle(text: string | null): void {
    useEffect(() => {
        document.title = text ? `${text} · ${__GAME_TITLE__} studio` : `${__GAME_TITLE__} studio`;
    }, [text]);
}
