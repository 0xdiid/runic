// @test-environment: unit
// The entry frame's custom_items registers the pack's items ahead of the inventory, so the item
// spawner shows its name and its Activate op.
import assert from "node:assert/strict";

import { encodeDownstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";

import { getCustomItem } from "../common/gamemode/GamemodeContentStore";
import { CustomObjTypeLoader } from "../custom/items/CustomObjTypeLoader";
import { handleDownstream } from "../network/serverConnection/handlers/frame";
import { state } from "../network/serverConnection/state";
import { ObjType } from "../rs/config/objtype/ObjType";

const SPAWNER = 50100;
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
    inventories: [
      {
        container: -1,
        capacity: 28,
        reset: true,
        slots: [{ slot: 0, itemId: SPAWNER, quantity: 1, placeholder: false }],
      },
    ],
    events: [
      {
        type: "custom_items",
        payload: {
          items: [
            {
              id: SPAWNER,
              baseItemId: 3834,
              objType: { name: "Item Spawner", inventoryActions: ["Activate", undefined, undefined, undefined, "Drop"] },
            },
          ],
        },
      },
    ],
  },
};

// The inventory handler sees the item already registered.
let registeredAtInventory: boolean | undefined;
state.inventoryListeners.add(() => {
  registeredAtInventory ??= getCustomItem(SPAWNER) !== undefined;
});
handleDownstream(encodeWith(encodeDownstream, frame as any), () => true);
assert.equal(registeredAtInventory, true);

const def = getCustomItem(SPAWNER)!;
assert.equal(def.baseItemId, 3834);

// The loader builds the item from its base with the pack's name and ops.
const info = { game: "oldschool", revision: 237 } as any;
const base = { load: (id: number) => Object.assign(new ObjType(id, info), { name: "Book" }), clearCache() {} };
const obj = new CustomObjTypeLoader(base as any, info).load(SPAWNER);
assert.equal(obj.name, "Item Spawner");
assert.deepEqual(obj.inventoryActions, ["Activate", null, null, null, "Drop"]);
