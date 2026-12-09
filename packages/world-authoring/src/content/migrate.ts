// `cache-build migrate-content <slug>` (behaviour spec §4.5): give an id to every placement that carries a special
// (its narrated line), so content.json behaviour can point at it. Ids come from the object's name in the library,
// as the editor names them (§7.2): "Dwarf chest" -> dwarf-chest, then dwarf-chest-2. Specials themselves are not
// migrated (a special is presentation; the adapter reads its line as the object's examine).
//
// Never run on a pinned, proposed or live room: a placement id changes room.json, and so the bundle hash its pin
// commits to.

import { footprintTiles, resolvePlacements, roomStatus, specialTiles, type Library, type Room } from "../room.ts";
import { ID_RE } from "./check.ts";

/** A placement id from an object's name: lowercase words joined by "-", at most 44 characters (room for "-NN"). */
export function idFromName(name: string): string {
    let s = name.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 44).replace(/-+$/, "");
    if (!/^[a-z]/.test(s)) s = `p-${s}`.replace(/-+$/, "");
    return ID_RE.test(s) ? s : "placement";
}

export type Migration = { index: number; id: string; object: string; x: number; y: number; special: string };

/** Why a room may not be migrated, or null. */
export function migrateRefusal(room: Room): string | null {
    const st = roomStatus(room);
    if (st === "proposed" || st === "live" || room.chain.pin !== null) return `"${room.slug}" is ${st === "draft" || st === "review" ? "pinned" : st}: a placement id would change the bundle its pin commits to`;
    return null;
}

/** The room with an id on every placement under a special tile (pure; the input is not changed). */
export function migrateContent(room: Room, lib: Library): { room: Room; added: Migration[] } {
    const placements = room.placements.map((p) => ({ ...p }));
    const taken = new Set(placements.map((p) => p.id).filter((id): id is string => id !== undefined));
    const resolved = resolvePlacements(room, lib).slice(0, placements.length);
    const added: Migration[] = [];
    for (const [key, special] of Object.entries(room.specials)) {
        for (const t of specialTiles(special)) {
            resolved.forEach((p, index) => {
                if (placements[index].id !== undefined || !p.lib) return;
                // a wall or decoration covers its own tile; furniture its turned footprint
                const covers = footprintTiles({ ...p, lib: p.lib });
                if (!covers.some((c) => c.x === t.x && c.y === t.y)) return;
                const base = idFromName(p.lib.name ?? p.object);
                let id = base;
                for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
                taken.add(id);
                placements[index].id = id;
                added.push({ index, id, object: p.object, x: p.x, y: p.y, special: key });
            });
        }
    }
    return { room: { ...room, placements }, added };
}
