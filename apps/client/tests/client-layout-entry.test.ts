// @test-environment: unit
// The entry frame's client_layout replaces the default gameframe table the client reads roots from.
import assert from "node:assert/strict";

import { encodeDownstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";

import { getClientLayout, layoutRoot } from "../common/gamemode/ClientLayout";
import { handleDownstream } from "../network/serverConnection/handlers/frame";

assert.equal(layoutRoot(164), undefined, "no gameframe before entry");

const empty = { tick: 1, time: 0, vars: [], ui: [], chat: [], world: [], receipts: [], inventories: [] };
const layout = {
    type: "client_layout",
    payload: {
        roots: [{ group: 900, displayMode: 1, tabsEnumIndex: 2, tabsEnum: 4000, notificationsChild: 5 }],
        chatInput: { group: 901, child: 3 },
    },
};
handleDownstream(encodeWith(encodeDownstream, { type: "frame", payload: { ...empty, events: [layout] } } as any), () => true);
assert.deepEqual(layoutRoot(900), layout.payload.roots[0]);
assert.equal(layoutRoot(161), undefined);
assert.deepEqual(getClientLayout().chatInput, { group: 901, child: 3 });
console.log("client_layout replaces the gameframe table");
