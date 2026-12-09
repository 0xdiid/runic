// @test-environment: unit
import assert from "node:assert/strict";
import { InputManager } from "../game/InputManager";
import { EnterToTypeChat } from "../game/chat/EnterToTypeChat";
import { setClientLayout } from "../common/gamemode/ClientLayout";

// The chatbox input line a gameframe layout names (OSRS: 162:57).
setClientLayout({ roots: [], chatInput: { group: 162, child: 57 } });
import { processWidgetKeyboardInput } from "../game/widgets/input/widgetKeyboardInput";

const input = new InputManager();
const product: any = { uid: (270 << 16) | 15, eventHandlers: {} };
const chat: any = { uid: (162 << 16) | 57, eventHandlers: { onKey: [1] } };
let hidden = false;
const parents = new Map<number, any>();
const widgetManager: any = {
    rootInterface: 161, interfaceParents: parents,
    isEffectivelyHidden: () => hidden,
    getAllGroupRoots: () => [product],
};
let selected = 0;
const received: number[] = [];
const vm: any = { inputDialogType: 0, invokeEventHandler: (widget: any, _name: string, event: any) => {
    assert.notEqual(widget, chat, "locked chat must not intercept the product shortcut");
    received.push(event.keyTyped);
    if (event.keyTyped === 83) {
        selected++;
        // Installed cache script 2052 removes onKey after submitting its product.
        product.eventHandlers.onKey = undefined;
    }
} };
const chatGate = new EnterToTypeChat({ cs2Vm: vm, widgetManager,
    varManager: { getVarcInt: () => 0 } as any, isLoggedIn: () => true,
    isModuleTextFocused: () => false });
const deps: any = { getCs2Vm: () => vm, getEnterToTypeChat: () => chatGate,
    getModules: () => ({ handleKeyEvents: () => false }) };
const frame: any = { input, mx: 0, my: 0, allRoots: [chat], visibleMap: new Map(),
    getStaticChildren: () => [] };
const process = () => { input.onFrameStart(); processWidgetKeyboardInput(deps, frame, widgetManager); input.onFrameEnd(); };
const keydown = (repeat = false) => (input as any).onKeyDown({
    preventDefault() {}, keyCode: 32, key: " ", code: "Space", repeat,
    shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
});
const mount = () => { parents.set(162 << 16, { group: 270 }); product.eventHandlers.onKey = [2051]; };

keydown(); process();
mount(); process();
assert.equal(selected, 0, "a press before the window exists is not replayed after mounting");
assert.equal(input.isKeyHeld(83), true);
keydown(true); process();
assert.equal(selected, 1, "a browser repeat reaches a newly mounted product while Space stays held");
assert.deepEqual(received, [83], "typed-space companion event cannot resubmit the selected product");
keydown(true); process();
assert.equal(selected, 1, "disabled listener cannot replay a submitted choice");
mount();
// The same widget is reachable by a root and mounted parent; dispatch only once.
frame.allRoots.push(product);
keydown(true); keydown(true); process();
assert.equal(selected, 2);
assert.deepEqual(received, [83, 83]);
mount(); hidden = true; frame.allRoots = [chat];
keydown(true); process();
assert.equal(selected, 2, "hidden mounted windows do not accept shortcuts");
hidden = false;
keydown(true); process();
assert.equal(selected, 3);
(input as any).onKeyUp({ preventDefault() {}, keyCode: 32, code: "Space", shiftKey: false });
assert.equal(input.isKeyHeld(83), false);
process();
assert.equal(selected, 3);
console.log("Repeated Space reaches mounted product handlers without duplicate submission or locked-chat capture");

// External keyboard focus must reach native onKey listeners even when a chat
// draft was already unlocked. The post-dispatch Enter hook must not relock it.
vm.operationKeyMode = 3;
vm.operationKeyScopeId = product.uid;
chatGate.setUnlocked(true);
product.eventHandlers.onKey = [2051];
frame.allRoots = [chat, product];
for (const [code, key, internal] of [[13, "Enter", 84], [27, "Escape", 13]] as const) {
    const before = received.length;
    (input as any).onKeyDown({ preventDefault() {}, keyCode: code, key, code: key,
        shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, repeat: false });
    process();
    assert.equal(received.length, before + 1);
    assert.equal(received.at(-1), internal);
    assert.equal(chatGate.isUnlocked, true);
    (input as any).onKeyUp({ preventDefault() {}, keyCode: code, code: key, shiftKey: false });
}
console.log("Scoped native onKey receives Enter/Escape while an existing chat draft stays unlocked");
