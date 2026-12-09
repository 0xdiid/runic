import { FloorDecoration } from "./FloorDecoration";
import { Loc } from "./Loc";
import { SceneTileModel } from "./SceneTileModel";
import { Wall } from "./Wall";
import { WallDecoration } from "./WallDecoration";

export class SceneTile {
    originalLevel: number;
    level: number;
    x: number;
    y: number;
    minLevel: number;
    // When a bridge flag is present, OSRS links the original ground tile
    // below the shifted column. We keep a pointer to that tile so renderers
    // can draw both surfaces for correct visibility.
    linkedBelow?: SceneTile;
    // True when this tile on level 0 was shifted down from level 1 due to bridge flag
    // (helps downstream consumers adjust object render planes/height sampling)
    isBridgeSurface?: boolean;
    // When true, this tile is kept for metadata (locs/walls) but should not emit terrain geometry.
    skipRender?: boolean;

    tileModel?: SceneTileModel;
    floorDecoration?: FloorDecoration;
    wall?: Wall;
    wallDecoration?: WallDecoration;
    // Cache decoding retains its last-write slot policy. Named authored sources
    // occupy independent slots and never overwrite cache geometry or each other.
    namedWalls: Wall[] = [];
    namedWallDecorations: WallDecoration[] = [];
    namedFloorDecorations: FloorDecoration[] = [];

    *walls(): IterableIterator<Wall> {
        if (this.wall) yield this.wall;
        yield* this.namedWalls;
    }

    *wallDecorations(): IterableIterator<WallDecoration> {
        if (this.wallDecoration) yield this.wallDecoration;
        yield* this.namedWallDecorations;
    }

    *floorDecorations(): IterableIterator<FloorDecoration> {
        if (this.floorDecoration) yield this.floorDecoration;
        yield* this.namedFloorDecorations;
    }

    locs: Loc[];

    constructor(level: number, x: number, y: number) {
        this.originalLevel = this.level = level;
        this.x = x;
        this.y = y;
        this.minLevel = 0;
        this.locs = [];
    }
}
