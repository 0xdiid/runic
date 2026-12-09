// Renderer VFX uniforms (render/vfx/uniforms.ts is the TS mirror; a unit test keeps the two in step).
// A separate block from SceneUniforms on purpose: only programs built with #define VFX declare it, and it is
// bound only to draw calls whose program declares it. Everything is a vec4, so the std140 offsets are i * 16.
#ifdef VFX
uniform FxUniforms {
    vec4 u_fxTime;  // x seconds wrapped to [0, 3600), y client cycle (20 ms) wrapped, z tick phase 0..1, w frame delta (s)
    vec4 u_fxWind;  // xy unit wind direction on the ground plane (x east, y south), z strength, w gust 0..1
    vec4 u_fxFlags; // x quality tier (0 off, 1 low, 2 medium, 3 high), y effect bits (1 bloom, 2 emissive, 4 water, 8 particles, 16 interactive), z emissive strength, w water strength
    vec4 u_fxLight; // xyz light direction (y down), w intensity
    vec4 u_fxInfluencers[16]; // Phase 5: xy world position (tiles), z radius, w strength.
    vec4 u_fxRipples[4];      // Phase 3: water ripple sources (the waterfall bases): xy centre (tiles), zw half extent (tiles); w = 0 when unused
};
#endif
