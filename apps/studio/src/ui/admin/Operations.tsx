// The Operations section: the pack upgrade button, an announcement to everyone in the world, the operator log, the
// world's epochs and queued pack upgrades, and the tail of the service's own log.

import { useState } from "react";

import { api, type OperatorEntry, type WorldDetail } from "../../api.ts";
import type { Act } from "./Players.tsx";
import { Card, Empty, Err, Main, useFetch } from "./shared.tsx";

function describe(e: OperatorEntry): string {
    if (!e.action) return "unreadable record";
    const { kind, target, ...rest } = e.action;
    const extra = Object.entries(rest)
        .map(([k, v]) => `${k} ${v}`)
        .join(", ");
    return `${kind} ${target ?? ""}${extra ? ` (${extra})` : ""}`;
}

const taken = (tick: number | null) =>
    tick === null ? (
        <span className="pill review">
            <span className="dot" />
            queued
        </span>
    ) : (
        <span className="muted">taken at tick {tick.toLocaleString()}</span>
    );

export function Operations({ detail, canChange, act }: { detail: WorldDetail; canChange: boolean; act: Act }) {
    const ops = useFetch(() => api.adminOps(detail.id), [detail.id, detail.log.length, detail.tick]);
    const [text, setText] = useState("");
    const announce = () =>
        confirm(`Show "${text.trim()}" to everyone in ${detail.id}?`) &&
        void act("announce", () => api.adminAction(detail.id, { action: "announce", account: "world", args: { text } }).then((r) => (setText(""), r)));
    const upgrade = () => confirm(`Queue an upgrade of ${detail.id} to ${ops.data?.pack ?? "the built pack"}? The running world switches on its next tick.`) && void act("upgrade", () => api.adminAction(detail.id, { action: "upgrade", account: "world" }).then((r) => (ops.reload(), r)));
    return (
        <Main
            title="Operations"
            count={detail.id}
            testid="con-operations"
            aside={
                canChange ? (
                    <button className="btn go" onClick={upgrade} data-testid="upgrade-pack">
                        Upgrade to the built pack
                    </button>
                ) : undefined
            }
        >
            {canChange && (
                <p className="fine muted">
                    Runs <code>kit-server operator upgrade {ops.data?.pack ?? "<the built pack>"}</code>: stores the bundle and queues the switch. Build it first (<code>corepack yarn build-pack</code> with RUNIC_GAME set).
                </p>
            )}
            {canChange && (
                <form
                    className="row-actions"
                    onSubmit={(e) => {
                        e.preventDefault();
                        announce();
                    }}
                >
                    <input className="input grow" placeholder="A game message to everyone in the world" maxLength={200} value={text} onChange={(e) => setText(e.target.value)} aria-label="Announcement" />
                    <button className="btn solid" disabled={!text.trim()} data-testid="announce">
                        Announce
                    </button>
                </form>
            )}
            {ops.error && <Err>{ops.error}</Err>}
            <div className="con-cards two">
                <Card title="Operator log" aside={<span className="muted tnum">{detail.log.length}</span>}>
                    {detail.log.length ? (
                        <table className="con-table">
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>By</th>
                                    <th>Action</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {detail.log.map((e) => (
                                    <tr key={e.id}>
                                        <td className="mono">{e.id}</td>
                                        <td>{e.operator ?? "?"}</td>
                                        <td>{describe(e)}</td>
                                        <td>{taken(e.takenTick)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : (
                        <Empty>No operator actions yet.</Empty>
                    )}
                </Card>
                <Card title="Epochs" aside={<span className="muted tnum">{ops.data?.epochs.length ?? ""}</span>}>
                    {ops.data && !ops.data.epochs.length ? (
                        <Empty>No epochs recorded.</Empty>
                    ) : (
                        <table className="con-table">
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Start tick</th>
                                    <th>Reason</th>
                                    <th>Pack</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(ops.data?.epochs ?? []).map((e) => (
                                    <tr key={e.id}>
                                        <td className="mono">{e.id}</td>
                                        <td className="mono">{e.startTick.toLocaleString()}</td>
                                        <td>{e.reason}</td>
                                        <td className="mono" title={e.pack}>
                                            {e.pack.slice(0, 12)}…
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </Card>
                <Card title="Pack upgrades" aside={<span className="muted tnum">{ops.data?.upgrades.length ?? ""}</span>}>
                    {ops.data && !ops.data.upgrades.length ? (
                        <Empty>No upgrades queued yet.</Empty>
                    ) : (
                        <table className="con-table">
                            <thead>
                                <tr>
                                    <th>#</th>
                                    <th>Pack</th>
                                    <th>Status</th>
                                </tr>
                            </thead>
                            <tbody>
                                {(ops.data?.upgrades ?? []).map((u) => (
                                    <tr key={u.id}>
                                        <td className="mono">{u.id}</td>
                                        <td className="mono" title={u.pack}>
                                            {u.pack.slice(0, 12)}…
                                        </td>
                                        <td>{taken(u.takenTick)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    )}
                </Card>
                <Card title="Service log" aside={<span className="muted">the last {ops.data?.log.length ?? 0} lines, newest first</span>}>
                    {ops.data && !ops.data.log.length ? (
                        <Empty>Nothing logged since the service started.</Empty>
                    ) : (
                        <pre className="con-log">
                            {(ops.data?.log ?? []).map((l) => {
                                const { t, msg, ...rest } = l;
                                return `${t?.slice(11, 19) ?? ""} ${msg ?? ""} ${Object.keys(rest).length ? JSON.stringify(rest) : ""}\n`;
                            })}
                        </pre>
                    )}
                </Card>
            </div>
        </Main>
    );
}
