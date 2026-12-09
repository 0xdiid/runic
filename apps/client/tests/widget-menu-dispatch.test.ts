// @test-environment: unit
import assert from "node:assert/strict";
import { widgetEntriesToSimple } from "../ui/menu/MenuBridge";
import { MenuState } from "../ui/menu/MenuState";

const events: any[] = [];
const ui = { onWidgetAction: (event: any) => events.push(event), menu: undefined };
const state = new MenuState();
const widget = { uid: 149 << 16, childIndex: 1, itemId: 2142 };
const entries = widgetEntriesToSimple([
    { option: "Use", target: "Cooked meat", widgetAction: { slot: 1, itemId: 2142 } },
    { option: "Withdraw", target: "Coins", opIndex: 2, subOptions: ["One", "All"] },
], { ui, chosenWidget: widget, menuState: state, scheduleRender: () => {} });
// Follow choose-option's dispatch precedence: state index first, callback otherwise.
function invoke(entry: typeof entries[number]) {
    if (typeof entry.menuStateIndex === "number") state.invoke(entry.menuStateIndex);
    else entry.onClick?.();
}
assert.equal(entries[0].menuStateIndex, undefined, "widget actions must not execute generic packet/selection dispatch first");
invoke(entries[0]);
assert.equal(events.length, 1);
assert.equal(events[0].slot, 1);
assert.equal(events[0].itemId, 2142);
assert.equal(events[0].widget, widget);
assert.equal(events[0].option, "Use");
invoke(entries[1].subEntries![1]);
assert.equal(events.length, 2);
assert.equal(events[1].opSubIndex, 2);
assert.equal(events[1].opIndex, 2);
assert.equal(events[1].option, "All");
console.log("Widget menus dispatch once with original item and submenu metadata");

let examinations = 0;
let closes = 0;
const cancelUi: any = {
    menu: { open: true },
    onWidgetExamine: () => { examinations++; },
    onWidgetAction: () => { throw new Error("Cancel must not dispatch an item action"); },
    closeWorldMenu: () => { closes++; },
};
const cancellationEntries = widgetEntriesToSimple([
    { option: "Cancel" }, { option: "Examine", target: "Cooked meat" },
], { ui: cancelUi, chosenWidget: widget, scheduleRender: () => {} });
cancellationEntries[0].onClick?.();
assert.equal(examinations, 0);
assert.equal(closes, 1);
assert.equal(cancelUi.menu, undefined);
cancellationEntries[1].onClick?.();
assert.equal(examinations, 1, "Examine still dispatches its intended inspection hook");
console.log("Cancel closes widget menus without examining their target");
