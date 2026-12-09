// @test-environment: unit
// A player sync stream the decoder cannot read closes the socket, so the close handler reconnects
// and rebuilds player sync. Browsers throw on a close code outside 1000 and 3000..4999.
import assert from "node:assert/strict";

import { applyActors } from "../network/serverConnection/handlers/dispatch";
import { state } from "../network/serverConnection/state";
import { PlayerSyncContext } from "../game/sync/PlayerSyncContext";
import { PlayerUpdateDecoder } from "../game/sync/PlayerUpdateDecoder";

const closes: Array<[number, string]> = [];
state.socket = {
  close(code: number, reason: string) {
    if (code !== 1000 && (code < 3000 || code > 4999))
      throw new Error(`InvalidAccessError: close code ${code}`);
    closes.push([code, reason]);
  },
} as unknown as WebSocket;
state.playerSyncContext = new PlayerSyncContext();
state.playerUpdateDecoder = new PlayerUpdateDecoder();

const warn = console.warn;
console.warn = () => {};
try {
  applyActors(
    {
      baseX: 3200,
      baseY: 3200,
      localIndex: 1,
      players: new Uint8Array(64).fill(0xff),
      npcs: new Uint8Array(0),
      npcsLarge: false,
    } as never,
    1,
  );
} finally {
  console.warn = warn;
  state.socket = null;
  state.playerSyncContext = null;
  state.playerUpdateDecoder = null;
}
assert.equal(closes.length, 1);
assert.equal(closes[0][1], "player_sync_desync");
console.log("player-sync-desync ok");
