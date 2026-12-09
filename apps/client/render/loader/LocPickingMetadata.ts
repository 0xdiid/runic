import { SceneTile } from "../../rs/scene/SceneTile";
import { getIdFromTag } from "../../rs/scene/entity/EntityTag";

/** One visible source at an anchor. Equal geometry can belong to different declarations. */
export interface LocPickEntry {
    id: number;
    typeRotation: number;
    sourceKey?: string;
}

export function appendLocPickEntry(entries: LocPickEntry[], id: number, flags: number, sourceKey?: string): void {
    if (!(id > 0)) return;
    const typeRotation = flags & 0xff;
    if (entries.some(entry => entry.id === id && entry.typeRotation === typeRotation && entry.sourceKey === sourceKey)) return;
    entries.push({id, typeRotation, sourceKey});
}

/** Metadata uses the same independent contributors as rendering, anchored once. */
export function collectTileLocPickEntries(tile: SceneTile | undefined, x: number, y: number,
    interactionSource: (key?: string) => string | undefined = key => key): LocPickEntry[] {
    const entries: LocPickEntry[] = [];
    if (!tile) return entries;
    for (const loc of [...tile.walls(), ...tile.wallDecorations(), ...tile.floorDecorations()]) {
        appendLocPickEntry(entries, getIdFromTag(loc.tag), loc.flags, interactionSource(loc.sourceKey));
    }
    for (const loc of tile.locs) {
        if (loc.startX === x && loc.startY === y) {
            appendLocPickEntry(entries, getIdFromTag(loc.tag), loc.flags, interactionSource(loc.sourceKey));
        }
    }
    return entries;
}
