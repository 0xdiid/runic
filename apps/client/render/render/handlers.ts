import { isMobileMode } from "../../common/utils/DeviceUtil";
import { GameRenderer } from "../../game/GameRenderer";
import type { WebGLOsrsRendererHost } from "./hostInterface";
import {
    getCanvasTouchPos,
    requestMobileLoginKeyboard,
    resolveLoginFieldAtCanvasPoint,
    setActiveLoginFieldValue,
    syncMobileLoginInput,
    updateMobileLoginViewportBaseline,
} from "./mobileLogin";

export function onCanvasTouchStart(host: WebGLOsrsRendererHost, event: TouchEvent): void {
    if (!host.osrsClient.isOnLoginScreen()) return;
    if (!isMobileMode || !host.osrsClient.loginState.hasFields) return;
    const touch = event.changedTouches[0] ?? event.touches[0];
    if (!touch) return;
    const { x, y } = getCanvasTouchPos(host, touch);
    const field = resolveLoginFieldAtCanvasPoint(host, x, y);
    if (field === undefined) return;
    event.preventDefault();
    host.osrsClient.loginState.currentLoginField = field;
    requestMobileLoginKeyboard(host, field);
}

export function onMobileLoginViewportChange(host: WebGLOsrsRendererHost): void {
    updateMobileLoginViewportBaseline(host, true);
    host.syncMobileLoginInputPosition?.();
}

export function onMobileLoginInput(host: WebGLOsrsRendererHost, _event: Event): void {
    const input = host.mobileLoginInput;
    if (!input) return;
    setActiveLoginFieldValue(host, input.value);
}

export function onMobileLoginKeyDown(host: WebGLOsrsRendererHost, event: KeyboardEvent): void {
    if (event.key !== "Enter") return;
    event.preventDefault();
    // Single field: Enter just dismisses the keyboard.
    host.osrsClient.loginState.virtualKeyboardVisible = false;
    syncMobileLoginInput(host, false);
}

export function onMobileLoginInputFocus(host: WebGLOsrsRendererHost): void {
    host.mobileLoginInputFocused = true;
    host.mobileLoginKeyboardOpen = true;
}

export function onMobileLoginInputBlur(host: WebGLOsrsRendererHost): void {
    host.mobileLoginInputFocused = false;
    if (!host.allowMobileLoginInputBlur) {
        syncMobileLoginInput(host, true);
        return;
    }
    host.mobileLoginKeyboardOpen = false;
    host.allowMobileLoginInputBlur = false;
    host.preserveMobileLoginInputModeOnBlur = false;
    const input = host.mobileLoginInput;
    if (input) {
        setActiveLoginFieldValue(host, input.value);
    }
}

export function onServerTick(host: WebGLOsrsRendererHost, tick: number): void {
    host.lastTick = tick | 0;
}

export async function initRenderer(host: WebGLOsrsRendererHost): Promise<void> {
    await GameRenderer.prototype.init.call(host);
}

export function cleanUpRenderer(host: WebGLOsrsRendererHost): void {
    GameRenderer.prototype.cleanUp.call(host);
}

