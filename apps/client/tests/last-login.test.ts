// @test-environment: unit
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  autoLogin,
  forgetLogin,
  lastLogin,
  rememberLogin,
  signInNext,
  takeSignInNext,
} from "../network/lastLogin";
import { liveSignIn, SIGN_IN_DAYS, signInMessage, type SignIn } from "../network/walletIdentity";

const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
};

test("a guest's upgrade starts one sign-in at the next login screen", () => {
  assert.equal(takeSignInNext(), false);
  signInNext();
  assert.equal(takeSignInNext(), true);
  assert.equal(takeSignInNext(), false);
});

test("a page load logs back in the way the player last did", () => {
  assert.equal(autoLogin({ guest: true }, false), "guest");
  assert.equal(autoLogin({ guest: false }, true), "wallet");
});

test("nothing logs in by itself after a logout or a lapsed wallet sign-in", () => {
  assert.equal(autoLogin(undefined, true), "none");
  assert.equal(autoLogin({ guest: false }, false), "none");
});

test("logging out forgets the last login", () => {
  rememberLogin({ guest: false, character: 7 });
  assert.deepEqual(lastLogin(), { guest: false, character: 7 });
  forgetLogin();
  assert.equal(lastLogin(), undefined);
});

const ADDRESS = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

test("the sign-in message names the site, the wallet and when it lapses", () => {
  const now = new Date("2026-11-17T00:00:00.000Z");
  const { message, expires } = signInMessage(ADDRESS, "play.example.com", "https://play.example.com", now);
  assert.match(message, /^play\.example\.com wants you to sign in with your Ethereum account:\n0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266\n/);
  assert.match(message, /\nURI: https:\/\/play\.example\.com\n/);
  assert.match(message, /\nIssued At: 2026-11-17T00:00:00\.000Z\n/);
  assert.match(message, /\nExpiration Time: 2026-11-24T00:00:00\.000Z$/);
  assert.equal(expires, now.getTime() + SIGN_IN_DAYS * 86_400_000);
});

test("a kept sign-in is reused until just before it lapses", () => {
  const kept = (expires: number): SignIn => ({ address: ADDRESS, wallet: "injected", message: "m", signature: "0x00", expires });
  const now = 1_000_000;
  assert.ok(liveSignIn(kept(now + 3_600_000), now));
  assert.equal(liveSignIn(kept(now + 30_000), now), undefined, "too close to lapsing to send");
  assert.equal(liveSignIn(undefined, now), undefined);
  assert.equal(liveSignIn({} as SignIn, now), undefined, "an unreadable record");
});
