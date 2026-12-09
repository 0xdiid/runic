# Committed production notifications

`production:commit` reports one successfully committed unit from the shared Kit
production executor. The payload contains the bound `player`, its captured
`sessionIdentity`, the authored action `kind`, the primary `skillId` and captured `skillBefore`
base level/boost (when available), the original
`actionTick`, and detached `before`/`after` inventory snapshots from the declared
facade. The event bus supplies its ordinary emission `tick` separately.

The executor captures and enqueues the event after inventory, auxiliary state,
vars, reward intents, XP intents and transaction participants have committed.
It does so before postcommit callbacks and reward/XP delivery. Rejected units and
compensated writes produce no event. A delivery retry or reconnect produces no
new production notification. Recipes need not declare `crafted`; the existing
`item:craft` notification is retained for recipes that do.

The primary skill is captured before unit preparation, so a subsequent XP grant
or level-up cannot change the level at which the action was performed.

Snapshots include unchanged entries, allowing content to verify that a required
item accompanied the action. Snapshot types are read-only; they are detached
from live containers, including item metadata. Native event delivery marshals
independent payloads for subscribers. These snapshots describe the production
facade, not banks, equipment, ground rewards or the player's entire holdings.

Notifications use the ordinary deferred event bus. They are not durable reward
receipts and cannot veto or compensate an already committed action. Consumers
must validate the captured actor/session and their own live content identity.
Policies that must commit atomically with production belong in its transaction,
state, vars or reward declarations. Merely obtaining an output, receiving XP or
carrying a product does not establish that a particular production action ran.

This API contains no game skill IDs, item IDs, quest state or achievement rules.

Validation: `packages/kit/test/production-events.test.ts` covers success,
inventory/state/var/transaction/XP-journal rejection and retry, nested metadata
isolation, custom facades, callback ordering, observer failure and XP retry.
`production_commit_native_altar_snapshots_rejection_and_reconnect` exercises a
real public altar interaction through the native pack and deferred bus, including
separate observer payloads, missing essence, output overflow and reconnect.
