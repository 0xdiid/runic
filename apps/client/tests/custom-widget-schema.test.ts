// @test-environment: unit
import assert from "node:assert/strict";
import { expandWidgetGroup } from "../widgets/custom/schema";

const { root, widgets } = expandWidgetGroup({
    groupId: 30001,
    nodes: [
        { kind: "layer", id: 0, w: 18, wMode: 1 },
        { kind: "rect", id: 10, parent: 0, x: -55, w: 96, h: 56, xMode: 1, filled: true, color: 0x241e16, ops: ["Select"] },
        { kind: "item", id: 30, parent: 0, item: 2351, quantity: 1 },
    ],
});
const uid = (c: number) => (30001 << 16) | c;
assert.equal(root?.uid, uid(0));
const button = widgets.get(uid(10))!;
assert.deepEqual(
    [button.type, button.parentUid, button.rawX, button.xPositionMode, button.width, button.filled, button.actions, button.flags],
    [3, uid(0), -55, 1, 96, true, ["Select"], 1 << 1],
);
const icon = widgets.get(uid(30))!;
assert.deepEqual([icon.type, icon.itemId, icon.itemQuantity, icon.isIf3, icon.isHidden], [5, 2351, 1, true, false]);
