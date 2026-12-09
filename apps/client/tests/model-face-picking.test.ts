// @test-environment: unit
import assert from "node:assert/strict";
import { mat4 } from "gl-matrix";
import { hitsProjectedFaceBounds } from "../game/scene/ModelFacePicking";
const matrix = mat4.create();
const a: [number, number, number] = [-0.5, -0.5, 0];
const b: [number, number, number] = [0.5, 0.5, 0];
const c: [number, number, number] = [0.49, 0.5, 0];
const hit = (x: number, y: number) =>
  hitsProjectedFaceBounds([x, y, 0], a, b, c, matrix, 1000, 1000);
assert.equal(
  hit(0.4, -0.4),
  true,
  "open area between thin stalks stays selectable",
);
assert.equal(hit(0.509, 0), true, "five-pixel edge margin");
assert.equal(hit(0.511, 0), false, "outside horizontal margin");
assert.equal(hit(0, 0.511), false, "outside vertical margin");
assert.equal(
  hitsProjectedFaceBounds([0, 0, 0], a, b, c, matrix, 0, 1000),
  false,
);
const perspective = mat4.perspective(mat4.create(), Math.PI / 2, 1, 0.1, 100);
assert.equal(
  hitsProjectedFaceBounds(
    [0, 0, -2],
    [-1, -1, -2],
    [1, 1, -2],
    [0, 1, -2],
    perspective,
    1000,
    1000,
  ),
  true,
);
assert.equal(
  hitsProjectedFaceBounds(
    [0, 0, 2],
    [-1, -1, 2],
    [1, 1, 2],
    [0, 1, 2],
    perspective,
    1000,
    1000,
  ),
  false,
  "behind camera",
);
assert.equal(
  hitsProjectedFaceBounds(
    [0, 0, -2],
    [-1, -1, -2],
    [1, 1, -2],
    [0, 1, 2],
    perspective,
    1000,
    1000,
  ),
  false,
  "near-plane crossing is not an unbounded hit",
);
console.log("Model face picking tests passed");

// Exercise the real raycaster integration, including its broad phase and distance cap.
(globalThis as any).self = globalThis;
const { SceneRaycaster } = require("../game/scene/SceneRaycaster");
const { Ray } = require("../game/math/Raycast");
const caster = new SceneRaycaster(
  {},
  { camera: { viewProjMatrix: matrix, screenWidth: 1000, screenHeight: 1000 } },
);
caster.getLocModelMesh = () => ({
  verticesX: new Int32Array([-64, 64, 63]),
  verticesY: new Int32Array([-64, 64, 64]),
  verticesZ: new Int32Array([0, 0, 0]),
  indices1: new Int32Array([0]),
  indices2: new Int32Array([1]),
  indices3: new Int32Array([2]),
  faceCount: 1,
  minX: -64,
  maxX: 64,
  minY: -64,
  maxY: 64,
  minZ: 0,
  maxZ: 0,
});
const cast = (x: number, y: number, maxDistance = 10) =>
  caster.intersectLocModel(
    new Ray([x, y, -2], [0, 0, 1]),
    maxDistance,
    {},
    10,
    0,
    0,
    0,
    0,
  );
assert.equal(
  cast(0.4, -0.4),
  2,
  "raycaster selects open face bounds after missing the triangle",
);
assert.equal(
  cast(0.4, -0.4, 1),
  undefined,
  "projected fallback respects max distance",
);
assert.equal(
  cast(0.7, -0.4),
  undefined,
  "projected fallback cannot bypass model bounds",
);
console.log("Raycaster face selection integration passed");
