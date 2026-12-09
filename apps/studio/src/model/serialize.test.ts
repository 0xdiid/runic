import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { newRoom, type Room } from "./room.ts";
import { canonical, parseRoom, serializeRoom } from "./serialize.ts";
import { serializeRoom as worldAuthoringSerialize } from "../../../../packages/world-authoring/src/room.ts";

const fixture = path.resolve(import.meta.dirname, "../../service/test/fixtures/office/room.json");

describe("room file serialisation", () => {
    it("round-trips the office fixture byte for byte", () => {
        const text = readFileSync(fixture, "utf8");
        const room = parseRoom(text);
        expect(serializeRoom(room)).toBe(text);
        expect(room.placements.length).toBeGreaterThan(100);
    });

    it("writes the same bytes as world-authoring room.ts", () => {
        const room = parseRoom(readFileSync(fixture, "utf8"));
        expect(serializeRoom(room)).toBe(worldAuthoringSerialize(room));
    });

    it("round-trips the outdoor clearing byte for byte (boundary, outdoor, heights)", () => {
        const text = readFileSync(path.resolve(import.meta.dirname, "../../../../packages/world-authoring/test/fixtures/rooms/clearing/room.json"), "utf8");
        const room = parseRoom(text);
        expect(room.boundary).toBe("none");
        expect(room.outdoor?.sky).toBe("#9db3c4");
        expect(Object.keys(room.heights ?? {}).length).toBeGreaterThan(0);
        expect(serializeRoom(room)).toBe(text);
    });

    it("keeps every outdoor field in cache-build's key order", () => {
        const r: Room = {
            ...newRoom("x", "X", 6, 6, "meadow", "fence"),
            outdoor: { ground: "dirt", light: "dusk", sky: "#112233", roofed: ["1,1"] } as Room["outdoor"],
            shellSides: ["north", "west"],
            boundary: "partial",
            heights: { "2,2": 4, "1,2": 0 },
            floor: { default: "meadow", shapes: { "3,3": { rot: 1, shape: 4 } as { shape: number; rot: number } }, tiles: { "3,3": "path" } },
            placements: [{ walkable: true, object: "fence", x: 2, y: 5, rot: 1, solid: false } as Room["placements"][number]],
        };
        const s = serializeRoom(r);
        const o = JSON.parse(s);
        expect(Object.keys(o)).toEqual(["schema", "slug", "name", "size", "floor", "heights", "shell", "boundary", "shellSides", "outdoor", "placements", "spawn", "specials", "narration", "exits", "status", "chain"]);
        expect(Object.keys(o.outdoor)).toEqual(["sky", "light", "ground", "roofed"]);
        expect(Object.keys(o.floor)).toEqual(["default", "tiles", "shapes"]);
        expect(Object.keys(o.heights)).toEqual(["2,2", "1,2"]);
        expect(s).toContain('{"object":"fence","x":2,"y":5,"rot":1,"solid":false,"walkable":true}');
        expect(serializeRoom(parseRoom(s))).toBe(s);
    });

    it("is stable under key reordering inside objects; maps keep their order; one line per placement", () => {
        const a: Room = {
            ...newRoom("x", "X", 5, 5, "carpet", "drywall"),
            placements: [{ object: "desk", x: 1, y: 1, rot: 0 }, { rot: 2, y: 3, x: 2, object: "plant", shape: 10 } as Room["placements"][number]],
            floor: { default: "carpet", tiles: { "3,1": "a", "0,2": "b" } },
            specials: { window: { x: 1, y: 4, say: "w" }, door: { say: "d", tiles: [{ y: 0, x: 3 }], y: 0, x: 2 } as Room["specials"][string] },
            region: { level: 0, originY: 24, originX: 24, mapY: 6, mapX: 5 },
        };
        const b = JSON.parse(JSON.stringify({ notes: a.notes, chain: a.chain, status: a.status, exits: a.exits, narration: a.narration, specials: a.specials, spawn: a.spawn, placements: a.placements, shell: a.shell, floor: a.floor, region: a.region, size: a.size, name: a.name, slug: a.slug, schema: 1 })) as Room;
        const sa = serializeRoom(a), sb = serializeRoom(b);
        expect(sa).toBe(sb);
        expect(Object.keys(JSON.parse(sa).floor.tiles)).toEqual(["3,1", "0,2"]);
        expect(Object.keys(JSON.parse(sa).specials)).toEqual(["window", "door"]);
        expect(Object.keys(JSON.parse(sa))).toEqual(["schema", "slug", "name", "size", "region", "floor", "shell", "placements", "spawn", "specials", "narration", "exits", "status", "chain"]);
        expect(sa).toContain('\n    {"object":"plant","x":2,"y":3,"rot":2,"shape":10}\n');
        expect(sa).toContain('"tiles": [\n        {"x":3,"y":0}\n      ]');
        expect(sa).toContain('"region": {\n    "mapX": 5,\n    "mapY": 6,');
        expect(sa.endsWith("}\n")).toBe(true);
    });

    it("omits empty optionals and keeps the shape of a fresh draft valid for M1's schema", () => {
        const r = newRoom("lobby", "The Lobby", 12, 8, "carpet", "drywall");
        const out = JSON.parse(serializeRoom(r));
        expect(out).not.toHaveProperty("region");
        expect(out.floor).toEqual({ default: "carpet" });
        expect(out).not.toHaveProperty("notes");
        expect(out).not.toHaveProperty("unreachableOk");
        expect(serializeRoom(parseRoom(serializeRoom(r)))).toBe(serializeRoom(r));
    });

    it("keeps a placement's id (world format 2) last on its line, and only when present", () => {
        const r: Room = { ...newRoom("x", "X", 5, 5, "meadow", "none"), placements: [{ id: "dwarf-chest", object: "drawerChest", x: 1, y: 1, rot: 0 } as Room["placements"][number], { object: "desk", x: 2, y: 2, rot: 0 }] };
        const s = serializeRoom(r);
        expect(s).toContain('{"object":"drawerChest","x":1,"y":1,"rot":0,"id":"dwarf-chest"}');
        expect(s).toContain('{"object":"desk","x":2,"y":2,"rot":0}');
        expect(serializeRoom(parseRoom(s))).toBe(s);
    });

    it("canonical is a deep copy", () => {
        const r = newRoom("x", "X", 5, 5, "carpet", "drywall");
        r.placements.push({ object: "desk", x: 1, y: 1, rot: 0 });
        const c = canonical(r);
        c.placements[0].x = 9;
        c.narration.enter.push("z");
        expect(r.placements[0].x).toBe(1);
        expect(r.narration.enter).toEqual([]);
    });

    it("rejects other schema versions", () => {
        expect(() => parseRoom('{"schema":2}')).toThrow(/schema 2/);
    });
});
