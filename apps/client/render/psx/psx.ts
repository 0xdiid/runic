/**
 * PSX render mode: an experiment that draws the whole 3D scene the way a
 * PlayStation 1 game did (after https://www.david-colson.com/2021/11/30/ps1-style-renderer.html), so the owners can
 * walk the world in it and decide. The interface (widgets, chat, menus, overhead text) is never touched.
 *
 * Off unless asked for: the game's game.json (client.psx = a look), a build with `VITE_RENDER_STYLE=psx`, `?psx=<look>` on the URL, or `::psx on`
 * (stored per browser, then a reload). With it off the shaders are compiled without `#define PSX`, the scene
 * uniform block keeps its stock size, and every hook below is a no-op, so the stock renderer is unchanged.
 *
 * Every effect is independent and live (the next frame):
 * - res      internal resolution of the scene: 320 (240 lines), 480 (270), 640 (360) or native. The scene
 *            framebuffer keeps the canvas aspect, so "320" on a 16:9 canvas is 427 x 240.
 * - nearest  nearest-neighbour upscale of the scene (else the stock bilinear blit)
 * - snap     vertices snapped to the internal resolution's pixel grid (the GTE's integer screen coordinates)
 * - affine   affine (screen-linear) texture mapping, no perspective correction
 * - light    "model" (the client's own per-vertex / per-face lighting) or "flat" (one colour per face)
 * - fog      depth cueing: view depth, from `fogStart` to `fogEnd` tiles beyond the camera's focus, to `fogColor`
 *            ("sky" = the scene's sky / clear colour, which is near-black indoors)
 * - unlit    testing: force every textured actor face (players, NPCs) to full brightness, as render type 3 does per
 *            face in cache data (docs/moo/unlit-actors.md)
 * - c15      15-bit colour (5:5:5); `dither` adds the 4x4 ordered dither the PS1 used on shaded polygons
 */
import type { UniformBuffer } from "picogl";

import { gameConfig } from "../../config/gameConfig";


export type PsxRes = "320" | "480" | "640" | "native";
export const PSX_RES_LINES: Record<Exclude<PsxRes, "native">, number> = { "320": 240, "480": 270, "640": 360 };

export interface PsxSettings {
    on: boolean;
    res: PsxRes;
    nearest: boolean;
    snap: boolean;
    affine: boolean;
    light: "model" | "flat";
    fog: boolean;
    fogStart: number;
    fogEnd: number;
    /** "sky" or a #rrggbb colour */
    fogColor: string;
    c15: boolean;
    dither: boolean;
    /** zoom-adaptive pixel size (overrides `res`): the pixel size follows the camera distance */
    adaptive: boolean;
    /** integer upscale factors only (uniform square pixels), switched with hysteresis; else fractional */
    integer: boolean;
    /** pixel size in CSS px at the closest zoom (`zoomNear`) and the furthest (`zoomFar`) */
    pixelAtNear: number;
    pixelAtFar: number;
    /** curve exponent from near to far (1 = linear in camera distance) */
    curve: number;
    /** zoom, as the on-screen size of a tile at the camera focus in CSS px: at the closest zoom and the furthest */
    zoomNear: number;
    zoomFar: number;
    /** device px of slack before the integer factor changes */
    hysteresis: number;
    /** vertex-snap grid in internal pixels (1 = the pixel grid, 0 = no snap) */
    snapStrength: number;
    /** fog distances scale with the camera distance */
    fogScale: boolean;
    /** testing: draw every textured actor face at full brightness (the cache's render type 3, for all faces) */
    unlit: boolean;
}

const ADAPTIVE_OFF = { unlit: false, adaptive: false, integer: true, pixelAtNear: 2.7, pixelAtFar: 1.3, curve: 1, zoomNear: 200, zoomFar: 40, hysteresis: 0.35, snapStrength: 1, fogScale: true };

/** Named looks. "full" is the article's; "tasteful" keeps the grain and loses the noise. */
export const PSX_LOOKS: Record<string, Omit<PsxSettings, "on">> = {
    // the article's look, kept as a parameter preset
    full: { res: "320", nearest: true, snap: true, affine: true, light: "flat", fog: true, fogStart: 2, fogEnd: 14, fogColor: "sky", c15: true, dither: true, ...ADAPTIVE_OFF },
    // tasteful, zoom-adaptive: the default
    tasteful: { res: "480", nearest: true, snap: true, affine: false, light: "model", fog: true, fogStart: 6, fogEnd: 24, fogColor: "sky", c15: false, dither: false, ...ADAPTIVE_OFF, adaptive: true },
    // the first tasteful: a fixed 480x270, for comparison
    tasteful480: { res: "480", nearest: true, snap: true, affine: false, light: "model", fog: true, fogStart: 6, fogEnd: 24, fogColor: "sky", c15: false, dither: false, ...ADAPTIVE_OFF, fogScale: false },
    native: { res: "native", nearest: false, snap: false, affine: false, light: "model", fog: false, fogStart: 2, fogEnd: 14, fogColor: "sky", c15: false, dither: false, ...ADAPTIVE_OFF },
};

const STORE_KEY = "psx:render";

function envStyle(): string | undefined {
    try {
        return (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_RENDER_STYLE;
    } catch {
        return undefined;
    }
}

/** The look the game asks for in game.json (client.psx), if any. */
function gameLook(): string | undefined {
    try {
        const look = gameConfig.client?.psx;
        return look && look in PSX_LOOKS ? look : undefined;
    } catch {
        return undefined;
    }
}

function query(): URLSearchParams {
    return new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
}

function readStore(): { on?: boolean } {
    try {
        return JSON.parse(window.localStorage.getItem(STORE_KEY) ?? "{}") ?? {};
    } catch {
        return {};
    }
}

let available: boolean | undefined;

/** Whether this page renders with the PSX shaders at all (decided once, at boot). */
export function psxAvailable(): boolean {
    if (available === undefined) {
        const q = query();
        const p = q.get("psx");
        available = envStyle() === "psx" || gameLook() !== undefined || (p !== null && p !== "0" && p !== "off") || readStore().on === true;
        if (p === "0" || p === "off") available = false;
    }
    return available;
}

const onOff = (v: string | null, d: boolean) => (v === null ? d : v === "1" || v === "on" || v === "true");
const num = (v: string | null, d: number) => (v !== null && Number.isFinite(Number(v)) ? Number(v) : d);

const pick = (l: Omit<PsxSettings, "on">) => ({ adaptive: l.adaptive, integer: l.integer, pixelAtNear: l.pixelAtNear, pixelAtFar: l.pixelAtFar, curve: l.curve, zoomNear: l.zoomNear, zoomFar: l.zoomFar, hysteresis: l.hysteresis, snapStrength: l.snapStrength, fogScale: l.fogScale });

function initialSettings(): PsxSettings {
    const q = query();
    const fog = gameConfig.client?.psxFog;
    const p = q.get("psx");
    const look = PSX_LOOKS[p ?? ""] ?? PSX_LOOKS[gameLook() ?? ""] ?? PSX_LOOKS.tasteful;
    const res = q.get("psxres");
    const light = q.get("psxlight");
    const color = q.get("psxfogcolor");
    return {
        on: true,
        res: res === "320" || res === "480" || res === "640" || res === "native" ? res : look.res,
        nearest: onOff(q.get("psxnearest"), look.nearest),
        snap: onOff(q.get("psxsnap"), look.snap),
        affine: onOff(q.get("psxaffine"), look.affine),
        light: light === "flat" || light === "model" ? light : look.light,
        fog: onOff(q.get("psxfog"), look.fog),
        fogStart: num(q.get("psxfogstart"), fog?.start ?? look.fogStart),
        fogEnd: num(q.get("psxfogend"), fog?.end ?? look.fogEnd),
        fogColor: color && (color === "sky" || /^#?[0-9a-f]{6}$/i.test(color)) ? (color === "sky" ? "sky" : "#" + color.replace("#", "")) : look.fogColor,
        unlit: onOff(q.get("psxunlit"), look.unlit),
        c15: onOff(q.get("psx15"), look.c15),
        dither: onOff(q.get("psxdither"), look.dither),
        ...pick(look),
        ...(q.get("psxadaptive") !== null ? { adaptive: onOff(q.get("psxadaptive"), look.adaptive) } : {}),
        ...(q.get("psxinteger") !== null ? { integer: onOff(q.get("psxinteger"), look.integer) } : {}),
    };
}

let settings: PsxSettings | undefined;
const listeners = new Set<() => void>();

export function psxSettings(): PsxSettings {
    if (!settings) settings = initialSettings();
    return settings;
}

export function setPsx(patch: Partial<PsxSettings>): void {
    Object.assign(psxSettings(), patch);
    for (const l of listeners) l();
}

export function onPsxChange(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
}

// ---- zoom-adaptive pixel size ----

let currentK = 0;
/** the shorter canvas edge (CSS px) below which the adaptive pixel size shrinks with the screen */
const SMALL_SCREEN_EDGE = 720;
const status = { zoom: 0, pixCss: 0, factor: 0, scene: [0, 0] as [number, number] };

/**
 * The adaptive internal resolution for a canvas, or undefined when not adaptive. The pixel size in CSS px follows the
 * camera's orbit distance from `pixelAtNear` (closest) to `pixelAtFar` (furthest) along t^curve. In integer mode the
 * upscale factor is the nearest whole number of device px, changed only when the target leaves it by more than
 * 0.5 + hysteresis, and the scene buffer is ceil(canvas / factor) so every scene pixel covers exactly factor^2.
 */
export function psxAdaptiveSize(appW: number, appH: number): { width: number; height: number; factor: number } | undefined {
    if (!psxAvailable()) return undefined;
    const s = psxSettings();
    if (!s.on || !s.adaptive || !(appW > 0 && appH > 0)) return undefined;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    // OSRS zooms by field of view, not distance: the zoom is how big a tile looks at the focus
    const t = Math.max(0, Math.min(1, (s.zoomNear - tilePx) / (Math.abs(s.zoomNear - s.zoomFar) < 0.01 ? 0.01 : s.zoomNear - s.zoomFar)));
    // the pixel sizes are tuned for a desktop window: a smaller screen gets smaller pixels, so it keeps as many lines
    const small = Math.min(1, Math.min(appW, appH) / dpr / SMALL_SCREEN_EDGE);
    const pixCss = (s.pixelAtNear + (s.pixelAtFar - s.pixelAtNear) * Math.pow(t, Math.max(0.05, s.curve))) * small;
    const pixDev = Math.max(1, pixCss * dpr);
    let factor: number;
    let width: number;
    let height: number;
    if (s.integer) {
        if (!currentK || pixDev > currentK + 0.5 + s.hysteresis || pixDev < currentK - 0.5 - s.hysteresis) currentK = Math.max(1, Math.round(pixDev));
        factor = currentK;
        width = Math.ceil(appW / factor);
        height = Math.ceil(appH / factor);
    } else {
        factor = pixDev;
        width = Math.max(1, Math.round(appW / factor));
        height = Math.max(1, Math.round(appH / factor));
    }
    status.zoom = tilePx;
    status.pixCss = pixCss;
    status.factor = factor;
    status.scene = [width, height];
    return { width, height, factor };
}

/** Where the scene blit lands: integer adaptive mode maps the scene buffer at exactly `factor`, anchored top-left. */
export function psxBlitRect(appH: number, sceneW: number, sceneH: number): { x0: number; y0: number; x1: number; y1: number } | undefined {
    if (!psxAvailable()) return undefined;
    const s = psxSettings();
    if (!s.on || !s.adaptive || !s.integer || !currentK) return undefined;
    return { x0: 0, y0: appH - sceneH * currentK, x1: sceneW * currentK, y1: appH };
}

export function psxStatus(): Readonly<typeof status> {
    return status;
}

/** The scene framebuffer scale for the chosen internal resolution, or undefined to leave the stock choice. */
export function psxSceneScale(canvasHeight: number): number | undefined {
    if (!psxAvailable()) return undefined;
    const s = psxSettings();
    if (s.on && s.adaptive && status.factor > 0) return 1 / status.factor;
    if (!s.on || s.res === "native" || !(canvasHeight > 0)) return undefined;
    return Math.max(0.02, Math.min(1, PSX_RES_LINES[s.res] / canvasHeight));
}

/** Whether the scene is upscaled with nearest filtering (the stock blit is bilinear). */
export function psxNearest(): boolean {
    return psxAvailable() && psxSettings().on && psxSettings().nearest;
}

/** The camera's focus depth (tiles), set by the follow camera; fog distances are measured beyond it. */
let focusDepth = 10;
/** The on-screen size (CSS px) of a tile at the focus, set every frame from the projection; the adaptive zoom input. */
let tilePx = 80;
export function setPsxTilePx(px: number): void {
    if (Number.isFinite(px) && px > 0) tilePx = px;
}
export function psxFocusDepth(): number {
    return focusDepth;
}
export function setPsxFocusDepth(d: number): void {
    if (Number.isFinite(d) && d > 0) focusDepth = d;
}

/** Indices of the four PSX vec4s appended to the SceneUniforms block (after its 13 stock members). */
/** After Runic's u_fogColor (13) and u_environmentTint (14) in SceneUniforms. */
export const PSX_UBO_FIRST = 15;
export const PSX_UBO_COUNT = 4;

const flags = new Float32Array(4);
const grid = new Float32Array(4);
const fog = new Float32Array(4);
const fogRange = new Float32Array(4);

function hexRgb(hex: string, out: Float32Array): void {
    const n = parseInt(hex.replace("#", ""), 16) | 0;
    out[0] = ((n >> 16) & 255) / 255;
    out[1] = ((n >> 8) & 255) / 255;
    out[2] = (n & 255) / 255;
}

/** Writes the PSX members of the scene uniform block (only on a PSX page; the block is bigger there). */
export function psxWriteUniforms(ubo: UniformBuffer, sceneWidth: number, sceneHeight: number, skyColor: ArrayLike<number>): void {
    const s = psxSettings();
    const on = s.on;
    flags[0] = on && s.snap && s.snapStrength > 0 ? 1 : 0;
    flags[1] = on && s.affine ? 1 : 0;
    flags[2] = on && s.light === "flat" ? 1 : 0;
    flags[3] = on && s.c15 ? 1 : 0;
    const snapCell = Math.max(0.05, s.snapStrength);
    grid[0] = (Math.max(1, sceneWidth) * 0.5) / snapCell;
    grid[1] = (Math.max(1, sceneHeight) * 0.5) / snapCell;
    grid[2] = on && s.c15 && s.dither ? 1 : 0;
    grid[3] = on && s.unlit ? 1 : 0;
    if (s.fogColor === "sky") {
        fog[0] = skyColor[0];
        fog[1] = skyColor[1];
        fog[2] = skyColor[2];
    } else hexRgb(s.fogColor, fog);
    fog[3] = on && s.fog ? 1 : 0;
    // fog beyond the focus; with fogScale its distances grow with the camera distance, so zooming out keeps the
    // same share of the view clear instead of fogging the room
    const fogK = s.fogScale ? Math.max(1, s.zoomNear / Math.max(1, tilePx)) : 1;
    fogRange[0] = focusDepth + s.fogStart * fogK;
    fogRange[1] = focusDepth + Math.max(s.fogEnd, s.fogStart + 0.01) * fogK;
    ubo.set(PSX_UBO_FIRST, flags).set(PSX_UBO_FIRST + 1, grid).set(PSX_UBO_FIRST + 2, fog).set(PSX_UBO_FIRST + 3, fogRange);
}

export function describePsx(): string {
    if (!psxAvailable()) return "PSX render: not loaded on this page (::psx on reloads with it).";
    const s = psxSettings();
    if (!s.on) return "PSX render: off (stock look). ::psx on | full | tasteful";
    const res = s.adaptive
        ? `adaptive ${s.pixelAtNear}..${s.pixelAtFar} css px (${s.integer ? "integer" : "fractional"}; now x${+status.factor.toFixed(2)} at tile ${status.zoom.toFixed(0)} css px, scene ${status.scene[0]}x${status.scene[1]})`
        : s.res === "native" ? "native" : `${s.res} (${PSX_RES_LINES[s.res]} lines)`;
    return `PSX render: res ${res}, nearest ${s.nearest ? "on" : "off"}, snap ${s.snap ? "on" : "off"}, affine ${s.affine ? "on" : "off"}, light ${s.light}, fog ${s.fog ? `${s.fogStart}..${s.fogEnd} ${s.fogColor}` : "off"}, unlit actors ${s.unlit ? "on" : "off"}, colour ${s.c15 ? (s.dither ? "15-bit dithered" : "15-bit") : "24-bit"}.`;
}

const USAGE =
    "Usage: ::psx on|off|tasteful|tasteful480|full|native|panel, ::psx adaptive|integer on|off, ::psx pixel <near> <far>, ::psx preset {json}, ::psx res 320|480|640|native, ::psx snap|affine|nearest|dither|15bit on|off, ::psx light model|flat, ::psx unlit on|off, ::psx fog on|off|<start> <end>|color sky|#rrggbb";

/** `::psx ...`: returns the lines to show in the chat box. */
/** The current PSX settings as a JSON preset (what "Copy settings" copies). */
export function psxPresetJson(): string {
    const { on: _on, ...rest } = psxSettings();
    return JSON.stringify(rest);
}

/** Loads a preset (JSON text or object): known keys with the right types only. Returns an error, or undefined. */
export function loadPsxPreset(input: string | Record<string, unknown>): string | undefined {
    let o: Record<string, unknown>;
    try {
        o = typeof input === "string" ? JSON.parse(input) : input;
    } catch (e) {
        return `not JSON: ${(e as Error).message}`;
    }
    if (!o || typeof o !== "object") return "not an object";
    const ref = PSX_LOOKS.tasteful as unknown as Record<string, unknown>;
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) if (k in ref && typeof v === typeof ref[k] && (typeof v !== "number" || Number.isFinite(v))) patch[k] = v;
    if (!Object.keys(patch).length) return "no known settings in it";
    setPsx({ on: true, ...(patch as Partial<PsxSettings>) });
    return undefined;
}

export function psxCommand(args: string): string[] {
    const preset = /^\s*preset\s+([\s\S]+)$/i.exec(args);
    if (preset && psxAvailable()) {
        const err = loadPsxPreset(preset[1]);
        return [err ? `PSX preset: ${err}` : describePsx()];
    }
    const [what, a, b] = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!psxAvailable()) {
        if (what === "on" || what === "full" || what === "tasteful") {
            try {
                window.localStorage.setItem(STORE_KEY, JSON.stringify({ on: true }));
            } catch {}
            setTimeout(() => window.location.reload(), 300);
            return ["PSX render: loading the PSX shaders (the page reloads)."];
        }
        return [describePsx()];
    }
    const flag = (v: string | undefined) => (v === "on" || v === "1" ? true : v === "off" || v === "0" ? false : undefined);
    switch (what) {
        case undefined:
            return [describePsx(), USAGE];
        case "on":
            setPsx({ on: true });
            break;
        case "off":
            setPsx({ on: false });
            break;
        case "unload":
            try {
                window.localStorage.removeItem(STORE_KEY);
            } catch {}
            return ["PSX render: the next load is stock (unless the URL or build asks)."];
        case "full":
        case "tasteful":
        case "tasteful480":
        case "native":
            setPsx({ on: true, ...PSX_LOOKS[what] });
            break;
        case "panel":
            togglePsxPanel();
            return [describePsx()];
        case "adaptive":
        case "integer": {
            const v = flag(a);
            if (v === undefined) return [USAGE];
            setPsx({ [what]: v });
            break;
        }
        case "pixel": {
            const near = Number(a), far = Number(b);
            if (!Number.isFinite(near) || !Number.isFinite(far)) return [USAGE];
            setPsx({ adaptive: true, pixelAtNear: Math.max(1, Math.min(8, near)), pixelAtFar: Math.max(1, Math.min(8, far)) });
            break;
        }
        case "res":
            if (a !== "320" && a !== "480" && a !== "640" && a !== "native") return [USAGE];
            setPsx({ res: a });
            break;
        case "snap":
        case "unlit":
        case "affine":
        case "nearest":
        case "dither":
        case "15bit": {
            const v = flag(a);
            if (v === undefined) return [USAGE];
            setPsx(what === "15bit" ? { c15: v } : what === "dither" ? { dither: v, ...(v ? { c15: true } : {}) } : { [what]: v });
            break;
        }
        case "light":
            if (a !== "model" && a !== "flat") return [USAGE];
            setPsx({ light: a });
            break;
        case "fog": {
            const v = flag(a);
            if (v !== undefined) setPsx({ fog: v });
            else if (a === "color" || a === "colour") {
                if (b === "sky") setPsx({ fogColor: "sky" });
                else if (b && /^#?[0-9a-f]{6}$/.test(b)) setPsx({ fogColor: "#" + b.replace("#", "") });
                else return [USAGE];
            } else if (a !== undefined && b !== undefined && Number.isFinite(Number(a)) && Number.isFinite(Number(b))) setPsx({ fog: true, fogStart: Number(a), fogEnd: Number(b) });
            else return [USAGE];
            break;
        }
        default:
            return [USAGE];
    }
    return [describePsx()];
}

// ---- the dev panel: a small DOM overlay over the canvas (not part of the game UI) ----

let panel: HTMLDivElement | undefined;
let panelOpen = false;

export function togglePsxPanel(open?: boolean): void {
    if (typeof document === "undefined" || !psxAvailable()) return;
    panelOpen = open ?? !panelOpen;
    ensurePanel();
    renderPanel();
}

function ensurePanel(): void {
    if (panel) return;
    panel = document.createElement("div");
    panel.id = "psx-panel";
    panel.style.cssText =
        "position:fixed;left:8px;bottom:8px;z-index:99999;font:12px/1.35 system-ui,sans-serif;color:#e8e8e8;background:rgba(18,18,24,.88);border:1px solid #444;border-radius:6px;padding:6px 8px;user-select:none;max-width:260px";
    document.body.appendChild(panel);
    onPsxChange(renderPanel);
}

function renderPanel(): void {
    if (!panel) return;
    const s = psxSettings();
    if (!panelOpen) {
        panel.innerHTML = `<button data-k="open" style="all:unset;cursor:pointer;font-weight:600">PSX ${s.on ? "on" : "off"} &#9656;</button>`;
    } else {
        const chk = (k: keyof PsxSettings, label: string) => `<label style="display:block"><input type="checkbox" data-k="${k}" ${s[k] ? "checked" : ""}> ${label}</label>`;
        const sel = (k: keyof PsxSettings, opts: string[]) => `<select data-k="${k}">${opts.map((o) => `<option ${String(s[k]) === o ? "selected" : ""}>${o}</option>`).join("")}</select>`;
        const rng = (k: keyof PsxSettings, label: string, lo: number, hi: number, step: number) =>
            `<label style="display:flex;gap:4px;align-items:center">${label}<input data-k="${k}" data-n="1" type="range" min="${lo}" max="${hi}" step="${step}" value="${s[k]}" style="flex:1"><span style="width:34px;text-align:right">${s[k]}</span></label>`;
        panel.innerHTML = `<div style="display:flex;justify-content:space-between;gap:8px;margin-bottom:4px"><b>PSX render</b><button data-k="close" style="all:unset;cursor:pointer">&#10005;</button></div>
            <div style="margin-bottom:4px">${["tasteful", "tasteful480", "full", "native"].map((l) => `<button data-look="${l}">${l}</button>`).join(" ")}</div>
            ${chk("on", "PSX on")}
            <div id="psx-readout" style="font:11px ui-monospace,monospace;opacity:.85;margin:2px 0 4px"></div>
            ${chk("adaptive", "zoom-adaptive pixel size")}${chk("integer", "integer upscale (uniform pixels)")}
            ${rng("pixelAtNear", "px at near", 1, 6, 0.1)}${rng("pixelAtFar", "px at far", 1, 6, 0.1)}${rng("curve", "curve", 0.2, 3, 0.05)}
            ${rng("zoomNear", "near: tile px", 20, 300, 1)}${rng("zoomFar", "far: tile px", 10, 200, 1)}${rng("hysteresis", "hysteresis", 0, 1, 0.05)}
            <label style="display:block">fixed resolution ${sel("res", ["320", "480", "640", "native"])}</label>
            ${chk("nearest", "nearest upscale")}${chk("snap", "vertex snap")}${rng("snapStrength", "snap grid", 0, 4, 0.25)}
            ${chk("affine", "affine textures")}
            <label style="display:block">lighting ${sel("light", ["model", "flat"])}</label>
            ${chk("fog", "fog")}${chk("fogScale", "fog scales with zoom")}${rng("fogStart", "fog start", -10, 40, 0.5)}${rng("fogEnd", "fog end", 0, 80, 0.5)}
            <label style="display:block">fog colour <input data-k="fogSky" type="checkbox" ${s.fogColor === "sky" ? "checked" : ""}> sky <input data-k="fogColor" type="color" value="${s.fogColor === "sky" ? "#000000" : s.fogColor}"></label>
            ${chk("unlit", "unlit actors (testing)")}
            ${chk("c15", "15-bit colour")}${chk("dither", "ordered dither")}
            <div style="display:flex;gap:4px;margin-top:6px"><button data-k="copy">Copy settings</button><button data-k="load">Load…</button></div>
            <textarea data-k="json" placeholder="paste a preset, then Load" style="display:none;width:100%;height:60px;font:10px monospace;margin-top:4px"></textarea>`;
    }
    panel.onclick = (e) => {
        const t = e.target as HTMLElement;
        const k = t.dataset.k;
        if (k === "open") togglePsxPanel(true);
        else if (k === "close") togglePsxPanel(false);
        else if (t.dataset.look) setPsx({ on: true, ...PSX_LOOKS[t.dataset.look] });
        else if (k === "copy") {
            const json = psxPresetJson();
            console.log("[psx] preset", json);
            void navigator.clipboard?.writeText(json).then(
                () => (t.textContent = "Copied"),
                () => (t.textContent = "See console"),
            );
        } else if (k === "load") {
            const ta = panel!.querySelector<HTMLTextAreaElement>("textarea[data-k=json]");
            if (!ta) return;
            if (ta.style.display === "none") ta.style.display = "block";
            else if (ta.value.trim()) {
                const err = loadPsxPreset(ta.value.trim());
                if (err) t.textContent = err.slice(0, 24);
            }
        }
    };
    panel.onchange = (e) => {
        const t = e.target as HTMLInputElement;
        const k = t.dataset.k;
        if (!k || k === "json") return;
        if (t.dataset.n) setPsx({ [k]: Number(t.value) });
        else if (k === "fogSky") setPsx({ fogColor: t.checked ? "sky" : "#000000" });
        else if (k === "fogColor") setPsx({ fogColor: t.value });
        else if (t.type === "checkbox") setPsx({ [k]: t.checked, ...(k === "dither" && t.checked ? { c15: true } : {}) });
        else setPsx({ [k]: t.value } as Partial<PsxSettings>);
    };
    // sliders show their value while dragging and apply live
    panel.oninput = (e) => {
        const t = e.target as HTMLInputElement;
        if (t.type !== "range" || !t.dataset.k) return;
        const span = t.nextElementSibling;
        if (span) span.textContent = t.value;
        Object.assign(psxSettings(), { [t.dataset.k]: Number(t.value) });
    };
    // keep keystrokes in the panel's inputs out of the game
    panel.onkeydown = (e) => e.stopPropagation();
}

function updateReadout(): void {
    const el = panel?.querySelector("#psx-readout");
    if (!el) return;
    const s = psxSettings();
    const st = psxStatus();
    el.textContent = !s.on ? "off" : s.adaptive
        ? `tile ${st.zoom.toFixed(0)} css px | pixel ${st.pixCss.toFixed(2)} css (x${+st.factor.toFixed(2)} dev) | scene ${st.scene[0]}x${st.scene[1]}`
        : `fixed ${s.res} | tile ${tilePx.toFixed(0)} css px`;
}

/** `window.__psx`. */
export const psxHandle = { settings: psxSettings, set: setPsx, command: psxCommand, looks: PSX_LOOKS, panel: togglePsxPanel, status: psxStatus, preset: psxPresetJson, load: loadPsxPreset };

/** Called once at boot on a PSX page: the panel (collapsed unless `?psxpanel=1`; none with `?psxpanel=0`) and a console handle. */
export function installPsx(): void {
    if (!psxAvailable() || typeof window === "undefined") return;
    window.__psx = psxHandle;
    setInterval(updateReadout, 250);
    // The dev panel (and its corner chip) only on request: ?psxpanel (open with =1), or ::psx panel.
    const p = query().get("psxpanel");
    if (p === null || p === "0") return;
    const start = () => togglePsxPanel(p === "1");
    if (document.body) start();
    else window.addEventListener("DOMContentLoaded", start, { once: true });
}
