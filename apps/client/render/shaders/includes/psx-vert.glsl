// PSX render mode, vertex side (render/psx/psx.ts). Compiled only with #define PSX; call psxVertex() after
// gl_Position is final. Needs v_texCoord and v_color declared above.
#ifdef PSX
out vec3 v_psxAffine;
out float v_psxDepth;
flat out vec4 v_psxFlat;

void psxVertex() {
    float w = gl_Position.w;
    v_psxDepth = w;
    // vertex snap: clip -> NDC, floor onto the scene framebuffer's pixel grid, back to clip space
    if (u_psxFlags.x > 0.5 && w > 0.0) {
        vec2 ndc = gl_Position.xy / w;
        ndc = floor(ndc * u_psxGrid.xy) / u_psxGrid.xy;
        gl_Position.xy = ndc * w;
    }
    // GLSL ES 3.00 has no noperspective: interpolate (uv * w, w) perspective-correctly and divide per fragment,
    // which gives the screen-linear (affine) uv
    v_psxAffine = vec3(v_texCoord * w, w);
    // flat lighting: the provoking vertex's lit colour for the whole face
    v_psxFlat = v_color;
}
#endif
