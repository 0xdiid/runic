// @test-environment: unit
// Camera keys work wherever focus is (the page on load, a panel after a click) except in a text field.
import assert from "node:assert/strict";
import { heldKeyCounts } from "../game/input/heldKeys";

const canvas = { tagName: "CANVAS" };
const ev = (target: unknown, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey", boolean>> = {}) =>
    ({ target, ctrlKey: false, metaKey: false, altKey: false, ...mods }) as never;

assert.equal(heldKeyCounts(ev({ tagName: "BODY" }), canvas), true);
assert.equal(heldKeyCounts(ev({ tagName: "BUTTON" }), canvas), true);
assert.equal(heldKeyCounts(ev({ tagName: "INPUT" }), canvas), false);
assert.equal(heldKeyCounts(ev({ tagName: "TEXTAREA" }), canvas), false);
assert.equal(heldKeyCounts(ev({ tagName: "DIV", isContentEditable: true }), canvas), false);
assert.equal(heldKeyCounts(ev({ tagName: "BODY" }, { metaKey: true }), canvas), false);
// The game element's own listeners already take these.
assert.equal(heldKeyCounts(ev(canvas), canvas), false);
console.log("ok");
