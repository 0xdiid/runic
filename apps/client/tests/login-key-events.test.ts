// @test-environment: unit
import { InputManager } from "../game/InputManager";
import assert from "node:assert/strict";
import { canOpenLoginForm, canSubmitLoginForm, dispatchLoginKeyEvents, dispatchLoginFrameEvents } from "../game/login/LoginKeyEvents";
import { handleKeyInput } from "../game/login/renderer/input/keyboard";
import { GameState, LoginIndex } from "../game/login/GameState";
import { LoginState } from "../game/login/LoginState";
import { getIdentityToken, NO_WALLET, registerIdentityTokenGetter } from "../network/walletIdentity";

const state = {
  loginIndex: LoginIndex.LOGIN_FORM,
  username: "",
  currentLoginField: 0,
  choosingName: true,
  hasFields: true,
};
const text = (value: string) =>
  [...value].map((char) => ({
    keyTyped: -1,
    keyPressed: char.charCodeAt(0),
    code: "Unidentified",
  }));
const key = (code: string) => ({ keyTyped: 1, keyPressed: 0, code });
let submitted: string[] = [];
dispatchLoginKeyEvents(
  [
    ...text("Adventurerx"),
    key("Backspace"),
    key("Tab"),
    ...text("x"),
    key("Enter"),
  ],
  (key, char) => handleKeyInput({} as any, state as any, key, char),
  () => {
    submitted = [state.username];
  },
);
assert.deepEqual(
  submitted,
  ["Adventurerx"],
  "same-frame backspace and tab preserve the single field and submission order",
);
assert.equal(state.currentLoginField, 0);
let enterCount = 0;
dispatchLoginKeyEvents(
  [key("ShiftLeft"), key("NumpadEnter")],
  (key) => { assert.equal(key, "Enter"); return false; },
  () => enterCount++,
);
assert.equal(enterCount, 1);
console.log("Login key ordering tests passed");

// A click that opens the form and subsequent typing can arrive in one frame.
const input = new InputManager();
input.applyTouchTap(715,358);
for (const char of "RangeTester") input.enqueueTypedChar(char.charCodeAt(0));
input.enqueueOsrsKeyPress(80,"Tab");
input.enqueueTypedChar(120);
input.enqueueOsrsKeyPress(84,"Enter");
input.onFrameStart();
state.loginIndex = LoginIndex.WELCOME;
state.username = "";
state.currentLoginField = 0;
dispatchLoginFrameEvents(input.keyEvents,input.savedClickSequence,
  () => {state.loginIndex = LoginIndex.LOGIN_FORM;},
  (key,char) => handleKeyInput({} as any,state as any,key,char),
  () => {submitted=[state.username];});
assert.deepEqual(submitted,["RangeTesterx"]);
// Typing before a click must stay before it (e.g. the login submit button).
const ordered: string[] = [];
dispatchLoginFrameEvents([{...text("a")[0],sequence:1},{...text("b")[0],sequence:3}],2,
  ()=>ordered.push("click"),(_key,char)=>ordered.push(char),()=>{});
assert.deepEqual(ordered,["a","click","b"]);
const onlyClick: string[]=[];
dispatchLoginFrameEvents([],1,()=>onlyClick.push("click"),()=>{},()=>{});
assert.deepEqual(onlyClick,["click"]);

// Exercise DOM keyboard ingestion as well as the dispatcher's synthetic fixtures.
// Browser automation text insertion does not necessarily emit one keydown per character.
const keyboardInput = new InputManager();
state.loginIndex = LoginIndex.LOGIN_FORM;
state.username = ""; state.currentLoginField = 0;
let prevented = 0;
const press = (key: string, code: string, keyCode: number) => {
  (keyboardInput as any).onKeyDown({ key, code, keyCode,
    ctrlKey: false, altKey: false, metaKey: false, shiftKey: false,
    preventDefault: () => prevented++,
  });
  (keyboardInput as any).onKeyUp({ key, code, keyCode, shiftKey: false,
    preventDefault() {},
  });
};
for (const char of "Picker123") press(char,
  /[0-9]/.test(char) ? `Digit${char}` : `Key${char.toUpperCase()}`, char.toUpperCase().charCodeAt(0));
press("Enter", "Enter", 13);
keyboardInput.onFrameStart();
dispatchLoginFrameEvents(keyboardInput.keyEvents, undefined, () => assert.fail("unexpected click"),
  (key, char) => handleKeyInput({} as any, state as any, key, char),
  () => { submitted = [state.username]; });
assert.deepEqual(submitted, ["Picker123"],
  "a complete DOM keydown burst must preserve the name and submit after text");
assert.equal(prevented, 10);
keyboardInput.onFrameEnd();
assert.equal(keyboardInput.keyEvents.length, 0, "processed keys must not repeat next frame");

// Enter on the name field submits; empty names are allowed for returning players.
state.username = "";
state.currentLoginField = 0;
let attempts = 0;
let gameState = GameState.LOGIN_SCREEN;
const form = { ...state, serverListOpen: false, worldSelectOpen: false };
const submit = () => {
  if (!canSubmitLoginForm(gameState, form)) return;
  attempts++;
  gameState = GameState.CONNECTING;
};
const handle = (key: string, char: string) => handleKeyInput({} as any, form as any, key, char);
dispatchLoginKeyEvents([key("NumpadEnter"), key("Enter")], handle, submit);
assert.equal(attempts, 1, "same-frame repeated Enter sends only one login");
for (const index of [LoginIndex.WELCOME, LoginIndex.FORGOT_PASSWORD, LoginIndex.AUTHENTICATOR,
  LoginIndex.INVALID_CREDENTIALS, LoginIndex.DATE_OF_BIRTH]) {
  form.loginIndex = index;
  gameState = GameState.LOGIN_SCREEN;
  dispatchLoginKeyEvents([key("Enter")], handle, submit);
  assert.equal(attempts, 1, "other screens must not submit retained credentials");
}
form.loginIndex = LoginIndex.LOGIN_FORM;
for (const overlay of ["serverListOpen", "worldSelectOpen"] as const) {
  form[overlay] = true;
  dispatchLoginKeyEvents([key("Enter")], handle, submit);
  assert.equal(attempts, 1, "a selector overlay blocks credential submission");
  form[overlay] = false;
}
assert.equal(canSubmitLoginForm(GameState.LOADING, form), false);
assert.equal(canSubmitLoginForm(GameState.SPECIAL_LOGIN, form), true);

const welcome = {loginIndex:LoginIndex.WELCOME,serverListOpen:false,worldSelectOpen:false};
assert(canOpenLoginForm(GameState.LOGIN_SCREEN,welcome,"Enter"));
assert(canOpenLoginForm(GameState.SPECIAL_LOGIN,welcome,"Enter"));
for(const game of [GameState.LOADING,GameState.CONNECTING,GameState.LOGGED_IN])
  assert.equal(canOpenLoginForm(game,welcome,"Enter"),false);
for(const key of ["Tab","Backspace",""])assert.equal(canOpenLoginForm(GameState.LOGIN_SCREEN,welcome,key),false);
for(const overlay of ["serverListOpen","worldSelectOpen"])
  assert.equal(canOpenLoginForm(GameState.LOGIN_SCREEN,{...welcome,[overlay]:true},"Enter"),false);
assert.equal(canOpenLoginForm(GameState.LOGIN_SCREEN,{...welcome,loginIndex:LoginIndex.LOGIN_FORM},"Enter"),false);
let opened=0,unexpectedSubmissions=0;
dispatchLoginKeyEvents([key("Enter")],(key)=>{
  if(canOpenLoginForm(GameState.LOGIN_SCREEN,welcome,key)){opened++;return true;}
},()=>unexpectedSubmissions++);
assert.equal(opened,1);assert.equal(unexpectedSubmissions,0,"welcome Enter is consumed before submission");


// The password form: Enter in the name moves to the password, Tab moves between them, and Enter
// in the password submits.
const passwordState = new LoginState();
assert.equal(passwordState.method, "password", "a game that does not say offers a password");
passwordState.loginIndex = LoginIndex.LOGIN_FORM;
dispatchLoginKeyEvents(
  [...text("Pat"), key("Enter"), ...text("correct horsex"), key("Backspace"), key("Tab"), ...text("ty"), key("Tab"), key("Enter")],
  (key, char) => handleKeyInput({} as any, passwordState, key, char),
  () => { submitted = [passwordState.username, passwordState.password]; },
);
assert.deepEqual(submitted, ["Patty", "correct horse"]);
assert(passwordState.canAttemptLogin());
passwordState.creating = true;
passwordState.password = "short";
assert.equal(passwordState.getCredentialValidationMessage(), "Password must be 8-128 characters.");
passwordState.creating = false;
assert(passwordState.canAttemptLogin(), "signing in leaves the length to the server");
passwordState.password = "";
assert.equal(passwordState.canAttemptLogin(), false, "a password sign-in needs a password");
passwordState.password = "correct horse";
passwordState.guest = true;
assert.equal(passwordState.passwordForm, false, "a guest login has no password");
passwordState.guest = false;
passwordState.promptCredentials();
assert.equal(passwordState.password, "", "going back to the form drops the typed password");

// A wallet sign-in needs no name; the naming step for a new account needs a valid one.
const loginState = new LoginState();
loginState.method = "wallet";
loginState.username = "bad!name";
assert(loginState.canAttemptLogin(), "sign-in ignores the name");
loginState.promptName("Choose a name.");
assert.equal(loginState.choosingName, true);
loginState.username = "";
assert.equal(loginState.canAttemptLogin(), false, "a new account needs a name");
loginState.username = "Player_01";
assert(loginState.canAttemptLogin());
loginState.username = "bad!name";
assert.equal(loginState.canAttemptLogin(), false, "invalid names are rejected");
loginState.choosingName = false;
assert(loginState.canAttemptLogin(), "past the naming step the name is ignored again");

async function main() {
  await assert.rejects(getIdentityToken(), { message: NO_WALLET });
  registerIdentityTokenGetter(async () => "token");
  assert.equal(await getIdentityToken(), "token");
  registerIdentityTokenGetter(undefined);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
