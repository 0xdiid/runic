// @test-environment: unit
// A custom group's input node: a click focuses it, keys edit it, Enter sends ui_text (PRO-07).
// Prompt replies name the prompt id the server announced (PRO-05).
import assert from "node:assert/strict";

import { decodeUpstream } from "@runic/protocol/wire";
import { decodeWith } from "@runic/protocol/wireRuntime";

import { createCustomInputModule } from "../widgets/custom/CustomInputs";
import { expandWidgetGroup } from "../widgets/custom/schema";
import { flushIntents } from "../network/serverConnection/intents";
import { sendResumeCountDialog, setOpenPrompt } from "../network/serverConnection/outgoing/bank";
import { state } from "../network/serverConnection/state";

const sent: Uint8Array[] = [];
(globalThis as any).WebSocket ??= { OPEN: 1 };
state.socket = { readyState: 1, send: (b: Uint8Array) => sent.push(b) } as any;
const intents = () => {
    flushIntents();
    const up = decodeWith(decodeUpstream, sent.pop()!);
    return up.type === "envelope" ? up.payload.intents.map((i) => JSON.parse(JSON.stringify(i))) : [];
};

const { widgets } = expandWidgetGroup({
    groupId: 900,
    nodes: [
        { kind: "layer", id: 0, w: 200, h: 40 },
        { kind: "input", id: 2, parent: 0, w: 120, h: 20, font: 495, color: 0xffffff, placeholder: "Where to?", maxLength: 4 },
    ],
});
const uid = (900 << 16) | 2;
const field = widgets.get(uid)! as any;
assert.deepEqual([field.type, field.text, field.inputField, field.flags], [4, "Where to?", { placeholder: "Where to?", maxLength: 4 }, 1 << 1]);

const manager = { getWidgetByUid: (u: number) => widgets.get(u), invalidateWidgetRender: () => {} } as any;
const inputs = createCustomInputModule(() => manager);
const keys = (text: string) => [...text].map((c) => ({ keyTyped: 0, keyPressed: c.charCodeAt(0) }));
assert.equal(inputs.handleKeyEvents!(keys("x")), false, "unfocused: keys pass through");
assert.equal(inputs.handleWidgetClick!(900, 2), true, "a click focuses, never reaching the server");
assert.equal(field.text, "*");
inputs.handleKeyEvents!([...keys("Lumbridge"), { keyTyped: 85, keyPressed: 0 }]);
assert.equal(field.text, "Lum*", "maxLength 4, then a backspace");
inputs.handleKeyEvents!([{ keyTyped: 84, keyPressed: 0 }]);
assert.deepEqual(intents(), [{ kind: "ui_text", widget: uid, text: "Lum" }]);
assert.equal(inputs.handleWidgetClick!(900, 0), false, "a click elsewhere drops focus");
assert.equal(field.text, "Lum");
assert.equal(inputs.isTextInputFocused!(), false);

setOpenPrompt("count", 7);
sendResumeCountDialog(28);
sendResumeCountDialog(5);
assert.deepEqual(
    intents().map((i) => i.prompt),
    [7, 0],
    "the reply names the announced prompt once; a later client-side dialog sends 0",
);
