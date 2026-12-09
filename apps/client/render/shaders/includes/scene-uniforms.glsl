// Per frame
uniform SceneUniforms {
    mat4 u_viewProjMatrix;
    mat4 u_viewMatrix;
    mat4 u_projectionMatrix;
    vec4 u_skyColor;
    // Scene-level HSL override (matches OSRS HslOverride / Scene.Scene_cameraY).
    // x = overrideHue   (-1.0 = no override, else 0-63)
    // y = overrideSat   (-1.0 = no override, else 0-7)
    // z = overrideLum   (-1.0 = no override, else 0-127)
    // w = overrideAmount (0-255, 0 = disabled)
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
    // PSX render mode (render/psx/psx.ts): only in a PSX build of the programs
    vec4 u_psxFlags;    // x vertex snap, y affine textures, z flat lighting, w 15-bit colour
    vec4 u_psxGrid;     // xy snap grid (scene framebuffer size / 2), z ordered dither, w unlit textured actors (testing)
    vec4 u_psxFog;      // rgb fog colour, w fog on
    vec4 u_psxFogRange; // x start, y end (view depth, tiles)
#endif
};
