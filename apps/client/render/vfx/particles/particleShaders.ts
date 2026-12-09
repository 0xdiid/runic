/**
 * Particle shaders (inline strings, like post/bloomShaders.ts, so this loads in Node tests). One instanced draw per
 * preset: instance = emitter, vertices = 6 per slot, and the vertex shader derives everything about a particle from
 * (emitter seed, slot, u_fxTime.x), the GLSL twin of particleMath.ts `particleAt`. No texture, no feedback.
 *
 * SCENE_BLOCK is a copy of the SceneUniforms block (shaders/includes/scene-uniforms.glsl); a unit test keeps the
 * two in step. FxUniforms is generated from the TS member table (vfx/uniforms.ts), so it cannot drift.
 */
import { FX_UNIFORM_MEMBERS } from "../uniforms";
import { ONE_SHOT_STAGGER, TIME_WRAP } from "./particleMath";

/** Float count of one preset in u_p[] (PRESET_VEC4S in presets.ts). */
export const PARTICLE_PRESET_VEC4S = 9;

export function sceneBlock(): string {
    return `uniform SceneUniforms {
    mat4 u_viewProjMatrix;
    mat4 u_viewMatrix;
    mat4 u_projectionMatrix;
    vec4 u_skyColor;
    vec4 u_sceneHslOverride;
    vec2 u_cameraPos;
    vec2 u_playerPos;
    float u_renderDistance;
    float u_fogDepth;
    float u_currentTime;
    float u_brightness;
    float u_colorBanding;
    float u_isNewTextureAnim;
    vec4 u_fogColor;
    vec4 u_environmentTint;
#ifdef PSX
    vec4 u_psxFlags;
    vec4 u_psxGrid;
    vec4 u_psxFog;
    vec4 u_psxFogRange;
#endif
};`;
}

export function fxBlock(): string {
    const members = FX_UNIFORM_MEMBERS.map((m) => `    ${m.type} ${m.name}${m.count > 1 ? `[${m.count}]` : ""};`).join("\n");
    return `uniform FxUniforms {\n${members}\n};`;
}

export function particleVertex(psx: boolean): string {
    return `#version 300 es
${psx ? "#define PSX 1\n" : ""}precision highp float;
precision highp int;
layout(std140, column_major) uniform;

${sceneBlock()}
${fxBlock()}

layout(location = 0) in vec4 a_posSeed; // world x, y (down), z in tiles; seed
layout(location = 1) in vec4 a_info;    // footprint x, y; slots; unused
layout(location = 2) in vec4 a_extra;   // rotation (quarter turns); range fade; one-shot start (u_fxTime.x second + 1, 0 = looping)

uniform vec4 u_p[${PARTICLE_PRESET_VEC4S}]; // see presets.ts packPreset
uniform vec2 u_res;                      // scene framebuffer size in pixels

out vec2 v_uv;
out vec4 v_color;
flat out float v_shape;
flat out float v_posterize;

const vec2 CORNERS[6] = vec2[6](vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(1.0, 1.0), vec2(-1.0, -1.0), vec2(1.0, 1.0), vec2(-1.0, 1.0));
const float TAU = 6.2831853;

uint hash(uint x) {
    x ^= x >> 16u;
    x *= 0x7feb352du;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
    x ^= x >> 16u;
    return x;
}
float rnd(uint h, uint k) {
    return float(hash(h + k * 0x9e3779b9u) >> 8u) / 16777216.0;
}

vec2 rotateXZ(vec2 v, int rot) {
    int r = rot & 3;
    if (r == 1) return vec2(-v.y, v.x);
    if (r == 2) return vec2(-v.x, -v.y);
    if (r == 3) return vec2(v.y, -v.x);
    return v;
}

// fog.glsl: OSRS square fog around the player (FOG_CORNER_ROUNDING is 0 in the scene programs)
float fogFactor(vec2 playerOffset) {
    float fogStart = min(u_fogDepth, u_renderDistance);
    float fogEnd = max(u_renderDistance, fogStart + 0.0001);
    vec2 q = abs(playerOffset) - vec2(fogEnd);
    float d = min(max(q.x, q.y), 0.0) + length(max(q, 0.0));
    return clamp(d / (fogEnd - fogStart) + 1.0, 0.0, 1.0);
}

void main() {
    int slot = gl_VertexID / 6;
    vec2 corner = CORNERS[gl_VertexID - slot * 6];
    if (float(slot) >= a_info.z) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        v_uv = vec2(0.0);
        v_color = vec4(0.0);
        v_shape = 0.0;
        v_posterize = 0.0;
        return;
    }
    float t = u_fxTime.x;
    uint seed = uint(a_posSeed.w);
    uint hs = hash(seed ^ (uint(slot + 1) * 0x85ebca6bu));
    float phase = rnd(hs, 0u);
    float life = u_p[0].x * (1.0 + u_p[0].y * (rnd(hs, 1u) * 2.0 - 1.0));
    float u = t / life + phase;
    float cyc = floor(u);
    float age01 = u - cyc;
    float age = age01 * life;
    if (a_extra.z > 0.0) {
        // one-shot (a footstep puff): each slot lives once, from the burst's start plus a small per-slot delay
        float sa = t - (a_extra.z - 1.0);
        if (sa < 0.0) sa += ${TIME_WRAP.toFixed(1)};
        age = sa - phase * ${ONE_SHOT_STAGGER};
        age01 = age / life;
        cyc = 0.0;
        if (age < 0.0 || age01 >= 1.0) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            v_uv = vec2(0.0);
            v_color = vec4(0.0);
            v_shape = 0.0;
            v_posterize = 0.0;
            return;
        }
    }
    uint hc = hash(hs ^ ((uint(cyc) + 1u) * 0xc2b2ae35u));
    float r0 = rnd(hc, 0u), r1 = rnd(hc, 1u), r2 = rnd(hc, 2u), r3 = rnd(hc, 3u);
    float r4 = rnd(hc, 4u), r5 = rnd(hc, 5u), r6 = rnd(hc, 6u), r7 = rnd(hc, 7u);

    bool scaled = u_p[1].y > 0.5;
    float sx = scaled ? max(1.0, a_info.x) * 0.5 : 1.0;
    float sz = scaled ? max(1.0, a_info.y) * 0.5 : 1.0;
    int shape = int(u_p[0].z + 0.5);
    vec2 sp = vec2(0.0);
    if (shape == 1) {
        sp = vec2((r0 * 2.0 - 1.0) * u_p[0].w * sx, (r1 * 2.0 - 1.0) * u_p[0].w * sz);
    } else if (shape == 2) {
        float rr = sqrt(r0) * u_p[0].w;
        sp = vec2(cos(r1 * TAU) * rr * sx, sin(r1 * TAU) * rr * sz);
    }
    float py = (r2 - 0.5) * u_p[1].x;

    vec3 vel = u_p[3].xyz + u_p[4].xyz * vec3(r3 * 2.0 - 1.0, r4 * 2.0 - 1.0, r5 * 2.0 - 1.0);
    float wob = u_p[2].w;
    float wph = u_p[3].w * age;
    vec2 h = vec2(
        u_p[2].x + sp.x + vel.x * age + wob * sin(TAU * (wph + r6)),
        u_p[2].z + sp.y + vel.z * age + wob * cos(TAU * (wph * 0.83 + r7)));
    h = rotateXZ(h, int(a_extra.x + 0.5));
    h += u_fxWind.xy * u_fxWind.z * u_p[1].w * age;
    float up = u_p[2].y + py + vel.y * age - 0.5 * u_p[1].z * age * age + wob * 0.5 * sin(TAU * (wph * 1.17 + r5));

    float size = (u_p[5].x + (u_p[5].y - u_p[5].x) * age01) * (1.0 + u_p[4].w * (r6 * 2.0 - 1.0));
    float alpha = u_p[5].z;
    if (u_p[6].x > 0.0) alpha *= clamp(age01 / u_p[6].x, 0.0, 1.0);
    if (u_p[6].y > 0.0) alpha *= clamp((1.0 - age01) / u_p[6].y, 0.0, 1.0);
    if (u_p[6].w > 0.0) {
        float b = 0.5 + 0.5 * sin(TAU * (u_p[6].z * t + rnd(hs, 2u)));
        alpha *= 1.0 - u_p[6].w + u_p[6].w * b * b;
    }
    vec3 rgb = mix(u_p[7].rgb, u_p[8].rgb, age01) * (1.0 + u_p[5].w * 0.6);
    rgb *= mix(u_environmentTint.rgb, vec3(1.0), u_p[5].w);

    vec3 pos = a_posSeed.xyz + vec3(h.x, -up, h.y);
    vec4 view = u_viewMatrix * vec4(pos, 1.0);
    float halfSize = 0.5 * size;
    vec4 clip = u_projectionMatrix * view;
    float w = max(clip.w, 0.0001);
    float pxPerTile = u_projectionMatrix[1][1] / w * u_res.y * 0.5; // on-screen pixels per tile at this depth

    // never thinner than a pixel; a particle forced up to that dims by the area it gained, so it does not flicker
    float minHalf = 0.75 / max(pxPerTile, 0.0001);
    float grow = 1.0;
    if (halfSize < minHalf) {
        grow = halfSize / minHalf;
        halfSize = minHalf;
    }
    alpha *= grow;

    float posterize = 0.0;
#ifdef PSX
    if (u_psxFlags.x > 0.5) {
        // snap the centre to the scene pixel grid and size the quad in whole grid cells, so it reads as a chunky
        // sprite of the same pixels as the snapped geometry around it
        vec2 ndc = clip.xy / w;
        ndc = floor(ndc * u_psxGrid.xy) / u_psxGrid.xy;
        float cells = max(1.0, floor(halfSize * u_projectionMatrix[1][1] / w * u_psxGrid.y + 0.5));
        vec2 ndcCorner = ndc + corner * cells / u_psxGrid.xy;
        gl_Position = vec4(ndcCorner * clip.w, clip.z, clip.w);
        posterize = 1.0;
    } else
#endif
    {
        view.xy += corner * halfSize;
        gl_Position = u_projectionMatrix * view;
    }

    float fog = smoothstep(0.0, 1.0, clamp(fogFactor(pos.xz - u_playerPos), 0.0, 1.0));
    alpha *= (1.0 - fog) * a_extra.y;

    v_uv = corner;
    v_color = vec4(rgb, alpha);
    v_shape = u_p[7].w;
    v_posterize = posterize;
}
`;
}

export function particleFragment(psx: boolean): string {
    return `#version 300 es
${psx ? "#define PSX 1\n" : ""}precision highp float;
layout(std140, column_major) uniform;

${sceneBlock()}

in vec2 v_uv;
in vec4 v_color;
flat in float v_shape;
flat in float v_posterize;
out vec4 fragColor;

void main() {
    vec2 a = abs(v_uv);
    float s = 1.0;
    int shape = int(v_shape + 0.5);
    if (shape == 1) {
        s = dot(v_uv, v_uv) <= 1.0 ? 1.0 : 0.0;
    } else if (shape == 2) {
        float f = clamp(1.0 - length(v_uv), 0.0, 1.0);
        s = f * f * (3.0 - 2.0 * f);
        if (v_posterize > 0.5) s = floor(s * 4.0 + 0.5) / 4.0; // stepped rings: chunky, not smooth
    } else if (shape == 3) {
        float arm1 = (1.0 - a.y * 5.0) * (1.0 - a.x);
        float arm2 = (1.0 - a.x * 5.0) * (1.0 - a.y);
        s = clamp(max(arm1, arm2), 0.0, 1.0);
    }
    float alpha = v_color.a * s;
    if (alpha <= 0.004) discard;
    vec3 rgb = v_color.rgb;
#ifdef PSX
    if (u_psxFlags.w > 0.5) rgb = floor(clamp(rgb, 0.0, 1.0) * 31.0 + 0.5) / 31.0;
#endif
    fragColor = vec4(rgb, alpha);
}
`;
}
