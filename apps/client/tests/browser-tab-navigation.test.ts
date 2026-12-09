// @test-environment: unit
import assert from "node:assert/strict";
import { InputManager } from "../game/InputManager";
import { normalizeExperience, updateExperiencePreferences } from "../game/preferences/ExperiencePreferences";

assert.equal(normalizeExperience({}).browserTabNavigation, false);
assert.equal(normalizeExperience({ browserTabNavigation: "true" as any }).browserTabNavigation, false);
for (const mode of ["fidelity", "modern"] as const) {
    for (const enabled of [false, true]) {
        for (const shiftKey of [false, true]) {
            updateExperiencePreferences({ mode, browserTabNavigation: enabled });
            const input = new InputManager();
            let prevented = 0;
            const event = { key: "Tab", code: "Tab", keyCode: 9, shiftKey,
                ctrlKey: false, altKey: false, metaKey: false, preventDefault: () => prevented++ };
            (input as any).onKeyDown(event);
            const browserOwnsTab = mode === "modern" && enabled;
            assert.equal(input.isKeyHeld(80), !browserOwnsTab);
            assert.equal(input.keyEvents.length, browserOwnsTab ? 0 : 1);
            (input as any).onKeyUp(event);
            assert.equal(input.isKeyHeld(80), false);
            assert.equal(prevented, browserOwnsTab ? 0 : 2);
        }
    }
}
updateExperiencePreferences({ mode: "fidelity" });
console.log("Optional browser Tab navigation leaves native defaults available only in modern mode");
