// The room builder's command line (docs/mvd/ROOM-BUILDER-SPEC.md §3, §5 "Deploy"). From packages/world-authoring:
//
//   node --disable-warning=ExperimentalWarning src/cli.ts <command> …     (Node 22.6+, no install)
//   npm run room -- <command> …                                           (the same)
//
//   check <slug> [--rooms-dir <dir>] [--world-dir <dir>] [--no-overlaps] [--extra-objects <file|dir>]
//       every rule of spec §4; allocates a region for a new slug (rooms/regions.json + room.json). A room with
//       a content.json or placement ids also gets the content rules (world format 2, behaviour spec §9.1) and
//       info.content; new quest steps get stage values in world/ids.lock.json.
//       stdout: JSON {ok, slug, errors[], warnings[], info}; stderr: the readable summary; exit 1 on errors.
//   check-world [--rooms-dir <dir>] [--world-dir <dir>]
//       the content rules over world/ and every room's content.json. stdout: JSON {ok, errors[], warnings[], info}.
//   build-room <slug> [--out <dir>] [--rooms-dir <dir>]
//       check, then the bundle under <out>/<slug>/<hash>/ (default out: build/rooms). stdout: the pin
//       string on the last line (with --json the manifest instead); stderr: progress.
//   --extra-objects <file|dir> (check, build-room, library): object-DSL specs appended to the
//       library for this run (src/extra.ts).
//   migrate-content <slug> [--dry-run] [--rooms-dir <dir>]
//       world format 2 (behaviour spec §4.5): an id on every placement that carries a special, from the object's
//       name (dwarf-chest, dwarf-chest-2); room.json is rewritten canonically. Refuses a pinned,
//       proposed or live room. stdout: JSON {slug, added[], written}.
//   search <quest> [--rooms-dir <dir>] [--world-dir <dir>]
//       the completion search (behaviour spec §9.2) from a fresh player: the shortest path, or why there is none.
//       stdout: JSON {quest, status, path|reason, states, ms}; exit 1 unless the quest can be finished.
//   record-transcript <file> [--inputs <json>] [--rooms-dir <dir>] [--world-dir <dir>]
//       (re-)record a conformance transcript (behaviour spec §8.4; world/tests/<name>.transcript.json): the inputs
//       of the existing file, or of --inputs ({quest, room, start, note?, inputs: [{move:{x,y}} | {op, label} |
//       {use, on} | {choose}]}), played by the simulator from a fresh player. `check` replays every transcript.
//   (build-room: a room with a content.json carries it in its bundle and names the world pack in manifest.content)
//   library [--json]                      the object palette (key, footprint, shapes, budget, category)
//   stats                                 triangle counts per object
//
// Defaults: rooms at --rooms-dir or <RUNIC_GAME>/rooms, the library (objects, floors, style packs) of the game at
// RUNIC_GAME or else the rooms dir's parent, bundles at <repo>/build/rooms.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { libraryIndex } from "./objects/library.ts";
import { buildBundle, writeBundle } from "./bundle.ts";
import { libraryWith } from "./extra.ts";
import { migrateContent, migrateRefusal } from "./content/migrate.ts";
import { bundleContent } from "./content/pack.ts";
import { canonicalJson } from "./content/load.ts";
import { checkSlugWithContent, checkWorld, describeWorldCheck, loadSimWorld } from "./content/run.ts";
import { searchQuest } from "./content/search.ts";
import { recordInputs, recordTranscript, type RecordInput, type Transcript } from "./content/transcript.ts";
import { describeCheck, listRooms, loadRoom, REPO_ROOT, roomFile, serializeRoom } from "./room.ts";
import { loadGameLibrary } from "./objects/game.ts";
import { gameDir } from "../../../tools/game.mjs";

const args = process.argv.slice(2);
const cmd = args[0] ?? "help";
const VALUE_OPTS = new Set(["out", "rooms-dir", "extra-objects", "world-dir", "inputs"]);
const positional = args.slice(1).filter((a, i, all) => !a.startsWith("--") && !(i > 0 && VALUE_OPTS.has(all[i - 1].replace(/^--/, ""))));
const opt = (name: string, fallback?: string): string | undefined => {
    const i = args.indexOf(`--${name}`);
    if (i >= 0 && args[i + 1] && !args[i + 1].startsWith("--")) return args[i + 1];
    const eq = args.find((a) => a.startsWith(`--${name}=`));
    return eq ? eq.slice(name.length + 3) : fallback;
};
const flag = (name: string): boolean => args.includes(`--${name}`);

const roomsDirOpt = opt("rooms-dir") ?? (process.env.RUNIC_GAME ? path.join(gameDir(REPO_ROOT), "rooms") : undefined);
const roomsDir = roomsDirOpt ? path.resolve(roomsDirOpt) : "";
if (!roomsDir && !["library", "stats", "help"].includes(cmd)) {
    console.error("--rooms-dir <dir> or RUNIC_GAME=<game dir> is required");
    process.exit(2);
}
/** world/ (world format 2); default <rooms-dir>/../world */
const worldDir = opt("world-dir") ? path.resolve(opt("world-dir")!) : undefined;
const log = (s: string) => console.error(`[cache-build] ${s}`);
const libraryDir = process.env.RUNIC_GAME ? gameDir(REPO_ROOT) : roomsDir ? path.dirname(roomsDir) : undefined;
if (libraryDir) await loadGameLibrary(libraryDir);
const library = () => libraryWith({ extra: opt("extra-objects") });

function fail(msg: string, code = 2): never {
    console.error(`[cache-build] ${msg}`);
    process.exit(code);
}

switch (cmd) {
    case "check": {
        const slug = positional[0] ?? fail("usage: check <slug>");
        const result = checkSlugWithContent(slug, { roomsDir, worldDir, overlaps: !flag("no-overlaps"), lib: library() });
        console.error(describeCheck(result).join("\n"));
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
    }
    case "build-room": {
        const slug = positional[0] ?? fail("usage: build-room <slug> [--out dir]");
        const lib = library();
        const result = checkSlugWithContent(slug, { roomsDir, worldDir, lib });
        console.error(describeCheck(result).join("\n"));
        if (!result.ok) process.exit(1);
        const room = loadRoom(roomsDir, slug);
        const bundle = buildBundle(room, lib, bundleContent(roomsDir, slug, worldDir));
        const dir = writeBundle(path.resolve(opt("out", path.join(REPO_ROOT, "build/rooms"))!), bundle);
        log(`bundle: ${dir} (${Object.keys(bundle.files).length + 1} files)`);
        if (flag("json")) console.log(JSON.stringify({ ...bundle.manifest, dir }, null, 2));
        else console.log(bundle.pin);
        break;
    }
    case "check-world": {
        const result = checkWorld({ roomsDir, worldDir, lib: library() });
        console.error(describeWorldCheck(result).join("\n"));
        console.log(JSON.stringify(result, null, 2));
        process.exit(result.ok ? 0 : 1);
    }
    case "migrate-content": {
        const slug = positional[0] ?? fail("usage: migrate-content <slug> [--dry-run]");
        const room = loadRoom(roomsDir, slug);
        const refusal = migrateRefusal(room);
        if (refusal) fail(`migrate-content: ${refusal}`, 1);
        const { room: next, added } = migrateContent(room, library());
        for (const a of added) log(`${slug}: placement ${a.index} ${a.object}@${a.x},${a.y} (special "${a.special}") -> id "${a.id}"`);
        const write = added.length > 0 && !flag("dry-run");
        if (write) writeFileSync(roomFile(roomsDir, slug), serializeRoom(next));
        log(added.length ? `${added.length} placement id(s)${write ? " written" : " (dry run)"}` : "every placement with a special already has an id");
        console.log(JSON.stringify({ slug, added, written: write }, null, 2));
        break;
    }
    case "search": {
        const quest = positional[0] ?? fail("usage: search <quest>");
        const { w, issues } = loadSimWorld({ roomsDir, worldDir, lib: library() });
        if (issues.length) fail(`search: world/ does not load (run check-world): ${issues[0].message}`, 1);
        const t0 = performance.now();
        const r = searchQuest(w, quest);
        const ms = Math.round((performance.now() - t0) * 100) / 100;
        if (r.status === "complete") log(`${quest}: ${r.path.length} actions, ${r.states} states, ${ms} ms\n${r.path.map((p, i) => `  ${i + 1}. ${p.text}`).join("\n")}`);
        else log(`${quest}: ${r.status} (${r.states} states, ${ms} ms): ${r.reason}`);
        console.log(JSON.stringify({ ...r, ms }, null, 2));
        process.exit(r.status === "complete" ? 0 : 1);
    }
    case "record-transcript": {
        const file = path.resolve(positional[0] ?? fail("usage: record-transcript <file> [--inputs <json>]"));
        type Head = { quest: string; room: string; start: { x: number; y: number }; note?: string };
        let head: Head;
        let inputs: RecordInput[];
        if (opt("inputs")) {
            const src = JSON.parse(readFileSync(path.resolve(opt("inputs")!), "utf8")) as Head & { inputs: RecordInput[] };
            head = { quest: src.quest, room: src.room, start: src.start, ...(src.note !== undefined ? { note: src.note } : {}) };
            inputs = src.inputs;
        } else {
            if (!existsSync(file)) fail(`record-transcript: ${file} does not exist; give its inputs with --inputs <json>`);
            const old = JSON.parse(readFileSync(file, "utf8")) as Transcript;
            head = { quest: old.quest, room: old.room, start: old.start, ...(old.note !== undefined ? { note: old.note } : {}) };
            inputs = recordInputs(old);
        }
        const { w, issues } = loadSimWorld({ roomsDir, worldDir, lib: library() });
        if (issues.length) fail(`record-transcript: world/ does not load (run check-world): ${issues[0].message}`, 1);
        const t = recordTranscript(w, head, inputs);
        writeFileSync(file, canonicalJson(t));
        log(`${file}: ${t.steps.length} steps\n${t.steps.map((s) => `  ${s.text}`).join("\n")}`);
        break;
    }
    case "library": {
        console.log(JSON.stringify(libraryIndex(library().objects), null, 2));
        break;
    }
    case "stats": {
        let total = 0;
        for (const o of libraryIndex()) {
            console.log(`${o.key.padEnd(16)} ${String(o.triangles).padStart(4)} tris${o.cornerTriangles !== undefined ? ` (+${o.cornerTriangles} corner)` : ""}  budget ${o.budget}  ${o.footprint.w}x${o.footprint.h} ${o.category}`);
            total += o.triangles;
        }
        console.log(`total ${total}`);
        break;
    }
    default:
        fail(`usage: check <slug> | check-world | search <quest> | record-transcript <file> | migrate-content <slug> | build-room <slug> [--out dir] | library | stats`);
}
