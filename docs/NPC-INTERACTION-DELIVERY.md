# Queued NPC interaction delivery

Native NPC interactions keep following a live target when it walks between
arrival and the scripts phase. Arrival alone does not execute content: reach is
validated again before invoking the captured binding. If only reach has been
lost, the original click resumes approach instead of disappearing silently.

The pending interaction retains a delivery receipt containing the native job
identity and the player's arrival tile. The matching receipt is also stored on
the queued invocation. A new interrupting input removes/replaces ownership, so
an older queued callback cannot invoke or revive itself after a newer click.
A successful delivery retires the receipt before invoking content and runs once.

Recovery requires the same connected player at the arrival tile, the original
player/target lifetimes and scope, a live NPC with the captured generation and
plane, unchanged selected inventory contents for item-use, and the original
registered binding. Target removal/replacement, changed scope, stale inventory,
player relocation or cancellation retires the request. Content's ordinary input
policy still runs before delivery. This is approach recovery for NPC-targeted
inputs, not automatic retry of arbitrary callbacks or failed game transactions.

Receipts persist in native world checkpoints. Restoring both an arrived request
and its queued job preserves ownership; restoring a rearmed approach resumes
normal routing. Older snapshots without these optional receipts do not acquire
new retry authority. Pack-revision continuation compatibility remains KIT-30 in
[BACKLOG.md](BACKLOG.md).

Evidence: the native regression first failed after an ordinary NPC step between
input and scripts. It now proves reapproach and once-only delivery, including
checkpoints before and after rearming. Separate cases verify cancellation,
changed source items, player movement, target removal and replacement by a
newer NPC click. Existing deferred-input guard/checkpoint tests remain part of
the full simulation suite.

The regressions (`queued_npc` and `a_new_npc_click`) live in the OSRS game's own suite, which is not part of this repository.

On 2026-10-27 all 265 native simulation tests and eight frozen differential
scenarios passed. Compilation without default features and Rust formatting/diff
checks also passed. The mechanism contains no game identifiers or quest policy.

## Revalidating a later content continuation

Native input delivery does not authorize a later dialogue response forever.
Content can capture `captureNpcTarget(npc)` and resolve it immediately before
committing an action with `resolveNpcTarget(target, player, host, range)`.
The resolver checks identity, interaction generation, living/visible state,
original world and plane, and current reach. It does not capture quest stages,
player sessions or a component lifetime; content must guard those separately.

The default range remains ordinary adjacency. Explicit integer ranges 2–32
use `locs.isWithinNpcRange(player, npc, range)`, which reuses the native
`RectLineOfSight` interaction route against the NPC's current footprint.
Range 1 preserves `locs.isAdjacentToNpc`; invalid ranges return false. Both
queries use the acting player's mapped scene and private collision geometry,
then restore the caller's collision scope. This API does not select the range
or grant permission for an operation; the game supplies its interaction policy.

The mapped-scene native regression checks range boundaries, large footprints,
private projectile blockers, owner visibility, world/plane changes, missing
collision endpoints and caller-scope restoration. SDK tests cover malformed
ranges and identity/lifetime refusal for adjacency and extended reach. Waterfall
uses these shared checks for its early conversations; its actor IDs, quest
transitions and across-channel range remain in OSRS content.
