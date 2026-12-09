// @test-environment: unit
import assert from "node:assert/strict";
import { cleanupInterfaceClickTargets } from "../widgets/gl/widgetsGl/frameInput";
import { ClickRegistry } from "../widgets/gl/click-registry";
import { uiBridge } from "../ui/UiBridge";
const shopUid = (301 << 16) | 12;
const inventoryUid = 149 << 16;
const clicks = new ClickRegistry();
for (const uid of [shopUid, inventoryUid]) {
    clicks.register({ id: `widget:${uid}`, rect: { x: 0, y: 0, w: 20, h: 20 }, priority: 1, persist: true });
}
let resets = 0;
let closes = 0;
const menu = { open: true, targetWidget: { uid: shopUid, groupId: 301 },
    menuState: { reset: () => resets++ } };
Object.assign(uiBridge, { menu, closeWorldMenu: () => closes++ });
const canvas: any = {
    __clickTargetCache: new Map([[shopUid, {}], [inventoryUid, {}]]),
    __clickMetaMap: new Map([[shopUid, {}], [inventoryUid, {}]]),
    __clicks: clicks,
};
cleanupInterfaceClickTargets(canvas, 300);
assert.equal(uiBridge.menu, menu);
cleanupInterfaceClickTargets(canvas, 301);
assert.equal(menu.open, false);
assert.equal(uiBridge.menu, undefined);
assert.equal(resets, 1);
assert.equal(closes, 1);
assert.equal(clicks.getTargetCount(), 1);
assert.deepEqual([...canvas.__clickTargetCache.keys()], [inventoryUid]);
assert.deepEqual([...canvas.__clickMetaMap.keys()], [inventoryUid]);
cleanupInterfaceClickTargets(canvas, 301);
assert.equal(closes, 1);
const worldMenu = { open: true, source: "world" };
uiBridge.menu = worldMenu;
cleanupInterfaceClickTargets(canvas, 301);
assert.equal(uiBridge.menu, worldMenu);
console.log("Closing an interface clears its pinned menu and targets while preserving unrelated menus");
