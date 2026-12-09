import { readLocalStorageJson, writeLocalStorageJson } from "../../common/utils/localStorage";

export type ExperiencePreferences = {
    mode: "fidelity" | "modern";
    scale: number;
    layout: "fluid" | "fixed";
    wasdCamera: boolean;
    reduceCameraShake: boolean;
    smoothPixels: boolean;
    showStatus: boolean;
    browserTabNavigation: boolean;
};
// Stable storage key retained across the Runic rename to preserve existing preferences.
const KEY = "runecopy:experience";
export const EXPERIENCE_DEFAULTS: ExperiencePreferences = {
    mode: "fidelity", scale: 100, layout: "fluid", wasdCamera: true,
    reduceCameraShake: false, smoothPixels: false, showStatus: true, browserTabNavigation: false,
};
let cached: ExperiencePreferences | undefined;
export function normalizeExperience(raw?: Partial<ExperiencePreferences>): ExperiencePreferences {
    const defaults = EXPERIENCE_DEFAULTS;
    return {
        mode: raw?.mode === "modern" ? "modern" : "fidelity",
        scale: typeof raw?.scale === "number" && Number.isFinite(raw.scale) ? Math.max(100, Math.min(200, Math.round(raw.scale / 25) * 25)) : defaults.scale,
        layout: raw?.layout === "fixed" ? "fixed" : "fluid",
        wasdCamera: typeof raw?.wasdCamera === "boolean" ? raw.wasdCamera : defaults.wasdCamera,
        reduceCameraShake: raw?.reduceCameraShake === true,
        smoothPixels: raw?.smoothPixels === true,
        showStatus: typeof raw?.showStatus === "boolean" ? raw.showStatus : defaults.showStatus,
        browserTabNavigation: raw?.browserTabNavigation === true,
    };
}
export function getExperiencePreferences(): ExperiencePreferences {
    return cached ??= normalizeExperience(readLocalStorageJson<ExperiencePreferences>(KEY));
}
export function updateExperiencePreferences(patch: Partial<ExperiencePreferences>): ExperiencePreferences {
    cached = normalizeExperience({ ...getExperiencePreferences(), ...patch });
    writeLocalStorageJson(KEY, cached);
    return cached;
}
/** Fidelity bypasses every optional override, retaining the established client settings. */
export function getModernPreferences(): ExperiencePreferences | undefined {
    const preferences = getExperiencePreferences();
    return preferences.mode === "modern" ? preferences : undefined;
}
