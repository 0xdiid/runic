// @test-environment: unit
// A boarding scene moves the local player into the entity's world view; an observer's does not.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

import { encodeDownstream } from "@runic/protocol/wire";
import { encodeWith } from "@runic/protocol/wireRuntime";

import { handleDownstream } from "../network/serverConnection/handlers/frame";
import { subscribeRebuildWorldEntity } from "../network/serverConnection/subscriptions/sync";

const path = "../game/OsrsClient.ts";
const src = ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const fn = src.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === "boardWorldEntity")!;
const js = ts.transpileModule(fn.getText(src).replace("export function", "function"),
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const boardWorldEntity = new Function(`${js};return boardWorldEntity;`)();

const rebuilds: any[] = [];
subscribeRebuildWorldEntity((p) => rebuilds.push(p));
const template = [0, 1, 2, 3].map(() => Array.from({ length: 13 }, () => Array(13).fill(-1)));
const scene = (board: boolean) => ({
    type: "rebuild_worldentity",
    payload: {
        entityIndex: 3426, configId: 2, sizeX: 8, sizeZ: 8, zoneX: 480, zoneZ: 800, regionX: 480, regionY: 800,
        forceReload: false, templateChunks: template, xteaKeys: [], buildAreas: [], extraLocs: [{sourceKey:'deck:🍄,one',id:100,x:3055,y:3194,level:0,shape:10,rotation:2}], extraNpcs: [],
        templateLocChanges: [{oldId:101,newId:0,x:3054,y:3193,level:-1,matchType:10,matchRotation:2},
            {oldId:0,newId:102,x:3054,y:3193,level:-1,matchType:10,newRotation:1,sourceKey:"legacy:🍄,a"}],
        worldX: 3054, worldY: 3193, basePlane: 1, board,
    },
});
const frame = encodeWith(encodeDownstream, {
    type: "frame",
    payload: { tick: 1, time: 0, vars: [], ui: [], chat: [], world: [scene(false), scene(true)], events: [], receipts: [], inventories: [] },
} as any);
handleDownstream(frame, () => true);
assert.deepEqual(rebuilds.map(r => r.board), [false, true], "the flag survives the wire");

const views: Array<[number, number]> = [];
const client = {
    controlledPlayerServerId: 5,
    playerEcs: { getIndexForServerId: (id: number) => (id === 5 ? 0 : undefined), setWorldViewId: (i: number, v: number) => views.push([i, v]) },
    worldViewManager: { addPlayerToWorldView: () => {} },
};
boardWorldEntity(client, rebuilds[0]);
assert.deepEqual(views, [], "an observer stays in its own view");
boardWorldEntity(client, rebuilds[1]);
assert.deepEqual(views, [[0, 3426]], "boarding moves the local player into the entity");
console.log("an observer's world entity scene does not board the local player");

// Exercise the actual client subscription callback, not a second packet adapter.
let callback: ts.ArrowFunction | undefined;
function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.getText(src) === "subscribeRebuildWorldEntity") {
        callback = node.arguments[0] as ts.ArrowFunction;
    }
    ts.forEachChild(node, visit);
}
visit(src);
assert(callback && ts.isBlock(callback.body));
const present = new Function("payload", "boardWorldEntity", "console", ts.transpileModule(
    callback.body.statements.map(n => n.getText(src)).join("\n"),
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText);
const loads: any[] = [];
const presentationClient = {...client, presenter:{loadWorldEntityScene:(load:unknown)=>loads.push(load)}};
for (const payload of rebuilds) present.call(presentationClient,payload,boardWorldEntity,{log(){},warn(error:unknown){throw error;}});
assert.equal(loads.length,2);
assert.deepEqual(loads.map(load=>load.extraLocs),rebuilds.map(p=>p.extraLocs),"owner and observer retain authored extra geometry");
assert.equal(loads[0].basePlane,1);

assert.equal(loads[0].extraLocs[0].sourceKey, "deck:🍄,one", "authored names survive binary decoding and the actual presenter subscription");

const presenterPath = '../game/presenter/OsrsPresenter.ts';
const presenterSource = ts.createSourceFile(presenterPath,readFileSync(new URL(presenterPath,import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
const presenterClass = presenterSource.statements.find(n=>ts.isClassDeclaration(n) && n.name?.text==='OsrsPresenter') as ts.ClassDeclaration;
const loadMethod = presenterClass.members.find(n=>ts.isMethodDeclaration(n) && n.name.getText(presenterSource)==='loadWorldEntityScene') as ts.MethodDeclaration;
const forward = new Function('l',ts.transpileModule(loadMethod.body!.statements.map(n=>n.getText(presenterSource)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText);
const forwarded:any[][]=[];
for (const load of loads) forward.call({r:{loadWorldEntityScene:(...args:any[])=>forwarded.push(args),scheduleWorldEntityLocRebuild(){}}},load);
assert(forwarded.every(args=>args[12]===true),'server snapshots clear previous animation ownership before replay');

assert.deepEqual(loads.map(load=>load.templateLocChanges),rebuilds.map(p=>p.templateLocChanges),
    'template changes survive binary decoding and the actual subscription');
assert.deepEqual(forwarded.map(args=>args[13]),rebuilds.map(p=>p.templateLocChanges),
    'the presenter forwards the complete template snapshot');
