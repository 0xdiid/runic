// @test-environment: unit
import assert from "node:assert/strict";
import { ClientState } from "../game/ClientState";
import { canClickMinimap, isCompassVisible, isMinimapVisible, drawDisabledMapMask } from "../game/minimap/MinimapState";
import { processWidgetMinimapWheelInput } from "../game/widgets/input/widgetMinimapWheelInput";
// Native client: map blank in 2/5, compass blank >=3, map walking only in 0/3.
assert.deepEqual([0,1,2,3,4,5].map(s => [isMinimapVisible(s), isCompassVisible(s), canClickMinimap(s)]), [
    [true,true,true], [true,true,false], [false,true,false],
    [true,false,true], [true,false,false], [false,false,false],
]);
const rects: unknown[] = [];
drawDisabledMapMask({drawRect: (...args) => rects.push(args)},
    {height: 3, xStarts: new Int32Array([1,0,1]), xWidths: new Int32Array([2,4,2])}, 10,20,1.5,1.5);
assert.deepEqual(rects, [[12,20,3,2,[0,0,0,1]], [10,22,6,1,[0,0,0,1]], [12,23,3,2,[0,0,0,1]]]);
let zooms = 0;
for (const state of [2,5,0,3]) {
    ClientState.minimapState = state;
    processWidgetMinimapWheelInput({ getMinimapZoomEnabled: () => true, getMenuOpen: () => false,
        getView: () => undefined, applyMinimapWheelZoom: () => zooms++ } as any,
        { input: {wheelDeltaY: 1}, mx: 0, my: 0, hits: [] } as any, {} as any,
        { isPointerOverMinimapClickTarget: () => true } as any);
}
assert.equal(zooms,2);
ClientState.minimapState = 2;
ClientState.reset();
assert.equal(ClientState.minimapState, 0, "cutscene state must not leak into the next login");
console.log("Native minimap visibility, input gates, scaled mask and session reset verified");
