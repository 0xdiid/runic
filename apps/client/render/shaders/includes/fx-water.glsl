// Renderer VFX Phase 3: procedural water for the authored water floors (RENDERER-VFX-AUDIT.md E6). Included by main.frag
// under #ifdef VFX only, after fx-material.glsl, and called from the end of main() so the stock statements are untouched.
//
// Which pixels: an authored water tile is tagged in the water mask's alpha byte by the render-data worker
// (vfx/waterFloors.ts; alpha 1..127 = edge-distance level * 8 + 1, a range the stock shader reads as "not water"). A pixel
// is water when it is on a tagged tile AND is a flat (floor-like), opaque, teal surface: the last two stop the waterfall
// sheet, rocks and underlay slivers of cut overlay tiles on a water tile from being painted as water. The colour test uses
// the stock result's own hue, so a retinted pool keeps working.
//
// Look (stylised, low-poly): two or three drifting sine wave layers give the surface slope, ripples ring out of the
// waterfall bases (u_fxRipples), the colour deepens toward the pool's middle, foam breaks along the shore and the falls,
// the sky shows at glancing angles, and the light (u_fxLight) leaves a soft glint. Everything is periodic in the 3600 s
// wrap of u_fxTime.x, so it never jumps. Tier: low = one wave layer and no ripples or foam noise, medium = two layers,
// ripples and foam, high = three layers and sparkle.

const int FX_BIT_WATER = 4;

// authored water level of a mask texel (0 = not authored water)
float fxWaterLevel(ivec2 texel, int layer, ivec3 size) {
    ivec2 t = clamp(texel, ivec2(0), size.xy - ivec2(1));
    float a = floor(texelFetch(u_waterMask, ivec3(t, layer), 0).a * 255.0 + 0.5);
    return (a >= 1.0 && a < 128.0) ? floor((a - 1.0) / 8.0) : 0.0;
}

float fxHash21(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

// Slope (dh/dx, dh/dz) of the drifting wave field at p (tiles), t seconds.
vec2 fxWaveSlope(vec2 p, float t, int layers) {
    vec2 q = p + 0.16 * vec2(sin(p.y * 1.7 + FX_TAU * t / 12.0), cos(p.x * 1.3 + FX_TAU * t / 9.0));
    vec2 s = vec2(0.0);
    vec2 k0 = vec2(3.1, 2.4);
    s += cos(dot(k0, q) + FX_TAU * fract(t / 10.0)) * k0 * 0.26;
    if (layers > 1) {
        vec2 k1 = vec2(-2.2, 3.9);
        s += cos(dot(k1, q) + 1.7 + FX_TAU * fract(t / 8.0)) * k1 * 0.20;
    }
    if (layers > 2) {
        vec2 k2 = vec2(5.6, -1.7);
        s += cos(dot(k2, q) + 4.1 - FX_TAU * fract(t / 6.0)) * k2 * 0.11;
    }
    return s;
}

// Distance from p to the nearest ripple source box (0 inside), and the unit direction away from it.
float fxRippleDist(vec4 r, vec2 p, out vec2 dir) {
    vec2 d = p - r.xy;
    vec2 q = abs(d) - r.zw;
    vec2 o = max(q, 0.0);
    float len = length(o);
    dir = len > 1e-4 ? (o / len) * sign(d) : vec2(0.0, 1.0);
    return len;
}

// Rings radiating from the waterfall bases: adds to the slope, and returns the crest (0..1) for a faint highlight.
vec2 fxRippleSlope(vec2 p, float t, out float crest) {
    vec2 s = vec2(0.0);
    crest = 0.0;
    for (int i = 0; i < 4; i++) {
        vec4 r = u_fxRipples[i];
        if (r.z <= 0.0) {
            continue;
        }
        vec2 dir;
        float dist = fxRippleDist(r, p, dir);
        float fade = exp(-dist * 0.28) * smoothstep(0.1, 0.9, dist);
        float ph = dist * 5.0 - FX_TAU * fract(t / 2.5);
        s += dir * cos(ph) * fade * 1.0;
        crest = max(crest, fade * smoothstep(0.7, 1.0, sin(ph)));
    }
    return s;
}

// Phase 5 (vfx/interactive.ts): rings around the moving actors in u_fxInfluencers that stand on a tagged water tile
// (xy tile position, z radius, w strength; the active ones come first). Adds to the slope and returns the ring crest (0..1)
// for the foam. An idle scene has no active influencer: the loop exits at once and nothing is added.
vec2 fxInfluencerSlope(vec2 p, float t, int layer, ivec3 size, out float crest) {
    vec2 s = vec2(0.0);
    crest = 0.0;
    if ((int(u_fxFlags.y) & FX_BIT_INTERACTIVE) == 0) {
        return s;
    }
    vec2 origin = u_mapPos * 64.0 - vec2(float(u_sceneBorderSize));
    for (int i = 0; i < 16; i++) {
        vec4 a = u_fxInfluencers[i];
        if (a.w <= 0.0) {
            break;
        }
        vec2 d = p - a.xy;
        float dist = length(d);
        if (dist >= a.z) {
            continue;
        }
        ivec2 ti = ivec2(floor(a.xy - origin));
        if (any(lessThan(ti, ivec2(0))) || any(greaterThanEqual(ti, size.xy)) || fxWaterLevel(ti, layer, size) < 0.5) {
            continue; // the actor is not standing in this pool
        }
        vec2 dir = dist > 1e-4 ? d / dist : vec2(0.0, 1.0);
        float fade = (1.0 - smoothstep(0.0, a.z, dist)) * smoothstep(0.12, 0.5, dist) * min(a.w, 1.0);
        float ph = dist * 5.5 - FX_TAU * fract(t / 0.8);
        s += dir * cos(ph) * fade * 1.5;
        crest = max(crest, fade * smoothstep(0.55, 0.95, sin(ph)));
    }
    return s;
}

// The water colour for a floor pixel, `weight` (0..1) saying how much of the pixel is water (0 = leave the stock colour).
// `surface` is the stock result (palette colour * brightness); `faceAlpha` the face's alpha.
vec3 fxWater(vec3 surface, float faceAlpha, vec3 dx, vec3 dy, out float weight, out float hide) {
    weight = 0.0;
    hide = 0.0;

    float nlen = length(cross(dx, dy));
    float up = nlen > 1e-9 ? abs(cross(dx, dy).y) / nlen : 0.0;
    float flatFloor = smoothstep(0.85, 0.97, up);
    float teal = smoothstep(1.15, 1.45, surface.b / max(surface.r, 0.02));
    float pre = flatFloor * teal * step(0.99, faceAlpha);
    // The authored pool loc (poolSurface) lays three small ripple rects on every water tile (faint, alpha well under 0.6): stock draws them
    // as short dark dashes in a grid. Under water fx the procedural ripples replace them, so they fade out with the strength.
    // (no flat test: the derivatives are garbage on thin faces, whose 2x2 quads straddle other surfaces)
    float inset = step(0.02, faceAlpha) * step(faceAlpha, 0.6) * (1.0 - teal);
    // ...and a translucent teal veil over the whole tile with holes cut for those rects: the veil lightens the surface and
    // the holes show the floor unveiled, which is what reads as dark dashes. Under water fx the veil goes too, so the
    // procedural surface shows through whole. (Flat test is fine here: the veil is a big face.)
    inset = max(inset, flatFloor * teal * step(0.02, faceAlpha) * (1.0 - step(0.99, faceAlpha)));
    if (pre < 0.01 && inset < 0.5) {
        return surface;
    }

    ivec3 size = textureSize(u_waterMask, 0);
    int layer = clamp(int(floor(v_plane + 0.5)), 0, size.z - 1);
    vec2 mp = v_worldUv - u_mapPos * 64.0 + vec2(float(u_sceneBorderSize));
    if (fxWaterLevel(ivec2(floor(mp)), layer, size) < 0.5) {
        return surface;
    }
    if (pre < 0.01) {
        // keep what lies at the foot of a waterfall (its foam heaps and ledge)
        float nearFalls = 0.0;
        for (int i = 0; i < 4; i++) {
            vec4 r = u_fxRipples[i];
            if (r.z > 0.0) {
                vec2 dir;
                nearFalls = max(nearFalls, 1.0 - step(1.3, fxRippleDist(r, v_worldUv, dir)));
            }
        }
        hide = clamp(u_fxFlags.w, 0.0, 1.0) * (1.0 - nearFalls);
        return surface;
    }
    weight = pre;

    int tier = int(u_fxFlags.x + 0.5);
    float strength = clamp(u_fxFlags.w, 0.0, 1.0);
    float t = u_fxTime.x;

    // edge distance in tiles-ish levels: ~0.5 at the shore line, 1 at the middle of a shore tile, more toward the middle
    vec2 dp = mp - 0.5;
    ivec2 b = ivec2(floor(dp));
    vec2 f = fract(dp);
    float depth = mix(
        mix(fxWaterLevel(b, layer, size), fxWaterLevel(b + ivec2(1, 0), layer, size), f.x),
        mix(fxWaterLevel(b + ivec2(0, 1), layer, size), fxWaterLevel(b + ivec2(1, 1), layer, size), f.x),
        f.y);

    vec2 p = v_worldUv;
#ifdef PSX
    p = floor(p * 8.0 + 0.5) / 8.0; // chunky: the pattern moves in 1/8 tile cells
#endif

    // surface slope
    vec2 slope = fxWaveSlope(p, t, tier >= 3 ? 3 : (tier >= 2 ? 2 : 1));
    float crest = 0.0;
    float walkCrest = 0.0;
    if (tier >= 2) {
        slope += fxRippleSlope(p, t, crest);
        slope += fxInfluencerSlope(p, t, layer, size, walkCrest);
    }

    // y is down in this renderer, so the surface normal points toward -y
    vec3 N = normalize(vec3(-slope.x * 0.4, -1.0, -slope.y * 0.4));
    vec3 L = normalize(u_fxLight.xyz);
    vec3 cameraWorld = -(u_viewMatrix[3].xyz * mat3(u_viewMatrix));
    vec3 V = normalize(cameraWorld - v_worldPos);

    // colour: lighter and a little greener in the shallows, deeper and cooler toward the middle
    float depth01 = smoothstep(0.7, 2.0, depth);
#ifdef PSX
    depth01 = floor(depth01 * 3.0 + 0.5) / 3.0;
#endif
    vec3 col = mix(surface * vec3(1.7, 1.8, 1.66), surface * vec3(1.3, 1.52, 1.6), depth01);

    // light on the facets
    float lit = dot(N, L) - (-L.y);
#ifdef PSX
    lit = floor(lit * 6.0 + 0.5) / 6.0;
#endif
    col *= 1.0 + 0.5 * lit;

    // sky at glancing angles (a baseline, so the pool always carries a little of the sky)
    float vdn = clamp(dot(V, N), 0.0, 1.0);
    float fres = 0.05 + 0.7 * pow(1.0 - vdn, 2.0);
    col = mix(col, u_skyColor.rgb * u_brightness, clamp(fres, 0.0, 1.0) * 0.2);

    // soft glint from the light
    vec3 R = reflect(-L, N);
    float sp = pow(clamp(dot(V, R), 0.0, 1.0), 60.0);
    sp = smoothstep(0.08, 0.55, sp) * u_fxLight.w;
#ifdef PSX
    sp = floor(sp * 3.0 + 0.5) / 3.0;
#endif
    col += vec3(1.0, 0.97, 0.88) * sp * 0.6;

    // sparkle: tiny moving glints on the crests (high only)
    if (tier >= 3) {
        vec2 cell = floor(p * 9.0);
        float h = fxHash21(cell);
        float tw = fract(h * 7.0 + t / (1.2 + 1.6 * fxHash21(cell + 3.7)));
        col += vec3(0.9, 1.0, 0.95) * step(0.965, h) * smoothstep(0.0, 0.1, tw) * (1.0 - smoothstep(0.1, 0.4, tw)) * 0.35 * (0.5 + 0.5 * vdn);
    }

    // foam: breaks along the shore and where the falls land, broken up by a slow patchy pattern
    if (tier >= 2) {
        float patchy = 0.5 + 0.5 * sin(p.x * 7.3 + sin(p.y * 5.1 + FX_TAU * t / 10.0) * 1.6 + FX_TAU * fract(t / 12.0))
            * sin(p.y * 6.7 - FX_TAU * fract(t / 9.0) + sin(p.x * 4.3) * 1.4);
        float shore = 1.0 - smoothstep(0.5, 0.82, depth + 0.30 * (patchy - 0.5));
        float falls = 0.0;
        for (int i = 0; i < 4; i++) {
            vec4 r = u_fxRipples[i];
            if (r.z <= 0.0) {
                continue;
            }
            vec2 dir;
            float dist = fxRippleDist(r, p, dir);
            falls = max(falls, 1.0 - smoothstep(0.15, 1.15, dist + 0.55 * (patchy - 0.5)));
        }
        float foam = max(shore * 0.5, falls * 0.7);
        foam = max(foam, crest * 0.5);
        foam = max(foam, walkCrest * 0.9);
        foam = smoothstep(0.26, 0.42, foam) * 0.68;
#ifdef PSX
        foam = step(0.4, foam) * 0.8;
#endif
        col = mix(col, vec3(0.88, 0.97, 0.94) * u_brightness, clamp(foam, 0.0, 1.0));
    }

    return mix(surface, clamp(col, 0.0, 1.0), strength);
}
