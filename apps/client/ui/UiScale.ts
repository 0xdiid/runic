import { getModernPreferences } from "../game/preferences/ExperiencePreferences";
const SCALE_STORAGE_KEY = "osrs.runeliteUiScale";

export const RUNELITE_DEFAULT_UI_SCALE = 1;
export const RUNELITE_MIN_UI_SCALE = 1;
export const RUNELITE_MAX_UI_SCALE = 5;
export const OSRS_INTERFACE_SCALING_DEFAULT_PERCENT = 100;
export const OSRS_INTERFACE_SCALING_MIN_DESKTOP_PERCENT = 100;
export const OSRS_INTERFACE_SCALING_MAX_PERCENT = 400;

let manualScaleOverride: number | null = null;
let overrideLoaded = false;

function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) return min;
    if (value < min) return min;
    if (value > max) return max;
    return value;
}

function normalizeUiScale(scale: number): number {
    return clamp(scale, RUNELITE_MIN_UI_SCALE, RUNELITE_MAX_UI_SCALE);
}

function loadOverride(): number | null {
    if (typeof localStorage === "undefined") return null;
    try {
        const raw = localStorage.getItem(SCALE_STORAGE_KEY);
        if (raw === null) return null;
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return null;
        return normalizeUiScale(parsed);
    } catch {
        return null;
    }
}

function ensureOverrideLoaded(): void {
    if (overrideLoaded) return;
    overrideLoaded = true;
    manualScaleOverride = loadOverride();
}

export function normalizeOsrsInterfaceScalingPercent(
    percent: number,
    minPercent: number = OSRS_INTERFACE_SCALING_MIN_DESKTOP_PERCENT,
): number {
    return Math.round(clamp(percent, minPercent, OSRS_INTERFACE_SCALING_MAX_PERCENT));
}

export function scaleFromOsrsInterfaceScalingPercent(percent: number): number {
    return normalizeUiScale(
        normalizeOsrsInterfaceScalingPercent(percent) / OSRS_INTERFACE_SCALING_DEFAULT_PERCENT,
    );
}

export function osrsInterfaceScalingPercentFromScale(scale: number): number {
    const normalized = normalizeUiScale(scale);
    return normalizeOsrsInterfaceScalingPercent(
        normalized * OSRS_INTERFACE_SCALING_DEFAULT_PERCENT,
    );
}

export function getOsrsInterfaceScalingPercent(): number {
    return osrsInterfaceScalingPercentFromScale(getUiScale());
}

export function getDefaultUiScale(): number {
    return RUNELITE_DEFAULT_UI_SCALE;
}

/**
 * Not viewport-auto: RuneLite defaults to unstretched 1x unless stretched mode is explicitly enabled.
 */
export function computeAutoScale(_cssW: number, _cssH: number): number {
    return getDefaultUiScale();
}

/**
 * Get the effective RuneLite-style UI scale. Viewport size is accepted for API
 * compatibility but does not affect desktop scaling.
 */
export function getUiScale(_cssW?: number, _cssH?: number): number {
    const modern = getModernPreferences();
    if (modern) return modern.scale / 100;
    ensureOverrideLoaded();
    return manualScaleOverride ?? getDefaultUiScale();
}

/** Set a manual UI scale override. Pass `null` to revert to RuneLite's default unstretched size. */
export function setUiScale(scale: number | null): void {
    overrideLoaded = true;
    if (scale === null) {
        manualScaleOverride = null;
        if (typeof localStorage !== "undefined") {
            try {
                localStorage.removeItem(SCALE_STORAGE_KEY);
            } catch {}
        }
        return;
    }

    const clamped = normalizeUiScale(scale);
    manualScaleOverride = clamped;
    if (typeof localStorage !== "undefined") {
        try {
            localStorage.setItem(SCALE_STORAGE_KEY, String(clamped));
        } catch {}
    }
}

export function setOsrsInterfaceScalingPercent(percent: number): void {
    const normalized = normalizeOsrsInterfaceScalingPercent(percent);
    if (normalized === OSRS_INTERFACE_SCALING_DEFAULT_PERCENT) {
        setUiScale(null);
    } else {
        setUiScale(scaleFromOsrsInterfaceScalingPercent(normalized));
    }
}
