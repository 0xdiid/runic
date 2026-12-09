// @test-environment: unit
import assert from "node:assert/strict";
import { EXPERIENCE_DEFAULTS, getModernPreferences, normalizeExperience, updateExperiencePreferences } from "../game/preferences/ExperiencePreferences";
import { getUiScale, setUiScale } from "../ui/UiScale";
import { EnterToTypeChat } from "../game/chat/EnterToTypeChat";
import { computeCameraShakeOffsets } from "../render/render/camera";

assert.deepEqual(normalizeExperience({scale: NaN}), EXPERIENCE_DEFAULTS);
assert.equal(normalizeExperience({scale: 999}).scale, 200);
assert.equal(normalizeExperience({scale: -2}).scale, 100);
assert.equal(getModernPreferences(), undefined);
setUiScale(1.75);
const controls = new EnterToTypeChat({cs2Vm: {operationKeyMode: 0} as any, varManager: {getVarcInt: () => 0} as any, widgetManager: {} as any, isLoggedIn: () => true, isModuleTextFocused: () => false});
assert.equal(controls.isWasdCameraActive(0), true);
updateExperiencePreferences({mode: "modern", scale: 150, wasdCamera: false, reduceCameraShake: true});
assert.equal(getUiScale(), 1.5);
assert.equal(controls.isWasdCameraActive(0), false);
const camera: any = {cameraShakeLastClientCycle: 0, cameraShakeEnabled: [true,false,false,false,false], cameraShakeWavePhase:[0,0,0,0,0], cameraShakeRandomAmplitude:[0,0,0,0,0], cameraShakeWaveAmplitude:[10,0,0,0,0], cameraShakeWaveSpeed:[100,0,0,0,0]};
assert.deepEqual(computeCameraShakeOffsets(camera,1), {x:0,y:0,z:0,yaw:0,pitch:0,active:false});
assert.equal(camera.cameraShakeWavePhase[0],1, "reduced shake preserves the server effect phase");
updateExperiencePreferences({mode: "fidelity"});
assert.equal(getUiScale(),1.75,"fidelity restores existing scale without overwriting it");
assert.equal(controls.isWasdCameraActive(0),true);
assert.equal(computeCameraShakeOffsets(camera,2).active,true);
updateExperiencePreferences({mode:"modern"});
assert.equal(getModernPreferences()?.scale,150,"modern settings survive mode switches");
assert.equal(controls.isWasdCameraActive(0),false);
console.log("Experience mode gates scaling, controls and camera shake while preserving fidelity settings");
