// The Players section: every account with where it is, what it has done and its sanctions, in the main sheet;
// pick one and the side card has what the game reads out of the save (time per room, its own details) over the
// save and sanction tools.

import { Fragment, useEffect, useMemo, useState } from "react";

import { api, type PlayerRow, type SaveFacts, type WorldDetail } from "../../api.ts";
import { Bars, left, Main, playtime, Search, short, Side, when } from "./shared.tsx";

const RANKS = ["player", "moderator", "admin", "developer"];
export type Act = (label: string, run: () => Promise<{ message?: string }>) => Promise<void>;
const SHOW = [["all", "Everyone"], ["online", "Online"], ["sanctioned", "Muted or banned"]] as const;

export function Players({ detail, canChange, act }: { detail: WorldDetail; canChange: boolean; act: Act }) {
    const [selected, setSelected] = useState<string | null>(null);
    const [filter, setFilter] = useState("");
    const [show, setShow] = useState<(typeof SHOW)[number][0]>("all");

    const players = useMemo(() => {
        const q = filter.trim().toLowerCase();
        const all = detail.players.filter((p) => (show === "online" ? p.online : show === "sanctioned" ? p.mutedUntil !== null || p.bannedUntil !== null : true));
        return q ? all.filter((p) => [p.name, p.account, p.signInWallet, p.chainAddress, p.room, ...Object.values(p.columns).map((v) => (v === null ? null : String(v)))].some((v) => v?.toLowerCase().includes(q))) : all;
    }, [detail, filter, show]);
    const player = detail.players.find((p) => p.key === selected) ?? null;
    const columns = useMemo(() => [...new Set(detail.players.flatMap((p) => Object.keys(p.columns)))], [detail]);
    useEffect(() => {
        const esc = (e: KeyboardEvent) => e.key === "Escape" && !(e.target as HTMLElement).matches?.("input, select, textarea") && setSelected(null);
        window.addEventListener("keydown", esc);
        return () => window.removeEventListener("keydown", esc);
    }, []);

    return (
        <>
            <Main
                title="Players"
                count={`${players.length}${players.length !== detail.players.length ? ` of ${detail.players.length}` : ""}`}
                testid="con-players"
                head={
                    <>
                        <Search value={filter} onChange={setFilter} placeholder="Search name, room or wallet" />
                        <div className="seg three" role="group" aria-label="Show players">
                            {SHOW.map(([k, name]) => (
                                <button key={k} aria-pressed={show === k} onClick={() => setShow(k)}>
                                    {name}
                                </button>
                            ))}
                        </div>
                    </>
                }
            >
                <table className="con-table rows" data-testid="players-table">
                    <thead>
                        <tr>
                            <th>Name</th>
                            <th>Rank</th>
                            <th>Room</th>
                            <th>Favourite</th>
                            <th>Played</th>
                            {columns.map((c) => (
                                <th key={c}>{c}</th>
                            ))}
                            <th>Wallet</th>
                            <th>Joined</th>
                            <th>Last seen</th>
                        </tr>
                    </thead>
                    <tbody>
                        {players.map((p) => (
                            <tr key={p.key} aria-selected={p.key === selected} onClick={() => setSelected(p.key)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setSelected(p.key)}>
                                <td>
                                    <span className={`pill ${p.online ? "live" : "draft"}`}>
                                        <span className="dot" />
                                        {p.name}
                                    </span>
                                    {p.name.toLowerCase() !== p.account && <span className="muted"> {p.account}</span>}
                                    {p.bannedUntil !== null && <span className="pill retired">banned</span>}
                                    {p.mutedUntil !== null && <span className="pill review">muted</span>}
                                </td>
                                <td>{p.rank === "player" ? <span className="muted">player</span> : <span className="pill prop">{p.rank}</span>}</td>
                                <td>{p.room ?? <span className="muted">{p.location ? "off the map" : "no save"}</span>}</td>
                                <td>{p.favouriteRoom ?? <span className="muted">–</span>}</td>
                                <td className="tnum">{p.playSeconds ? playtime(p.playSeconds) : <span className="muted">–</span>}</td>
                                {columns.map((c) => (
                                    <td key={c}>{p.columns[c] ?? <span className="muted">–</span>}</td>
                                ))}
                                <td className="mono" title={p.chainAddress ?? undefined}>
                                    {p.chainAddress ? short(p.chainAddress) : p.signInWallet ? "none yet" : <span className="muted">guest</span>}
                                </td>
                                <td>{when(p.createdAt)}</td>
                                <td>{p.online ? "now" : when(p.updatedAt)}</td>
                            </tr>
                        ))}
                        {players.length === 0 && (
                            <tr>
                                <td colSpan={8 + columns.length} className="muted">
                                    {filter || show !== "all" ? "No player matches." : "No accounts yet."}
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </Main>
            <Side title="Player" onClose={() => setSelected(null)} testid="con-player">
                {player && <PlayerPanel key={player.key} world={detail.id} worldTick={detail.tick} tickMs={detail.tickMs} player={player} canChange={canChange} act={act} />}
            </Side>
        </>
    );
}

function PlayerPanel({ world, worldTick, tickMs, player, canChange, act }: { world: string; worldTick: number; tickMs: number; player: PlayerRow; canChange: boolean; act: Act }) {
    const [save, setSave] = useState<{ save: unknown; history: number[]; facts: SaveFacts | null } | null>(null);
    const [length, setLength] = useState("0");
    const [newName, setNewName] = useState("");
    const [item, setItem] = useState("");
    const [quantity, setQuantity] = useState("1");
    const [tick, setTick] = useState("");

    useEffect(() => {
        api.adminSave(world, player.key)
            .then((s) => {
                setSave(s);
                setTick(String(s.history[0] ?? ""));
            })
            .catch(() => setSave({ save: null, history: [], facts: null }));
    }, [world, player.key]);

    const ticks = (ms: number) => String(Math.max(1, Math.round(ms / (tickMs || 600))));
    const lengths = [
        ["0", "until lifted"],
        [ticks(3_600_000), "1 hour"],
        [ticks(86_400_000), "1 day"],
        [ticks(7 * 86_400_000), "7 days"],
    ];
    const run = (action: string, args: Record<string, unknown> = {}) => act(`${action} ${player.account}`, () => api.adminAction(world, { action, account: player.account, args }));
    const facts = save?.facts ?? null;
    const rooms = facts ? [...new Set([...Object.keys(facts.time), ...Object.keys(facts.visits)])] : [];

    return (
        <div data-testid="player-panel">
            <h3 className="ttl">{player.name}</h3>
            <div className="ttl-sub">
                <span className={`pill ${player.online ? "live" : "draft"}`}>
                    <span className="dot" />
                    {player.online ? "online" : "offline"}
                </span>
                {player.mutedUntil !== null && <span className="pill review">muted {left(player.mutedUntil, worldTick, tickMs)}</span>}
                {player.bannedUntil !== null && <span className="pill retired">banned {left(player.bannedUntil, worldTick, tickMs)}</span>}
            </div>
            <dl className="kv wrap">
                <dt>Account</dt>
                <dd className="mono">
                    {player.account} ({player.key})
                </dd>
                <dt>Signs in with</dt>
                <dd className="mono">{player.signInWallet ?? "guest, no wallet"}</dd>
                <dt>Character wallet</dt>
                <dd className="mono">{player.chainAddress ?? "none yet"}</dd>
                <dt>Location</dt>
                <dd>
                    {player.location ? `${player.location.x}, ${player.location.y} (level ${player.location.level})` : "no save"}
                    {player.room && (
                        <>
                            {" "}
                            in <a href={`#/rooms/${player.room}`}>{player.room}</a>
                        </>
                    )}
                </dd>
                {Object.entries(player.columns).map(([k, v]) => (
                    <Fragment key={k}>
                        <dt>{k}</dt>
                        <dd>{v ?? "–"}</dd>
                    </Fragment>
                ))}
                <dt>Hitpoints</dt>
                <dd>{player.hitpoints ?? "?"}</dd>
            </dl>
            <div className="field">
                <label htmlFor="player-rank">Rank</label>
                <select id="player-rank" className="input" value={player.rank} disabled={!canChange} onChange={(e) => void act(`rank ${player.account}`, () => api.adminRank(world, player.account, e.target.value).then(() => ({ message: `${e.target.value} from their next sign-in` })))}>
                    {RANKS.map((r) => (
                        <option key={r}>{r}</option>
                    ))}
                </select>
            </div>

            <div className="field">
                <div className="lab">Time per room</div>
                <Bars rows={rooms.map((r) => ({ label: r, value: facts?.time[r] ?? 0, hint: `${facts?.visits[r] ?? 0} visits` })).sort((a, b) => b.value - a.value)} format={playtime} empty={facts ? "No room time recorded yet." : save ? "No save." : "loading…"} />
            </div>
            {facts && facts.details.length > 0 && (
                <dl className="kv wrap">
                    {facts.details.map(([k, v]) => (
                        <Fragment key={k}>
                            <dt>{k}</dt>
                            <dd className="con-note">{v}</dd>
                        </Fragment>
                    ))}
                </dl>
            )}

            {canChange && (
                <div className="field con-actions" data-testid="player-actions">
                    <div className="lab">Actions</div>
                    <div className="row-actions">
                        <button className="btn solid" onClick={() => void run("kick")}>
                            Kick
                        </button>
                        <select className="input auto" value={length} onChange={(e) => setLength(e.target.value)} aria-label="Mute or ban length">
                            {lengths.map(([v, l]) => (
                                <option key={v} value={v}>
                                    {l}
                                </option>
                            ))}
                        </select>
                        <button className="btn solid" onClick={() => void run("mute", { ticks: length })}>
                            Mute
                        </button>
                        <button className="btn solid" onClick={() => void run("unmute")}>
                            Unmute
                        </button>
                        <button className="btn danger" onClick={() => confirm(`Ban ${player.account}?`) && void run("ban", { ticks: length })}>
                            Ban
                        </button>
                    </div>
                    <form
                        className="row-actions"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void run("rename", { name: newName });
                        }}
                    >
                        <input className="input grow" placeholder="New name" maxLength={12} value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="New name" />
                        <button className="btn solid" disabled={!newName.trim()}>
                            Rename
                        </button>
                    </form>
                    <form
                        className="row-actions"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void run("restore", { item, quantity });
                        }}
                    >
                        <input className="input grow" placeholder="Item id" inputMode="numeric" value={item} onChange={(e) => setItem(e.target.value)} aria-label="Item id" />
                        <input className="input qty" placeholder="Qty" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} aria-label="Quantity" />
                        <button className="btn solid" disabled={!item}>
                            Restore to bank
                        </button>
                    </form>
                    <form
                        className="row-actions"
                        onSubmit={(e) => {
                            e.preventDefault();
                            if (confirm(`Roll ${player.account} back to their save at tick ${tick}? They must be offline.`)) void run("rollback", { tick });
                        }}
                    >
                        <select className="input grow" value={tick} onChange={(e) => setTick(e.target.value)} disabled={!save?.history.length} aria-label="Rollback tick">
                            {save?.history.map((t) => (
                                <option key={t} value={t}>
                                    tick {t.toLocaleString()}
                                </option>
                            ))}
                            {!save?.history.length && <option value="">no save history</option>}
                        </select>
                        <button className="btn solid" disabled={!tick}>
                            Roll back
                        </button>
                    </form>
                    <div className="row-actions">
                        <button className="btn danger" onClick={() => prompt(`Erasing destroys ${player.account}'s journal key for good. Type the account name to confirm.`) === player.account && void run("erase")}>
                            Erase journal key
                        </button>
                    </div>
                </div>
            )}

            <details className="con-fold">
                <summary>Save JSON</summary>
                <pre className="con-log">{save ? JSON.stringify(save.save, null, 2) : "loading…"}</pre>
            </details>
        </div>
    );
}
