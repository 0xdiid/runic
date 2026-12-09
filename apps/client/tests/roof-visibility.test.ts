// @test-environment: unit
// With roof hiding left to the player's tile (game.json client.render.hideRoofs false), a roof (level 1) shows from
// outside and is culled while the local player stands on a tile flagged under a roof.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MapManager, MapSquare } from "../game/MapManager";
import { computeRoofPlaneLimit } from "../game/roof/RoofVisibility";
import { TILE_FLAG_UNDER_ROOF } from "../game/scene/TileRenderFlags";

const roofed = new Set(["10,10", "11,10", "10,11", "11,11"]);
const square = { getTileRenderFlag: (level: number, x: number, y: number) => (level === 0 && roofed.has(`${x},${y}`) ? TILE_FLAG_UNDER_ROOF : 0) };
const maps = { getMap: (mx: number, my: number) => (mx === 0 && my === 0 ? square : undefined) } as unknown as MapManager<MapSquare>;
const limit = (x: number, y: number, roofsHidden = false, cameraPitch = 383) =>
    computeRoofPlaneLimit(maps, 3, { playerRawPlane: 0, cameraPitch, roofsHidden, playerTile: { x, y }, cameraTile: { x, y: y - 6 }, targetTile: { x, y } });

test("a roof hides only while the player stands under it", () => {
    assert.equal(limit(10, 10), 0, "inside: everything above the ground is culled");
    assert.equal(limit(11, 11), 0);
    assert.equal(limit(13, 10), 3, "outside: the roof shows");
    assert.equal(limit(10, 12), 3, "the doorstep is outside");
});

test("a low camera whose view crosses the roof hides it too, and hiding every roof hides it everywhere", () => {
    assert.equal(limit(10, 15, false, 200), 0, "looking in through the roof from outside, low");
    assert.equal(limit(13, 10, true), 0);
});
