// PSX render mode, fragment side (render/psx/psx.ts). Compiled only with #define PSX.
#ifdef PSX
in vec3 v_psxAffine;
in float v_psxDepth;
flat in vec4 v_psxFlat;

vec2 psxTexCoord(vec2 uv) {
    return u_psxFlags.y > 0.5 ? v_psxAffine.xy / v_psxAffine.z : uv;
}

vec4 psxColor(vec4 c) {
    return u_psxFlags.z > 0.5 ? vec4(v_psxFlat.rgb, c.a) : c;
}

const float PSX_BAYER[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);

vec3 psxFinal(vec3 rgb) {
    // depth cueing: inverse lerp of view depth between fog start and end
    if (u_psxFog.w > 0.5) {
        float f = clamp((v_psxDepth - u_psxFogRange.x) / max(u_psxFogRange.y - u_psxFogRange.x, 0.001), 0.0, 1.0);
        rgb = mix(rgb, u_psxFog.rgb, f);
    }
    // 15-bit colour (5:5:5), optionally with the 4x4 ordered dither, on the scene framebuffer's pixels
    if (u_psxFlags.w > 0.5) {
        float d = 0.0;
        if (u_psxGrid.z > 0.5) {
            ivec2 p = ivec2(gl_FragCoord.xy) & 3;
            d = PSX_BAYER[p.y * 4 + p.x] / 16.0 - 0.5;
        }
        rgb = floor(clamp(rgb, 0.0, 1.0) * 31.0 + 0.5 + d) / 31.0;
    }
    return clamp(rgb, 0.0, 1.0);
}
#endif
