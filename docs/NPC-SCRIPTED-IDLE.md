# Named NPC transactions and scripted idle movement

`prepareNamedNpcSpawn(host, declaration)` composes a fresh named actor into a
production transaction. A nonempty `sourceKey`, exact `worldViewId` and explicit
roaming radius are required. Omitting `ownerPlayerId` creates a public actor;
providing it keeps the existing private-owner scope. Existing live or dormant
slots are never adopted. Each name belongs to the caller's content namespace.

The native unique slot resolves lost or empty spawn replies. `current()` follows
the same type, named slot, owner, scene, plane and actor generation through
ordinary movement. Rollback removes only that life at its original tile; it
preserves independent movement, replacement or scope changes. Failed/lost
removal replies are checked by readback. Callers own durable lifecycle and any
account/session authority over a public actor.

`NpcSpawn.idleMovement` accepts `"autonomous"` (default) or `"scripted"`.
Scripted idle suppresses automatic roaming and idle recovery toward the home
anchor between content-authored steps. `wanderRadius: 0` alone does not provide
this behavior: an ordinary NPC outside that zero-radius home still recovers.
Combat leash recovery remains active, including completing an existing combat
return. Explicit movement inputs still follow their normal clipping/known-map
contracts. The option does not implement movement, collision exceptions,
visibility rules, progress, rewards or game-specific ownership.

Native actor snapshots retain scripted idle, and old snapshots default to
autonomous mode. NPC replacement and respawn preserve the actor's setting.
This is a spawn option; no mode-switching host method was introduced.

Validation includes named publication/compensation tests for public/private
scopes, occupied slots, lost replies and independent actor changes; native idle,
roaming, legacy serialization and combat-leash cases; the existing world movement
suite; and native spawn/replacement/checkpoint tests. Game-owned movement
controllers can use this without disguising idle control as a large roaming
radius or moving an actor's home after every step.
