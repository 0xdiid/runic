// @test-environment: unit
// game.json client.render: a game's sky, fog, draw distance, brightness, texture
// filtering and model light reach the renderer; left out, they are the OSRS client's values.
import assert from "node:assert/strict";
import { vec4 } from "gl-matrix";

import { applyRenderSettings } from "../render/render/settings";
import { TextureFilterMode } from "../render/render/constants";
import { OSRS_RENDER, renderSettings, resolveRenderSettings } from "../render/RenderSettings";

const host = () => ({ skyColor: vec4.create(), fogColor: vec4.create(), autoFogDepthFactor: 0, brightness: 0, textureFilterMode: TextureFilterMode.ANISOTROPIC_16X });

// Unset: the OSRS client's values.
assert.deepEqual(resolveRenderSettings(), OSRS_RENDER);
assert.deepEqual(renderSettings, OSRS_RENDER, "no __RUNIC_GAME__: the OSRS game");
const osrs = host();
applyRenderSettings(osrs, resolveRenderSettings());
assert.deepEqual(osrs, {
    skyColor: vec4.fromValues(185 / 255, 214 / 255, 255 / 255, 1),
    fogColor: vec4.fromValues(185 / 255, 214 / 255, 255 / 255, 1),
    autoFogDepthFactor: 0.85,
    brightness: 0.8,
    textureFilterMode: TextureFilterMode.DISABLED,
});

// Set: every field lands.
const custom = resolveRenderSettings({
    sky: "#3B2A5C",
    fogStart: 0.3,
    drawDistance: 40,
    brightness: 0.7,
    textureFilter: "anisotropic4x",
    light: { world: [0, -50, 0], ambient: { actor: 20 }, contrast: { world: 900 } },
});
assert.deepEqual(custom, {
    ...OSRS_RENDER,
    sky: [0x3b, 0x2a, 0x5c],
    fog: [0x3b, 0x2a, 0x5c],
    fogStart: 0.3,
    drawDistance: 40,
    brightness: 0.7,
    textureFilter: "anisotropic4x",
    worldLight: [0, -50, 0],
    actorAmbient: 20,
    worldContrast: 900,
});
const h = host();
applyRenderSettings(h, custom);
assert.deepEqual(h, {
    skyColor: vec4.fromValues(0x3b / 255, 0x2a / 255, 0x5c / 255, 1),
    fogColor: vec4.fromValues(0x3b / 255, 0x2a / 255, 0x5c / 255, 1),
    autoFogDepthFactor: 0.3,
    brightness: 0.7,
    textureFilterMode: TextureFilterMode.ANISOTROPIC_4X,
});

// A separate fog colour (CLI-22) reaches its own uniform; the sky stays the clear colour.
const fogged = host();
applyRenderSettings(fogged, resolveRenderSettings({ sky: "#000000", fog: "#ff8000" }));
assert.deepEqual(fogged.skyColor, vec4.fromValues(0, 0, 0, 1));
assert.deepEqual(fogged.fogColor, vec4.fromValues(1, 0x80 / 255, 0, 1));

for (const bad of [{ sky: "blue" }, { fog: "#fff" }, { light: { contrast: { actor: 0 } } }, { light: { ambient: { world: 1.5 } } }, { fogStart: 2 }, { drawDistance: 10 }, { brightness: 0 }, { textureFilter: "fuzzy" }, { light: { actor: [0, 0, 0] } }]) {
    assert.throws(() => resolveRenderSettings(bad as any), /client\.render/, JSON.stringify(bad));
}
console.log("render settings reach the renderer");
