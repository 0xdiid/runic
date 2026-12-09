// The room switcher (the Rooms area's second row): every room with its chain-derived status, and "New room" (slug, name, size).

import { useEffect, useRef, useState } from "react";

import { api, type RoomSummary } from "../api.ts";
import { NEW_ROOM_SIZE, SLUG_RE } from "../model/room.ts";

export const badgeWord = (b: string): string => (b === "edited" ? "Live + edits" : b[0].toUpperCase() + b.slice(1));

export function RoomMenu({ rooms, current, anchor, onClose, onOpen, onNew }: { rooms: RoomSummary[]; current: string; anchor: DOMRect; onClose: () => void; onOpen: (slug: string) => void; onNew: () => void }) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest?.("[data-testid=room-switch]") && onClose();
        const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
        window.addEventListener("pointerdown", away);
        window.addEventListener("keydown", esc);
        ref.current?.querySelector<HTMLButtonElement>("button")?.focus();
        return () => {
            window.removeEventListener("pointerdown", away);
            window.removeEventListener("keydown", esc);
        };
    }, [onClose]);
    return (
        <div ref={ref} className="pop" role="menu" style={{ left: Math.max(8, anchor.left), top: anchor.bottom + 6 }} data-testid="room-menu">
            {rooms.map((r) => {
                const b = r.status.state;
                return (
                    <button key={r.slug} className="opt" role="menuitem" aria-current={r.slug === current} onClick={() => onOpen(r.slug)} data-slug={r.slug}>
                        <span>
                            <span className="n">{r.name}</span>
                            <br />
                            <span className="s">
                                {r.size.w} × {r.size.h} · {r.placements} objects
                            </span>
                        </span>
                        <span className={`pill ${b}`} data-testid="room-badge">
                            <span className="dot" />
                            {badgeWord(b)}
                        </span>
                    </button>
                );
            })}
            <hr />
            <button className="opt" role="menuitem" onClick={onNew} data-testid="new-room">
                <span>
                    <span className="n">New room</span>
                    <br />
                    <span className="s">Start empty, then build or describe it</span>
                </span>
            </button>
        </div>
    );
}

export function NewRoomDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (slug: string) => void }) {
    const [name, setName] = useState("");
    const [slug, setSlug] = useState("");
    const [touched, setTouched] = useState(false);
    const [err, setErr] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const s = touched ? slug : name.toLowerCase().replace(/^the\s+/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32);
    const ok = SLUG_RE.test(s) && name.trim().length > 0;
    const create = async () => {
        if (!ok || busy) return;
        setBusy(true);
        try {
            await api.create({ slug: s, name: name.trim(), w: NEW_ROOM_SIZE, h: NEW_ROOM_SIZE });
            onCreated(s);
        } catch (e) {
            setErr((e as Error).message);
            setBusy(false);
        }
    };
    return (
        <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
            <form
                className="dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="nr-title"
                onSubmit={(e) => {
                    e.preventDefault();
                    void create();
                }}
                onKeyDown={(e) => e.key === "Escape" && onClose()}
            >
                <span className="h-label">New room</span>
                <h3 id="nr-title">Start a room</h3>
                <p className="muted" style={{ margin: "2px 0 0" }}>
                    It starts as a draft only admins can see. It joins the world when you publish it.
                </p>
                <div className="field">
                    <label htmlFor="nr-name">Name</label>
                    <input id="nr-name" className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="The Forest Clearing" data-testid="new-name" />
                </div>
                <div className="field">
                    <label htmlFor="nr-slug">
                        Short name <span className="muted">in links and files</span>
                    </label>
                    <input
                        id="nr-slug"
                        className="input mono"
                        value={s}
                        onChange={(e) => {
                            setTouched(true);
                            setSlug(e.target.value);
                        }}
                        placeholder="forest-clearing"
                        data-testid="new-slug"
                    />
                </div>
                <p className="muted" style={{ margin: 0 }} data-testid="new-size-note">
                    It starts {NEW_ROOM_SIZE} x {NEW_ROOM_SIZE} and grows as you build: paint or place past an edge and the room extends. A chapel stays small; a forest can reach 64 x 64.
                </p>
                {err && <div className="note error">{err}</div>}
                <div className="actions">
                    <button type="button" className="btn" onClick={onClose}>
                        Cancel
                    </button>
                    <button type="submit" className="btn go" disabled={!ok || busy} data-testid="new-create">
                        {busy ? "Creating…" : "Create room"}
                    </button>
                </div>
            </form>
        </div>
    );
}
