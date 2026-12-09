import type { WorldMapIconSnapshot } from "../../rs/map/WorldMapArchiveRenderer";
import type { MinimapIcon } from "../../render/loader/SdMapData";
import type { WorldMapState } from "../../rs/map/WorldMapArea";

export {
    SCRIPT_WORLD_MAP_TOOLTIP as WORLD_MAP_ELEMENT_TOOLTIP_SCRIPT_ID,
    SCRIPT_WORLD_MAP_TOOLTIP_CLEAR as WORLD_MAP_ELEMENT_TOOLTIP_CLEAR_SCRIPT_ID,
} from "../../common/gamemode/ClientIds";

export const MAX_WORLDMAP_URLS = 96;
export const MAX_WORLDMAP_URLS_MOBILE = 32;
export const BASE_PENDING_WORLDMAP_TILE_LOADS = 8;
export const BASE_PENDING_WORLDMAP_TILE_LOADS_MOBILE = 4;
export const MAX_PENDING_WORLDMAP_TILE_LOADS = 128;
export const MAX_PENDING_WORLDMAP_TILE_LOADS_MOBILE = 48;
export const MAX_FAILED_WORLDMAP_IDS = 256;
export const MAX_FAILED_WORLDMAP_IDS_MOBILE = 64;
export const WORLDMAP_TILE_RETRY_MS = 2500;

export type WorldMapRenderedIcon = {
    elementId: number;
    category: number;
    coord1: number;
    coord2: number;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
};

export type WorldMapImageTile = {
    key: string;
    pixels?: Uint8Array;
    width: number;
    height: number;
};

export type WorldMapRetainTile = {
    mapX: number;
    mapY: number;
    level?: number;
    sourceTile?: { mapX: number; mapY: number; level?: number };
};

/** Shared state surface for world-map submodules. */
export type WorldMapStateHolder = {
    worldMapState: WorldMapState;
    worldMapDragStartMouseX: number;
    worldMapDragStartMouseY: number;
    worldMapDragStartDisplayX: number;
    worldMapDragStartDisplayY: number;
    worldMapDragPixelsPerTileX: number;
    worldMapDragPixelsPerTileY: number;
    worldMapClickStartMouseX: number;
    worldMapClickStartMouseY: number;
    worldMapClickStartTimeMs: number;
    pendingWorldMapDragDisplayX: number | undefined;
    pendingWorldMapDragDisplayY: number | undefined;
    renderedWorldMapIcons: WorldMapRenderedIcon[];
    hoveredWorldMapIcons: Map<string, WorldMapRenderedIcon>;
    worldMapImageTiles: Map<number, WorldMapImageTile>;
    worldMapImageAccess: Map<number, number>;
    pendingWorldMapImageIds: Set<number>;
    failedWorldMapImageIds: Map<number, number>;
    retainedWorldMapImageIds: Set<number>;
    worldMapImageRequestViewportKey: string;
    worldMapImageRequestEpoch: number;
    worldMapImageCacheEpoch: number;
    worldMapIconCache: Map<number, MinimapIcon[] | undefined>;
    worldMapIconCacheAreaId: number;
    worldMapIconSnapshots?: Map<number, WorldMapIconSnapshot>;
    worldMapImageRepaintQueued: boolean;
    worldMapWidgetUid: number;
};
