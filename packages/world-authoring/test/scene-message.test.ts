// The scene overlap error, as admins and the AI read it: room tiles and a fix, not world tags.
import assert from "node:assert/strict";
import { test } from "node:test";

import { sceneMessage, worldX, worldY, type Region } from "../src/room.ts";

const r: Region = { mapX: 5, mapY: 13, originX: 20, originY: 22, level: 0 };
const tag = (key: string, x: number, y: number, shape: number, i: number) => `${key}@${worldX(r, x)},${worldY(r, y)}/s${shape}r0[${i}]`;

test("two wall pieces meeting end to end: room tiles, plain words, the end-face fix", () => {
    const m = sceneMessage({ kind: "coplanar", where: `${tag("stainedWindow", 3, 5, 0, 0)} vs ${tag("crumblingChapelWall", 3, 6, 0, 40)}`, detail: "235 sq units" }, r);
    assert.match(m, /stainedWindow \(wall, tile 3,5, rot 0\) and crumblingChapelWall \(wall, tile 3,6, rot 0\)/);
    assert.match(m, /235 sq units/);
    assert.match(m, /skip the touching end face/);
    assert.doesNotMatch(m, /@\d/);
});

test("an object against a wall decoration, and a face on the floor", () => {
    assert.match(sceneMessage({ kind: "coplanar", where: `${tag("pew", 2, 2, 10, 1)} vs ${tag("banner", 2, 3, 4, 2)}`, detail: "40 sq units" }, r), /pew \(tile 2,2, rot 0\) and banner \(wall decoration, tile 2,3, rot 0\).*Move one of them/);
    assert.match(sceneMessage({ kind: "floor", where: tag("rug", 1, 1, 22, 3), detail: "face 4 lies in the floor plane" }, r), /rug \(tile 1,1, rot 0\) has a face lying flat on the floor/);
});
