# Accepted status transitions

`combat:statusesChanged` reports a changed, resolved set from
`Host.combat.applyStatuses`. Its payload contains the bound player, captured
`sessionIdentity`, accepted `active`, newly `activated` and `deactivated` status
keys, and the inventory at command time. The ordinary deferred event bus supplies
the emission tick. Names and eligibility remain in the game's status table.

A refused entry never appears in `activated`. A partially refused request can
still activate valid entries and emit their real transition. Repeating an
already active set is a no-op; it emits no new activation. The returned
`StatusChange` still reports errors to the caller independently of notification.

Direct `player.statuses.setActive`/`clearActive` writes and passive expiry do not
represent a validated application command and do not emit this event. Login
restoration therefore cannot manufacture an action. Consumers should inspect
`activated`, rather than treating a nonempty `active` list as a new activation,
and validate actor/session identity before updating their own progression.

The inventory snapshot describes command-time possession. Picking up an item
before deferred delivery cannot make it accompany an earlier command. This is
notification, not a durable receipt or a veto over the already accepted change.

`resolved_status_events_capture_only_committed_transitions_and_command_inventory`
uses original `focus`/`guard` status definitions to cover refusal, partial
acceptance, snapshot detachment, no-ops, deactivation and direct restoration.
The full engine Kit suite passes with this event. The OSRS Sherlock native test
exercises real prayer-tab and quick-prayer commands with unlock, unboostable
skill, empty-point, missing-challenge and reconnect checks. No OSRS status names
or task policies were added to the framework.
