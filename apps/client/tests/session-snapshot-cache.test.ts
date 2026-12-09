// @test-environment: unit
import assert from "node:assert/strict";
import { state } from "../network/serverConnection/state";
import { handleSessionReply, processServerMessage } from "../network/serverConnection/handlers/dispatch";
import { disposeServerConnection } from "../network/serverConnection/connection/dispose";
import { subscribeHandshake } from "../network/serverConnection/subscriptions/ui";

const fields = ["lastHandshake", "lastAnim", "lastInventorySnapshot",
    "lastBankState", "lastSkillsState", "lastGroundItems", "lastFriendsChat", "lastRunEnergyState"];
const windows = ["lastTradeState"];
function seed(): void {
    for (const key of fields) (state as any)[key] = { id: 123, oldCharacter: true };
    for (const key of windows) (state as any)[key] = { open: true, oldCharacter: true };
    state.combatStateStore.ingest(combat(4, true));
}
function cleared(): void {
    for (const key of fields) assert.equal((state as any)[key], undefined, key);
    for (const key of windows) {
        assert.equal((state as any)[key].open, false, key);
        assert.equal((state as any)[key].oldCharacter, undefined);
    }
    assert.equal(state.combatStateStore.getLatest(), undefined);
}
const combat = (weaponCategory: number, specialActivated: boolean) => ({ weaponCategory, autoRetaliate: false,
    activePrayers: [], specialActivated, quickPrayers: [], quickPrayersEnabled: false });
let handshakeReplays = 0, combatEvents = 0;
const offCombat = state.combatStateStore.subscribe(() => combatEvents++);
for (const kind of ["login_response", "logout_response"]) {
    seed();
    const reply = (success: boolean) => kind === "login_response"
        ? handleSessionReply({ type: "login_response", payload: { success, characters: [] } })
        : processServerMessage({ type: "logout_response", payload: { success } });
    reply(false);
    assert.equal(state.lastHandshake?.id, 123, "rejected login/logout retains the active session");
    assert.equal(state.combatStateStore.getLatest()?.specialActivated, true);
    const listeners = kind === "login_response" ? state.loginResponseListeners : state.logoutResponseListeners;
    let notified = false;
    const listener = () => { cleared(); notified = true; };
    listeners.add(listener);
    reply(true);
    assert.equal(notified, true, "clear caches before session-transition listeners run");
    listeners.delete(listener);
    const off = subscribeHandshake(() => handshakeReplays++);
    off();
    cleared();
}
assert.equal(handshakeReplays, 0, "new subscribers cannot receive old character identity");
seed();
state.socket = null;
disposeServerConnection("test");
cleared();
const before = combatEvents;
state.combatStateStore.ingest(combat(0, false));
assert.equal(combatEvents, before + 1, "cache clearing preserves listeners for the next session");
offCombat();
console.log("Session boundaries discard cached character snapshots without losing subscriptions");
