import { readLocalStorageItem, writeLocalStorageItem } from "../common/utils/localStorage";

const STORAGE_KEY = "runic.guestKey";

// Without storage (private mode), the key lasts as long as the page.
let memory: string | undefined;

/** This browser's guest key (docs/GUEST-PLAY.md), if it has one. */
export function existingGuestKey(): string | undefined {
    memory = readLocalStorageItem(STORAGE_KEY) ?? memory;
    return memory;
}

/** This browser's guest key, made on first use: 32 random bytes, base64url. */
export function guestKey(): string {
    const existing = existingGuestKey();
    if (existing) return existing;
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    memory = key;
    writeLocalStorageItem(STORAGE_KEY, key);
    return key;
}
