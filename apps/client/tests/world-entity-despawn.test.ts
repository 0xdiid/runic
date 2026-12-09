// @test-environment: unit
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { PlayerEcs } from "../game/ecs/PlayerEcs";
import { OsrsPresenter } from "../game/presenter/OsrsPresenter";
import { WorldViewManager } from "../game/worldview/WorldViewManager";
// Run the production lifecycle method without bootstrapping browser/WebGL imports.
const source = ts.createSourceFile("OsrsClient.ts", readFileSync(new URL("../game/OsrsClient.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === "OsrsClient")! as ts.ClassDeclaration;
const method = cls.members.find(n => ts.isMethodDeclaration(n) && n.name.getText(source) === "despawnWorldEntity")!;
const compiled = ts.transpileModule(`class Client { ${method.getText(source)} }`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const Client = new Function(`${compiled}; return Client;`)();
for (const rendered of [true, false]) {
    const worldViewManager = new WorldViewManager(), playerEcs = new PlayerEcs();
    const local = playerEcs.allocatePlayer(10);
    for (const id of [1, 2]) worldViewManager.createWorldView(id, 8, 8);
    playerEcs.setWorldViewId(local, 1);worldViewManager.addPlayerToWorldView(1, local);
    const cleared: number[] = [];
    const client = Object.assign(new Client(), {worldViewManager, playerEcs, controlledPlayerServerId: 10,
        presenter: new OsrsPresenter(undefined, (rendered ? {clearWorldEntity(id: number) {cleared.push(id);worldViewManager.removeWorldView(id);}} : undefined) as any)});
    client.despawnWorldEntity(2);
    assert.equal(playerEcs.getWorldViewId(local), 1, "another boat despawning must not detach the local passenger");
    assert.ok(worldViewManager.getWorldView(1)!.playerIds.has(local));
    assert.equal(worldViewManager.getWorldView(2), undefined);
    assert.equal(worldViewManager.getWorldEntity(2), undefined);
    client.despawnWorldEntity(1);
    assert.equal(playerEcs.getWorldViewId(local), -1, "own boat removal returns passenger to primary world");
    assert.equal(worldViewManager.getWorldView(1), undefined);
    client.despawnWorldEntity(1);
    assert.equal(playerEcs.getWorldViewId(local), -1, "duplicate removal is harmless");
    assert.deepEqual(cleared, rendered ? [2, 1, 1] : []);
}
console.log("World-entity removal preserves unrelated passengers and clears logical state without a renderer");
