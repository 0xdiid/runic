import type { OsrsClient } from "../OsrsClient";
import type { psxHandle } from "../../render/psx/psx";
import type { UiScaleDiagnostic } from "../../ui/UiScaleDiagnostic";

export {};

// Debug handles for the console and the tools that drive a page (a game's own tools read them by name).
declare global {
    interface Window {
        webkitAudioContext?: typeof AudioContext;
        /** The running client (its renderer is `client.renderer`). Set while a client is mounted. */
        runic?: { client: OsrsClient };
        /** `?debugResize`: log canvas resizes. */
        __RESIZE_DEBUG__?: boolean;
        /** Log every menu action. */
        __menuDebug?: boolean;
        /** Log every projectile launch. */
        DEBUG_PROJECTILES?: boolean;
        /** The UI scale diagnostic kit, in development builds. */
        __uiDiag?: UiScaleDiagnostic;
        /** The PSX render mode's settings and commands, on a PSX page. */
        __psx?: typeof psxHandle;
        /** The fx auto tier controller: tier, ceiling, change history, last sample. */
        __fxAuto?: () => Record<string, unknown>;
        /** The actor glow registry; `mute(true)` drops every glow and ignores later ones. */
        __fxActors?: { mute(on: boolean): void; clear(): void; count(): number };
        /** Pins one extra influencer `[x, z, radius, strength]`; null clears it. */
        __fxInject?: (v: [number, number, number, number] | null) => void;
        /** What the particle pass drew last frame. */
        __fxParticles?: () => Record<string, unknown>;
        /**
         * CS2 tracing: `enabled` logs each script entry, `scripts` and `groups` (active widget group)
         * filter it, and it turns itself off after `maxLines` (default 2000) lines.
         */
        __cs2Trace?: {
            enabled?: boolean;
            scripts?: number[] | Set<number> | null;
            groups?: number[] | Set<number>;
            lines?: number;
            maxLines?: number;
        };
    }
}
