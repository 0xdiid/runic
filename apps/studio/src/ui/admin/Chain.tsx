// The Chain section: the deployed contracts (the game's deployments/*.json), the characters the server's listener
// has seen, and each token's metadata as kit-server composes it (or as the live server answers it).

import { api, type ChainCharacter } from "../../api.ts";
import { Icon } from "../icons.tsx";
import { Card, Empty, Err, Main, short, useFetch } from "./shared.tsx";

export function Chain({ world }: { world: string | null }) {
    const { data, error } = useFetch(() => (world ? api.adminChain(world) : Promise.resolve(null)), [world]);
    return (
        <Main title="Chain" count={data ? `${data.characters.length} characters` : undefined} testid="con-chain">
            {error && <Err>{error}</Err>}
            {!data && !error && <Empty>{world ? "Loading…" : "Pick a world to see its characters."}</Empty>}
            {data && (
                <>
                    <div className="con-cards two">
                        {data.deployments.map((d) => (
                            <Card key={d.chainId} title={`Chain ${d.chainId}`} aside={<span className="mono muted">{d.file}</span>}>
                                <dl className="kv wrap">
                                    {d.contracts.map((c) => (
                                        <Row key={c.name} k={c.name} v={d.explorer ? <a href={`${d.explorer}/address/${c.address}`} target="_blank" rel="noreferrer">{c.address}</a> : c.address} />
                                    ))}
                                    {Object.entries(d.extra).map(([k, v]) => (
                                        <Row key={k} k={k} v={String(v)} muted />
                                    ))}
                                </dl>
                            </Card>
                        ))}
                        {!data.deployments.length && (
                            <Card title="Contracts">
                                <Empty>This game has no deployments/*.json.</Empty>
                            </Card>
                        )}
                    </div>
                    <Card title="Characters" aside={<span className="muted">{data.gameUrl ? `metadata from ${data.gameUrl}` : "metadata composed the way kit-server does (set BUILDER_GAME_URL to ask a live server)"}</span>} wide>
                        {data.characters.length ? (
                            <>
                                <table className="con-table">
                                    <thead>
                                        <tr>
                                            <th>Token</th>
                                            <th>Owner</th>
                                            <th>Account</th>
                                            <th>Name</th>
                                            <th>Status</th>
                                            <th>Item</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.characters.map((c) => (
                                            <tr key={c.tokenId}>
                                                <td className="mono">#{c.tokenId}</td>
                                                <td className="mono" title={c.owner}>
                                                    {short(c.owner)}
                                                </td>
                                                <td>{c.account ?? <span className="muted">unplayed</span>}</td>
                                                <td>{c.live?.name ?? c.name}</td>
                                                <td>
                                                    <span className={`pill ${c.status === "Banned" ? "retired" : "live"}`}>
                                                        <span className="dot" />
                                                        {c.status}
                                                    </span>
                                                </td>
                                                <td className="mono">{c.item ?? "default"}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                                <div className="con-grid">
                                    {data.characters.map((c) => (
                                        <Token key={c.tokenId} c={c} />
                                    ))}
                                </div>
                            </>
                        ) : (
                            <Empty>No character tokens seen yet. The listener fills the characters table from CharacterToken transfers.</Empty>
                        )}
                    </Card>
                </>
            )}
        </Main>
    );
}

function Row({ k, v, muted = false }: { k: string; v: React.ReactNode; muted?: boolean }) {
    return (
        <>
            <dt>{k}</dt>
            <dd className={`mono${muted ? " muted" : ""}`}>{v}</dd>
        </>
    );
}

function Token({ c }: { c: ChainCharacter }) {
    const image = c.live?.image ?? c.image;
    const model = c.live?.animation_url ?? c.model;
    const attributes = c.live?.attributes ?? [{ trait_type: "Status", value: c.status }];
    return (
        <div className="card">
            <span className="thumb pic">{image ? <img src={image} alt={c.name} loading="lazy" /> : <span className="muted">no art</span>}</span>
            <span className="meta">
                <span className="nm">
                    {c.live?.name ?? c.name} <span className="muted">#{c.tokenId}</span>
                </span>
                <span className="con-pills">
                    {attributes.map((a) => (
                        <span key={a.trait_type} className="pill draft">
                            {a.trait_type}: {String(a.value)}
                        </span>
                    ))}
                </span>
                {model && (
                    <a className="sub" href={model} target="_blank" rel="noreferrer">
                        model <Icon.external />
                    </a>
                )}
            </span>
        </div>
    );
}
