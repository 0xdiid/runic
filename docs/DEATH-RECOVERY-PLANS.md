# Conditional death recovery

`GamemodeHooks.getPlayerDeathRecoveryPlan(player, context, losses)` runs at the
native death completion boundary, before item removal, combat lifetime retirement
and respawn. `context.deathTick` identifies the original fatal hit, including
after a refused completion is checkpointed and retried. `losses` contains the
selected recoverable inventory and equipment losses, with quantity and physical
item metadata; destroyed-on-death items are excluded. Safe deaths supply no losses.

Returning `undefined` preserves ordinary death handling. A plan can use
`disposition: 'default'` to retain normal grave/ground placement while changing
content state, or `disposition: 'redirect'` to suppress that placement and store
the losses in content state instead. Redirects require at least one state write.
They leave an existing grave alone. Kept items and destruction rules still apply.

The optional `state` batch uses `StoredStateEdit`: every key has an explicit
expected value or absence, and an optional next value or deletion. Missing state
and stored JSON null are distinct. Read-only expectations can guard other records.
All expectations and inventory/equipment source snapshots are checked before any
write. Split kept/lost stacks are validated against their combined original
quantity. State writes and native item removal complete synchronously without a
content callback between them. The hook must encode the desired destination;
there is no framework-specific storage format or retrieval price.

The policy runs through the read-only host boundary. Attempted writes, randomness,
exceptions, asynchronous answers, malformed plans and stale expectations refuse
completion. No state is partially written and no loss is removed. The player stays
dead and locked, and completion retries on subsequent ticks. A content bug can
therefore leave a death pending; repair the policy or its state rather than
manually moving items. The death animation and death effects do not repeat.

The SDK snapshots accessor results once and accepts only detached JSON. Promises,
functions, cycles, sparse arrays and non-finite numbers refuse before transport.
Plans allow at most 64 distinct state keys, each nonempty, NUL-free and at most
256 UTF-16 units. Native validation independently checks the batch and sources.

## Verification and scope

SDK tests exercise callback registration and transport, explicit absence/null,
read-only guards, malformed values and accessor snapshots. Native tests exercise
real lethal damage through completion, metadata in inventory and equipment,
protected split stacks, an older grave, ordinary placement, destroyed items, safe
death, refused side effects, checkpoint/retry and changed source metadata.

This checkpoint passes all 323 native host tests (including five new recovery
tests), 74 focused SDK recovery/pickup tests and all 592 discovered unit files.
SDK, game and client TypeScript checks, runtime/pack validation and the framework
boundary guard also pass.

This supplies the atomic routing boundary needed by game-owned item retrieval
services. Mimic storage and subsequent unsafe-death forfeiture
now have an OSRS content adapter. Paid casket collection
uses a separate conditional inventory commit. The framework contains no Mimic
IDs, fee, arena or deathbank policy.
