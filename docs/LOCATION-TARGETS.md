# Revalidating location sources

`captureLocTarget` and `resolveLocTarget` bind a continuation to an exact placed
source in the player's scene. The target retains its ID, source key when named,
world, authored plane and geometry identity. Resolution rechecks the live source
and native adjacency; transient visibility changes do not themselves replace a
source, while an observed invalid continuation must stop.

A location's authored plane can differ from the player's walking plane when the
native scene projects a bridge. Previously the SDK required these planes to be
equal before asking native reach, rejecting valid projected sources that the
engine already supports. Capture now records an optional `actorLevel` when the
two planes differ. `level` continues to identify the authored source. Resolution
requires the original actor plane and world as well as the original source and
native reach; moving onto another plane cannot revive an old command.

Projection eligibility remains native geometry policy. A script cannot authorize
an unrelated plane by supplying this field: capture and resolution both consult
live placement and `isAdjacentToLoc`. The SDK adds no game IDs, bridge coordinates
or projection rules. Actor planes are validated signed i32 values, matching the
native scene's relative-plane coordinates.

Ordinary captures omit the new field and retain their existing serialized shape.
Legacy targets resolve with actor plane equal to `level`. Seven unit cases cover
projected targets and JSON round trips, actor-plane changes, legacy targets,
reach, visibility, identity/world changes and malformed planes. The OSRS temple
adapter additionally verifies real projected flame use and rope climbing through
the native server; the neutral helper has no temple policy.

## Deliberate appearance transitions

`livePlacement` also returns `sourceIdentity`, which hashes the same scene,
player, geometry, named-source provenance and mutation history as `identity`,
excluding only the resolved appearance ID. The original `identity` encoding is
unchanged. A visible varbit/varp transform changes `identity` while retaining
`sourceIdentity`; moving, rotating, replacing or removing/restoring the source
invalidates both. A hidden transform returns no placement, so neither helper
can resolve it while hidden.

`captureLocSource` and `resolveLocSource` bind a continuation to that physical
source. They preserve native reach, source key, world and actor/authored-plane
checks. Capture refuses a host without the source identity and refuses a changed
appearance between its two reads. Targets remain JSON-serializable. Ordinary
`captureLocTarget`/`resolveLocTarget` still reject an appearance change.

The source-bound helper deliberately permits a different visible appearance.
Content must check its expected `resolvedId` before and after the transaction,
and retain any activity-specific session, actor, inventory and state guards.
It must not interpret an arbitrary new appearance as success. The API owns no
game IDs or rules; it supports state transitions where content changes the
appearance of the same source as part of a verified operation.

Validation: 18 focused SDK tests and five native location tests pass, covering
visible transforms, geometry changes, remove/restore history, player scoping,
hidden sources, reach, worlds/planes, named keys, unsupported hosts and capture
races. All 319 native Kit tests pass for this checkpoint.
