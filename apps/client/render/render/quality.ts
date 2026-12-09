import { psxAdaptiveSize, psxSceneScale } from "../psx/psx";
import { computeDesktopUiMetrics } from "../../ui/DesktopUiMetrics";

import { getUiScale } from "../../ui/UiScale";
import {
    getCanvasCssSize,
    isIos,
    isMobileMode,
    isTouchDevice,
} from "../../common/utils/DeviceUtil";
import { isMobileRoot } from "../../common/gamemode/ClientLayout";
import { clamp } from "../../common/utils/MathUtil";
import { GameState } from "../../game/login";
import type { WebGLOsrsRendererHost } from "./hostInterface";
import { RENDER_CONSTANTS, BrowserQualityProfile, DESKTOP_QUALITY_PROFILE, IOS_SAFARI_QUALITY_PROFILE, MOBILE_TOUCH_QUALITY_PROFILE } from "./constants";

export function getUiSurfaceCssSize(host: WebGLOsrsRendererHost, 
        safeBufW: number,
        safeBufH: number,
    ): { cssW: number; cssH: number } {

        let cssW = 0;
        let cssH = 0;
        const canvas = host.canvas;
        if (canvas) {
            const cssSize = getCanvasCssSize(canvas);
            cssW = cssSize.width;
            cssH = cssSize.height;
        }
        if (!Number.isFinite(cssW) || cssW <= 0 || !Number.isFinite(cssH) || cssH <= 0) {
            cssW = safeBufW;
            cssH = safeBufH;
        }
        return { cssW, cssH };
    
}

export function getMobileGameplayUiScale(host: WebGLOsrsRendererHost, 
        cssW: number,
        cssH: number,
        _bufW: number,
        _bufH: number,
    ): number {

        const safeCssW = Math.max(1, cssW);
        const safeCssH = Math.max(1, cssH);
        const shortestCssEdge = Math.max(1, Math.min(safeCssW, safeCssH));
        const viewportT = clamp(
            (shortestCssEdge - RENDER_CONSTANTS.MOBILE_GAMEPLAY_UI_PHONE_EDGE) /
            (RENDER_CONSTANTS.MOBILE_GAMEPLAY_UI_TABLET_EDGE -
                RENDER_CONSTANTS.MOBILE_GAMEPLAY_UI_PHONE_EDGE),
            0,
            1,
        );
        const desiredUiScale =
            RENDER_CONSTANTS.MOBILE_GAMEPLAY_UI_MIN_SCALE +
            (RENDER_CONSTANTS.MOBILE_GAMEPLAY_UI_MAX_SCALE -
                RENDER_CONSTANTS.MOBILE_GAMEPLAY_UI_MIN_SCALE) *
            viewportT;
        return Math.max(1, desiredUiScale);
    
}

export function computeUiRenderMetrics(host: WebGLOsrsRendererHost, 
        bufW: number,
        bufH: number,
    ): {
        layoutW: number;
        layoutH: number;
        renderScaleX: number;
        renderScaleY: number;
        renderOffsetX: number;
        renderOffsetY: number;
    } {

        const safeBufW = Math.max(1, bufW | 0);
        const safeBufH = Math.max(1, bufH | 0);
        const gameState = host.osrsClient.gameState;
        const isLoginLikeState =
            gameState === GameState.DOWNLOADING || host.osrsClient.isOnLoginScreen();
        const isMobileGameplayRoot =
            isMobileMode && !isLoginLikeState && isMobileRoot(host.osrsClient.widgetManager?.rootInterface);
        const { cssW, cssH } = host.getUiSurfaceCssSize(safeBufW, safeBufH);

        if (!isLoginLikeState) {
            if (!isMobileGameplayRoot) {
                const desktopUiScale = getUiScale(cssW, cssH);
                return computeDesktopUiMetrics(safeBufW, safeBufH, cssW, desktopUiScale);
            }

            // Keep the mobile root in its own logical UI surface so handheld widgets can render
            // larger than pure scene-space widgets while still compositing into the full buffer.
            const uiScale = host.getMobileGameplayUiScale(cssW, cssH, safeBufW, safeBufH);
            const layoutW = Math.max(1, Math.round(cssW * uiScale));
            const layoutH = Math.max(1, Math.round(cssH * uiScale));
            return {
                layoutW,
                layoutH,
                renderScaleX: safeBufW / layoutW,
                renderScaleY: safeBufH / layoutH,
                renderOffsetX: 0,
                renderOffsetY: 0,
            };
        }

        // The title/login surface gets the same integer device-pixel snapping as the
        // gameplay branch above so NEAREST-sampled title sprites and bitmap fonts map
        // 1:N onto device pixels at any OS/browser scaling. The scene itself stays
        // authored at native fixed-mode size (no interface scaling on the title
        // screen, matching OSRS). Layout uses ceil so the scale stays exact; up to
        // one device pixel at the right/bottom edge is clipped instead of letting the
        // ratio drift fractional (which made login text resample unevenly).
        const dprComponent = Math.max(1, Math.round(safeBufW / Math.max(1, cssW)));
        const layoutW = Math.max(1, Math.ceil(safeBufW / dprComponent));
        const layoutH = Math.max(1, Math.ceil(safeBufH / dprComponent));

        return {
            layoutW,
            layoutH,
            renderScaleX: dprComponent,
            renderScaleY: dprComponent,
            renderOffsetX: 0,
            renderOffsetY: 0,
        };
    
}

export function getUiRenderMetrics(host: WebGLOsrsRendererHost, 
        bufW: number,
        bufH: number,
    ): {
        layoutW: number;
        layoutH: number;
        renderScaleX: number;
        renderScaleY: number;
        renderOffsetX: number;
        renderOffsetY: number;
    } {

        return host.computeUiRenderMetrics(bufW, bufH);
    
}

export function getCanvasResolutionScale(host: WebGLOsrsRendererHost, cssWidth: number, cssHeight: number): number {

        if (typeof window === "undefined") {
            return 1;
        }

        const dpr = window.devicePixelRatio || 1;
        if (!Number.isFinite(dpr) || dpr <= 1) {
            return 1;
        }

        const gameState = host.osrsClient.gameState;
        const isLoginLikeState =
            gameState === GameState.DOWNLOADING || host.osrsClient.isOnLoginScreen();

        // Render the backing store at the device's real pixel ratio, including
        // fractional values (125%/150% Windows scaling, browser zoom on Retina),
        // so the 3D scene is always native-resolution. computeUiRenderMetrics
        // snaps the widget render scale to an integer device-pixel ratio so
        // NEAREST-sampled sprites and bitmap fonts stay pixel-perfect.
        // Handhelds cap at 2 for fill-rate/memory; the iOS scene framebuffer is
        // compensated via its quality profile so 3D cost stays flat.
        const maxScale = isLoginLikeState ? 3 : isMobileMode ? 2 : 3;
        const targetScale = Math.min(dpr, maxScale);

        const safeCssWidth = Number.isFinite(cssWidth) ? Math.max(1, cssWidth) : 1;
        const safeCssHeight = Number.isFinite(cssHeight) ? Math.max(1, cssHeight) : 1;
        const maxPixelCount = isTouchDevice ? 6_000_000 : 12_000_000;
        const targetPixelCount = safeCssWidth * safeCssHeight * targetScale * targetScale;
        if (targetPixelCount <= maxPixelCount) {
            return targetScale;
        }

        const cappedScale = Math.sqrt(maxPixelCount / (safeCssWidth * safeCssHeight));
        return Math.max(1, Math.min(targetScale, cappedScale));
    
}

export function resolveBrowserQualityProfile(host: WebGLOsrsRendererHost, ): BrowserQualityProfile {

        if (!isTouchDevice) {
            return DESKTOP_QUALITY_PROFILE;
        }
        if (isIos) {
            return IOS_SAFARI_QUALITY_PROFILE;
        }
        return MOBILE_TOUCH_QUALITY_PROFILE;
    
}

export function syncBrowserQualityProfile(host: WebGLOsrsRendererHost, ): BrowserQualityProfile {

        const profile = host.resolveBrowserQualityProfile();
        host.activeQualityProfile = profile;
        if (host.activeQualityProfileKey !== profile.key) {
            host.activeQualityProfileKey = profile.key;
            host.fxaaEnabled = profile.fxaaEnabled;
            host.needsFramebufferUpdate = true;
        }
        return profile;
    
}

export function getActiveQualityProfileKey(host: WebGLOsrsRendererHost, ): string {

        return host.syncBrowserQualityProfile().key;
    
}

export function getActiveQualityProfileLabel(host: WebGLOsrsRendererHost, ): string {

        return host.syncBrowserQualityProfile().label;
    
}

export function getSceneResolutionScale(host: WebGLOsrsRendererHost, ): number {
        // PSX render mode: the scene at a PS1-class internal resolution (render/psx/psx.ts); undefined when off
        const psxScale = host.osrsClient.isOnLoginScreen() ? undefined : psxSceneScale(host.app?.height | 0);
        if (psxScale !== undefined) {
            host.osrsClient.mobileEffectiveResolutionScale = psxScale;
            return psxScale;
        }

        if (!isTouchDevice || host.osrsClient.isOnLoginScreen()) {
            host.osrsClient.mobileEffectiveResolutionScale = 1;
            return 1;
        }
        const profile = host.syncBrowserQualityProfile();
        const scale = Math.max(0.5, Math.min(1, profile.defaultSceneScale || 1));
        host.osrsClient.mobileEffectiveResolutionScale = scale;
        return scale;
    
}

export function getSceneRenderSize(host: WebGLOsrsRendererHost, ): { width: number; height: number } {
        // PSX zoom-adaptive pixel size (render/psx/psx.ts): exact integer-factor sizes; undefined when off
        const adaptive = host.osrsClient.isOnLoginScreen() ? undefined : psxAdaptiveSize(host.app.width | 0, host.app.height | 0);
        if (adaptive) {
            return { width: adaptive.width, height: adaptive.height };
        }

        const scale = host.getSceneResolutionScale();
        return {
            width: Math.max(1, Math.round(host.app.width * scale)),
            height: Math.max(1, Math.round(host.app.height * scale)),
        };
    
}

export function syncSceneFramebufferSize(host: WebGLOsrsRendererHost, ): void {

        if (!host.app) {
            return;
        }
        const desired = host.getSceneRenderSize();
        if (
            (desired.width | 0) !== (host.sceneRenderWidth | 0) ||
            (desired.height | 0) !== (host.sceneRenderHeight | 0)
        ) {
            host.needsFramebufferUpdate = true;
        }
    
}

export function scaleViewportRectToSceneBuffer(host: WebGLOsrsRendererHost, rect: {
        x: number;
        y: number;
        width: number;
        height: number;
    }): { x: number; y: number; width: number; height: number } {

        const sceneWidth = Math.max(1, host.sceneRenderWidth | 0);
        const sceneHeight = Math.max(1, host.sceneRenderHeight | 0);
        const appWidth = Math.max(1, host.app.width | 0);
        const appHeight = Math.max(1, host.app.height | 0);
        return {
            x: Math.max(0, Math.round((rect.x / appWidth) * sceneWidth)),
            y: Math.max(0, Math.round((rect.y / appHeight) * sceneHeight)),
            width: Math.max(1, Math.round((rect.width / appWidth) * sceneWidth)),
            height: Math.max(1, Math.round((rect.height / appHeight) * sceneHeight)),
        };
    
}

export function shouldUseDirectTextureScenePass(host: WebGLOsrsRendererHost, ): boolean {

        return false;
    
}

export function getSceneViewportWidgetRect(host: WebGLOsrsRendererHost, ): { x: number; y: number; width: number; height: number } {

        const widgetManager = host.osrsClient.widgetManager;
        const viewport = widgetManager?.viewportWidget as any;
        const fallbackWidth = Math.max(1, (host.app.width || host.canvas.width || 1) | 0);
        const fallbackHeight = Math.max(1, (host.app.height || host.canvas.height || 1) | 0);
        const layoutWidth = Math.max(1, (widgetManager?.canvasWidth || fallbackWidth) | 0);
        const layoutHeight = Math.max(1, (widgetManager?.canvasHeight || fallbackHeight) | 0);
        const scaleX = fallbackWidth / layoutWidth;
        const scaleY = fallbackHeight / layoutHeight;
        const rawX =
            typeof viewport?._absLogicalX === "number"
                ? viewport._absLogicalX
                : typeof viewport?._absX === "number"
                    ? Math.round(viewport._absX / scaleX)
                    : typeof viewport?.x === "number"
                        ? viewport.x
                        : 0;
        const rawY =
            typeof viewport?._absLogicalY === "number"
                ? viewport._absLogicalY
                : typeof viewport?._absY === "number"
                    ? Math.round(viewport._absY / scaleY)
                    : typeof viewport?.y === "number"
                        ? viewport.y
                        : 0;
        // Without a viewport widget (no root interface open) the scene fills the layout.
        const rawWidth = typeof viewport?.width === "number" ? viewport.width | 0 : layoutWidth;
        const rawHeight = typeof viewport?.height === "number" ? viewport.height | 0 : layoutHeight;

        return {
            x: Math.round(rawX * scaleX),
            y: Math.round(rawY * scaleY),
            width: Math.max(1, Math.round(rawWidth * scaleX)),
            height: Math.max(1, Math.round(rawHeight * scaleY)),
        };
    
}
