// Authoring side of the renderer VFX data path (docs/VFX-AUTHORING.md, RENDERER-VFX-AUDIT.md E8/E9). No imports:
// the client's VFX config (apps/client/render/vfx/config.ts) takes its qualities, ranges and looks from here.
//
//  - Per-room `fx` (room.json -> game.json client.environments[].fx): `roomFxProblems` validates it with the same
//    rules, and the same messages, as the client's resolveFxConfig. The client module reads the game config and the
//    DOM, so a package cannot import it; this is a copy, and apps/client/tests/vfx-authoring-sync.test.ts fails when
//    the two drift.
//  - Per-object `fx` (LibraryObject.fx): validated by `objectFxProblems` and carried in the cache as loc params
//    (opcode 249) under the reserved keys below.

/**
 * Renderer VFX hints (docs/runic/VFX-AUTHORING.md): carried in the loc definition as params (opcode 249, keys
 * 0xF00000+, world-authoring/src/fx.ts). Absent = the stock look; objects without it encode as before.
 */
export type ObjectFx = {
    /** 0..1 self-lit share of the object's colour */
    emissive?: number;
    /** #rrggbb glow / bloom colour */
    glow?: string;
    effect?: "none" | "sway" | "shimmer" | "flow" | "pulse";
    /** seconds for one cycle of the effect */
    period?: number;
    /** a particle preset name */
    particles?: string;
    /**
     * which faces are self-lit by `emissive`: "all" (the default) or "glow", only the faces whose own colour is near the
     * glow colour (a composite object, e.g. a flower whose nectar glows but whose petals do not). "glow" requires `glow`.
     */
    lit?: "all" | "glow";
};

export const FX_QUALITIES = ["off", "low", "medium", "high"] as const;
/** What `quality` may be set to: a tier, or `auto` (the client picks the tier from measured frame time). */
export const FX_QUALITY_SETTINGS = [...FX_QUALITIES, "auto"] as const;
export const FX_HDR_MODES = ["off", "on", "auto"] as const;
/** Named looks, applied over the client's defaults. `off` is the stock renderer. */
export const FX_LOOKS = Object.freeze({
    off: { quality: "off" },
    // bloom tuned for an LDR scene: highlights top out near 0.8, so thresholds sit low
    subtle: { quality: "medium", bloom: { enabled: true, threshold: 0.6, intensity: 0.8, radius: 0.6 } },
    lush: {
        quality: "high",
        bloom: { enabled: true, threshold: 0.5, intensity: 1.6, radius: 0.75 },
        emissive: { enabled: true, strength: 1 },
        water: { enabled: true, strength: 1 },
        particles: { enabled: true, strength: 1 },
        interactive: { enabled: true, strength: 1 },
        wind: { dir: 60, strength: 0.5 },
    },
} as const);
const FX_LOOK_NAMES: readonly string[] = Object.keys(FX_LOOKS);
/** Tuning ranges. Values outside are clamped. */
export const FX_RANGES: Readonly<Record<string, readonly [number, number]>> = {
    "bloom.threshold": [0, 1],
    "bloom.intensity": [0, 4],
    "bloom.radius": [0, 1],
    "emissive.strength": [0, 2],
    "water.strength": [0, 1],
    "particles.strength": [0, 1],
    "interactive.strength": [0, 1],
    "wind.strength": [0, 2],
};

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
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * What is wrong with a room's `fx` (a partial FxConfig, or a look name / `on` / `off`); empty when it is fine.
 * Out-of-range numbers are not problems (the client clamps them silently); see `roomFxRangeNotes`.
 */
export function roomFxProblems(input: unknown, source = "fx"): string[] {
    const problems: string[] = [];
    if (input === undefined || input === null) return problems;
    const bad = (path: string, why: string): void => void problems.push(`${source}: ${path} ${why}`);
    if (typeof input === "string") {
        const v = input.trim().toLowerCase();
        if (v !== "on" && v !== "off" && !FX_LOOK_NAMES.includes(v)) bad("look", `"${v}" is not a known look (${FX_LOOK_NAMES.join(", ")})`);
        return problems;
    }
    if (!isRecord(input)) {
        bad("fx", "is not an object or a look name");
        return problems;
    }
    const o = input;
    for (const k of Object.keys(o)) if (!KEYS[""].includes(k)) bad(`${k}`, "is not a known fx key");
    if (o.look !== undefined) {
        const name = typeof o.look === "string" ? o.look.toLowerCase() : "";
        if (!FX_LOOK_NAMES.includes(name)) bad("look", `"${String(o.look)}" is not a known look (${FX_LOOK_NAMES.join(", ")})`);
    }
    if (o.quality !== undefined && !(typeof o.quality === "string" && (FX_QUALITY_SETTINGS as readonly string[]).includes(o.quality))) {
        bad("quality", `"${String(o.quality)}" is not one of ${FX_QUALITY_SETTINGS.join(", ")}`);
    }
    if (o.autoCeiling !== undefined && o.autoCeiling !== "low" && o.autoCeiling !== "medium" && o.autoCeiling !== "high") {
        bad("autoCeiling", `"${String(o.autoCeiling)}" is not one of low, medium, high`);
    }
    if (o.hdr !== undefined && typeof o.hdr !== "boolean" && !(typeof o.hdr === "string" && (FX_HDR_MODES as readonly string[]).includes(o.hdr))) {
        bad("hdr", `"${String(o.hdr)}" is not one of ${FX_HDR_MODES.join(", ")}`);
    }
    for (const g of GROUPS) {
        const v = o[g];
        if (v === undefined) continue;
        if (typeof v === "boolean" && g !== "wind") continue;
        if (!isRecord(v)) {
            bad(g, g === "wind" ? "must be an object" : "must be a boolean or an object");
            continue;
        }
        for (const [k, val] of Object.entries(v)) {
            if (!KEYS[g].includes(k)) bad(`${g}.${k}`, "is not a known fx key");
            else if (k === "enabled") {
                if (typeof val !== "boolean") bad(`${g}.enabled`, "must be a boolean");
            } else if (typeof val !== "number" || !Number.isFinite(val)) bad(`${g}.${k}`, "must be a finite number");
        }
    }
    return problems;
}

/** Numbers of a (valid) room fx that the client will clamp, for a warning. */
export function roomFxRangeNotes(input: unknown): string[] {
    const notes: string[] = [];
    if (!isRecord(input)) return notes;
    for (const g of GROUPS) {
        const v = input[g];
        if (!isRecord(v)) continue;
        for (const [k, val] of Object.entries(v)) {
            const range = FX_RANGES[`${g}.${k}`];
            if (range && typeof val === "number" && Number.isFinite(val) && (val < range[0] || val > range[1])) notes.push(`${g}.${k} ${val} is outside ${range[0]}..${range[1]} and will be clamped`);
        }
    }
    return notes;
}

// ---------------------------------------------------------------- per-object fx

export const OBJECT_FX_EFFECTS = ["none", "sway", "shimmer", "flow", "pulse"] as const;
export const OBJECT_FX_PERIOD_MAX = 600;
/** One preset name, or a comma separated list of them (the renderer emits each: "mist,spray"). */
const PARTICLE_NAME = /^[a-z][a-z0-9_-]{0,31}(,[a-z][a-z0-9_-]{0,31})*$/i;
const GLOW = /^#[0-9a-f]{6}$/i;

/**
 * Reserved loc param keys (opcode 249). Stock rev-237 param ids stay below ~10,000 and the runic UI/chat params
 * (OSRS_EQUIP_SLOT_PARAM_ID etc.) are small too, so 0xF00000..0xF000FF (15,728,640 + n; param keys are 24-bit) is
 * ours: 0xF00000..0xF0000F are the object fx hints, the rest of the block is reserved for later renderer hints.
 */
export const FX_PARAM_BASE = 0xf00000;
export const FX_PARAM = {
    /** milli-emissive: 0..1000 */
    emissive: FX_PARAM_BASE + 0,
    /** 0xRRGGBB */
    glow: FX_PARAM_BASE + 1,
    /** index into OBJECT_FX_EFFECTS */
    effect: FX_PARAM_BASE + 2,
    /** milliseconds */
    period: FX_PARAM_BASE + 3,
    /** string: particle preset name */
    particles: FX_PARAM_BASE + 4,
    /** 0 all faces self-lit, 1 only faces near the glow colour */
    lit: FX_PARAM_BASE + 5,
} as const;
export const isFxParamKey = (key: number): boolean => key >= FX_PARAM_BASE && key <= FX_PARAM_BASE + 0xff;

/** What is wrong with a library object's `fx`; empty when fine. */
export function objectFxProblems(fx: unknown, source = "fx"): string[] {
    const out: string[] = [];
    if (fx === undefined) return out;
    if (!isRecord(fx)) return [`${source}: must be an object`];
    const allowed = ["emissive", "glow", "effect", "period", "particles", "lit"];
    for (const k of Object.keys(fx)) if (!allowed.includes(k)) out.push(`${source}.${k} is not a known object fx key (${allowed.join(", ")})`);
    if (fx.emissive !== undefined && !(typeof fx.emissive === "number" && fx.emissive >= 0 && fx.emissive <= 1)) out.push(`${source}.emissive must be a number from 0 to 1`);
    if (fx.glow !== undefined && !(typeof fx.glow === "string" && GLOW.test(fx.glow))) out.push(`${source}.glow must be a #rrggbb colour`);
    if (fx.effect !== undefined && !(OBJECT_FX_EFFECTS as readonly unknown[]).includes(fx.effect)) out.push(`${source}.effect must be one of ${OBJECT_FX_EFFECTS.join(", ")}`);
    if (fx.period !== undefined && !(typeof fx.period === "number" && fx.period > 0 && fx.period <= OBJECT_FX_PERIOD_MAX)) out.push(`${source}.period must be a number of seconds above 0 and at most ${OBJECT_FX_PERIOD_MAX}`);
    if (fx.particles !== undefined && !(typeof fx.particles === "string" && PARTICLE_NAME.test(fx.particles))) out.push(`${source}.particles must be a preset name or a comma separated list of them (letters, digits, - and _, at most 32 each)`);
    if (fx.lit !== undefined && fx.lit !== "all" && fx.lit !== "glow") out.push(`${source}.lit must be "all" or "glow"`);
    else if (fx.lit === "glow" && fx.glow === undefined) out.push(`${source}.lit "glow" needs a glow colour`);
    return out;
}

export type LocParam = [key: number, value: number | string];

/** An object's fx as loc params, ascending by key; empty (so the loc encodes as before) without fx. Throws on invalid fx. */
export function objectFxParams(fx: ObjectFx | undefined): LocParam[] {
    if (!fx) return [];
    const problems = objectFxProblems(fx);
    if (problems.length) throw new RangeError(problems.join("; "));
    const out: LocParam[] = [];
    if (fx.emissive !== undefined) out.push([FX_PARAM.emissive, Math.round(fx.emissive * 1000)]);
    if (fx.glow !== undefined) out.push([FX_PARAM.glow, parseInt(fx.glow.slice(1), 16)]);
    if (fx.effect !== undefined) out.push([FX_PARAM.effect, OBJECT_FX_EFFECTS.indexOf(fx.effect)]);
    if (fx.period !== undefined) out.push([FX_PARAM.period, Math.max(1, Math.round(fx.period * 1000))]);
    if (fx.particles !== undefined) out.push([FX_PARAM.particles, fx.particles]);
    if (fx.lit === "glow") out.push([FX_PARAM.lit, 1]);
    return out;
}

/** The inverse of `objectFxParams`; undefined when the params carry no fx keys. */
export function paramsToObjectFx(params: readonly LocParam[] | undefined): ObjectFx | undefined {
    if (!params) return undefined;
    const fx: ObjectFx = {};
    for (const [key, v] of params) {
        if (key === FX_PARAM.emissive && typeof v === "number") fx.emissive = v / 1000;
        else if (key === FX_PARAM.glow && typeof v === "number") fx.glow = `#${v.toString(16).padStart(6, "0")}`;
        else if (key === FX_PARAM.effect && typeof v === "number") fx.effect = OBJECT_FX_EFFECTS[v] ?? "none";
        else if (key === FX_PARAM.period && typeof v === "number") fx.period = v / 1000;
        else if (key === FX_PARAM.particles && typeof v === "string") fx.particles = v;
        else if (key === FX_PARAM.lit && typeof v === "number") fx.lit = v === 1 ? "glow" : "all";
    }
    return Object.keys(fx).length ? fx : undefined;
}

/** A short summary for the Studio badge and logs, e.g. `emissive 0.6, sway`. */
export function describeObjectFx(fx: ObjectFx): string {
    const parts: string[] = [];
    if (fx.emissive !== undefined) parts.push(`emissive ${fx.emissive}`);
    if (fx.glow) parts.push(`glow ${fx.glow}`);
    if (fx.effect && fx.effect !== "none") parts.push(fx.effect + (fx.period ? ` ${fx.period}s` : ""));
    if (fx.particles) parts.push(`particles ${fx.particles}`);
    if (fx.lit === "glow") parts.push("lit glow-coloured faces");
    return parts.join(", ") || "fx";
}
