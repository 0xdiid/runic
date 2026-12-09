// @test-environment: unit
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { notify } from "../network/serverConnection/state";
import { VarManager } from "../rs/config/vartype/VarManager";

const path = new URL("../game/OsrsClient.ts", import.meta.url);
const source = ts.createSourceFile(path.pathname, fs.readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
let callback: ts.ArrowFunction | undefined;
function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && node.expression.getText(source) === "subscribeHandshake") {
        assert(ts.isArrowFunction(node.arguments[0])); callback = node.arguments[0];
    }
    ts.forEachChild(node, visit);
}
visit(source); assert(callback);
const js = ts.transpileModule(`return function(${callback.parameters.map(p => p.getText(source)).join(",")}) ${callback.body.getText(source)}`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const receive = new Function("LoadingRequirement", "VARBIT_HAS_DISPLAYNAME", js)({ HANDSHAKE_COMPLETE: "handshake" }, 8119);
const vars = new VarManager({ load: (id: number) => ({ baseVar: id === 8119 ? 6002 : 6000, startBit: 0, endBit: 0 }) } as any);
vars.setVarp(6000, 7); vars.setVarp(6001, -1);
vars.setVarcInt(10, 99); vars.setVarcString(11, "client preference");
const changes: number[] = [];
let complete = false;
const host: any = { varManager: vars, _serverVarpSync: false, controlledPlayerServerId: -1,
    worldMarkers: new Map([["old-marker", {x: 1, y: 2}]]), worldMarkerScreens: [{id: "old-marker"}],
    playerEcs: { getIndexForServerId: () => undefined, allocatePlayer: () => undefined },
    loadingTracker: { markComplete: () => { complete = true; } },
};
vars.onVarpChange = (id, _old, value) => {
    changes.push(id);
    if (id !== 6002) {
        assert.equal(host._serverVarpSync, true, "reset notifications must not echo settings to the server");
        assert.equal(value, 0);
    }
};
receive.call(host, { id: 1, name: "Reconnected" });
assert.equal(complete, true, "reset must not abort handshake processing");
assert.equal(host.worldMarkers.size, 0, "a fresh handshake clears prior-character markers");
assert.deepEqual(host.worldMarkerScreens, []);
assert.deepEqual(changes, [6000, 6001, 6002], "cleared fields notify scenery/UI before new display-name state");
assert.equal(vars.getVarp(6000), 0); assert.equal(vars.getVarp(6001), 0);
assert.equal(vars.getVarbit(8119), 1, "new handshake metadata survives the reset");
assert.equal(host._serverVarpSync, false);
assert.equal(vars.getVarcInt(10), 99); assert.equal(vars.getVarcString(11), "client preference");
vars.onVarpChange = undefined;
// Sparse server replay only mentions nonzero state. Missing old fields stay cleared.
vars.setVarp(6001, 3);
assert.equal(vars.getVarp(6000), 0); assert.equal(vars.getVarp(6001), 3);
host.worldMarkers.set("current-marker", {x: 3, y: 4});
host.worldMarkerScreens = [{id: "current-marker"}];
receive.call(host, { id: 1, name: "Reconnected" }, true);
assert.equal(host.worldMarkers.size, 1, "cached subscription replay preserves current markers");
assert.deepEqual(host.worldMarkerScreens, [{id: "current-marker"}]);
assert.equal(vars.getVarp(6001), 3, "cached handshake subscription replay must not erase a received snapshot");
console.log("Handshake resets retained character varps before sparse replay while preserving client preferences");

// Verify the subscription boundary marks only cached delivery as a replay.
const subscriptionPath = new URL("../network/serverConnection/subscriptions/ui.ts", import.meta.url);
const subscriptions = ts.createSourceFile(subscriptionPath.pathname, fs.readFileSync(subscriptionPath, "utf8"), ts.ScriptTarget.Latest, true);
const declaration = subscriptions.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === "subscribeHandshake");
assert(declaration);
const subscribeJs = ts.transpileModule(`${declaration.getText(subscriptions).replace("export ", "")}; return subscribeHandshake;`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const state: any = { lastHandshake: { id: 1 }, handshakeListeners: new Set() };
const subscribe = new Function("state", "notify", subscribeJs)(state, notify);
const deliveries: unknown[] = [];
const unsubscribe = subscribe((_info: unknown, replay = false) => deliveries.push(replay));
for (const listener of state.handshakeListeners) listener({ id: 2 });
assert.deepEqual(deliveries, [true, false]);
unsubscribe(); assert.equal(state.handshakeListeners.size, 0);
