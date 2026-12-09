// @test-environment: unit
// The entry frame's custom_widgets carries the pack's custom groups, so a custom modal opens
// without the Vite pack route.
import assert from "node:assert/strict";

import { encodeDownstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";

import { handleDownstream } from "../network/serverConnection/handlers/frame";
import { loadCustomWidgetGroup } from "../widgets/custom/CustomWidgetGroups";

const frame = {
  type: "frame",
  payload: {
    tick: 1,
    time: 0,
    vars: [],
    ui: [],
    chat: [],
    world: [],
    receipts: [],
    inventories: [],
    events: [
      {
        type: "custom_widgets",
        payload: {
          groups: [
            {
              groupId: 30001,
              nodes: [
                { kind: "layer", id: 0, w: 18, wMode: 1 },
                { kind: "rect", id: 10, parent: 0, x: -55, w: 96, h: 56, xMode: 1, filled: true, color: 0x241e16, ops: ["Select"] },
                { kind: "text", id: 20, parent: 0, text: "Bronze", font: 495, color: 0xffffff, align: [1, 1] },
              ],
            },
          ],
        },
      },
    ],
  },
};

assert.equal(loadCustomWidgetGroup(30001), undefined);
handleDownstream(encodeWith(encodeDownstream, frame as any), () => true);
const group = loadCustomWidgetGroup(30001)!;
const uid = (c: number) => (30001 << 16) | c;
assert.equal(group.root?.uid, uid(0));
const button = group.widgets.get(uid(10))!;
assert.deepEqual([button.rawX, button.width, button.actions], [-55, 96, ["Select"]]);
assert.equal(group.widgets.get(uid(20))!.text, "Bronze");

console.log("custom widgets entry check passed");
