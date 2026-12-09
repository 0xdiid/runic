// @test-environment: unit
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { VarManager } from "../rs/config/vartype/VarManager";

// Exercise the full-reset branch used by logout without constructing renderer/audio services.
const path = new URL("../game/OsrsClient.ts", import.meta.url);
const source = ts.createSourceFile(path.pathname, fs.readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
let block: ts.IfStatement | undefined;
function visit(node: ts.Node): void {
    if (ts.isMethodDeclaration(node) && node.name.getText(source) === "resetWorld") {
        function find(child: ts.Node): void {
            if (ts.isIfStatement(child) && child.expression.getText(source) === "fullReset") block = child;
            ts.forEachChild(child, find);
        }
        find(node);
    }
    ts.forEachChild(node, visit);
}
visit(source); assert(block);
const js = ts.transpileModule(`return function(fullReset) { ${block.getText(source)} }`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;
const reset = new Function("chatHistory", "resetTransmitCycles", "getTransmitCycles", js)(
    { clear() {} }, () => {}, () => ({}));
const vars = new VarManager({ load: () => ({ baseVar: 100, startBit: 4, endBit: 7 }) } as any);
// Cache metadata classifies one persistent preference; no game cache is required here.
(vars as any).persistentVarcs = [false, true];
vars.setVarcInt(1, 77); vars.setVarcString(1, "preference");
vars.setVarcInt(0, 12); vars.setVarcString(0, "old character");
vars.setVarp(100, 0x70); vars.setVarp(500, -1);
vars.arrays[0][0] = 9; vars.stringArrays[0][0] = "old script";
vars.arrayLengths[0] = 1; vars.arrayIsString[0] = true;
let notifications = 0;
vars.onVarpChange = () => notifications++;
const host: any = { varManager: vars, cancelPendingQuantityInput() {}, cs2Vm: { releaseOperationKeyScope() {} } };
reset.call(host, false);
assert.equal(vars.getVarp(100), 0x70, "partial world rebuild retains live character variables");
reset.call(host, true);
assert.equal(vars.getVarp(100), 0);
assert.equal(vars.getVarbit(10), 0, "packed quest/unlock fields cannot leak to another character");
assert.equal(vars.getVarp(500), 0);
assert.equal(vars.varcInts.has(0), false); assert.equal(vars.varcStrings.has(0), false);
assert.equal(vars.getVarcInt(1), 77); assert.equal(vars.getVarcString(1), "preference");
assert.equal(vars.arrays[0][0], 0); assert.equal(vars.stringArrays[0][0], "");
assert.equal(vars.arrayLengths[0], 0); assert.equal(vars.arrayIsString[0], false);
assert.equal(notifications, 0, "logout reset must not transmit old character settings");
// A new login's sparse snapshot leaves absent/zero state clean.
vars.setVarp(101, 3);
assert.equal(vars.getVarp(100), 0); assert.equal(vars.getVarp(101), 3);
vars.clear();
assert.equal(vars.varcInts.size, 0); assert.equal(vars.varcStrings.size, 0);
assert.equal(vars.getVarp(101), 0, "disposal still clears persistent values in memory");
console.log("Full logout resets character variables and script arrays while retaining persistent client preferences");
