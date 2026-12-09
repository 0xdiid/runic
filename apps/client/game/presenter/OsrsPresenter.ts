import type { ProjectileLaunch } from "../../common/projectiles/ProjectileLaunch";
import type { GameRenderer, HitsplatEventPayload } from "../GameRenderer";
import type { ClientGroundItemStack } from "../data/ground/GroundItemStore";
import type { PlayerSpotAnimationEvent } from "../sync/PlayerSyncTypes";
import type { Camera } from "../Camera";
import type {
    CameraPort,
    HealthBarEvent,
    MapStreamListener,
    LocChangeOpts,
    Presenter,
    ScenePort,
    TileXY,
    WorldEntitySceneLoad,
} from "./Presenter";

/**
 * The 3D OSRS presenter: owns the GameRenderer (WebGLOsrsRenderer) and forwards to it.
 * The debug controls can swap the renderer (`setRenderer`).
 * WebGL-only methods are duck-typed so other GameRenderer subclasses stay valid.
 */
export class OsrsPresenter implements Presenter {
    readonly kind = "osrs3d";
    private mapListener?: MapStreamListener;

    constructor(
        private readonly client?: { camera: Camera },
        public renderer?: GameRenderer,
    ) {}

    private getRenderer(): GameRenderer | undefined {
        return this.renderer;
    }

    private get r(): any {
        return this.renderer;
    }

    itemIcon(itemId: number, quantity: number): HTMLCanvasElement | undefined {
        return this.r?.itemIconRenderer?.renderToCanvas(itemId, quantity, {outline: 1, shadow: 0, quantityMode: 0});
    }

    get ready(): boolean {
        return !!this.renderer;
    }

    setRenderer(renderer: GameRenderer): void {
        this.renderer = renderer;
        if (this.mapListener) this.onMapStream(this.mapListener);
    }

    get view(): GameRenderer | undefined {
        return this.renderer;
    }

    readonly camera: CameraPort = {
        moveTo: (x, height, y, instant) => {
            const camera = this.client?.camera;
            if (instant) camera?.snapToPosition(x, height, y);
            else camera?.setTargetPosition(x, height, y);
        },
        lookAt: (x, height, y, instant) => this.client?.camera.lookAt(x, height, y, instant),
        shake: (slot, randomAmplitude, sineAmplitude, sineFrequency) =>
            this.r?.setCameraShakeSlot?.(slot, randomAmplitude, sineAmplitude, sineFrequency, 0),
        clearShake: () => this.r?.clearCameraShake?.(),
    };

    initCache(): void {
        this.renderer?.initCache();
    }

    initOverlays(): void {
        this.renderer?.initOverlays();
    }

    setFpsLimit(fps: number): void {
        if (this.renderer) this.renderer.fpsLimit = fps;
    }

    setMaxResidentMaps(count: number): void {
        this.renderer?.mapManager.setMaxResidentMaps(count);
    }

    setUiHidden(hidden: boolean): void {
        this.renderer?.setUiHidden(hidden);
    }

    forceImmediateRender(): void {
        this.renderer?.forceImmediateRender();
    }

    onMapStream(listener: MapStreamListener): void {
        this.mapListener = listener;
        const mapManager = this.renderer?.mapManager;
        if (!mapManager) return;
        mapManager.onMapAdded = (mapX, mapY) => listener.added(mapX, mapY);
        mapManager.onCurrentMapChanged = (mapX, mapY, radius) =>
            listener.currentChanged(mapX, mapY, radius);
    }

    widgetCanvas(): HTMLCanvasElement | undefined {
        return this.r?.getWidgetsGLCanvas?.();
    }

    collisionFlagAt(plane: number, x: number, y: number): number {
        return this.renderer?.getCollisionFlagAt(plane, x, y) ?? 0;
    }

    get scene(): ScenePort | undefined {
        const r = this.r;
        if (!r) return undefined;
        return {
            worldToScreen: (x, y, z) => r.worldToScreen(x, y, z),
            floorHeight: (x, z, plane) => r.getMinTileHeightInRadius(x, z, plane, 0),
            viewport: () => r.getSceneViewportWidgetRect(),
            focus: () => ({ x: r.followCamFocalXSub ?? 0, z: r.followCamFocalZSub ?? 0 }),
        };
    }

    npcGeometryHost(): unknown {
        return this.renderer;
    }

    invalidateRoofState(): void {
        this.getRenderer()?.invalidateRoofState();
    }

    invalidateSceneryVariables(varps: ReadonlySet<number>): void {
        this.getRenderer()?.invalidateSceneryVariables(varps);
    }

    clearMaps(): void {
        this.getRenderer()?.clearMaps();
    }

    updateGroundItems(stacks: ClientGroundItemStack[]): boolean {
        return this.r?.updateGroundItemMeshes?.(stacks) === true;
    }

    locChange(oldId: number, newId: number, tile: TileXY, level: number, opts?: LocChangeOpts): void {
        this.r?.onLocChange?.(oldId, newId, tile, level, opts);
    }

    locAdd(locId: number, tile: TileXY, level: number, shape: number, rotation: number): void {
        this.r?.onLocAddChange?.(locId, tile, level, shape, rotation);
    }

    locDel(tile: TileXY, level: number, shape: number, rotation: number): void {
        this.r?.onLocDel?.(tile, level, shape, rotation);
    }

    zoneReset(zoneX: number, zoneY: number, level: number): void {
        this.r?.onZoneReset?.(zoneX, zoneY, level);
    }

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
    ): void {
        this.r?.onLocAnim?.(locId, tile, level, shape, rotation, animId, worldViewId, persistent, sourceKey, clock);
    }

    refreshGamemodeWorldLocs(): void {
        this.r?.refreshGamemodeWorldLocs?.();
    }

    loadInstanceScene(templateChunks: number[][][], regionX: number, regionY: number): void {
        this.r?.loadInstanceScene?.(templateChunks, regionX, regionY);
    }

    clearInstance(): void {
        this.r?.clearInstance?.();
    }

    loadWorldEntityScene(l: WorldEntitySceneLoad): void {
        const r = this.r;
        if (!r || !("loadWorldEntityScene" in r)) return;
        r.loadWorldEntityScene(
            l.entityIndex,
            l.templateChunks,
            l.regionX,
            l.regionY,
            l.worldX,
            l.worldY,
            l.sizeX,
            l.sizeZ,
            l.extraLocs,
            l.configId,
            l.extraNpcs,
            l.basePlane,
            true, // Authoritative snapshot; surviving animation requests follow it.
            l.templateLocChanges,
        );
        // Picks up LOC_ADD_CHANGE packets that arrive after the initial build.
        r.scheduleWorldEntityLocRebuild(l.entityIndex);
    }

    setWorldEntitySequence(entityIndex: number, animId: number, configId: number, cycle: number): void {
        const animator = this.r?.worldEntityAnimator;
        if (animator && typeof animator.setSequenceAnimation === "function") {
            animator.setSequenceAnimation(entityIndex, animId, configId, cycle);
        }
    }

    clearWorldEntity(entityIndex: number): void {
        this.r?.clearWorldEntity?.(entityIndex);
    }

    clearAllWorldEntities(): void {
        this.r?.clearAllWorldEntities?.();
    }

    hitsplat(event: HitsplatEventPayload): void {
        this.getRenderer()?.registerHitsplat(event);
    }

    playerHealthBar(event: HealthBarEvent): void {
        this.r?.registerPlayerHealthBarUpdate?.(event);
    }

    npcHealthBar(event: HealthBarEvent): void {
        this.r?.registerNpcHealthBarUpdate?.(event);
    }

    clearNpcHealthBars(serverId: number): void {
        this.r?.clearNpcHealthBars?.(serverId);
    }

    playerSpotAnim(event: PlayerSpotAnimationEvent): void {
        this.getRenderer()?.registerSpotAnimation(event);
    }

    npcSpotAnim(event: {
        npcServerId: number;
        spotId: number;
        height: number;
        startCycle: number;
        slot?: number;
    }): void {
        this.r?.registerNpcSpotAnimation?.(event);
    }

    worldSpotAnim(event: {
        spotId: number;
        tile: TileXY & { level?: number };
        height?: number;
        startCycle: number;
    }): void {
        this.r?.registerWorldSpotAnimation?.(event);
    }

    launchProjectile(launch: ProjectileLaunch): boolean {
        const projectileManager = this.getRenderer()?.getProjectileManager();
        if (!projectileManager) return false;
        projectileManager.launch(launch);
        return true;
    }

    clearProjectilesAndGfx(): void {
        try {
            this.r?.projectileManager?.clear?.();
        } catch (err) {
            console.warn("[OsrsClient] ProjectileManager clear error:", err);
        }
        try {
            this.r?.gfxManager?.clear?.();
        } catch (err) {
            console.warn("[OsrsClient] GfxManager clear error:", err);
        }
    }

    clearSessionCaches(): void {
        this.getRenderer()?.clearSessionCaches?.();
    }
}
