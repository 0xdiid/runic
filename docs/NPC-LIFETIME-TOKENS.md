# NPC lifetime identity and Mimic movement resets

The native death watch now survives a live teleport, but the Mimic active-scene
guard previously compared the mutable interaction generation and still ended the
attempt. The game now binds new runs to `Npc.lifetimeToken`. The original
interaction generation remains in the admission record for matching the native
death receipt; movement resets do not rewrite either the attempt or its watch.

The generic getter exposes the existing persisted combat lifetime as an opaque
world-local string. Teleports and movement holds retain it. Respawn, actor
removal/index reuse and companion scene-scope changes retire it. It is read fresh
through the SDK, works in read-only hooks, and adds no snapshot fields or game
policy to Runic. It does not identify an actor across independently created
worlds; content must retain its normal scene and ownership checks.

Legacy active records still use their strict interaction check until migrated.
A matching live run acquires the token and upgrades its death watch, preserving
the existing watch token and attempt count. An already interrupted legacy record
cannot prove its old lifetime and retains conservative failed-attempt recovery.
A pending earned death receipt is settled before migration or scene cleanup.

The minion wave plan keeps its original admission identity and watch token. A
boss teleport therefore leaves scheduled waves and subsequent victory eligible;
a replaced or respawned boss cannot inherit the attempt.

## Verification

The SDK test reads a changed token through a retained NPC proxy. Native framework
coverage checks teleport, movement hold, checkpoint restore, same-tick index
reuse with an unchanged creation tick, nonzero lifetime persistence and respawn.
Game cases cover a live movement reset followed by durable victory, a changed
lifetime with otherwise identical admission metadata, and conservative legacy
migration. The existing actual-cache wave journey now physically teleports the
live boss out and back, verifies the unchanged admission, then exercises minion
waves, real minion and boss kills, victory cleanup and Exit disposal.

All 587 discovered unit files pass, including 96 focused arena/stomp/receipt/wave
and SDK cases. Game/client TypeScript, runtime validation, packing and the engine
boundary guard pass. All 317 native framework tests pass in 126.57 seconds,
including host-method dispatch coverage. The actual-cache journey passes in 71.30 seconds with an
explicit execution marker. Challenge items/state and lethal-hit NPC HP are
prepared; teleports, combat, wave delivery, death settlement and Exit are native.

Code pack: `2bdd54a1044c5e490857ae32e2dfe3f4808aede2377c02a41b0207061f04908a`.
Data pack: `d464904a924234a847180d56f31304999f4d52af0d5ffa4f5ee54e737d6e99dd`.

This fixes encounter identity; candy selection, flight, impact timing/damage,
deliberate step timing, death retrieval and rewards remain unfinished. Natural
Mimic conversion remains gated. This does not establish full Mimic or OSRS parity.
