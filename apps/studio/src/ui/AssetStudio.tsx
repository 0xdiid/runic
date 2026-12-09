// The asset studio (spec §7.3 flow 4, W4): a "New object" request in a modal. While it runs, the steps; then
// the three variants turning LIVE in the editor's own renderer (render/thumbs.ts, from the meshes the
// proposal carries; drag the big one to turn it), the checks, the server's review renders (also the fallback
// when WebGL is unavailable), a name, and Add to library / Try again / Discard. Added objects join the
// library under their set, armed for placing.

import { useEffect, useMemo, useRef, useState } from "react";

import { secs, usd, type ProposalObject } from "../ai/client.ts";
import { meshEntryOf } from "../model/ghosts.ts";
import { categoryLabel } from "../model/library.ts";
import type { Describe } from "../state/useDescribe.ts";
import { Boundary } from "./Boundary.tsx";
import { ErrorCard, Elapsed, Steps } from "./DescribeBar.tsx";
import { Icon } from "./icons.tsx";
import { Turntable } from "./Turntable.tsx";

const heightOf = (o: ProposalObject): number => Math.max(0, ...o.mesh.vertices.map((v) => -v[1])) / 128;

export function AssetStudio({ describe }: { describe: Describe }) {
    const gen = describe.gen!;
    const p = gen.proposal;
    const objects = p?.objects ?? [];
    const [variant, setVariant] = useState<string>("A");
    const chosen = objects.find((o) => o.variant === variant) ?? objects[0];
    const [name, setName] = useState("");
    const [webgl, setWebgl] = useState(true);
    const nameRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (chosen) setName(chosen.name);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [p?.id]);
    useEffect(() => {
        try {
            const c = document.createElement("canvas");
            setWebgl(!!(c.getContext("webgl2") ?? c.getContext("webgl")));
        } catch {
            setWebgl(false);
        }
    }, []);
    // each variant its own model in the shared renderer (keys differ, so their cached geometry does too)
    const entries = useMemo(() => new Map(objects.map((o) => [o.variant, meshEntryOf(o, `${o.key}@${p!.id}:${o.variant}`)])), [objects, p]);
    const running = gen.phase === "running";
    const accepting = gen.phase === "accepting";
    const reviewed = gen.steps.some((s) => s.step === "review");

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            describe.close();
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [describe]);

    return (
        <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && describe.close()}>
            <div className="modal studio" role="dialog" aria-modal="true" aria-labelledby="studio-title" data-testid="studio" data-phase={gen.phase}>
                <div className="viewer">
                    {chosen && entries.get(chosen.variant) && webgl ? (
                        <Boundary name="studio turntable">
                            <Turntable key={chosen.variant} entry={entries.get(chosen.variant)} width={512} height={512} always draggable label={`${chosen.name}, variant ${chosen.variant}: drag to turn`} />
                        </Boundary>
                    ) : chosen ? (
                        <img className="fallback" src={chosen.renders[0]} alt={`${chosen.name}, variant ${chosen.variant}`} />
                    ) : (
                        <div className="gen-shimmer" aria-hidden="true">
                            <div className="box" />
                            <span>{[...gen.steps].reverse().find((s) => s.state === "run")?.label ?? "Sending the request"}…</span>
                        </div>
                    )}
                    <div className="vlabel">
                        <span className="model-chip">
                            {gen.provider === "fake" ? "demo · " : ""}
                            {gen.model ?? describe.status?.models.asset ?? ""}
                        </span>
                        <Elapsed gen={gen} />
                        <span>{chosen ? "drag to turn" : running ? "generating" : ""}</span>
                    </div>
                    {objects.length > 0 && (
                        <div className="variants" role="radiogroup" aria-label="Variants">
                            {objects.map((o) => (
                                <button
                                    key={o.variant}
                                    className="variant"
                                    role="radio"
                                    aria-checked={o.variant === chosen?.variant}
                                    aria-pressed={o.variant === chosen?.variant}
                                    onClick={() => setVariant(o.variant)}
                                    data-testid={`variant-${o.variant}`}
                                >
                                    {webgl ? <Turntable entry={entries.get(o.variant)} width={240} height={180} always label={`Variant ${o.variant}`} /> : <img src={o.renders[0]} alt={`Variant ${o.variant}`} />}
                                    <span>
                                        {o.variant} · {o.triangles} ▲
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}
                </div>
                <div className="side">
                    <div className="side-head">
                        <span className="h-label">New object</span>
                        <button className="btn icon xs" onClick={() => describe.close()} aria-label={running ? "Cancel" : "Close"} title={running ? "Cancel (Esc)" : "Close (Esc)"} data-testid="studio-close">
                            <Icon.close />
                        </button>
                    </div>
                    <h3 id="studio-title">{p?.title ?? "Making an object"}</h3>
                    <p className="muted quote">“{gen.refine ?? gen.prompt}”</p>
                    {running && (
                        <>
                            <Steps rows={gen.steps} testid="studio-steps" />
                            <div className="actions end">
                                <button className="btn" onClick={() => void describe.cancel()} data-testid="studio-cancel">
                                    Cancel
                                </button>
                            </div>
                        </>
                    )}
                    {gen.phase === "error" && gen.error && <ErrorCard error={gen.error} retry={(t) => void describe.submit("object", t)} edit={() => describe.close()} close={() => describe.close()} />}
                    {p && chosen && (gen.phase === "proposal" || accepting) && (
                        <>
                            <dl className="kv">
                                <dt>Kind</dt>
                                <dd>{categoryLabel(chosen.category)}</dd>
                                <dt>Takes up</dt>
                                <dd>
                                    {chosen.placement === "normal"
                                        ? `${chosen.footprint.w} × ${chosen.footprint.h} tile${chosen.footprint.w * chosen.footprint.h > 1 ? "s" : ""}`
                                        : chosen.placement === "wall"
                                          ? "a wall edge"
                                          : "a spot on a wall"}
                                </dd>
                                <dt>Height</dt>
                                <dd>{heightOf(chosen).toFixed(1)} tiles</dd>
                                <dt>Blocks walking</dt>
                                <dd>{chosen.solid ? "Yes" : "No"}</dd>
                                <dt>Detail</dt>
                                <dd>
                                    {chosen.triangles} of {chosen.budget} triangles
                                </dd>
                            </dl>
                            <div className="meter ok">
                                <i style={{ width: `${Math.min(100, Math.round((chosen.triangles / Math.max(1, chosen.budget)) * 100))}%` }} />
                            </div>
                            <ul className="checks" data-testid="studio-checks">
                                <li className={p.verdict.fits ? "" : "bad"}>
                                    <Icon.check />
                                    Fits inside its {chosen.placement === "normal" ? "tiles" : "wall edge"}
                                </li>
                                <li className={p.check.ok ? "" : "bad"}>
                                    <Icon.check />
                                    No faces inside each other
                                </li>
                                <li>
                                    <Icon.check />
                                    Colours from the {p.pack} style
                                </li>
                                {reviewed && (
                                    <li>
                                        <Icon.check />
                                        Looked at its own renders (self-review)
                                    </li>
                                )}
                            </ul>
                            <div className="renders" data-testid="studio-renders" title="The service's review renders: what the model looked at">
                                {chosen.renders.map((u, i) => (
                                    <img key={u} src={u} alt={`${chosen.name} variant ${chosen.variant}, view ${i + 1}`} width={64} height={64} loading="lazy" />
                                ))}
                            </div>
                            <div className="field">
                                <label htmlFor="studio-name">Name in the game</label>
                                <input ref={nameRef} id="studio-name" className="input" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} data-testid="studio-name" />
                            </div>
                            <div className="actions">
                                <button className="btn go" disabled={accepting || !name.trim()} onClick={() => void describe.accept({ variant: chosen.variant, name: name.trim() })} data-testid="studio-add">
                                    {accepting ? <span className="spin" /> : <Icon.plus />}
                                    Add to library
                                </button>
                                <button className="btn" disabled={accepting} onClick={() => void describe.submit("object", gen.prompt)} data-testid="studio-again">
                                    Try again
                                </button>
                                <span className="grow" />
                                <button className="btn" disabled={accepting} onClick={() => void describe.discard()} data-testid="studio-discard">
                                    Discard
                                </button>
                            </div>
                            <p className="foot">
                                {gen.provider === "fake" ? "Demo generator" : p.model} · {secs(p.ms)} · ≈ {usd(p.costUsd)}. Saved as data, never code, and logged in the asset provenance.
                            </p>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
}
