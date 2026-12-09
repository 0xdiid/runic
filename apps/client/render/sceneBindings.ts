import type { DrawCall, Texture, UniformBuffer } from "picogl";

import { bindFxUniforms } from "./vfx";

/** The per-scene resources every map-square draw call (terrain, locs, doors, ground items, NPC bundles) samples. */
export type SceneResources = {
    sceneUniformBuffer: UniformBuffer;
    textureArray: Texture;
    textureMaterials: Texture;
    waterTextures: Texture;
    heightMapTexture: Texture;
    waterMaskTexture: Texture;
};

/**
 * The one place the shared uniform block and texture bindings of a map-square draw call are made, so a new sampler
 * or block is added here and reaches every path. Also binds FxUniforms when the program declares it (VFX builds).
 */
export function bindSceneResources(drawCall: DrawCall, r: SceneResources): DrawCall {
    drawCall
        .uniformBlock("SceneUniforms", r.sceneUniformBuffer)
        .texture("u_textures", r.textureArray)
        .texture("u_textureMaterials", r.textureMaterials)
        .texture("u_waterTextures", r.waterTextures)
        .texture("u_heightMap", r.heightMapTexture)
        .texture("u_waterMask", r.waterMaskTexture);
    bindFxUniforms(drawCall);
    return drawCall;
}
