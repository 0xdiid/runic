import type { ProjectileLaunch } from "../../common/projectiles/ProjectileLaunch";
import type { HitsplatEventPayload } from "../GameRenderer";
import type { Renderer } from "../render/Renderer";
import type { ClientGroundItemStack } from "../data/ground/GroundItemStore";
import type { PlayerSpotAnimationEvent } from "../sync/PlayerSyncTypes";

export type TileXY = { x: number; y: number };

export type HealthBarEvent = {
    serverId: number;
    bar: {
        id: number;
        cycle: number;
        health: number;
        health2: number;
        cycleOffset: number;
        removed?: boolean;
    };
};

export type LocChangeOpts = {
    oldTile?: TileXY;
    newTile?: TileXY;
    oldRotation?: number;
    newRotation?: number;
    newShape?: number;
    sourceKey?: string;
};

export type WorldEntitySceneLoad = {
    entityIndex: number;
    templateChunks: number[][][];
    regionX: number;
    regionY: number;
    worldX: number;
    worldY: number;
    sizeX: number;
    sizeZ: number;
    extraLocs: Array<{ id: number; x: number; y: number; level: number; shape: number; rotation: number }>;
    configId: number;
    extraNpcs?: Array<{ id: number; x: number; y: number; level: number }>;
    basePlane: number;
    templateLocChanges?: import("@runic/protocol/wire").WorldLocChange[];
};

/** Map streaming events from a presenter that streams map squares itself. */
export type MapStreamListener = {
    added(mapX: number, mapY: number): void;
    currentChanged(mapX: number, mapY: number, radius: number): void;
};

/** What the camera sees, for UI that frames the world (a game UI's room framing). */
export interface ScenePort {
    /** A world point (tiles, height in world units) in canvas pixels; undefined when it can't be placed. */
    worldToScreen(x: number, y: number, z: number): ArrayLike<number> | undefined;
    /** The lowest ground height at a tile (world units). */
    floorHeight(x: number, z: number, plane: number): number;
    /** The scene's viewport inside the canvas. */
    viewport(): { x: number; y: number; width: number; height: number };
    /** Where the follow camera looks now (128 units per tile). */
    focus(): { x: number; z: number };
}

/** Server camera commands (`camera` message). Heights are in tiles, negative up. */
export interface CameraPort {
    moveTo(x: number, height: number, y: number, instant: boolean): void;
    lookAt(x: number, height: number, y: number, instant: boolean): void;
    shake(slot: number, randomAmplitude: number, sineAmplitude: number, sineFrequency: number): void;
    clearShake(): void;
}

/**
 * Push-side boundary between sync/state code and a renderer. Continuous entity
 * state (position, appearance, sequences, overhead text) is not pushed: it lives in
 * PlayerEcs/NpcEcs and the renderer reads it each frame. See README.md.
 */
export interface Presenter {
    readonly kind: string;
    /** False until a renderer exists; callers queue events until then. */
    readonly ready: boolean;

    // View: the frame loop and canvas the shell mounts. Input attaches to its canvas
    // (InputManager.init) and the view calls OsrsClient.frameInput each frame; the
    // widget overlay is drawn by the view.
    readonly view: Renderer | undefined;
    readonly camera: CameraPort;
    initCache(): void;
    initOverlays(): void;
    setFpsLimit(fps: number): void;
    setMaxResidentMaps(count: number): void;
    setUiHidden(hidden: boolean): void;
    forceImmediateRender(): void;
    onMapStream(listener: MapStreamListener): void;
    /** The canvas the widget overlay registers click targets on, when it is not `view.canvas`. */
    widgetCanvas(): HTMLCanvasElement | undefined;
    /** Native item sprite for accessible inventory surfaces; undefined while loading. */
    itemIcon(itemId: number, quantity: number): HTMLCanvasElement | undefined;
    /** Collision flags of the loaded scene; 0 where the presenter keeps none. */
    collisionFlagAt(plane: number, x: number, y: number): number;
    /** The drawn scene as the camera sees it; undefined until there is one. */
    readonly scene: ScenePort | undefined;
    /**
     * The target NpcInstanceFlushController builds per-map NPC geometry into, or
     * undefined when this presenter draws NPCs from NpcEcs alone.
     */
    npcGeometryHost(): unknown;

    // Scene
    invalidateRoofState(): void;
    invalidateSceneryVariables(varps: ReadonlySet<number>): void;
    clearMaps(): void;
    /** Returns true when the update is still pending (retry later). */
    updateGroundItems(stacks: ClientGroundItemStack[]): boolean;
    locChange(oldId: number, newId: number, tile: TileXY, level: number, opts?: LocChangeOpts): void;
    locAdd(locId: number, tile: TileXY, level: number, shape: number, rotation: number): void;
    locDel(tile: TileXY, level: number, shape: number, rotation: number): void;
    /** Drops the loc changes in an 8x8 zone; its current state follows. */
    zoneReset(zoneX: number, zoneY: number, level: number): void;
    locAnim(
        locId: number,
        tile: TileXY,
        level: number,
        shape: number,
        rotation: number,
        animId: number,
        worldViewId: number,
        persistent: boolean,
        sourceKey?: string,
        clock?: import("@runic/protocol/wire").LocAnimationClock,
    ): void;
    refreshGamemodeWorldLocs(): void;
    loadInstanceScene(templateChunks: number[][][], regionX: number, regionY: number): void;
    clearInstance(): void;
    loadWorldEntityScene(load: WorldEntitySceneLoad): void;
    setWorldEntitySequence(entityIndex: number, animId: number, configId: number, cycle: number): void;
    clearWorldEntity(entityIndex: number): void;
    clearAllWorldEntities(): void;

    // Entities and effects
    hitsplat(event: HitsplatEventPayload): void;
    playerHealthBar(event: HealthBarEvent): void;
    npcHealthBar(event: HealthBarEvent): void;
    clearNpcHealthBars(serverId: number): void;
    playerSpotAnim(event: PlayerSpotAnimationEvent): void;
    npcSpotAnim(event: { npcServerId: number; spotId: number; height: number; startCycle: number; slot?: number }): void;
    worldSpotAnim(event: { spotId: number; tile: TileXY & { level?: number }; height?: number; startCycle: number }): void;
    launchProjectile(launch: ProjectileLaunch): boolean;

    clearProjectilesAndGfx(): void;
    clearSessionCaches(): void;
}
