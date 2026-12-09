# Script lifecycle options

`scripts.run(player, body, options)` applies the supplied lock and calls `onCleanup`
once when the body completes, throws or is terminated. An internal completion
guard prevents a later termination signal from cleaning the same task twice.
A caller's `task.onTerminate` hook supplements service cleanup and runs only on
termination; replacing it cannot disable lock release or `onCleanup`.

`cancelOnDisconnect: true` now terminates the task when that player's connection
drops, before logout eligibility is checked. The neutral `player:disconnect`
event carries `playerId`; cancellation drains while the player still exists, so
cleanup can release locks and restore a private scene before the account is
saved. Combat and death logout restrictions still apply. Scripts without the
opt-in retain the existing behavior: a disconnected, locked player can remain
orphaned while queued work finishes.

The runtime subscribes per task and removes that listener on cleanup. Another
player's disconnect cannot cancel it. Existing checkpoint serialization retains
the subscription and task identities.

`resetCamera: true` sends the standard camera reset on every cleanup path,
including when user cleanup throws. The same operation is exposed as
`services.camera.reset(player)` for ordinary content use. Both options default
to false; no game identifiers or policy belong in this lifecycle behavior.

Native host tests cover completion, body failure, cleanup failure, explicit
termination, disconnect under a full lock, another player's disconnect,
checkpoint restoration, listener removal, exactly-once cleanup, camera reset
and the unchanged default orphan behavior.
