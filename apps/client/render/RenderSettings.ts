import { gameConfig } from "../config/gameConfig";

export type Vec3 = [number, number, number];

/** Texture sampling, in `TextureFilterMode` order. */
export const TEXTURE_FILTERS = [
    "nearest",
    "bilinear",
    "trilinear",
    "anisotropic2x",
    "anisotropic4x",
    "anisotropic8x",
    "anisotropic16x",
] as const;
export type TextureFilter = (typeof TEXTURE_FILTERS)[number];

/** game.json `client.render`: how the world looks. Every field is optional. */
export type RenderConfig = {
    /** Sky (clear) colour, "#rrggbb". */
    sky?: string;
    /** Fog colour, "#rrggbb"; the sky colour when left out. */
    fog?: string;
    /** Where fog starts, as a fraction of the draw distance (0 to 1). */
    fogStart?: number;
    /** Default draw distance in tiles (25 to 90). */
    drawDistance?: number;
    /** Gamma on vertex colours and the multiplier on textured surfaces. */
    brightness?: number;
    textureFilter?: TextureFilter;
    /** Hide every level above the player (true, the default) or only roofs over the tile the player stands on, as OSRS's roof option off. */
    hideRoofs?: boolean;
    /** Model light vectors (x, y, z; y down); the length sets the intensity. */
    light?: {
        world?: Vec3;
        actor?: Vec3;
        /** Base ambient and contrast, which each config's own ambient and contrast add to. */
        ambient?: { world?: number; actor?: number };
        contrast?: { world?: number; actor?: number };
    };
};

export type RenderSettings = {
    sky: Vec3;
    fog: Vec3;
    fogStart: number;
    drawDistance: number;
    brightness: number;
    textureFilter: TextureFilter;
    hideRoofs: boolean;
    /** Locs, ground items and the scene. */
    worldLight: Vec3;
    /** Players, NPCs, spot animations and chatheads. */
    actorLight: Vec3;
    /** Base ambient and contrast; world also covers widget models. */
    worldAmbient: number;
    worldContrast: number;
    actorAmbient: number;
    actorContrast: number;
};

/** The OSRS client's look (117HD sky and fog), used for every field a game leaves out. */
export const OSRS_RENDER: Readonly<RenderSettings> = {
    sky: [185, 214, 255],
    fog: [185, 214, 255],
    fogStart: 0.85,
    drawDistance: 25,
    brightness: 0.8,
    textureFilter: "nearest",
    hideRoofs: true,
    worldLight: [-50, -10, -50],
    actorLight: [-30, -50, -30],
    worldAmbient: 64,
    worldContrast: 768,
    actorAmbient: 64,
    actorContrast: 850,
};

function bad(field: string, v: unknown): never {
    throw new Error(`game.json client.render.${field}: ${JSON.stringify(v)} is not valid`);
}

export function resolveRenderSettings(c: RenderConfig = {}): RenderSettings {
    const r = { ...OSRS_RENDER };
    const rgb = (field: string, v: string): Vec3 => {
        const m = /^#([0-9a-f]{6})$/i.exec(v) ?? bad(field, v);
        const n = parseInt(m[1], 16);
        return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
    };
    if (c.sky !== undefined) r.sky = rgb("sky", c.sky);
    r.fog = c.fog !== undefined ? rgb("fog", c.fog) : r.sky;
    if (c.fogStart !== undefined) r.fogStart = c.fogStart >= 0 && c.fogStart <= 1 ? c.fogStart : bad("fogStart", c.fogStart);
    if (c.drawDistance !== undefined) {
        r.drawDistance = c.drawDistance >= 25 && c.drawDistance <= 90 ? c.drawDistance : bad("drawDistance", c.drawDistance);
    }
    if (c.brightness !== undefined) r.brightness = c.brightness > 0 ? c.brightness : bad("brightness", c.brightness);
    if (c.textureFilter !== undefined) {
        r.textureFilter = TEXTURE_FILTERS.includes(c.textureFilter) ? c.textureFilter : bad("textureFilter", c.textureFilter);
    }
    if (c.hideRoofs !== undefined) r.hideRoofs = typeof c.hideRoofs === "boolean" ? c.hideRoofs : bad("hideRoofs", c.hideRoofs);
    const vec = (field: string, v: Vec3 | undefined, d: Vec3): Vec3 =>
        v === undefined ? d : v.length === 3 && v.every(Number.isInteger) && v.some((x) => x !== 0) ? v : bad(field, v);
    r.worldLight = vec("light.world", c.light?.world, r.worldLight);
    r.actorLight = vec("light.actor", c.light?.actor, r.actorLight);
    // Contrast divides the light, so it must be positive.
    const int = (field: string, v: number | undefined, d: number, min: number): number =>
        v === undefined ? d : Number.isInteger(v) && v >= min ? v : bad(field, v);
    r.worldAmbient = int("light.ambient.world", c.light?.ambient?.world, r.worldAmbient, 0);
    r.actorAmbient = int("light.ambient.actor", c.light?.ambient?.actor, r.actorAmbient, 0);
    r.worldContrast = int("light.contrast.world", c.light?.contrast?.world, r.worldContrast, 1);
    r.actorContrast = int("light.contrast.actor", c.light?.contrast?.actor, r.actorContrast, 1);
    return r;
}

/** This game's settings; workers resolve the same, as vite defines the manifest for both. */
export const renderSettings: Readonly<RenderSettings> = resolveRenderSettings(gameConfig.client.render);
