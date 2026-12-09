// @test-environment: unit
// An ignored speaker's public chat is dropped before it is drawn overhead or logged.
import assert from "node:assert/strict";

import { PlayerEcs } from "../game/ecs/PlayerEcs";
import { PlayerMovementSync } from "../game/movement/PlayerMovementSync";
import { PlayerSyncManager } from "../game/sync/PlayerSyncManager";
import type { PlayerSyncFrame } from "../game/sync/PlayerSyncTypes";

const ecs = new PlayerEcs();
const logged: string[] = [];
let ignores: { name: string }[] = [];
const manager = new PlayerSyncManager({
    ecs,
    movementSync: new PlayerMovementSync(ecs),
    ignoreList: () => ignores,
    onPublicChat: (e) => logged.push(e.text),
});
const say = (serverId: number, text: string): PlayerSyncFrame => ({
    baseX: 0,
    baseY: 0,
    localIndex: 1,
    loopCycle: 0,
    movements: [],
    spawns: [],
    removals: [],
    updateBlocks: new Map([[serverId, { chat: { text, color: 0, effect: 0, playerType: 0, autoChat: false } }]]),
});

manager.handleFrame(say(5, "hello"));
const bob = ecs.getIndexForServerId(5)!;
assert.equal(ecs.getOverheadChat(bob)?.text, "hello");
assert.deepEqual(logged, ["hello"]);

ecs.setName(bob, "Bob");
ecs.clearOverheadChat(bob);
ignores = [{ name: "bob" }];
manager.handleFrame(say(5, "still here"));
assert.equal(ecs.getOverheadChat(bob), undefined, "no overhead text for an ignored speaker");
assert.deepEqual(logged, ["hello"], "and no chat log line");
console.log("An ignored speaker's chat is neither drawn overhead nor logged");
