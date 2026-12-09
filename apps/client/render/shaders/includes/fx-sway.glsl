// Renderer VFX Phase 2: vertex sway (RENDERER-VFX-AUDIT.md E3). Included by main.vert under #ifdef VFX only, after
// fx-uniforms.glsl and fx-material.glsl (for FX_PERIODS).
//
// A swaying draw (per-draw fx word effect 1, authored `fx.effect: "sway"`) bends in the wind: the displacement grows
// with the square of the vertex's height above the model's base, along the wind direction (u_fxWind.xy), scaled by
// the wind strength and a slow gust, and oscillates over the draw's period with a per-instance phase.
//
// THE CAP. CPU picking (SceneRaycaster) and the tile markers use the undisplaced mesh, so the displacement is capped
// to FX_SWAY_MAX_TILES = 0.2 tile (25.6 model units, under the audit's quarter-tile limit) no matter the wind strength
// or the model's height: wind strength is clamped to 1, the bend weight saturates at 5 tiles of height, and the wave
// and gust are within [-1, 1] and [0, 1]. The oscillation is centred on the rest pose (zero mean), so the pick is off
// by at most the cap, at the tips only. Quality `low` and wind strength 0 disable it.

const float FX_SWAY_MAX_TILES = 0.2;
const float FX_SWAY_FULL_HEIGHT_TILES = 5.0;

// Per-instance 0..1 phase from the tile position, so neighbouring trees do not move in step.
float fxInstancePhase(vec2 tilePos) {
    return fract(sin(dot(tilePos, vec2(12.9898, 78.233))) * 43758.5453);
}

// Offset in tiles (x east, z south) for a vertex `heightTiles` above its model's base.
vec3 fxSway(uint word, float phase, float heightTiles) {
    if (((word >> 8) & 7u) != 1u) {
        return vec3(0.0);
    }
    if (u_fxFlags.x < 1.5 || (int(u_fxFlags.y) & FX_BIT_SWAY) == 0) {
        return vec3(0.0);
    }
    float period = FX_PERIODS[int((word >> 11) & 7u)];
    float w = clamp(heightTiles / FX_SWAY_FULL_HEIGHT_TILES, 0.0, 1.0);
    w *= w;
    float strength = min(u_fxWind.z, 1.0);
    float gust = 0.6 + 0.4 * u_fxWind.w;
    float wave = sin(6.28318530718 * (fract(u_fxTime.x / period + phase)) + heightTiles * 0.5);
    float d = FX_SWAY_MAX_TILES * w * strength * gust * wave;
    return vec3(u_fxWind.x * d, 0.0, u_fxWind.y * d);
}

// Phase 5 (vfx/interactive.ts): foliage bend. A swaying draw is pushed away from the nearby moving actors in
// u_fxInfluencers (xy tile position, z radius, w strength; the active ones come first, the rest are zero), falling off with the
// distance from the actor to the draw's origin and growing with the square of the height above the model's base, so roots
// do not move. Quality `low` and fx interactive off disable it. An idle scene has no active influencer, so the loop exits at
// once and the offset is exactly zero.
//
// THE CAP. Picking uses the undisplaced mesh, so the bend is at most FX_BEND_MAX_TILES and the sum of sway and bend is
// clamped to FX_OFFSET_MAX_TILES (a quarter tile, the audit's limit) in main.vert; sway alone never exceeds 0.2.
const float FX_BEND_MAX_TILES = 0.22;
const float FX_BEND_FULL_HEIGHT_TILES = 1.2;
const float FX_BEND_RADIUS_SHARE = 1.0;
const float FX_OFFSET_MAX_TILES = 0.25;

vec3 fxBend(uint word, vec2 baseTiles, float heightTiles) {
    if (((word >> 8) & 7u) != 1u) {
        return vec3(0.0);
    }
    if (u_fxFlags.x < 1.5 || (int(u_fxFlags.y) & FX_BIT_INTERACTIVE) == 0) {
        return vec3(0.0);
    }
    vec2 push = vec2(0.0);
    for (int i = 0; i < 16; i++) {
        vec4 a = u_fxInfluencers[i];
        if (a.w <= 0.0) {
            break;
        }
        vec2 d = baseTiles - a.xy;
        float r = a.z * FX_BEND_RADIUS_SHARE;
        float dist = length(d);
        if (dist >= r) {
            continue;
        }
        vec2 dir = dist > 0.05 ? d / dist : vec2(1.0, 0.0);
        push += dir * (1.0 - smoothstep(0.0, r, dist)) * min(a.w, 1.0);
    }
    float len = length(push);
    if (len <= 0.0) {
        return vec3(0.0);
    }
    if (len > 1.0) {
        push /= len;
    }
    float w = clamp(heightTiles / FX_BEND_FULL_HEIGHT_TILES, 0.0, 1.0);
    w = w * w * (3.0 - 2.0 * w);
    return vec3(push.x, 0.0, push.y) * (FX_BEND_MAX_TILES * w);
}
