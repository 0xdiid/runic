// The Effects gallery: the client's particle presets with their parameters as cards, the per-draw effect codes,
// the period classes and glow palette, and the named fx looks, all read from apps/client/render/vfx by the service.

import { useState } from "react";

import { api } from "../../api.ts";
import { Card, Empty, Err, Main, matches, Search, useFetch } from "./shared.tsx";

const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
const show = (v: unknown): string => (Array.isArray(v) ? v.map((x) => (typeof x === "number" && x > 0xff ? hex(x) : show(x))).join(", ") : v && typeof v === "object" ? Object.entries(v).map(([k, x]) => `${k} ${show(x)}`).join(" · ") : String(v));

export function Effects() {
    const { data, error } = useFetch(() => api.catalogEffects(), []);
    const [q, setQ] = useState("");
    const presets = Object.entries(data?.particles ?? {}).filter(([k, v]) => matches(q, k, JSON.stringify(v)));
    return (
        <Main title="Effects" count={data ? `${presets.length} presets` : undefined} testid="con-effects" head={<Search value={q} onChange={setQ} placeholder="Search presets" />}>
            {error && <Err>{error}</Err>}
            {!data && !error && <Empty>Loading the effects…</Empty>}
            {data && !Object.keys(data.particles).length && <Empty>No particle presets found (apps/client/render/vfx/particles/presets.ts).</Empty>}
            <div className="con-grid wide">
                {presets.map(([name, p]) => (
                    <div key={name} className="card text" data-testid={`preset-${name}`}>
                        <span className="meta">
                            <span className="nm">
                                {name}
                                {Array.isArray(p.color) && (
                                    <span className="swatches inline">
                                        {(p.color as number[]).map((c) => (
                                            <span key={c} className="swatch" style={{ background: hex(c) }} title={hex(c)} />
                                        ))}
                                    </span>
                                )}
                            </span>
                        </span>
                        <dl className="kv wrap small">
                            {Object.entries(p).map(([k, v]) => (
                                <Row key={k} k={k} v={v} />
                            ))}
                        </dl>
                    </div>
                ))}
            </div>
            {data && (
                <div className="con-cards two">
                    <Card title="Effect codes">
                        <dl className="kv wrap">
                            {Object.entries(data.effects).map(([name, code]) => (
                                <Row key={name} k={name} v={code} />
                            ))}
                        </dl>
                        <p className="fine muted">Periods (s): {data.periods.join(", ") || "none"}</p>
                        <div className="swatches">
                            {data.palette.map((c, i) => (
                                <span key={i} className="swatch big" style={{ background: hex(c) }} title={`${i}: ${hex(c)}`} />
                            ))}
                        </div>
                    </Card>
                    <Card title="Fx looks">
                        {Object.keys(data.looks).length ? (
                            Object.entries(data.looks).map(([name, look]) => (
                                <details key={name} className="con-fold" open>
                                    <summary>{name}</summary>
                                    <dl className="kv wrap small">
                                        {Object.entries(look as Record<string, unknown>).map(([k, v]) => (
                                            <Row key={k} k={k} v={v} />
                                        ))}
                                    </dl>
                                </details>
                            ))
                        ) : (
                            <Empty>No looks in packages/world-authoring/src/fx.ts.</Empty>
                        )}
                    </Card>
                </div>
            )}
        </Main>
    );
}

function Row({ k, v }: { k: string; v: unknown }) {
    return (
        <>
            <dt>{k}</dt>
            <dd className="mono">{show(v)}</dd>
        </>
    );
}
