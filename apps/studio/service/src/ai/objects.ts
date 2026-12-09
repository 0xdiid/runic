// Accepted objects (spec §6.4 "Storage on Accept"): `<generated>/<key>.json` (the spec plus provenance) in the
// game's generated/ (game.json `studio.generated`), the key appended to `generated/index.json` and to the game's
// object order (`studio.order`: appending gives it the next loc id and moves no other), and a row in the game's
// PROVENANCE.md, all at their repo-relative paths in the checkout (BUILDER_AI_CHECKOUT, else the service's root).
// Also: which generated objects a room can see (the service's generated/ plus the checkout's).

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { readGenerated, type GeneratedFile, type GeneratedIndex, type ObjectSpec, type Provenance } from "../../../../../packages/world-authoring/src/objects/dsl.ts";
import { gameGeneratedDir, gameOrderFile, libraryGameDir } from "../../../../../packages/world-authoring/src/objects/game.ts";
import { frameworkObjects } from "../../../../../packages/world-authoring/src/objects/library.ts";
import { FIRST_LOC_ID } from "../../../../../packages/world-authoring/src/bundle.ts";
import { REPO_ROOT } from "../../../../../packages/world-authoring/src/room.ts";

function need(dir: string | null): string {
    if (!dir) throw new Error("no game library with generated objects is registered (game.json studio.generated)");
    return dir;
}
/** The game's generated/, repo-relative (a checkout holds it at the same path). */
export const generatedRel = (): string => path.relative(REPO_ROOT, need(gameGeneratedDir()));
const orderRel = (): string => path.relative(REPO_ROOT, need(gameOrderFile()));
const provenanceRel = (): string => path.relative(REPO_ROOT, path.join(need(libraryGameDir()), "PROVENANCE.md"));

export const specSha256 = (spec: ObjectSpec): string => createHash("sha256").update(JSON.stringify(spec)).digest("hex");

const PROVENANCE_HEAD = `
## Generated objects (object DSL)

Method: an \`ObjectSpec\` (primitive parts and palette names, data only) interpreted by
\`assets/src/objects/dsl.ts\`; spec in \`assets/src/objects/generated/<key>.json\` with its provenance. Author:
The provider named in each row, prompted by the admin through the world editor's "Describe it"
(\`services/builder/src/ai/\`). Licence CC-BY-4.0.

| Asset (key) | Name in client | Tris | Loc / model id | Author | Prompted by | Date | Licence |
|---|---|---|---|---|---|---|---|
`;

/**
 * Write an accepted object into `checkoutRoot` (a worktree, or the service's root without git). Returns the
 * repo-relative paths written, for the commit.
 */
export function writeGenerated(checkoutRoot: string, spec: ObjectSpec, provenance: Omit<Provenance, "specSha256" | "licence">, triangles: number): string[] {
    const genRel = generatedRel();
    const dir = path.join(checkoutRoot, genRel);
    mkdirSync(dir, { recursive: true });
    const indexFile = path.join(dir, "index.json");
    const index: GeneratedIndex = existsSync(indexFile) ? JSON.parse(readFileSync(indexFile, "utf8")) : { schema: 1, objects: [] };
    if (index.objects.includes(spec.key)) throw new Error(`generated object "${spec.key}" exists`);
    // Read and check the order before writing anything, so a failed accept leaves no key the order lacks.
    const orderFile = path.join(checkoutRoot, orderRel());
    const order = JSON.parse(readFileSync(orderFile, "utf8")) as string[];
    if (!Array.isArray(order) || order.includes(spec.key)) throw new Error(`${orderRel()} is not a key list without "${spec.key}"`);
    const file: GeneratedFile = { schema: 1, spec, provenance: { ...provenance, specSha256: specSha256(spec), licence: "CC-BY-4.0" } };
    writeFileSync(path.join(dir, `${spec.key}.json`), JSON.stringify(file, null, 2) + "\n");
    index.objects.push(spec.key);
    writeFileSync(indexFile, JSON.stringify(index, null, 2) + "\n");
    order.push(spec.key);
    writeFileSync(orderFile, JSON.stringify(order, null, 2) + "\n");
    const locId = FIRST_LOC_ID + frameworkObjects().length + order.length - 1;
    const provRel = provenanceRel();
    const prov = path.join(checkoutRoot, provRel);
    const rel: string[] = [`${genRel}/${spec.key}.json`, `${genRel}/index.json`, orderRel()];
    if (existsSync(prov) || existsSync(path.dirname(prov))) {
        const text = existsSync(prov) ? readFileSync(prov, "utf8") : "<!-- SPDX-License-Identifier: CC-BY-4.0 -->\n# Asset provenance\n";
        const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
        const author = provenance.model === "demo-scripted" ? "Scripted demo" : "Claude";
        const row = `| ${spec.key} | ${cell(spec.name)} | ${triangles} | ${locId} | ${author} (\`${cell(provenance.model)}\`) | ${cell(provenance.admin)} | ${provenance.date.slice(0, 10)} | CC-BY-4.0 |\n`;
        if (!text.includes("## Generated objects (object DSL)")) appendFileSync(prov, (text.endsWith("\n") ? "" : "\n") + PROVENANCE_HEAD);
        appendFileSync(prov, row);
        rel.push(provRel);
    }
    return rel;
}

/** Generated specs a room's checkout has beyond the service checkout's own generated/ (its branch's). */
export function branchSpecs(checkoutRoot: string | null): ObjectSpec[] {
    if (!checkoutRoot) return [];
    const dir = path.join(checkoutRoot, generatedRel());
    if (path.resolve(dir) === path.resolve(need(gameGeneratedDir()))) return [];
    const main = new Set(readGenerated().map((g) => g.spec.key));
    return readGenerated(dir).map((g) => g.spec).filter((s) => !main.has(s.key));
}
