// `--extra-objects <file|dir>` (docs/mvd/WORLD-EDITOR-V2-SPEC.md §6.5, §8): object-DSL specs interpreted by
// objects/dsl.ts and APPENDED to the library for one run, after the hand-written objects and the
// checkout's generated/ ones. Appending keeps every existing loc id (61000 + library index), so a bundle of a
// room that does not use the new objects hashes exactly as before.
//
// Sources, in order:
//   - a JSON file: an array of ObjectSpec, `{objects: ObjectSpec[]}`, or an array of generated files
//     (`{spec, provenance}`);
//   - a directory: a generated/ directory (index.json + <key>.json).
// Keys already in the library are skipped (a branch's index.json starts with main's entries).

import { existsSync, readFileSync, statSync } from "node:fs";

import { readGenerated, validateSpec, type GeneratedFile, type ObjectSpec } from "./objects/dsl.ts";
import { libraryObjects, type LibraryObject } from "./objects/library.ts";
import { Library } from "./room.ts";

/** The specs a --extra-objects argument names. */
export function readExtraSpecs(source: string): ObjectSpec[] {
    if (!existsSync(source)) throw new Error(`--extra-objects: ${source} does not exist`);
    if (statSync(source).isDirectory()) return readGenerated(source).map((g) => g.spec);
    const j = JSON.parse(readFileSync(source, "utf8")) as unknown;
    const list = Array.isArray(j) ? j : (j as { objects?: unknown[] }).objects;
    if (!Array.isArray(list)) throw new Error(`--extra-objects: ${source} is not an array of object specs`);
    return list.map((x) => ((x as GeneratedFile).spec ? (x as GeneratedFile).spec : (x as ObjectSpec)));
}

/** Interpret specs as library objects, skipping keys the base already has; throws with every issue. */
export function extraObjects(specs: ObjectSpec[], base: LibraryObject[]): LibraryObject[] {
    const keys = new Set(base.map((o) => o.key));
    const out: LibraryObject[] = [];
    const problems: string[] = [];
    for (const spec of specs) {
        if (keys.has(spec.key)) continue;
        const v = validateSpec(spec);
        if (!v.ok || !v.object) problems.push(`${spec.key}: ${v.issues.map((i) => `[${i.rule}] ${i.message}${i.at ? ` (${i.at})` : ""}`).join("; ")}`);
        else {
            out.push(v.object);
            keys.add(spec.key);
        }
    }
    if (problems.length) throw new Error(`--extra-objects: ${problems.join(" | ")}`);
    return out;
}

/** The library for a run: hand-written + generated/ + the extra specs, in that order. */
export function libraryWith(opts: { extra?: string | ObjectSpec[] } = {}): Library {
    const base = libraryObjects();
    const specs: ObjectSpec[] = [];
    if (typeof opts.extra === "string") specs.push(...readExtraSpecs(opts.extra));
    else if (opts.extra) specs.push(...opts.extra);
    return new Library([...base, ...extraObjects(specs, base)]);
}
