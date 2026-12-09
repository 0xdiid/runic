// Renderer VFX Phase 2: material and per-draw effects (RENDERER-VFX-AUDIT.md section 4, E2/E3). Included by main.frag
// and player.frag under #ifdef VFX only, after material.glsl and fx-uniforms.glsl. The CPU twin of the constants and
// tables is render/vfx/fxcodes.ts (a unit test keeps them in step).
//
// Two entry points, in the order a fragment shader needs them:
//   vec2 fxUv(uint textureId, uint word, vec2 uv)          flow: scrolls the texture coordinate of a textured face
//   vec3 fxShade(...)                                      emissive, pulse, shimmer, untextured flow
// Both are exact pass-throughs (no float is touched) for a texture without an fx material and a draw whose fx word
// is 0, which is every draw until content opts in.
//
// Per-draw word (the model-info texture .a, vfx/locFx.ts): bits 0-3 glow palette index, 4-7 emissive /15,
// 8-10 effect, 11-13 period class, 14 lit "glow" (emissive only on faces near the glow colour). Material (vfx/materials.ts): effect, period class, emissive, p0-p2.
// Effects are gated by the effect bits of u_fxFlags.y: 2 emissive (also pulse), 64 animation (shimmer, flow).

const int FX_EFFECT_NONE = 0;
const int FX_EFFECT_SWAY = 1;     // vertex only (fx-sway.glsl)
const int FX_EFFECT_SHIMMER = 2;
const int FX_EFFECT_FLOW = 3;
const int FX_EFFECT_PULSE = 4;
const int FX_EFFECT_EMISSIVE = 5; // material only

const int FX_BIT_EMISSIVE = 2;
const int FX_BIT_INTERACTIVE = 16;
const int FX_BIT_SWAY = 32;
const int FX_BIT_ANIM = 64;
const int FX_BIT_HDR = 128; // the scene colour is RGBA16F (Phase 7): emissive may exceed 1 and the final clamp is lifted

const float FX_TAU = 6.28318530718;

// lit "glow": colour distance (normalised-hue space) under LO is fully lit, over HI not lit at all
const float FX_LIT_MATCH_LO = 0.3;
const float FX_LIT_MATCH_HI = 0.44;
const float FX_LIT_NEUTRAL = 0.4;   // distance scale for near-neutral (pale) faces;
const float FX_LIT_DIM = 0.7;       // and its brightness: pale faces lit to full value bloom to white
const float FX_LIT_HDR = 0.0;       // glowHdr for lit "glow" faces (stock glows use 1.5)

// Cycle lengths in seconds; all divide the 3600 s wrap of u_fxTime.x, so a cycle never jumps.
const float FX_PERIODS[8] = float[8](1.0, 1.5, 2.0, 3.0, 4.0, 6.0, 8.0, 12.0);

// Glow palette, index 1..15 (0 = none). Twin of FX_PALETTE in vfx/fxcodes.ts.
const vec3 FX_PALETTE[16] = vec3[16](
    vec3(0.0),
    vec3(1.0, 1.0, 1.0),
    vec3(0.4980, 1.0, 0.8314),
    vec3(0.1804, 0.9020, 0.7843),
    vec3(0.4, 0.8, 1.0),
    vec3(0.4157, 0.5490, 1.0),
    vec3(0.6902, 0.5490, 1.0),
    vec3(1.0, 0.4784, 0.8510),
    vec3(1.0, 0.3529, 0.4784),
    vec3(1.0, 0.2902, 0.2275),
    vec3(1.0, 0.5412, 0.1686),
    vec3(1.0, 0.7882, 0.2902),
    vec3(1.0, 0.9412, 0.5412),
    vec3(0.7137, 1.0, 0.3529),
    vec3(0.3529, 1.0, 0.4784),
    vec3(1.0, 0.9529, 0.8392)
);

// 0..1 position in a cycle of `period` seconds, offset by `phase` (0..1).
float fxCycle(float period, float phase) {
    return fract(u_fxTime.x / period + phase);
}

struct FxInst {
    int glow;
    float emissive;
    int effect;
    int periodIndex;
    bool litGlow;
};

FxInst fxDecodeInst(uint word) {
    FxInst f;
    f.glow = int(word & 15u);
    f.emissive = float((word >> 4) & 15u) / 15.0;
    f.effect = int((word >> 8) & 7u);
    f.periodIndex = int((word >> 11) & 7u);
    f.litGlow = ((word >> 14) & 1u) != 0u;
    return f;
}

// The effect that applies, with the draw's word taking precedence over the texture's material.
int fxEffectOf(Material m, FxInst f) {
    return f.effect != FX_EFFECT_NONE ? f.effect : m.fxEffect;
}

float fxPeriodOf(Material m, FxInst f) {
    return FX_PERIODS[f.effect != FX_EFFECT_NONE ? f.periodIndex : m.fxPeriodIndex];
}

// Flow: scrolls a textured face's coordinate. Whole texture repeats per cycle, so it loops seamlessly (the texture
// array repeats). A material's p0 picks 1..4 repeats and p1 the direction (angle, 0 = +v, clockwise); a draw's flow
// falls straight down the texture at one repeat per cycle. Fetches only the material row it needs (one texel for a
// texture without an fx material), because it runs before the first texture sample.
vec2 fxUv(uint textureId, uint word, vec2 uv) {
    if ((int(u_fxFlags.y) & FX_BIT_ANIM) == 0) {
        return uv;
    }
    bool drawFlow = ((word >> 8) & 7u) == 3u;
    ivec4 row1 = texelFetch(u_textureMaterials, ivec2(textureId, 1), 0);
    bool matFlow = (row1.a & 7) == FX_EFFECT_FLOW;
    if (!drawFlow && !matFlow) {
        return uv;
    }
    float period = drawFlow ? FX_PERIODS[int((word >> 11) & 7u)] : FX_PERIODS[(row1.a >> 3) & 7];
    float t = fxCycle(period, 0.0);
    float repeats = 1.0;
    float a = 0.0;
    if (!drawFlow) {
        ivec4 row5 = texelFetch(u_textureMaterials, ivec2(textureId, 5), 0);
        repeats = 1.0 + floor(float((row5.a >> 4) & 15) / 15.0 * 3.0 + 0.5);
        a = float((row1.g >> 1) & 7) / 7.0 * FX_TAU;
    }
    return uv + vec2(sin(a), cos(a)) * (t * repeats);
}

float fxLuma(vec3 c) {
    return dot(c, vec3(0.299, 0.587, 0.114));
}

// Shades a surface. `surface` is the normal result (texture * palette * brightness, or water); `base` is texture *
// palette colour before brightness (the face's own colour with its baked shading). `faceAlpha` and `textured` let
// untextured flow pick out the translucent water faces. Returns the new surface; `bypass` (0..1) is how much of it
// skips the environment tint (self-lit), so the caller can mix(surface * tint, surface, bypass) before fog.
vec3 fxShade(Material m, uint word, float phase, vec3 surface, vec3 base, float faceAlpha, bool textured, vec3 worldPos, out float bypass) {
    bypass = 0.0;
    if (word == 0u && m.fxEffect == FX_EFFECT_NONE && m.fxEmissive == 0.0) {
        return surface;
    }

    int flags = int(u_fxFlags.y);
    FxInst f = fxDecodeInst(word);
    int effect = fxEffectOf(m, f);
    float period = fxPeriodOf(m, f);

    // Shimmer: a gentle brightness swing, travelling across the surface so it reads as light on it, not a flash.
    if (effect == FX_EFFECT_SHIMMER && (flags & FX_BIT_ANIM) != 0) {
        float amp = 0.10 + (f.effect == FX_EFFECT_NONE ? m.fxP0 * 0.16 : 0.0);
        float wave = sin(FX_TAU * (fxCycle(period, phase) + dot(worldPos, vec3(0.37, 0.61, 0.29))));
        surface *= 1.0 + amp * wave;
    }

    // Untextured flow (the grove waterfall's flat translucent sheet): vertical streaks that fall, on translucent
    // faces only, so the rock around the water is left alone.
    if (effect == FX_EFFECT_FLOW && !textured && faceAlpha < 0.98 && (flags & FX_BIT_ANIM) != 0) {
        float column = floor((worldPos.x + worldPos.z) * 7.0);
        float h = fract(sin(column * 12.9898) * 43758.5453);
        float streak = fract(worldPos.y * 0.55 + h - fxCycle(period, 0.0) * 2.0);
        float bright = smoothstep(0.0, 0.25, streak) * (1.0 - smoothstep(0.25, 0.7, streak));
        surface = surface * (0.9 + 0.1 * h) + vec3(0.22 * bright * (0.4 + 0.6 * h));
    }

    // Emissive: lerp toward the surface's glow, ignoring the baked shading and the environment tint by that amount.
    float e = 1.0 - (1.0 - m.fxEmissive) * (1.0 - f.emissive);
    if (e > 0.0 && (flags & FX_BIT_EMISSIVE) != 0) {
        float breathe = 1.0;
        if (effect == FX_EFFECT_PULSE && (flags & FX_BIT_ANIM) != 0) {
            float depth = f.effect == FX_EFFECT_NONE ? mix(0.3, 1.0, m.fxP0) : 0.5;
            breathe = mix(1.0 - depth, 1.0, 0.5 + 0.5 * sin(FX_TAU * fxCycle(period, phase)));
        }
        float amount = clamp(e * u_fxFlags.z * breathe, 0.0, 1.0);
        float peak = max(max(base.r, base.g), max(base.b, 0.02));
        vec3 own = base / peak;                         // the face's own hue at full value
        // lit "glow": only faces whose own hue is near the glow colour are lifted (a flower's nectar, not its petals or rock)
        float glowLead = 0.75;                          // how far the palette colour leads the face's own hue
        float glowDim = 1.0;                            // scale of the lit colour
        float glowHdr = 1.5;                            // HDR energy above 1 at full amount
        if (f.litGlow && f.glow > 0) {
            // the faces that pass are already near-white (pale nectar), so the glow colour takes over fully and carries less energy: gold, not a blown-out disc
            glowLead = 1.0;
            glowHdr = FX_LIT_HDR;
            glowDim = FX_LIT_DIM;
            vec3 gn = FX_PALETTE[f.glow];
            gn /= max(max(gn.r, gn.g), max(gn.b, 0.02));
            // a near-neutral face has no stable hue (its lit gradient wanders between pink and green), so it counts as pale glow
            float chroma = max(max(own.r, own.g), own.b) - min(min(own.r, own.g), own.b);
            float miss = distance(own, gn) * mix(1.0, FX_LIT_NEUTRAL, 1.0 - smoothstep(0.12, 0.3, chroma));
            amount *= 1.0 - smoothstep(FX_LIT_MATCH_LO, FX_LIT_MATCH_HI, miss);
        }
        float shade = clamp(peak / 0.9, 0.0, 1.0);      // keeps some face-to-face relief
        // the palette colour leads but keeps a quarter of the face's own hue, so a glow reads as the object lit up, not a neon swap
        vec3 glowCol = f.glow > 0 ? mix(own, FX_PALETTE[f.glow], glowLead) : own;
        // HDR scene colour: a glow carries energy above 1 (up to 2.5x at full amount) for the bloom to pick up
        float hdrGain = (flags & FX_BIT_HDR) != 0 ? 1.0 + glowHdr * amount : 1.0;
        surface = mix(surface, glowCol * glowDim * mix(0.78, 1.0, shade) * hdrGain, amount);
        bypass = amount;
    }
    return surface;
}

// Actor glow (render/vfx/actorFx.ts): an actor's own body lit from within, the loc emissive maths with the colour and
// strength supplied per draw. `actor` = (rgb, amount 0..1), `actorB` = (breathing period s, phase 0..1); amount 0 is an
// exact pass-through. The idea of the emissive block of fxShade (lerp toward the glow colour, shading relief kept, `bypass` skips
// the environment tint by that amount, HDR energy above 1 for the bloom) tuned for a whole body, plus a gentle breathing
// when the animation bit is set. `base` is texture * palette colour before brightness.
vec3 fxActorShade(vec3 surface, vec3 base, vec4 actor, vec4 actorB, out float bypass) {
    bypass = 0.0;
    int flags = int(u_fxFlags.y);
    if (actor.a <= 0.0 || (flags & FX_BIT_EMISSIVE) == 0) {
        return surface;
    }
    float breathe = 1.0;
    if ((flags & FX_BIT_ANIM) != 0 && actorB.x > 0.0) {
        breathe = mix(0.75, 1.0, 0.5 + 0.5 * sin(FX_TAU * fxCycle(actorB.x, actorB.y)));
    }
    // a whole body is a lot of lit surface: less of the surface is replaced and less energy is added than on a small loc face
    float amount = clamp(actor.a * u_fxFlags.z * 0.95 * breathe, 0.0, 1.0);
    float peak = max(max(base.r, base.g), max(base.b, 0.02));
    vec3 own = base / peak;
    float shade = clamp(peak / 0.9, 0.0, 1.0);
    // the body's own hue is dropped for its brightness (a green body must not pull honey to lemon or the sea to aqua): the
    // glow colour takes over, a little brighter where the body was (its highlight)
    vec3 glowCol = actor.rgb * (0.5 + 0.55 * fxLuma(own));
    float hdrGain = (flags & FX_BIT_HDR) != 0 ? 1.0 + 0.3 * amount : 1.0;
    bypass = amount;
    return mix(surface, glowCol * mix(0.6, 1.0, shade) * hdrGain, amount);
}
