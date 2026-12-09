import {
  readLocalStorageJson,
  removeLocalStorageItem,
  writeLocalStorageItem,
} from "../common/utils/localStorage";

const STORAGE_KEY = "runic.lastLogin";

/** How this browser last got into the game. Holds no secret; logging out forgets it. */
export type LastLogin = { guest: boolean; character?: number };

export function lastLogin(): LastLogin | undefined {
  return readLocalStorageJson<LastLogin>(STORAGE_KEY);
}

export function rememberLogin(login: LastLogin): void {
  writeLocalStorageItem(STORAGE_KEY, JSON.stringify(login));
}

export function forgetLogin(): void {
  removeLocalStorageItem(STORAGE_KEY);
}

let signInAskedAt = 0;

/** Asks the login screen to start a sign-in as it opens: a guest upgrading from in game. */
export function signInNext(): void {
  signInAskedAt = Date.now();
}

/** Whether a sign-in was just asked for; taking it clears it. Stale after 30 s (a refused logout). */
export function takeSignInNext(): boolean {
  const asked = Date.now() - signInAskedAt < 30_000;
  signInAskedAt = 0;
  return asked;
}

/**
 * What a page load does with the last login. A wallet sign-in that has lapsed falls back to the
 * login form rather than asking the wallet for a signature unasked.
 */
export function autoLogin(
  last: LastLogin | undefined,
  signedIn: boolean,
): "none" | "guest" | "wallet" {
  if (!last) return "none";
  if (last.guest) return "guest";
  return signedIn ? "wallet" : "none";
}
