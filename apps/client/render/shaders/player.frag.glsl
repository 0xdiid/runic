#version 300 es

precision highp float;

layout(std140, column_major) uniform;

#include "./includes/scene-uniforms.glsl";
#include "./includes/fx-uniforms.glsl";

uniform highp sampler2DArray u_textures;
uniform highp isampler2D u_textureMaterials;

#include "./includes/material.glsl";

in vec4 v_color;
in vec2 v_texCoord;
flat in uint v_texId;
flat in float v_alphaCutOff;
in float v_fogAmount;
flat in float v_plane;
flat in uint v_priority;

layout(location = 0) out vec4 fragColor;

#include "./includes/psx-frag.glsl";
#ifdef VFX
#include "./includes/fx-material.glsl";
// Per-draw actor glow (render/player/PlayerRenderer.ts sets these per player slot): rgb + amount, then period + phase
uniform vec4 u_fxActor;
uniform vec4 u_fxActorB;
#endif

void main() {
    vec2 texCoord = v_texCoord;
    vec4 color = v_color;
#ifdef PSX
    texCoord = psxTexCoord(texCoord);
    color = psxColor(color);
#endif

#ifdef VFX
    // Texture-keyed fx materials only (players carry no per-draw fx word): flow scrolls the coordinate
    if (v_texId != 0u) {
        texCoord = fxUv(v_texId, 0u, texCoord);
    }
#endif
    // Sample base texture first for early alpha discard
    vec4 textureColor = texture(u_textures, vec3(texCoord, v_texId), -2.0).bgra;
    float alpha = textureColor.a * color.a;

#ifdef DISCARD_ALPHA
    // Early discard before expensive operations
    if ((v_texId == 0u && alpha < 0.01) || (textureColor.a < v_alphaCutOff)) {
        discard;
    }
#endif

    // Only fetch material and do animation if texture is animated
    Material mat = getMaterial(v_texId);
    int frameCount = max(mat.frameCount, 1);
    if (frameCount > 1) {
        float frameSpeed = float(max(mat.animSpeed, 1));
        float frameT = mod(u_currentTime * frameSpeed, float(frameCount));
        float frame0 = floor(frameT);
        float frame1 = mod(frame0 + 1.0, float(frameCount));
        float tMix = fract(frameT);
        vec4 tex0 = texture(u_textures, vec3(texCoord, float(v_texId) + frame0), -2.0).bgra;
        vec4 tex1 = texture(u_textures, vec3(texCoord, float(v_texId) + frame1), -2.0).bgra;
        textureColor = mix(tex0, tex1, tMix);
        alpha = textureColor.a * color.a;
    }

    float banding = max(u_colorBanding, 1.0);
    vec3 paletteColor = round(color.rgb * banding) / banding;
    vec3 surface = textureColor.rgb * paletteColor * u_brightness;

    float fog = clamp(v_fogAmount, 0.0, 1.0);
    fog = smoothstep(0.0, 1.0, fog);

    vec3 finalRgb = mix(surface * u_environmentTint.rgb, u_fogColor.rgb, fog);
#ifdef VFX
    if (mat.fxEffect != FX_EFFECT_NONE || mat.fxEmissive != 0.0) {
        float fxBypass = 0.0;
        vec3 fxSurface = fxShade(mat, 0u, 0.0, surface, textureColor.rgb * paletteColor, color.a, v_texId != 0u, vec3(0.0), fxBypass);
        finalRgb = mix(mix(fxSurface * u_environmentTint.rgb, fxSurface, fxBypass), u_fogColor.rgb, fog);
    }
    if (u_fxActor.a > 0.0) {
        float actorBypass = 0.0;
        vec3 actorSurface = fxActorShade(surface, textureColor.rgb * paletteColor, u_fxActor, u_fxActorB, actorBypass);
        finalRgb = mix(mix(actorSurface * u_environmentTint.rgb, actorSurface, actorBypass), u_fogColor.rgb, fog);
    }
#endif
#ifdef PSX
    finalRgb = psxFinal(finalRgb);
#endif

    fragColor = vec4(clamp(finalRgb, 0.0, 1.0), alpha);
#ifdef VFX
    if ((int(u_fxFlags.y) & FX_BIT_HDR) != 0) {
        fragColor.rgb = finalRgb;
    }
#endif
}
