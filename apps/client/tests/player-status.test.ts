// @test-environment: unit
import assert from "node:assert/strict";
import { describePlayerStatus } from "../game/PlayerStatus";
import { GameState, LoginIndex } from "../game/login/GameState";
const login = { downloadTotal: 0, downloadCurrent: 0, loadingText: "", loadingPercent: 0,
    loginIndex: LoginIndex.WELCOME, response0: "", response1: "", response2: "", response3: "" };
assert.equal(describePlayerStatus(GameState.LOGIN_SCREEN, login, false), "Ready to log in");
assert.equal(describePlayerStatus(GameState.LOGIN_SCREEN, { ...login, response1: "Old error" }, false), "Ready to log in");
assert.equal(describePlayerStatus(GameState.LOGIN_SCREEN, { ...login, loginIndex: LoginIndex.TRY_AGAIN,
    response1: "<col=ff0000>Connection timed out.</col>", response2: "Please try<br>again." }, false),
    "Connection timed out. Please try again.");
assert.match(describePlayerStatus(GameState.LOGIN_SCREEN, { ...login, loginIndex: LoginIndex.INVALID_CREDENTIALS }, false), /Login unsuccessful/);
assert.equal(describePlayerStatus(GameState.PLEASE_WAIT, login, false), "Please wait…");
assert.equal(describePlayerStatus(GameState.CONNECTION_LOST, login, false), "Connection lost. Reconnecting…");
assert.equal(describePlayerStatus(GameState.LOGGED_IN, login, true), "Connected");
assert.equal(describePlayerStatus(GameState.LOGGED_IN, login, false), "Connection interrupted");
assert.equal(describePlayerStatus(GameState.CONNECTING, { ...login, response1: "Old error" }, false), "Connecting to server…");
assert.match(describePlayerStatus(GameState.DOWNLOADING, { ...login, downloadTotal: 2048, downloadCurrent: 1024 }, false), /1 KB of 2 KB/);
console.log("Player status distinguishes login failures, wait states, reconnects and download progress");
