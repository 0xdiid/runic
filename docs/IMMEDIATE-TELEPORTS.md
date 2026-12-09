# Immediate paid arrival

`movement.requestTeleport(player, request)` accepts `immediate: true` for
content that finishes an interruptible sequence and must commit arrival in the
current host call. This mode requires a payment declaration, zero delay and zero
scheduler cooldown. The ordinary deferred teleport behavior remains available
when the flag is absent.

Existing source binding, pending-action, lock, destination and payment
validation runs first. Successful publication commits the declared inventory,
equipment, charge/state edits and native arrival before returning. Its transient
scheduled action is retired before execution, so it cannot move the player
again on a later tick. A refused payment or invalid request publishes neither
movement nor state edits. Content must not retry a lost response with new
unguarded expectations.

The acceptance test verifies invalid timing leaves position/state untouched,
success is visible before the call returns, no movement remains pending, and a
stale expected state refuses a second destination. Game content separately
verifies persisted arrival/cooldown and final-tick combat interruption.

`world.hasFlag(flag)` reads the active world's authored flags, independently of
tile-specific safe/PvP areas. `player.combat.recentTicksRemaining()` reads the
native recent-combat window (attacks made/taken and the remaining combat/logout
window). Neither API embeds game-specific world lists, IDs or teleport policy.
