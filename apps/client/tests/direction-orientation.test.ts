// @test-environment: unit
import assert from "node:assert/strict";
import { DIRECTION_TO_ORIENTATION } from "@runic/kit/Direction";
import { computeFacingRotation } from "../game/utils/rotation";

assert.equal(computeFacingRotation(0, -128), DIRECTION_TO_ORIENTATION[6]);
assert.equal(computeFacingRotation(0, 128), DIRECTION_TO_ORIENTATION[1]);

console.log("direction orientation check passed");
