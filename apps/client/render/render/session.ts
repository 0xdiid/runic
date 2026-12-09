import { isMobileMode } from "../../common/utils/DeviceUtil";
import { vfxDispose } from "../vfx";
import type { WebGLOsrsRendererHost } from "./hostInterface";
import { cleanUpRenderer } from "./handlers";

export function clearSessionCaches(host: WebGLOsrsRendererHost): void {
  // Clear NPC type caches (grow with each unique NPC type seen)
  host.npcDefaultHeightCache.clear();
  host.npcNameCache.clear();

  host.npcHitsplats.clear();
  host.playerHitsplats.clear();
  host.npcHealthBars.clear();
  host.playerHealthBars.clear();
  host.hitsplatSeenNpc.clear();
  host.actorServerTilesSeenNpc.clear();

  // Clear loc overrides and spawns (door state changes accumulate)
  host.locOverrides.clear();
  host.persistentLocAnimationKeys.clear();
  host.locAnimationClocks?.clear();
  for (const timer of host.locAnimTimers.values()) {
    clearTimeout(timer);
  }
  host.locAnimTimers.clear();
  host.locSpawns.clear();
  host.terrainOverrides.clear();
  host.gamemodeWorldLocOverrideKeys.clear();
  host.gamemodeWorldLocSpawnKeys.clear();
  host.gamemodeWorldTerrainOverrideKeys.clear();
  host.mapsToLoad.clear();
  host.pendingStreamMapsByGeneration.clear();
  host.observedGridRevision = -1;
  host.activeStreamGeneration = 0;
  host.activeStreamExpectedMapIds.clear();
  host.pendingLocUpdates.clear();
  host.pendingLocGeometryUpdates.clear();
  host.pendingDoorLocUpdates.clear();
  host.pendingLocReloadMaps.clear();
  host.pendingLocReloadBatches.clear();
  host.queuedLocReloadBatchByMap.clear();
  host.nextLocReloadBatchId = 1;
  if (host.pendingLocReloadFlushTimer) {
    clearTimeout(host.pendingLocReloadFlushTimer);
    host.pendingLocReloadFlushTimer = undefined;
  }

  host.groundItemStacks.clear();
  host.groundItemStackHashes.clear();
  host.clearInteractHighlightActiveTarget();
  host.clearInteractHighlightHoverTarget();
  host.interactHighlightDrawTargets.length = 0;

  host.minimapIcons.clear();

  host.cachedSceneOverlayUpdateArgs = null;
  host.cachedOverlayUpdateArgs = null;

  host.projectileRenderDebugCounts.clear();

  host.cachedLocIds.clear();
  host.cachedObjIds.clear();
  host.cachedNpcIds.clear();
  host.interactLocModelLoader?.clearCache();
  host.interactNpcModelLoader?.clearCache();
  host.sceneRaycaster?.clearCache();
  host.clearDynamicNpcAnimRuntimeState();

  host.followCamFocalInitialized = false;
  host.followCamFocalLastClientCycle = -1;
  host.cameraTerrainPitchPressure = 0;
  host.clearCameraShake();
  host.mapDataLoadedNotified = false;
  host.heightValidAtTime = undefined;
}

export async function cleanUp(host: WebGLOsrsRendererHost): Promise<void> {
  cleanUpRenderer(host);
  host.canvas.removeEventListener("touchstart", host.onCanvasTouchStart, true);
  if (isMobileMode && typeof window !== "undefined") {
    window.removeEventListener("resize", host.onMobileLoginViewportChange);
    window.removeEventListener(
      "orientationchange",
      host.onMobileLoginViewportChange,
    );
    window.visualViewport?.removeEventListener(
      "resize",
      host.onMobileLoginViewportChange,
    );
    window.visualViewport?.removeEventListener(
      "scroll",
      host.onMobileLoginViewportChange,
    );
  }
  host.destroyMobileLoginInput();
  host.playerHealthBars.clear();
  try {
    host.overlayManager?.dispose();
    host.hitsplatTickUnsub?.();
    host.hitsplatTickUnsub = undefined;
  } catch {}
  host.overlayManager = undefined;
  host.interactHighlightOverlay = undefined;
  host.healthBarOverlay = undefined;
  host.tileMarkerOverlay = undefined;
  host.clearInteractHighlightActiveTarget();
  host.clearInteractHighlightHoverTarget();
  host.interactHighlightDrawTargets.length = 0;
  host.interactLocModelLoader = undefined;
  host.interactNpcModelLoader = undefined;
  host.npcHealthBars.clear();
  host.osrsClient.workerPool.resetLoader(host.dataLoader);

  host.quadArray?.delete();
  host.quadArray = undefined;

  host.quadPositions?.delete();
  host.quadPositions = undefined;

  host.sceneUniformBuffer?.delete();
  host.sceneUniformBuffer = undefined;
  vfxDispose();

  host.framebuffer?.delete();
  host.framebuffer = undefined;

  host.colorTarget?.delete();
  host.colorTarget = undefined;

  host.depthTarget?.delete();
  host.depthTarget = undefined;

  host.textureFramebuffer?.delete();
  host.textureFramebuffer = undefined;

  host.textureColorTarget?.delete();
  host.textureColorTarget = undefined;

  host.textureDepthTarget?.delete();
  host.textureDepthTarget = undefined;

  // Textures
  host.textureArray?.delete();
  host.textureArray = undefined;

  host.textureMaterials?.delete();
  host.textureMaterials = undefined;

  host.waterTextures?.delete();
  host.waterTextures = undefined;

  host.drawBackend?.dispose();
  host.drawBackend = undefined;

  // Unified actor texture cleanup handled by actorDataTextureBuffer below
  for (const texture of host.actorDataTextureBuffer) {
    texture?.delete();
  }

  host.clearMaps();
  host.disposeDynamicNpcAnimState();

  if (host.shadersPromise) {
    for (const shader of await host.shadersPromise) {
      shader.delete();
    }
    host.shadersPromise = undefined;
  }
  // Forget the deleted programs: until the next init sets new ones, map streaming and drawing wait on these, and a
  // map square built against a deleted program would draw nothing for the rest of the session.
  host.mainProgram = undefined;
  host.mainAlphaProgram = undefined;
  host.npcProgram = undefined;
  host.npcProgramOpaque = undefined;
  host.projectileProgram = undefined;
  console.log("Renderer cleaned up");
}
