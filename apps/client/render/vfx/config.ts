/**
 * Renderer VFX configuration (docs/RENDERER-VFX-AUDIT.md, E8): quality tier, per-effect toggles and strengths,
 * named looks, and the precedence between everything that can set them. Modelled on render/psx/psx.ts.
 *
 * Precedence, lowest to highest:
 *   defaults < game.json client.fx < the active environment region's `fx` < `?fx=` < localStorage < `::fx`
 *
 * Off unless asked for. With fx off (the default) no shader is compiled with `#define VFX`, no GL resource is
 * created and every hook in vfx/index.ts is a no-op, so the stock renderer is unchanged.
 */
import { gameConfig } from "../../config/gameConfig";
import { FX_HDR_MODES, FX_LOOKS as LOOKS, FX_QUALITIES, FX_QUALITY_SETTINGS, FX_RANGES } from "../../../../packages/world-authoring/src/fx";
import { type AutoTierName, startTierFor } from "./autoTier";

export { FX_HDR_MODES, FX_QUALITIES, FX_QUALITY_SETTINGS, FX_RANGES };
export type FxQuality = (typeof FX_QUALITIES)[number];
/** What a layer may ask for: a fixed tier, or `auto` (the tier follows the measured frame time, see autoTier.ts). */
export type FxQualitySetting = (typeof FX_QUALITY_SETTINGS)[number];
/** HDR scene colour (RGBA16F): off (default), on (when the float render targets exist, else silently LDR), or auto. */
export type FxHdr = (typeof FX_HDR_MODES)[number];

/** The resolved settings of every layer: `quality` may be `auto`. `getFx()` hands the renderer an FxConfig whose quality is a concrete tier. */
export type FxSettings = {
    quality: FxQualitySetting;
    /** The highest tier `auto` may pick. */
    autoCeiling: Exclude<FxQuality, "off">;
    hdr: FxHdr;
    bloom: { enabled: boolean; threshold: number; intensity: number; radius: number };
    emissive: { enabled: boolean; strength: number };
    water: { enabled: boolean; strength: number };
    particles: { enabled: boolean; strength: number };
    interactive: { enabled: boolean; strength: number };
    /** Colour animation of authored shimmer, flow and pulse (FX_BIT.anim); off draws them as their static stock look. */
    anim: { enabled: boolean };
    /** `dir` is a compass heading in degrees (0 = north, clockwise) the wind blows towards. */
    wind: { dir: number; strength: number };
};

/** What the renderer reads each frame (`getFx()`): the settings with `quality` resolved to the live tier. */
export type FxConfig = Omit<FxSettings, "quality"> & { quality: FxQuality };

type Group<T> = boolean | Partial<T>;
/** What game.json `client.fx`, a region's `fx`, a URL, localStorage or `::fx` may hold. Every field is optional. */
export type FxInput = {
    /** A named look (FX_LOOKS) applied first; the other fields of the same input override it. */
    look?: string;
    /** Turns fx on at `medium` when the layers below leave it `off` (what `on` means); never lowers a quality. */
    enable?: boolean;
    quality?: FxQualitySetting;
    autoCeiling?: Exclude<FxQuality, "off">;
    hdr?: FxHdr;
    bloom?: Group<FxConfig["bloom"]>;
    emissive?: Group<FxConfig["emissive"]>;
    water?: Group<FxConfig["water"]>;
    particles?: Group<FxConfig["particles"]>;
    interactive?: Group<FxConfig["interactive"]>;
    anim?: Group<FxConfig["anim"]>;
    wind?: Partial<FxConfig["wind"]>;
};

/** One precedence layer: a label for messages, and an input (an object, or a string: a look name, `on` or `off`). */
export type FxLayer = { source: string; input: FxInput | string | undefined | null };

export const FX_DEFAULTS: Readonly<FxSettings> = Object.freeze({
    quality: "off",
    autoCeiling: "high",
    hdr: "off",
    bloom: { enabled: true, threshold: 0.85, intensity: 0.35, radius: 0.5 },
    emissive: { enabled: true, strength: 0.6 },
    water: { enabled: true, strength: 0.5 },
    particles: { enabled: true, strength: 0.5 },
    interactive: { enabled: true, strength: 0.5 },
    anim: { enabled: true },
    wind: { dir: 60, strength: 0.2 },
});

/** Named looks (world-authoring fx.ts), applied over the defaults. */
export const FX_LOOKS: Readonly<Record<string, FxInput>> = LOOKS;

const GROUPS = ["bloom", "emissive", "water", "particles", "interactive", "anim", "wind"] as const;
const KEYS: Record<string, readonly string[]> = {
    "": ["look", "enable", "quality", "autoCeiling", "hdr", ...GROUPS],
    bloom: ["enabled", "threshold", "intensity", "radius"],
    emissive: ["enabled", "strength"],
    water: ["enabled", "strength"],
    particles: ["enabled", "strength"],
    interactive: ["enabled", "strength"],
    anim: ["enabled"],
    wind: ["dir", "strength"],
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function clone(c: FxSettings): FxSettings {
    return {
        quality: c.quality,
        autoCeiling: c.autoCeiling,
        hdr: c.hdr,
        bloom: { ...c.bloom },
        emissive: { ...c.emissive },
        water: { ...c.water },
        particles: { ...c.particles },
        interactive: { ...c.interactive },
        anim: { ...c.anim },
        wind: { ...c.wind },
    };
}

/** A string layer: `on`, `off` or a look name. */
function stringInput(s: string): FxInput {
    const v = s.trim().toLowerCase();
    return v === "on" ? { enable: true } : v === "off" ? { quality: "off" } : { look: v };
}

/** Applies one layer onto `out` (mutating it); problems (unknown keys, bad values) are appended to `problems`. */
function applyLayer(out: FxSettings, layer: FxLayer, problems: string[]): void {
    const { source } = layer;
    let input = layer.input;
    if (input === undefined || input === null) return;
    const bad = (path: string, why: string): void => void problems.push(`${source}: ${path} ${why}`);
    if (typeof input === "string") {
        input = stringInput(input);
    }
    if (!isRecord(input)) {
        bad("fx", "is not an object or a look name");
        return;
    }
    const o = input as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!KEYS[""].includes(k)) bad(`${k}`, "is not a known fx key");

    if (o.look !== undefined) {
        const name = typeof o.look === "string" ? o.look.toLowerCase() : "";
        if (Object.prototype.hasOwnProperty.call(FX_LOOKS, name)) applyLayer(out, { source: `${source} look "${name}"`, input: FX_LOOKS[name] }, problems);
        else bad("look", `"${String(o.look)}" is not a known look (${Object.keys(FX_LOOKS).join(", ")})`);
    }
    if (o.enable === true && out.quality === "off") out.quality = "medium";
    if (o.quality !== undefined) {
        if (typeof o.quality === "string" && (FX_QUALITY_SETTINGS as readonly string[]).includes(o.quality)) out.quality = o.quality as FxQualitySetting;
        else bad("quality", `"${String(o.quality)}" is not one of ${FX_QUALITY_SETTINGS.join(", ")}`);
    }
    if (o.autoCeiling !== undefined) {
        if (o.autoCeiling === "low" || o.autoCeiling === "medium" || o.autoCeiling === "high") out.autoCeiling = o.autoCeiling;
        else bad("autoCeiling", `"${String(o.autoCeiling)}" is not one of low, medium, high`);
    }
    if (o.hdr !== undefined) {
        if (typeof o.hdr === "string" && (FX_HDR_MODES as readonly string[]).includes(o.hdr)) out.hdr = o.hdr as FxHdr;
        else if (typeof o.hdr === "boolean") out.hdr = o.hdr ? "on" : "off";
        else bad("hdr", `"${String(o.hdr)}" is not one of ${FX_HDR_MODES.join(", ")}`);
    }
    for (const g of GROUPS) {
        const v = o[g];
        if (v === undefined) continue;
        const target = out[g] as Record<string, unknown>;
        if (typeof v === "boolean" && g !== "wind") {
            target.enabled = v;
            continue;
        }
        if (!isRecord(v)) {
            bad(g, g === "wind" ? "must be an object" : "must be a boolean or an object");
            continue;
        }
        for (const [k, val] of Object.entries(v)) {
            if (!KEYS[g].includes(k)) {
                bad(`${g}.${k}`, "is not a known fx key");
            } else if (k === "enabled") {
                if (typeof val === "boolean") target.enabled = val;
                else bad(`${g}.enabled`, "must be a boolean");
            } else if (typeof val !== "number" || !Number.isFinite(val)) {
                bad(`${g}.${k}`, "must be a finite number");
            } else if (g === "wind" && k === "dir") {
                target.dir = ((val % 360) + 360) % 360;
            } else {
                const [lo, hi] = FX_RANGES[`${g}.${k}`];
                target[k] = clamp(val, lo, hi);
            }
        }
    }
}

/**
 * Validates and merges the layers (lowest precedence first) over the defaults. Unknown keys and bad values are
 * ignored; everything ignored in one call is reported in a single console warning. Numbers are clamped to FX_RANGES.
 */
export function resolveFxConfig(layers: readonly FxLayer[] = []): FxSettings {
    const out = clone(FX_DEFAULTS);
    const problems: string[] = [];
    for (const layer of layers) applyLayer(out, layer, problems);
    if (problems.length) console.warn(`[fx] ignored ${problems.length} invalid setting${problems.length === 1 ? "" : "s"}: ${problems.join("; ")}`);
    return out;
}

// ---- the layers ----

const STORE_KEY = "fx:config";

function query(): URLSearchParams {
    return new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
}

/** `?fx=`: a look name, or on / off (1 / 0 / true / false). */
export function urlFxInput(q: URLSearchParams = query()): FxInput | string | undefined {
    const p = q.get("fx");
    if (p === null || p === "") return undefined;
    const s = p.toLowerCase();
    if (s === "1" || s === "true") return "on";
    if (s === "0" || s === "false") return "off";
    return s;
}

/**
 * `?fxbloom=` (0 / off, on, or an intensity), `?fxemissive=` (0 / off, on, or a strength), `?fxparticles=` (0 / off, on, or a strength), `?fxwater=` (0 / off, on, or a strength), `?fxinteractive=` (0 / off, on, or a strength), `?fxanim=` (0 / off or on), `?fxwind=` (a strength) `?fxquality=` (off|low|medium|high|auto), `?fxceiling=` (low|medium|high: the highest tier auto may pick) and `?fxhdr=` (off|on|auto): per-field overrides that ride on
 * top of `?fx=`, so a gate or a bench can pin one thing (`?fx=on&fxbloom=0`, `?fx=lush&fxquality=low`) without a look.
 */
export function urlFxExtras(q: URLSearchParams = query()): FxInput | undefined {
    const out: FxInput = {};
    const b = q.get("fxbloom")?.toLowerCase();
    if (b !== undefined && b !== "") {
        if (b === "0" || b === "off" || b === "false") out.bloom = { enabled: false };
        else if (b === "1" || b === "on" || b === "true") out.bloom = { enabled: true };
        else if (Number.isFinite(Number(b))) out.bloom = { enabled: true, intensity: Number(b) };
    }
    for (const [param, key] of [["fxbloomthreshold", "threshold"], ["fxbloomradius", "radius"]] as const) {
        const v = q.get(param);
        if (v !== null && v !== "" && Number.isFinite(Number(v))) out.bloom = { ...(out.bloom as object), [key]: Number(v) };
    }
    // ?fxemissive= 0 / off, on, or a strength; ?fxwind= a wind strength (0 stops the vertex sway)
    const em = q.get("fxemissive")?.toLowerCase();
    if (em !== undefined && em !== "") {
        if (em === "0" || em === "off" || em === "false") out.emissive = { enabled: false };
        else if (em === "1" || em === "on" || em === "true") out.emissive = { enabled: true };
        else if (Number.isFinite(Number(em))) out.emissive = { enabled: true, strength: Number(em) };
    }
    // ?fxparticles= 0 / off, on, or a strength (0..1: the share of each emitter's particles drawn)
    const pa = q.get("fxparticles")?.toLowerCase();
    if (pa !== undefined && pa !== null && pa !== "") {
        if (pa === "0" || pa === "off" || pa === "false") out.particles = { enabled: false };
        else if (pa === "1" || pa === "on" || pa === "true") out.particles = { enabled: true };
        else if (Number.isFinite(Number(pa))) out.particles = { enabled: true, strength: Number(pa) };
    }
    // ?fxwater= 0 / off, on, or a strength (0..1: how far the procedural water takes over the authored pool colour)
    const wa = q.get("fxwater")?.toLowerCase();
    if (wa !== undefined && wa !== null && wa !== "") {
        if (wa === "0" || wa === "off" || wa === "false") out.water = { enabled: false };
        else if (wa === "1" || wa === "on" || wa === "true") out.water = { enabled: true };
        else if (Number.isFinite(Number(wa))) out.water = { enabled: true, strength: Number(wa) };
    }
    // ?fxinteractive= 0 / off, on, or a strength (0..1: how strongly moving actors ripple the water and bend the foliage)
    const ia = q.get("fxinteractive")?.toLowerCase();
    if (ia !== undefined && ia !== null && ia !== "") {
        if (ia === "0" || ia === "off" || ia === "false") out.interactive = { enabled: false };
        else if (ia === "1" || ia === "on" || ia === "true") out.interactive = { enabled: true };
        else if (Number.isFinite(Number(ia))) out.interactive = { enabled: true, strength: Number(ia) };
    }
    // ?fxanim= 0 / off or on: the always-on colour animation of authored shimmer, flow and pulse
    const an = q.get("fxanim")?.toLowerCase();
    if (an === "0" || an === "off" || an === "false") out.anim = { enabled: false };
    else if (an === "1" || an === "on" || an === "true") out.anim = { enabled: true };
    const wind = q.get("fxwind");
    if (wind !== null && wind !== "" && Number.isFinite(Number(wind))) out.wind = { strength: Number(wind) };
    const quality = q.get("fxquality")?.toLowerCase();
    if (quality && (FX_QUALITY_SETTINGS as readonly string[]).includes(quality)) out.quality = quality as FxQualitySetting;
    // ?fxceiling= the highest tier auto may pick; ?fxhdr= off | on | auto (0 / 1 / true / false too)
    const ceiling = q.get("fxceiling")?.toLowerCase();
    if (ceiling === "low" || ceiling === "medium" || ceiling === "high") out.autoCeiling = ceiling;
    const hdr = q.get("fxhdr")?.toLowerCase();
    if (hdr) out.hdr = hdr === "1" || hdr === "true" ? "on" : hdr === "0" || hdr === "false" ? "off" : (FX_HDR_MODES as readonly string[]).includes(hdr) ? (hdr as FxHdr) : out.hdr;
    if (out.hdr === undefined) delete out.hdr;
    return Object.keys(out).length ? out : undefined;
}

function readStore(): FxInput | undefined {
    try {
        const v = JSON.parse(window.localStorage.getItem(STORE_KEY) ?? "null");
        return isRecord(v) ? (v as FxInput) : undefined;
    } catch {
        return undefined;
    }
}

function writeStore(v: FxInput | undefined): void {
    try {
        if (v && Object.keys(v).length) window.localStorage.setItem(STORE_KEY, JSON.stringify(v));
        else window.localStorage.removeItem(STORE_KEY);
    } catch {}
}

function gameFx(): FxInput | string | undefined {
    try {
        return gameConfig.client?.fx;
    } catch {
        return undefined;
    }
}

function regionFxList(): (FxInput | string)[] {
    try {
        return (gameConfig.client?.environments ?? []).flatMap((r) => (r.fx !== undefined ? [r.fx] : []));
    } catch {
        return [];
    }
}

let stored: FxInput | undefined; // localStorage, read once at boot
let session: FxInput = {}; // this page's `::fx` changes
let region: FxInput | string | undefined; // the active environment region's fx
let settings: FxSettings | undefined;
let current: FxConfig | undefined;
/** The tier auto currently asks for (set by the auto controller in vfx/index.ts; read only while the setting is `auto`). */
let autoNow: AutoTierName = "medium";
const listeners = new Set<() => void>();

function layers(): FxLayer[] {
    return [
        { source: "game.json client.fx", input: gameFx() },
        { source: "environment region fx", input: region },
        { source: "?fx=", input: urlFxInput() },
        { source: "?fxbloom= / ?fxquality=", input: urlFxExtras() },
        { source: "localStorage fx:config", input: stored },
        { source: "::fx", input: session },
    ];
}

/** The settings with `auto` replaced by the live auto tier (a new frozen object each time). */
function effective(s: FxSettings): FxConfig {
    // auto never exceeds its ceiling, whatever the controller last said
    const tier: FxQuality = s.quality === "auto" ? (FX_QUALITIES.indexOf(autoNow) > FX_QUALITIES.indexOf(s.autoCeiling) ? s.autoCeiling : autoNow) : s.quality;
    return Object.freeze({ ...s, quality: tier }) as FxConfig;
}

function recompute(): FxConfig {
    settings = Object.freeze(resolveFxConfig(layers())) as FxSettings;
    current = effective(settings);
    return current;
}

/** The resolved settings, `quality` possibly `auto` (what the Effects setting shows). */
export function getFxSettings(): Readonly<FxSettings> {
    getFx();
    return settings!;
}

/**
 * The auto controller (vfx/index.ts) reports the tier it picked. Only the live tier changes: the settings object is
 * untouched, `getFx()` gets a new frozen object and the change listeners run, like any other config change.
 */
export function setAutoTier(tier: AutoTierName): void {
    if (tier === autoNow && current) return;
    autoNow = tier;
    getFx();
    if (settings!.quality !== "auto") return;
    current = effective(settings!);
    for (const l of listeners) l();
}

export function getAutoTier(): AutoTierName {
    return autoNow;
}

/** The tier auto starts from for this page, from cheap capability signals (autoTier.ts); respects the ceiling. */
export function autoStartTier(signals: { maxTextureSize?: number; canvasPixels?: number }): AutoTierName {
    return startTierFor(signals, getFxSettings().autoCeiling);
}


let available: boolean | undefined;

/**
 * Whether this page compiles the VFX shaders at all (decided once, at boot), as psxAvailable() does: fx is on in
 * game.json, a region's fx, the URL or localStorage. `?fx=off` always wins. Changing it takes a reload.
 */
export function fxAvailable(): boolean {
    if (available === undefined) {
        stored = readStore();
        const url = urlFxInput();
        const on = (extra?: FxInput | string) =>
            resolveFxConfig([
                { source: "game.json client.fx", input: gameFx() },
                { source: "environment region fx", input: extra },
                { source: "?fx=", input: url },
                { source: "?fxbloom= / ?fxquality=", input: urlFxExtras() },
                { source: "localStorage fx:config", input: stored },
            ]).quality !== "off";
        available = on() || regionFxList().some((r) => on(r));
        if (url === "off") available = false;
    }
    return available;
}

/** The effective config. A new frozen object whenever anything changes, so identity checks work. */
export function getFx(): Readonly<FxConfig> {
    if (!current) {
        fxAvailable();
        recompute();
    }
    return current!;
}

function asGroup(v: unknown): Record<string, unknown> {
    return typeof v === "boolean" ? { enabled: v } : isRecord(v) ? v : {};
}

/** Merges a patch into an input: groups merge field by field, anything else is replaced. */
function mergeInput(base: FxInput, patch: FxInput): FxInput {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(patch)) {
        out[k] = (GROUPS as readonly string[]).includes(k) && out[k] !== undefined ? { ...asGroup(out[k]), ...asGroup(v) } : v;
    }
    return out as FxInput;
}

/**
 * Applies a patch as the highest-precedence layer (what `::fx` does) and persists it to localStorage. A look,
 * a quality or on/off starts the layer afresh (the last command wins); a field patch merges into it.
 */
export function setFx(patch: FxInput | string): void {
    fxAvailable();
    const p = typeof patch === "string" ? stringInput(patch) : patch;
    const preset = p.look !== undefined || p.quality !== undefined || p.enable !== undefined;
    session = mergeInput(preset ? {} : session, p);
    writeStore(session);
    recompute();
    for (const l of listeners) l();
}

/** Forgets `::fx` changes, including the persisted ones. */
export function resetFx(): void {
    session = {};
    stored = undefined;
    writeStore(undefined);
    recompute();
    for (const l of listeners) l();
}

/** The active environment region's `fx` (undefined outside any region that sets one). Cheap when unchanged. */
export function setFxRegion(input: FxInput | string | undefined): void {
    if (input === region) return;
    region = input;
    recompute();
    for (const l of listeners) l();
}

export function onFxChange(l: () => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
}

/** Test hook: forget every cached decision (availability, layers, listeners). */
export function resetFxForTests(): void {
    available = undefined;
    stored = undefined;
    session = {};
    region = undefined;
    current = undefined;
    settings = undefined;
    autoNow = "medium";
    listeners.clear();
}

// ---- `::fx` ----

export function describeFx(): string {
    const c = getFx();
    const eff = (name: "emissive" | "water" | "particles" | "interactive") => `${name} ${c[name].enabled ? c[name].strength : "off"}`;
    const bloom = c.bloom.enabled ? `bloom ${c.bloom.threshold}/${c.bloom.intensity}/${c.bloom.radius}` : "bloom off";
    const where = fxAvailable() ? "" : " (not loaded on this page: ::fx on reloads with it)";
    const st = getFxSettings();
    const tier = st.quality === "auto" ? `auto (now ${c.quality}, up to ${st.autoCeiling})` : c.quality;
    const hdr = st.hdr === "off" ? "" : `, hdr ${st.hdr}`;
    return `FX: ${tier}${where}${hdr}; ${bloom}, ${eff("emissive")}, ${eff("water")}, ${eff("particles")}, ${eff("interactive")}, wind ${c.wind.dir}deg x${c.wind.strength}${c.anim.enabled ? "" : ", anim off"}.`;
}

const USAGE = `Usage: ::fx, ::fx on|off|${Object.keys(FX_LOOKS).filter((l) => l !== "off").join("|")}, ::fx reset, ::fx quality ${FX_QUALITY_SETTINGS.join("|")}, ::fx ceiling low|medium|high, ::fx hdr on|off|auto, ::fx <bloom|emissive|water|particles|interactive|anim> on|off, ::fx <bloom.threshold|bloom.intensity|bloom.radius|emissive|water|particles|interactive|wind.strength|wind.dir> <value>`;

/** `::fx ...`: returns the lines to show in the chat box. */
export function fxCommand(args: string): string[] {
    const [what, a] = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const wasAvailable = fxAvailable();
    const flag = (v: string | undefined) => (v === "on" || v === "1" || v === "true" ? true : v === "off" || v === "0" || v === "false" ? false : undefined);
    if (what === undefined) return [describeFx(), USAGE];
    if (what === "reset") {
        resetFx();
        return [describeFx()];
    }
    if (what === "on" || what === "off" || Object.prototype.hasOwnProperty.call(FX_LOOKS, what)) {
        setFx(what);
        if (!wasAvailable && getFx().quality !== "off") {
            setTimeout(() => typeof window !== "undefined" && window.location.reload(), 300);
            return ["FX: loading the effect shaders (the page reloads)."];
        }
        return [describeFx()];
    }
    if (what === "quality") {
        if (!(FX_QUALITY_SETTINGS as readonly string[]).includes(a ?? "")) return [USAGE];
        setFx({ quality: a as FxQualitySetting });
        if (!wasAvailable && a !== "off") {
            setTimeout(() => typeof window !== "undefined" && window.location.reload(), 300);
            return ["FX: loading the effect shaders (the page reloads)."];
        }
        return [describeFx()];
    }
    if (what === "ceiling") {
        if (a !== "low" && a !== "medium" && a !== "high") return [USAGE];
        setFx({ autoCeiling: a });
        return [describeFx()];
    }
    if (what === "hdr") {
        const v = a === "1" || a === "true" ? "on" : a === "0" || a === "false" ? "off" : a;
        if (!(FX_HDR_MODES as readonly string[]).includes(v ?? "")) return [USAGE];
        setFx({ hdr: v as FxHdr });
        return [describeFx()];
    }
    const group = what.split(".")[0] as (typeof GROUPS)[number];
    if (!(GROUPS as readonly string[]).includes(group)) return [USAGE];
    const field = what.includes(".") ? what.split(".")[1] : undefined;
    const toggle = flag(a);
    if (field === undefined && toggle !== undefined && group !== "wind") {
        setFx({ [group]: toggle } as FxInput);
        return [describeFx()];
    }
    const n = Number(a);
    if (a === undefined || !Number.isFinite(n)) return [USAGE];
    const key = field ?? (group === "wind" ? undefined : group === "bloom" ? "intensity" : "strength");
    if (!key || !KEYS[group].includes(key)) return [USAGE];
    setFx({ [group]: { [key]: n } } as FxInput);
    return [describeFx()];
}

/** The options the player-facing Effects setting offers, in order (the engine also knows `medium`). */
export const FX_EFFECTS_OPTIONS = ["off", "low", "high", "auto"] as const;
export type FxEffectsOption = (typeof FX_EFFECTS_OPTIONS)[number];

/**
 * The Effects setting (a game's settings panel): Off / Low / High / Auto, written through `setFx` so it lands in the
 * same localStorage layer `::fx` uses and every override above it keeps working. Returns true when the page has to
 * reload because the effect shaders were not loaded on it (it then reloads, as `::fx on` does).
 */
export function setEffectsOption(option: FxEffectsOption): boolean {
    const wasAvailable = fxAvailable();
    setFx({ quality: option });
    if (!wasAvailable && option !== "off") {
        setTimeout(() => typeof window !== "undefined" && window.location.reload(), 300);
        return true;
    }
    return false;
}
