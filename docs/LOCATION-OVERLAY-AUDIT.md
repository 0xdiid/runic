# Location overlay acceptance (ENG-88)

ENG-88, CLI-35 and ENG-92 are complete. The framework composes named/unnamed shared and private geometry across overworld, mapped and entity scenes, with scoped collision, source identity, guarded interactions and authoritative replay. Static client-data parity and declaration-revision migration remain separate backlog items ENG-91 and KIT-30.

## Closure evidence

The sections below retain chronological implementation evidence, including limitations superseded by later work. The final acceptance covers:

| Contract | Authoritative evidence |
|---|---|
| Shared/private lookup, ownership, collision and rejection | Native exact-write preflight, template/extra composition, scoped collision, ambiguous-source and entity-lifetime regressions described below |
| Click/item/spell execution and checkpoint invalidation | `unnamed_entity_interactions_revalidate_effective_sources_after_recovery`: 54 cases across nine source paths and two relative planes |
| Queued approaches through pose/replacement | `unnamed_entity_queued_actions_follow_pose_but_reject_scene_replacement`: 162 cases; pose preserves execution, identical/base-plane replacement cancels before movement, rewards or charges |
| Resource continuations | `unnamed_entity_resource_repeats_revalidate_restored_sources`: 90 cases covering unchanged recovery, re-authoring, pose movement, identical replacement and base-plane replacement |
| Depletion and owned restoration | Entity and ordinary/mapped private resource matrices, moved declaration replay and stale receipt rejection; see ENG-92 closure below |
| Owner/rider/spectator animation lifecycle | Eighteen unnamed-source cases plus named/legacy regressions: precedence, transforms, pose, request clocks, recovery and lifetime retirement |
| Actual client scene geometry, picking and collision | Entity template/extra/bridge, private overlay and observer/binary replay tests; named and unnamed installation retains source identity and scene isolation |
| Composed client animation and worker reuse | `world-entity-template-overrides.test.ts`: actual projection and cache/instance decoding preserve unnamed sequence/start time across replacements and temporary layers on ordinary and bridge-relative planes; independent extras and reused workers do not inherit those overrides |

The nine source paths are authored extras, shared/temporary spawns, cache templates, shared template edits, private shape/exact spawns, private template edits and private extra edits. Pose changes preserve local target identity. Whole-entity replacement creates a new lifetime even when geometry is identical. These contracts complete the live-location prerequisite for KIT-26 without changing the tick-based, point-and-click scope.

## Implemented behavior

- `locs.livePlacement` resolves scoped cache geometry, shared exact changes, revision-ordered temporary layers and personal exact/shape declarations. Personal collision reuses its `compose_locations` reducer.
- Authored roots survive shared replacements, movement and deletion. Personal overrides can restore deleted roots or bring moved roots back to their authored anchor. Added geometry has precedence over cache roots when targeted by current ID.
- Cache shape masks apply at authored and final anchors after personal exact composition. Independent shape layers and independent roots with coincident IDs remain separate.
- Shared writes and personal exact writes reject ambiguous chains before mutating state. Unknown live identities remain unavailable. For collision, an unresolved private connected component falls back to shared geometry; other components retain their valid private edits. If shared composition is also unresolved, that component retains cache geometry. This fallback is conservative source retention, not a proof that every rendered target is collision-resolved.
- `emitChange`, `sendChangeToPlayer` and `spawnForPlayer` rebuild derived collision immediately. Owner projections include shared and temporary geometry and exist even without a temporary store. Geometry differences remove complete old footprints, restore independent neighboring contributors after bridge projection and add final placements.
- Overworld and mapped instances isolate owner collision from peers. Rebuilds preserve the caller's collision scope. Connected shared move endpoints are resolved together.
- Derived collision semantic version 10 upgrades missing/older checkpoint versions before movement. Personal-only worlds include the applicable version in their state root; legacy hash encodings remain stable until migration.
- The obsolete `locs.moveCollision` host API is removed. Door planners return geometry changes; their callers emit those changes and native collision derives from them. Version 3 clears old imperative door patches before movement or any geometry rebuild.
- Door adapter state is namespaced by world. Generic, key, quest and toll-gate reads/emissions carry scene scope; generic timers and persisted toll-gate close records retain the originating world after transfers. Per-world gate contention does not serialize independent scenes, and outstanding close records cannot be overwritten by the same player entering a different scene.
- `planDoor`/`planGate` produce geometry results and detached state edits through shared `draftState`, without changing saved records. The state-only toggle wrappers are retired; public mutation paths commit geometry/state together, and rejected commits throw rather than selecting unknown-door fallback behavior. Generic doors, key doors and the quest prison gate use `commitDoor` to publish all leaves and planner state through one native call. Rejection propagates before fallback teleport, sound or close scheduling. The toll-gate adapter also batches both authored roots with planner state and its pending-close record. Closing consumes that record in the same native commit, so refusal retains recovery ownership. Coin debits use the shared verified inventory transaction with exact-slot compensation on batch rejection.
- `locs.commitChanges` resolves all edits against the pre-commit shared map, checks all declared state preconditions and rejects duplicate resolved roots/keys or invalid geometry before writes. Missing and stored null are distinct; read-only conditions and explicit deletions cross the host boundary through `locationStateEdits`. It rebuilds collision after publication and touches each affected anchor once. Non-spawn sources must identify exactly one mapped cache placement. Transform aliases cannot claim one physical source twice, within a batch or against an untouched overlay. Unknown scenes and missing/ambiguous sources reject before writes. Explicit spawns need no cache root; removals may repair legacy duplicate aliases. Legacy `emitChange` retains its existing permissive source behavior.
- Logout callbacks run before final cleanup of private exact, temporary, animation and revision records and scoped collision. A recycled runtime player ID cannot inherit those layers.

- Atomic spawn edits accept `sourceKey`, a stable name within the world and plane. Names get independent internal roots; legacy zero-source slots remain separate. Native replay carries the name through `LocChange.sourceKey`. The client preserves identical named geometry and moves/removes one root without overwriting siblings, including endpoint reset and instance rebuilds. Unkeyed live queries still reject ambiguous matching IDs; shared Runic declarations now support stable keys; static/owner-scoped authoring and keyed targeting remain backlog work.

- Shared `<loc sourceKey>` declarations and `namedLoc` commit geometry with saved ownership. Cleanup checks its generation; duplicate mounted names reject. A world-level reattach event runs after snapshot restoration and before any player callbacks, allowing load-time declarations to reclaim saved generations even without connected players. Inactive generation tombstones prevent stale cleanup reuse. Removed declarations and static/owner-scoped adoption remain backlog work.

## Acceptance evidence

Native tests in the OSRS game's own suite, which is not part of this repository, include:

- `named_jsx_declarations_reclaim_checkpoint_ownership_and_unmount_independently`: real JSX declarations, checkpoint ownership, a fresh sandbox, independent removal and surviving collision. `engine/kit-server/tests/named_location_epoch.rs` separately exercises the actual load-before-restore `Genesis::resume` order in an empty world across repeated epochs.

- `named_spawns_share_anchors_but_retain_independent_lifecycles_and_replay` and `named_spawn_keys_are_isolated_by_scene_and_plane`: same-anchor/same-ID roots, named replay, independent moved collision, checkpoint recovery, stale current-tile refusal, duplicate-name batch rejection, old endpoint invalidation, legacy coexistence and Unicode scene/plane isolation.

- `native_door_adapter_commits_geometry_state_and_delayed_close`: actual generic-door input, native publication and captured delayed close.
- `native_toll_crossing_recovers_close_in_a_fresh_runtime_without_recharging`: actual paid crossings in overworld/mapped scenes, both leaves in live zone output, scoped source-wall clearing, second-leaf refusal preserving geometry/revisions/receipt, fresh-runtime checkpoint recovery, no repeated payment and consumed-close idempotence. The mapped fixture supplies loaded floor and authored wall flags because it uses placement data rather than a cache Definitions archive.
- `native_toll_batch_rejection_restores_payment_without_partial_open`: second-leaf alias refusal restores both charged slots, leaves geometry unchanged and publishes no close/planner records. Inventory resync proves the rejection reached payment compensation.
- `location_commit_rejects_physical_aliases_and_unknown_scoped_sources`: overworld and mapped instances, conflicting transform aliases within/across batches, checkpoint recovery, missing sources, unknown scenes, explicit spawn continuations and repair of legacy duplicates.
- Other `location_commit_*`: independent co-anchored sources resolve from one pre-commit map; ambiguous, duplicate, malformed and stale requests preserve content and collision; explicit null/deletion/read dependencies, checkpoint recovery, coalesced revisions and both moved wall edges.

- `personal_geometry_projects_collision_after_shared_and_temporary_layers`: overworld/mapped owner and peer collision, source footprint removal, temporary-added precedence, shape and exact spawns/deletion, unrelated stale records, caller scope, checkpoint roots and pre-movement legacy upgrade.
- `private_location_collision_retires_before_player_id_reuse`: personal-only version hashing, logout/relogin with reused ID, forced rebuild after retirement, and surviving shared geometry.
- `live_moved_roots_apply_masks_at_authored_and_final_personal_anchors`: shared/private masks at both anchors, peer visibility, checkpoints and mask clearing.
- `personal_lookup_restores_shared_deleted_roots_without_exposing_tombstones` and `personal_lookup_retains_authored_roots_through_shared_changes_and_moves`: restoration, chained IDs, rotation, independent roots, masks and checkpoints.
- `shared_geometry_updates_collision_scopes_and_recovers_before_npc_movement`: shared geometry and stale overlay repair in overworld/mapped scenes before NPC movement.

`packages/kit/test/state-draft.test.ts` verifies detached draft reads/writes, frozen commit conditions, read-only dependency rejection and compensation limited to attempted writes. Door planner regressions verify read-only planning; native and content adapter tests verify atomic rejection and retry. State-only wrapper failure tests were retired with that unused API; shared state-transaction compensation tests remain in the kit/Runic suite.

Content `door-state.test.ts` also verifies both leaves in one commit, no separate saved-state writes, rejection before side effects and a mounted key-door rejection with no fallback teleport. It covers identical-coordinate worlds, captured-world auto-close, repeated callbacks and refusal of foreign cache reads. Mounted `door-world-scope.test.tsx` covers independent toll gates, persisted close records, transfer, per-world contention and protection of outstanding closes. It also injects failures before/after/silently at either debit slot, rejects the geometry batch, restores a failed close through remount, verifies post-open movement failure retains cleanup ownership, and proves a failing scene cannot starve other closes.

`engine/kit-world/tests/location_transitions.rs` covers independent movement/projectile contributors, full moved footprints, private masks, identical final placements from different roots and bridge-projected restoration. Client tests `location-root-isolation.test.ts`, `location-mixed-layers.test.ts` and `location-shape-masks.test.ts` exercise actual mutation handlers and cache decoding.

The planner-state change passes all 62 content test files, 24 Runic test files, strengthened focused failure-injection tests, kit/Runic/content-test TypeScript and the OSRS pack build (9009 bindings). Native fixture regeneration and the 370-test combat/world/simulator suite validate the shared state-transaction change. This evidence does not close the remaining cases below.

The native atomic API passes all **373 combat/world/simulator tests** with all eight fixture packs regenerated, no-combat compilation, kit/Runic TypeScript, the four state-draft tests, OSRS pack build (9009 bindings), Rust formatting and whitespace checks. Native door/crossing acceptance now runs the actual content adapters through the tick pipeline; see the integration evidence below.

The generic/key/quest door migration passes all **62 content test files**, the strengthened focused door suite, content-test TypeScript and the OSRS pack build (9009 bindings). Regenerating all native fixtures produced no changes.

The toll-gate migration passes all **62 content test files**, its strengthened **11-case** scope/payment/recovery suite, content-test TypeScript and OSRS pack build (9009 bindings). Regenerated native fixture packs remain unchanged. These content tests cover injected host failures; the dedicated native adapter fixture separately verifies real host rejection and checkpoint recovery.

Physical source validation passes all **374 native combat/world/simulator tests**, no-combat compilation, kit TypeScript, Rust formatting and whitespace checks. The focused transaction suite covers same-map and physical-root conflicts in overworld/mapped scenes.

The dedicated door-adapter fixture and strengthened integration regressions pass all **377 native combat/world/simulator tests**, regenerated fixture validation, Rust formatting and whitespace checks. The fixture builder now resolves kit subpath imports through the source directory; all existing generated packs remain byte-identical.

State-only toggle retirement passes all **62 content test files**, focused door/toll tests, content-test TypeScript, the OSRS pack build (9009 bindings), regenerated fixtures and all six native tests selected by `native_` (including all three real door/crossing regressions).

Client `named-loc-spawns.test.ts` verifies named/legacy movement, exact removal, sibling preservation and destination reset in overworld/instance modes. `authored-loc-spawns.test.ts` verifies that scene injection preserves identical named declarations and replay idempotence. Rust/TypeScript wire samples carry optional source keys; the binary field requires matched server/client versions.

Named spawn runtime validation passes all **392 protocol/combat/world/simulator tests**, seven focused client suites (including Rust-pinned wire round trips), client/kit production TypeScript, regenerated native fixtures, no-combat compilation, the OSRS pack build (9009 bindings), Rust formatting and whitespace checks. Shared Runic declaration adoption is covered below; owner declarations and keyed input routing remain open; static dataset spawn adoption is covered below.

Shared named Runic declarations pass all **393 protocol/combat/world/simulator tests**, **25 Runic test files**, the six focused declaration cases, kit/Runic TypeScript, regenerated fixtures and the OSRS pack build (9009 bindings). Native JSX tests cover independent same-tile ownership and collision cleanup. A real server regression covers repeated empty-world epoch restoration. All eight real-cache content epoch cases pass (the corrected door case was rerun separately); the hello server replay and named-location epoch tests also pass. The real-cache door epoch test now checks the current absolute zone-reset contract, overlay removal and restored collision instead of expecting an obsolete incremental replacement.

Keyed live lookup retains shared spawn names through the same reducer used for visible geometry and collision. The optional selector is applied after all layers compose; it cannot bypass masks, ambiguous private edits, scene mapping or transform visibility. Named source identity is included in captured target hashes; unnamed identity encoding is unchanged. Shared target capture/resolve carries the selector, while unkeyed identical-ID queries still fail closed. Client input and per-source handler routing are implemented below.

Validation: all **394 protocol/combat/world/simulator tests**, **25 Runic** and **62 content** test files, kit/Runic TypeScript, no-combat compilation, regenerated fixtures and OSRS pack build (9009 bindings) pass. The final identity-encoding adjustment and expanded transform coverage pass all 11 focused native live-location tests. Host-method regeneration retains 515 methods.

Static gamemode spawns now initialize shared native roots through the same atomic commit contract before content registration. Explicit keys preserve identical placements; unnamed keys derive from geometry rather than row order. The selected gamemode alone contributes geometry. Native regression coverage verifies collision, keyed lookup, entry zone replay, sibling removal, checkpoints and atomic refusal of invalid/duplicate rows. A real server test verifies that repeated epochs retain runtime movement/removal and entry datasets contain no duplicate static spawn copy. Dataset replacement/terrain parity is ENG-91; pack-revision migration remains KIT-30. Static adoption passes all **396 protocol/combat/world/simulator tests**, both named/static server epoch regressions, the hello server replay test, no-combat compilation, Rust formatting and whitespace checks.

The broader real-cache content-rule run exposed two defects: timer transactions tried to JSON-clone the host bridge’s undefined absence, and paired doors closed their IDs without undoing their opening translation. Timer snapshots now normalize absence; the public timer type and fixture reflect native undefined. Double-door closure restores both authored tiles and rotations, with all four orientations and either clicked leaf covered. Server door assertions verify absolute zone reset and actual restored geometry. All 62 content and 25 Runic test files, relevant TypeScript checks, regenerated fixtures, OSRS pack (9009 bindings), and seven focused native adapter tests pass. The real-cache suite passed 35 cases; the three failed cases pass on focused reruns after these fixes (two timing benchmarks remain ignored).

Imperative named replacement now retires the previous local epoch callback after a successful atomic claim. This prevents an obsolete mount from reclaiming ownership or resurrecting geometry after the newer mount is removed; a refused replacement preserves the original owner. All **25 Runic test files**, eight focused named-location cases, Runic TypeScript, regenerated fixtures, the native JSX lifecycle regression, both real server epoch regressions and OSRS pack build (9009 bindings) pass. Named JSX failure recovery is covered below; other resource types remain KIT-31.

Named JSX disposal now retries failed atomic removal on ticks within the current sandbox, including after root unmount. Beginning disposal disables epoch reclamation; saved ownership checks prevent a pending cleanup from deleting a newer declaration and settle a lost successful reply without repeating removal. Successful recovery unregisters its ticker. Rune teardown reports each callback failure and still executes remaining callbacks. Automatic retry for other resource types requires the ownership audit in KIT-31; durable retirement across fresh epochs remains KIT-30/KIT-31. Validation passes all **25 Runic** and **62 content** test files, **13 focused named-location cases**, Runic TypeScript, regenerated native fixtures, seven native adapter/static tests, the native JSX lifecycle regression, both server epoch regressions and the OSRS pack build (9009 bindings).

Temporary native writes now return opaque ownership tokens. Conditional clear checks the stored token before any mutation; a global checkpointed counter avoids reuse when scope stores or player IDs retire. The counter participates in deterministic roots and rejects exhaustion before publication. `temporaryLoc` consumes the normalized receipt, and owner JSX removal shares the safe retry mechanism with named shared cleanup. Tests cover identical replacements, expiry, cleared scopes, checkpoints, recycled player IDs, stale no-op behavior, root-unmount recovery and newer-write protection. These receipts identify writes in the existing slot model; they do not yet provide independent named owner/temporary geometry. Validation passes all **398 protocol/combat/world/simulator tests**, **25 Runic** and **62 content** test files, kit/Runic/content TypeScript, no-combat compilation, regenerated fixtures, final native JSX lifecycle and real server epoch/hello replay checks, and the OSRS pack build (9009 bindings).

Temporary records now carry their own persisted per-anchor write order for zone replay and live-layer composition. Scopes retain lower-to-upper precedence; different anchors commute. Legacy checkpoints fall back to collision-store revisions, and subsequent writes seed the local sequence from the larger legacy revision before advancing it. A native regression restores such a checkpoint, verifies that the hidden intermediate footprint stops blocking, checks the visible source, restores again and verifies late-viewer packet order. This prepares independent named temporary entries; the following collision change removes its authority over geometry. All **399 protocol/combat/world/simulator tests**, focused temporary/migration checks, no-combat compilation, Rust formatting and whitespace checks pass.

Temporary collision now uses the canonical record reducer used by live lookup, including shared/owner precedence and touched-anchor restoration when temporary geometry matches a moved root’s cache source. Scope discovery also comes from saved records, not derived slot caches. Semantic version 4 rebuilds older checkpoints before movement. `temporary_collision_recovers_from_records_without_derived_slot_stores` removes the derived stores and collision projections, restores a version-3 checkpoint, and verifies shared blockers and private masks in overworld and instances. All **400 protocol/combat/world/simulator tests**, no-combat compilation, Rust formatting and whitespace checks pass; hello and both real server epoch regressions also pass. Independent named temporary geometry remains ENG-88 work.

## Named temporary authoring

`temporaryLoc` accepts `sourceKey` for an independent addition (`replaces` omitted, positive `id`). Runic uses the same ownership-checked native records for player-scoped named declarations and shared named declarations with a lifetime:

```tsx
// Inside a player tree: independent from other same-tile/shape objects.
<loc sourceKey="quest-chest" id={chestId} at={tile} />
// Inside a world tree: a shared addition that expires after 20 ticks.
<loc sourceKey="celebration" id={decorationId} at={tile} lifetime={20} />
```

Names are unique among sources visible together in one world/plane. A private name cannot collide with a shared persistent or temporary source; disjoint player scopes may reuse names. Rewriting a temporary name moves/replaces it and returns a new token. Cleanup follows the name but checks that token, so old callbacks cannot remove the newer placement. Native expiry and logout retire the records independently. Shape overlays mask named additions irrespective of write order, consistently across live lookup, collision and client rebuilding.

Native regressions cover identical siblings, overworld/instance masks, movement, expiry, snapshot restore, stale-token no-ops, atomic name-conflict rejection and preservation of legacy slots. A real JSX fixture verifies reattachment into a fresh sandbox and independent private removal. Mounted Runic tests cover private scopes, shared lifetimes and moved-source cleanup; client renderer tests cover named additions arriving after masks. Validation: all **404 protocol/native tests**, **25 Runic** and **62 content** test files, both focused client files, kit/Runic/content TypeScript, no-combat compilation, hello and both server epoch tests, regenerated fixtures and the OSRS pack build (9009 bindings) pass. Keyed input/handler routing is described below; source-specific animation handling remains governed by ENG-88.

## Picking identity propagation

Scene objects now retain `sourceKey`, including wall/decorations and ordinary objects copied across bridge planes. Worker map data preserves parallel source keys in its per-tile picking records; deduplication includes the source instead of collapsing identical named geometry. Initial map loading and both geometry refresh paths install the source metadata. CPU raycasts preserve the selected source and deduplicate repeated tile visits without merging siblings.

`named-loc-picking.test.ts` exercises actual scene construction, bridge replication, picking-record construction and CPU hit collection. The authored-spawn regression checks that overworld/instance scene insertion receives the names. All **97 client unit-test files** pass (the serving test rerun with loopback permission), as do the production client TypeScript and whitespace checks. Menu/wire/native/handler propagation is implemented below. The discovered scene capacity limits are resolved by the contributor changes below.

## Keyed interactions

Location op, item-use and spell targets carry optional `sourceKey` through menu state and binary intents. Named native inputs resolve only the selected visible source in the player's scope and derive approach geometry from its effective shape and rotation. The server captures an opaque identity; walks and deferred handler jobs revalidate it, including after checkpoint restoration. Native location-spell batches retain the same guard across repeats and stop on source replacement. Unkeyed inputs retain their existing behavior. The new optional binary field requires matched server/client builds.

Named Runic handlers select the declared source, world and plane before generic type handlers. `next` may reach a generic fallback, but cannot cross into a sibling's named handler. Native events carry `locationIdentity`; Runic rechecks it after reactive refresh and before chained invocation, so rendering or a prior callback cannot replace the target and hand the old click to the replacement.

`named-loc-menu-wire.test.ts` runs real menu conversion/state dispatch and binary encoding for named ops, item use and spells, including Unicode keys and menu reuse. Native named-click acceptance imports the actual JSX declarations, checks identical shared/private sources, captured rotation, checkpointed walks and queued-handler rejection. The named spell regression converts one item, restores its batch from a checkpoint, replaces its source and verifies that remaining inputs are untouched. Runic tests cover source/world/plane selection, generic fallback priority and revalidation before `next`. Validation passes **406 protocol/native tests**, **98 client**, **25 Runic** and **62 content** test files, relevant production TypeScript, no-combat compilation, server hello/epoch replay, compilation of all server tests, regenerated wire/content fixtures and the OSRS pack build (9009 bindings). The client serving test required loopback permission on rerun. An additional strict Clippy run (`-D warnings`) remains blocked by existing argument-count, type-complexity and iterator/style warnings in the native crates; this is not a clean full-CI claim.

## Independent scene contributors (CLI-34)

Ordinary scene objects no longer stop at five overlaps. Named walls, wall decorations and floor decorations occupy independent source-keyed slots; rewriting one named slot leaves siblings intact. Unnamed cache/legacy geometry retains its existing last-write slot policy and cannot overwrite named sources. Cache wall displacement lookup deliberately reads the cache wall slot, rather than selecting an arbitrary named wall.

Bridge replicas copy all named contributors. Normal merging and lighting, static and animated render extraction, worker picking records, CPU picking, minimap rasterization and icon extraction enumerate them. Named packet removal and reset use the existing scene rebuild path; rebuilding from the surviving declarations drops only retired sources.

`named-scene-capacity.test.ts` runs actual authored projection and `addLoc` in overworld and instance scenes, with seven overlapping ordinary objects and pairs of each wall/decor shape. It covers cache writes after named insertion, named replacement, bridge copies, static/animated extraction, source metadata, removal/rebuild/restoration and same-ID walls with different minimap orientations. `named-loc-picking.test.ts` checks multi-tile insertion, bounds rejection and real CPU traversal with named wall/decor metadata. All **99 client test files** and the production client typecheck pass; serving coverage runs with loopback permission. This closes CLI-34, not ENG-88's remaining transform and animation acceptance.

## Exact private animation retirement

`locs.sendChangeToPlayer` now retires persistent animations associated with the original/current/replacement IDs of its private chain, including the previous effective ID when rewriting through the original root. It no longer clears unrelated IDs merely because they share a tile. Shape-based temporary and spawn operations retain their existing layer retirement policy.

`exact_private_changes_preserve_unrelated_animations_across_checkpoints` covers current-ID continuation and original-ID rewrite, retention of independent wall/floor animations, checkpoint restoration and zone replay. Validation passes all **407 protocol/combat/world/simulator tests**, no-combat compilation, Rust formatting and whitespace checks. This incremental retirement fix is extended to shared exact writes below; equal-ID named siblings, source-keyed animation identity and timeline semantics remain in ENG-88.

## Shared exact animation retirement and moved endpoints

`locs.emitChange` and atomic `locs.commitChanges` capture each chain's recorded IDs and authored, previous and new endpoints before publishing edits. Animation retirement uses those IDs only at the affected endpoints. Batch edits keep separate ID sets per anchor, so an ID used by another edit does not clear an unrelated source elsewhere. A rewrite through an original root now refreshes its previous moved destination as well as the authored and new tiles.

`shared_exact_edits_retire_only_affected_chains_and_all_moved_endpoints` covers single writes and atomic batches, current-ID continuation and original-ID rewrite, replacement and removal, cache-backed co-anchored sources, repeated IDs at different anchors, connected-client destination resets and checkpointed replay. Validation passes all **408 protocol/combat/world/simulator tests**, no-combat compilation, Rust formatting and whitespace checks. This does not yet distinguish independently named sources with identical IDs; that remains part of ENG-88's source-keyed animation contract.

## Animated client source metadata

Animated draw data now retains the scene source key and shape through worker serialization. `LocAnimated.fromData` is the common constructor for initial loading and both map geometry refresh paths, so live animations retain that identity alongside their sequence and placement. `named-animation-source.test.ts` exercises actual scene insertion, bridge projection, render extraction, buffer generation, structured cloning and live construction for identical named walls, decorations and ordinary objects, alongside an unnamed cache object.

Validation passes all **100 client test files**, production client TypeScript and whitespace checks. This establishes client identity plumbing; native animation authoring/persistence and generation-aware timeline continuity remain in ENG-88. Keeping a timeline across rebuilding must also distinguish a continuation from a new play request for the same sequence.

## Named animation transport and client targeting

`LocAnim` now has an optional `sourceKey`. The inbound handler forwards it through the presenter to the renderer. Named requests use an encoded source-specific override key rather than the legacy exact-ID/wildcard pair, so sibling requests, persistent ownership and transient expiry remain independent. Worker conversion retains the key while translating coordinates. The actual scene builder requires the selected source's effective ID, shape and rotation, then prioritizes its sequence over legacy fallback. Unkeyed behavior remains available.

`named-animation-targeting.test.ts` covers independent same-ID sequences, commas/Unicode, worker conversion and scene construction, mismatched geometry, legacy coexistence and stale expiry callbacks. It also decodes Rust-pinned named/unkeyed bytes and dispatches them through the actual inbound handler. The binary field requires matching client/server deployments; serde omits absent source keys to preserve existing JSON/save shapes.

Validation passes **408 protocol/native tests**, all **101 client test files**, production client TypeScript, no-combat compilation, regenerated wire fixtures, Rust formatting and whitespace checks.

The native activation below now supplies source-keyed requests. Timeline generations and transformed/overlaid source acceptance remain ENG-88 work.

## Native named animation authoring and recovery

`animation.locAnimation` accepts `sourceKey` for a named shared or owner-scoped declaration. It rejects missing/ambiguous names, invalid player scopes and mismatched declared IDs, tiles, planes, shapes or rotations before output or state mutation. A personal request can animate a shared declaration, while a shared request cannot borrow a private declaration. Names remain scoped by world and plane.

Named animations have independent persistent records containing the captured canonical source record. Temporary ownership tokens participate in this guard. Replay verifies that record and the viewer's projected geometry; private masks suppress delivery without deleting shared state. Personal animation state takes precedence over shared state for the same source. Rewriting a shared name, replacing a temporary token, expiry, logout and world-entity removal retire the affected state without consuming identical siblings.

Named play requests also retain their source guard in a checkpointed delivery queue. They flush after zone/entity geometry sync, coalesce per viewer/source with personal precedence, and revalidate before delivery. An identical rewrite after a request cancels it. One-shot playback therefore follows a same-tick zone reset and does not become persistent replay state. This ordering change is currently specific to named requests; the backlog retains the legacy path's corresponding acceptance requirement.

Native regressions cover identical shared/private siblings, invalid geometry/scope refusal, private visibility, personal precedence, token changes and expiry, logout, source-record changes across recovery, consumed one-shots and same-tick reset/replacement ordering. Empty new fields are omitted from saves and state roots, preserving legacy state when unused. Transformed forms and exact overlay continuations still need broader source-aware validation; phase continuity and fresh-play generations remain open.

Validation passes **412 protocol/native tests**, all **3 server hello/named-location epoch tests**, kit production TypeScript, no-combat compilation, Rust formatting and whitespace checks. Client behavior is unchanged from the preceding 101-file verification.

## Shared geometry reader prerequisite

Effective location lookup now lives in `LocationReader`, which borrows `World` immutably and permits only definition-cache mutation through `Data`. The host API delegates to it, preserving connected-component composition, transform selection, scoped mapping and identity generation. This removes the host mutation boundary that prevented replay from sharing the resolver. Animation replay has not adopted it yet: that work still needs explicit world/viewer context (including entity watchers and shared state without a player), plus definition-cache access during sync. The existing message-based animation check remains in place until those paths use the same effective geometry contract.

Validation: all **363 kit-sim tests** pass, along with no-combat compilation, Rust formatting and whitespace checks.

## Effective geometry validation for named animation delivery

Named animation authoring for a player, pending delivery, persistent zone replay and retirement now consult `LocationReader` in the overworld and ordinary mapped player instances. Content supplies definition-cache access to replication through `Content::location_data`; the lookup only reads simulation state. The selected named source must retain the requested effective root ID, shape and rotation and have a visible transform for that viewer. Exact private replacements retain source provenance, so they can receive independently owned named animation state rather than being rejected merely because their declared ID changed.

The regression hides a transformed shared source for one player after a play request while leaving another player's animation visible. It then applies an exact private replacement, animates that effective geometry, restores a checkpoint and verifies isolated replay. A subsequent exact change cancels a queued one-shot for the previous effective ID.

Entity owners and unboarded observers retain the declaration-based path. Boarding records alone do not establish the entity's full geometry contract; the ordinary reader must not be applied to that partial mapping. A regression keeps named delivery working for both audiences. First entity sync now replays final animation state for owners/riders as well as observers; otherwise an animation authored after the initial rebuild in the same tick was missed by the owner. Unmapped/custom scenes, entity source mapping, transformed collision, timeline generations and state-derived visibility history remain ENG-88 acceptance work. This slice does not promise that hiding and showing a transform preserves its animation phase.

Validation passes **414 protocol/native tests**, all **3 server hello/named-location epoch tests**, no-combat compilation, Rust formatting and whitespace checks. The 16 named-source regressions include the new effective-geometry and first entity-sync cases.

## Entity template mapping and observer validation

Native cache and effective location reads now share the entity template mapping used by `loadWorldEntityScene`: the render origin is the entity anchor minus half the template's first-plane dimensions. Existing instance chunk decoding supplies source-plane selection, rectangular rotation and destination placement. Public lookup returns deck-relative levels; cache selection and animation matching apply the entity's base-plane offset. Mapping and base plane participate in target identity. Ordinary instance/overworld identity encoding remains unchanged.

The reader accepts an explicit world view internally. Named animation validation can therefore use an entity's geometry and each observer's variables even while that observer remains in the overworld. The native regression checks rotated rectangular cache placement, both cache/live APIs, exact planes, checkpoint restoration, base-plane identity changes and entity removal. The named entity regression changes an observer's transform variable after queueing a play and across recovery, retaining playback for the other viewer. The client regression executes the real scene-load function and pins its render origin.

This is template mapping, not complete entity authoring support. CLI-35 records the discovered dropped `extraLocs` payload and missing scoped geometry projection. Entity-derived collision, lifetime changes when an identical entity view is reused, and arbitrary gamemode scene mapping remain ENG-88 requirements. Those paths need native/client agreement before this item can close.

Validation passes **415 protocol/native tests**, all **3 server hello/named-location epoch tests**, the **3 focused client entity test files** (including the updated render-origin assertion), no-combat compilation, Rust formatting and whitespace checks.

## Entity view lifetime generations

Every successful `worldEntities.spawn` starts a new lifetime for the selected view, including an identical replacement. The persisted `entity_generations` map retains retired views, so remove/recreate and checkpoint recovery cannot make an old target identity valid again. Live-location identities and captured named-animation source records include the generation. Exhaustion rejects an existing-view replacement before state mutation; new allocation skips exhausted retired views.

Replacement clears persistent legacy/named animations and pending named plays for that view. Source-record validation also rejects an older persistent named request recovered separately against a newer entity. This does not change the still-open ordering contract for already queued legacy one-shots.

Empty generation state is omitted from serialization and roots. A legacy checkpoint without this field keeps its prior target encoding and captured animation source until a new spawn introduces generation 1. Regressions cover live and retired recovery, identical replacement, same-view reuse, stale recovered animation state, exhaustion/atomic refusal and legacy-save adoption. Entity geometry projection and collision remain open; this closes the view-reuse identity gap only.

Validation passes **417 protocol/native tests**, all **3 server hello/named-location epoch tests**, the final pose-preservation regression, no-combat compilation, kit TypeScript, Rust formatting and whitespace checks.

## Authored entity extra geometry

`WorldEntitySpec.locs` now has an explicit coordinate contract: x/y use the entity's anchored deck frame, and levels are relative to `basePlane`. A negative relative level can describe hull geometry below the deck when the resulting template plane is valid. The native service rejects malformed/out-of-scene declarations before replacing state or advancing the lifetime. Cache and live location reads compose these extras with the entity template.

The actual client rebuild subscription now forwards `extraLocs` instead of replacing them with an empty list. Entity loading converts deck coordinates to worker scene coordinates once, retains the original declarations for reload, and stops copying unrelated overworld `addedLocs`. The worker injects these records through the actual scene builder. Sailing's existing source-coordinate declarations are adapted to the new entity contract without changing the standalone intro scene.

A persisted `entity_deck_locs` marker distinguishes new declarations from old checkpoint records. Old source-coordinate records normalize at lookup and packet emission; their stored shape and state-root encoding remain unchanged when the marker is absent. Removal retires the marker; new spawns always use deck authoring. Server and client must deploy together for this coordinate-semantic change.

Regressions cover binary-frame delivery through the actual inbound subscription, presentation forwarding for owner/observer, actual worker injection into a scene, above/below-deck levels, exclusion of unrelated global additions, native cache/live lookup, atomic malformed replacement rejection, replacement, checkpoint recovery and legacy-coordinate normalization. Sailing tests pin the sail, hull and rotated equipment to deck-relative landmarks. CLI-35 remains open for independent source keys, live shared/private geometry routing/replay and collision parity; forwarding static extras alone does not establish those contracts.

Validation passes **418 protocol/native tests**, all **3 server hello/named-location epoch tests**, all **109 client test files**, the final client/content adapter regressions, production client/content/kit TypeScript, no-combat compilation, Rust formatting and whitespace checks.

## Authored extra collision on entity decks

Entity decks now apply compiled authored extra-location collision to their walkable-tile whitelist. Compilation uses the shared `TemporaryLocs` transition compositor for object footprints, rotation, wall edges, floor decorations and projectile flags. Below-deck extras remain on their relative plane. Extras are injected after template bridge construction in the client, so this path does not apply a second bridge projection. Tiles outside the authored deck stay blocked.

Compiled overlays are persisted in `entity_extra_collision`, included in state roots only when present, and restored before any immediate collision reads. Entity replacement recompiles or clears the overlay; removal clears it. A legacy save with declarations but no compiled overlay is upgraded in `on_prepare_tick`, before client input, path requests and movement. Definition changes across content revisions still require the KIT-30 migration contract.

The native regression checks rotated rectangular footprints, both sides of a wall, floor and projectile flags, nonblocking decoration, below-deck isolation, independent entities and unchanged overworld collision. It restores a checkpoint, strips the compiled overlay to simulate legacy state, then sends real movement inputs: the first blocked move stays out while a peer walks on its separate deck. Replacement removes the old blocking footprint. A client regression executes actual worker extra injection and `SceneBuilder`, asserting matching collision flags and clean replacement rebuilds.

This completes static authored-extra collision, not the whole entity collision contract. Template-derived collision, shared/private live edit composition, transformed geometry policy and content-revision migration remain open under ENG-88, CLI-35 and KIT-30.

Validation passes **419 protocol/native tests**, all **3 server hello/named-location epoch tests**, **3 focused client entity tests** including actual collision construction, no-combat compilation, Rust formatting and whitespace checks.

## Template collision on entity decks

Entity decks now sample the shared instance cache decoder at their render origin and base plane. The explicit deck remains the walkable-tile whitelist; known template tiles contribute terrain, location and projectile flags. Empty template cells can use an explicitly declared deck surface. A declared source chunk whose geometry is unavailable stays blocked.

Only deck samples and their bridge coordinates are persisted in `entity_template_collision`, rather than the entire rendered scene. Recovery immediately reinstalls those flags; legacy saves missing samples rebuild before input, path requests and movement. Replacement recompiles or clears samples, removal retires them, and empty maps preserve the legacy state-root encoding.

Bridge projection happens once when sampling the template. Extras enter the client scene after bridge processing and remain on their injected plane, so native composition samples their effective collision plane separately. The paired native/client fixtures use real terrain/location decoding and test rotated rectangular footprints, bridge tails, extras above and on the projected deck, and clear neighboring cells. Native coverage additionally checks unavailable source chunks, unchanged overworld collision, checkpoints, legacy first movement, replacement and removal.

Validation passes **420 protocol/native tests**, all **3 server hello/named-location epoch tests**, **4 focused client entity tests**, no-combat compilation, Rust formatting and whitespace checks.

Static template sampling is implemented. The remaining entity work and revision-migration requirements are tracked in ENG-88, CLI-35 and KIT-30 in the [backlog](BACKLOG.md).

## Legacy one-shot delivery after geometry

Legacy tile/shape animation requests now use checkpointed pending delivery after zone and entity scene sync. They capture live location identity when available, scoped mutation revisions, entity generation and scene mapping. Delivery checks the final source, visible layers, connection and scene, then coalesces the latest request in each tile/shape slot with private-over-shared precedence. Consumed one-shots do not enter persistent replay state. Empty pending state preserves old state-root encoding.

Entity animation recipients now use the same eligibility predicate as entity sync, including owners and spectators whose scene is first shown in that tick. Entity replacement/removal and player logout retire pending requests. Known transformed source changes invalidate the affected viewer's captured identity. Legacy requests with unavailable geometry retain scene/revision guards; authoritative transformed-source validation remains under ENG-88.

Native regressions cover shared and personal requests, checkpoint recovery before flush, reset-before-play ordering, replacement followed by restoration, private masking with unaffected peers, once-only consumption, entity initial rebuild ordering, identical entity replacement and per-viewer transforms. The existing animation regressions cover persistent replay and independent source retirement.

Validation passes **422 protocol/native tests**, all **3 server hello/named-location epoch tests**, no-combat compilation, Rust formatting and whitespace checks.

## Legacy animation visibility across replay paths

Legacy animations now use one visibility predicate for authoring delivery, queued delivery, zone replay and entity scene rebuilds. It checks effective private/shared layers and the viewer's transform variables, rejects known shape/orientation mismatches, and suppresses shared playback when a visible private persistent animation owns the same tile/shape slot. Viewer visibility does not delete shared or private persistent state: a later replay can resume the animation when the source becomes visible again.

Regressions exercise a private persistent animation followed by a shared request, checkpointed zone replay, per-viewer hidden transforms and subsequent visibility restoration. Entity recovery tests cover owner/spectator precedence, hidden spectator transforms and rotation mismatch on both delivery and replay. Requests naming transformed child IDs also respect their known hidden roots. Legacy scenes without known baseline roots still use layer-based compatibility; the remaining strict source-validation requirements stay in ENG-88.

Validation passes **424 protocol/native tests**, all **3 server hello/named-location epoch tests**, no-combat compilation, Rust formatting and whitespace checks.

## Client animation slots preserve geometry and independent shapes

Legacy client animation overrides now occupy one animation-only slot per tile/plane/shape, separate from exact-ID geometry edits and shape-removal masks. The scene builder selects a matching named animation first, then a matching legacy shape animation, using the final rendered ID, shape and orientation. Animation playback cannot replace geometry, rotate a sibling or consume another shape's animation. Each slot owns one timer; replacement cancels that timer and stale callbacks cannot expire its successor.

The regression executes actual worker override conversion and scene construction for a replaced object and a co-anchored floor decoration. It verifies independent sequences, ID/orientation refusal, geometry preservation during playback and expiry, and survival of the persistent sibling. Existing entity tests cover translated scene coordinates, scene rebuilds, same-sequence replacement and despawn cleanup using the new slot contract. Animation start-time continuity across rebuilds remains tracked in ENG-88.

Validation passes all **111 client test files**, the final **2 focused animation tests** after timer cleanup, production client TypeScript and whitespace checks. Native code and wire formats are unchanged in this step.

## Local animation timelines across scene rebuilds

Explicit client animation requests now capture the 20ms client-cycle start and retain it through override conversion, all scene location shapes, worker geometry buffers and `LocAnimated.fromData`. Initial loading and both geometry refresh paths consume the same start. Rebuilding an existing request catches up to its original timeline; an explicit new request, even for the same sequence, starts again. Cache-authored random starts retain their existing behavior.

Classic catch-up skips complete loop tails, preserving frame-boundary semantics. Skeletal catch-up retains the elapsed remainder when looping instead of snapping to the loop start. Finished one-shots stay finished after rebuild. Frame durations are bounded to at least one cycle so zero-duration loops cannot hang catch-up.

Regressions carry starts through actual renderer/worker conversion and scene/buffer transfer, compare rebuilt playback to uninterrupted classic/skeletal playback across loop boundaries, verify completed one-shots and same-sequence restarts, and catch up a zero-duration loop at a billion-cycle offset. This establishes local rebuild continuity; server replay still needs stable request generations and authoritative timing to preserve a timeline across reconnects or distinguish a replay from a new request (ENG-88).

Validation passes all **111 client test files**, production client TypeScript and whitespace checks. Native code and wire formats are unchanged in this step.

## Server request clocks for replay and recovery

Each newly authored named or legacy location animation now receives a monotonic, checkpointed request identity and start tick. Delivery through pending requests, zone replay and entity rebuilds retains that identity and derives elapsed milliseconds using the world's configured tick duration. Counter exhaustion refuses before replacing persistent state. Old snapshots omit both the counter and optional message clock, preserving their encoding and compatibility until a new request is authored.

The generated wire codec carries request identity as a string, preserving the full counter range. The inbound handler, presenter and renderer forward its clock. A client remembers the start for a known slot/request across zone resets; a fresh session derives it from elapsed simulation time. A new request restarts even when its sequence is unchanged. Transient expiry uses the remaining duration. Session/entity teardown clears cached clocks; animation-only scene rebuilds preserve them.

Native regressions cover named and legacy requests in ordinary and entity scenes, checkpoint recovery, configurable tick duration, replay age, same-sequence new identities and atomic exhaustion. The Rust-pinned binary fixture reaches the actual client dispatcher; renderer tests check retained starts, fresh-session catch-up and remaining transient duration. Cadence changes across content revisions require migration under KIT-30; server downtime does not advance simulation time. Deploy matching client/server builds for the added clock wire field.

Validation passes **425 protocol/native tests**, all **3 server hello/named-location epoch tests**, all **111 client test files**, production client TypeScript, no-combat compilation, Rust formatting and whitespace checks.

## Named animation retention independent of viewer-variable history

Named private animation pruning now validates the effective source geometry without applying the viewer's current transform visibility. Delivery and interaction lookup still require visibility. A hidden transform therefore cannot cause an unrelated geometry edit to delete persistent private animation state; restoring visibility can resume the same request clock. Actual source replacement, temporary ownership changes and geometry masks retain their existing retirement rules.

The regression runs both with and without an unrelated edit while the owner is hidden, restores checkpoints, verifies that peers retain shared playback, and restores the owner's private playback with its original request clock. An identical source rewrite still retires both lifetimes. The existing animation suite checks private shape masks, exact geometry changes, temporary expiry, token replacement and logout.

This resolves the animation-retention history dependency. Remaining visibility and target-continuation policy is tracked in ENG-88.

Validation passes **426 protocol/native tests**, all **3 server hello/named-location epoch tests**, no-combat compilation, Rust formatting and whitespace checks.

## Ordinary location continuations and visibility policy

Native location capture now guards ordinary resolvable targets as well as named sources. Op, item-on-location and native location-spell paths share the captured effective geometry/route and validate the same identity during walking, queued invocation and repeated casts. Known cache or overlay geometry that is absent or ambiguous rejects capture. The initial compatibility fallback for scenes without authoritative geometry is removed by mandatory source validation below.

The optional source key extends the existing checkpoint guard without changing the serialized named-key representation. The historical `named_loc` checkpoint field and named guard debug encoding remain intact because state roots include that representation. Ordinary handler events also expose their captured `locationIdentity`.

Visibility follows current state at validation: a transient transform hide restored before validation retains identity; observing an invalid target cancels that continuation, so restoring visibility later cannot revive it. Geometry replacement followed by restoration changes the revision and invalidates the old continuation even if the final object looks identical. The native regression exercises both walking and already-queued item handlers through checkpoints, hidden/visible transitions, observed cancellation, replacement/restoration and ambiguity. It verifies that known invalid targets cannot enter the fallback and that old named checkpoint guard encoding remains stable.

Validation passes **427 protocol/native tests**, the final continuation regression with observed-hidden cancellation, all **3 server hello/named-location epoch tests**, no-combat compilation, Rust formatting and whitespace checks.

## Open acceptance requirements

[ENG-88 and its dependencies in the backlog](BACKLOG.md) remain the sole list and priority order for unfinished acceptance work. The evidence above records completed behavior without closing those broader requirements.


## Mandatory interaction source validation

Ordinary and named location ops, item use and spell clicks require an authoritative live placement before scheduling. Empty or unknown scenes cannot fall back to guessed routing. Routes use the verified effective shape and orientation. Recovery cancels old location walks, deferred handlers and repeated spell batches lacking an identity guard; it does not adopt whichever object happens to occupy the old tile. Ground-item and actor interactions retain their own validation.

`location_clicks_require_an_authoritative_source_before_scheduling` checks undeclared geometry, unknown scene mappings, wrong tiles and IDs, valid controls, unchanged inventory and no scheduled effects. The ordinary continuation regression now strips saved identity guards and verifies cancellation after recovery for both walks and queued handlers. The mapped spell regression similarly retires an unguarded batch without spending its remaining input. Synthetic routing fixtures explicitly declare their trees.

This closes the unknown-source interaction fallback. Animation compatibility for unknown geometry, custom scene mapping, transform-aware collision and resource adapter adoption remain in ENG-88.

Validation: **428 protocol/combat/world/simulator tests** and **3 server hello/epoch tests** pass, plus the strengthened unknown-scene test, no-combat compilation, Rust formatting and whitespace checks. Client behavior is unchanged by this increment.


## Animation delivery requires effective geometry

Legacy tile/shape animation delivery and replay now require a resolved live identity with matching shape and orientation. Named delivery also resolves the live source even when the scene mapping is unknown; canonical layer records alone cannot authorize playback. Retention remains separate: an absent owner mapping does not by itself delete a persistent named declaration, but that declaration cannot play until its geometry resolves.

`animations_require_resolvable_geometry_at_delivery_and_recovery` covers named/legacy and persistent/transient requests, valid controls, missing roots, ambiguous unkeyed roots and lost entity mappings across snapshots. Both queued delivery and replay reject unavailable sources. Six older fixtures now explicitly declare the objects they animate, including entity sails and independent wall/floor layers.

The legacy persistent authoring gap identified here is addressed by the source-binding contract below. Named entity baseline edits now use `commitChanges` as documented below; unnamed/template entity geometry remains part of CLI-35.

Validation: **429 protocol/combat/world/simulator tests**, **3 server hello/epoch tests**, no-combat compilation, Rust formatting and whitespace checks pass.


## Persistent legacy animation source binding

Persistent unkeyed requests now capture their source before allocating a request identity or changing saved playback. The binding stores a compact SHA-256 fingerprint of effective geometry, cache-root provenance, canonical shared/private/temporary records and ownership tokens, scene mapping and entity generation; scene templates are not duplicated in every saved request. It excludes tile-wide interaction revisions, so changing an unrelated contributor on the same tile does not end playback. Existing mutation retirement handles replacement/restoration; replay also rejects mismatched saved provenance and missing bindings. Old checkpoints remain loadable but their unbound legacy animations stay silent until explicitly reauthored.

`loc_anim_sources` persists alongside legacy requests and participates in the deterministic root only when nonempty. Geometry retirement, nonpersistent replacement, entity retirement and logout remove the corresponding bindings. Shared instance authoring uses a consistent instance mapping with no player's private layers; conflicting mappings cannot establish a source. Owner IDs are validated for all animation requests rather than allowing numeric wrapping or nonexistent private owners. Persistent missing/ambiguous/misoriented sources reject before any observable saved-state change.

`persistent_animation_sources_bind_at_authoring_and_survive_only_their_own_lifetime` covers shared/private playback, checkpoint recovery, missing old-save bindings, identical-looking geometry with a different root, replacement/restoration, changed ownership tokens, unrelated same-tile edits, explicit reauthoring and binding cleanup. Rejected source/owner cases compare the complete content state, including request counters. `shared_animation_binding_uses_canonical_instance_geometry_without_private_layers` covers private masking, shared authoring and conflicting instance mappings. Existing clock, transform visibility, independent-shape, entity lifetime and logout regressions remain part of the acceptance suite.

ENG-88 remains open for transform-aware collision, scene authoring/mapping and shared resource adoption; CLI-35 still owns live entity edit routing and independently keyed extras.

Validation: **431 protocol/combat/world/simulator tests**, **3 server hello/epoch tests**, no-combat compilation, Rust formatting and whitespace checks pass with compact persisted fingerprints.


## Appearance transforms and authored collision geometry

The client scene builder and native collision builder both derive physical geometry from the effective declared root. Cache appearance transforms may select a differently sized model or hide it; they do not implicitly resize or remove the collider. Authors change physical geometry through scoped location declarations/edits. This keeps appearance and collision separate while allowing explicit declaration-driven geometry changes.

Native interaction capture previously used `resolvedId` (the visible child) to derive approach dimensions, clipping and access masks. A rotated 1×3 solid root with an 8×7 walk-through child therefore allowed the wrong approach. Capture now routes using the effective authored `id`, matching collision and shared target adjacency. Live identity/visibility validation still rejects hidden or replaced sources.

`transformed_location_routes_use_declared_collision_geometry` covers named/ordinary op, item and native spell paths with different child dimensions/clip policy, rotated access masks, facing, snapshot recovery, hidden target cancellation and explicit geometry replacement. `location-transform-collision.test.ts` runs the actual client scene builder and transform resolver, checking movement/projectile flags for visible and hidden forms and an explicit replacement. The native regression fails on the old route (8×7, overlap allowed, no access mask) and passes with the declared geometry (1×3, solid, rotated mask).

This establishes the existing appearance-transform policy; it does not close declaration-driven collision acceptance in entity/custom scenes or ENG-88's remaining resource adoption.

Validation: **432 protocol/combat/world/simulator tests**, **3 server hello/epoch tests**, the new client collision regression, no-combat compilation, Rust formatting and whitespace checks pass. The client fixture typecheck reports **21 existing errors** and none in the new fixture; TST-24 now records the current debt.


## Canonical instance mapping and derived collision binding

Visitor records, shared instance definitions and live owned-scene geometry now feed one `canonical_instance_mapping` check. Live placement lookup, shared cache-source edit validation and overlay collision construction reject conflicting mappings instead of selecting a visitor or the first record. Entity geometry continues through its explicit entity mapping; named baseline edits now rebuild that entity scene; unnamed/template edits remain CLI-35 work.

Derived instance collision now persists a compact base/template fingerprint in `instance_collision_mappings`. Creation records it, last-visitor disposal removes it, and pre-tick preparation rebuilds missing, changed or legacy-unbound maps before movement. A populated cache is no longer trusted when its source records conflict. Direct scoped path queries also require the current fingerprint, so scripts cannot use stale cached geometry before preparation. This binds collision to scene mapping; migration when cache/type definitions change remains KIT-30.

The strengthened `instances_read_source_collision_and_restore_without_overworld_leakage` regression rejects live lookup and edits atomically under conflicting visitor records, refuses direct path queries, and prevents first-tick NPC movement even with a populated cache. It verifies recovery after agreement is restored, a changed destination base with an old saved collider, old snapshots lacking the fingerprint, conflicting shared/owned provider records, and disposal cleanup. The original implementation fails the live-lookup assertion before the fix.

Validation: **432 protocol/combat/world/simulator tests**, **3 server hello/epoch tests**, no-combat compilation, Rust formatting and whitespace checks pass.

### Resource repeat recovery

`resource_repeats_revalidate_checkpointed_named_sources` runs a real JSX `ResourceNode` against native named geometry. It verifies the first swing queues a repeat carrying the source key and identity, restores the world checkpoint, then exercises unchanged-source resumption, same-ID source replacement cancellation and rejection of legacy payloads missing identity. Rejected continuations award no items and leave no pending repeat; a fresh click on the replacement gathers successfully. This covers inexhaustible resource targets. Source-owned depletion/expiry and private/mapped resources remain under ENG-88/KIT-26.

The fixture exposed a fresh-runtime mount failure: `createDepletion` mistook a saved native tracker for a second live owner. Mount now rejects duplicate owners within the current runtime while allowing saved tracker reattachment. Native `registerTracker` rebinds expiry handling without resetting persisted nodes. `resource_depletion_rebinds_saved_deadline_and_restoration_in_a_fresh_runtime` picks an anonymous plant, restores its checkpoint into a fresh sandbox, verifies the exact saved node/deadline, and exercises expiry and a second successful pick without reward replay. Named private-location remount coverage also passes with resource declarations present.

Hidden resource depletion now delegates expiry to the native temporary-location lifetime and uses the returned token for early cleanup. `resource_depletion_rebinds_saved_deadline_and_restoration_in_a_fresh_runtime` also covers a hidden plant and a newer overlay replacing that hide before recovery: normal expiry restores the plant, while the old deadline preserves the replacement. Replacement-style resource edits and independent named/private source ownership remain open. Legacy unbound hides require explicit migration rather than an unowned clear.

Replacement-style depletion now also uses `replaceTemporary` with the saved remaining lifetime, and early cleanup supplies the returned token and shape. Expiry never emits an unconditional depleted-ID-to-live-ID shared change. The native fresh-runtime regression now covers superseded replacement overlays as well as hides; token tests cover expiry and early cleanup. Mining/woodcutting/plant transaction tests assert the temporary declaration contract. Independent named/private source selection remains open. Legacy unbound replacement records join hidden records in KIT-30's explicit migration scope.

### Private and mapped resource acceptance

Native resource-repeat acceptance now covers two players' private same-name sources in the overworld and separately mapped instances. Checkpointed replacement cancels only the affected owner's repeat; peers continue and fresh clicks recover. Mapped scenes use real terrain decoding and chunk templates. The finite-resource recovery regression now covers normal and superseded hide/replacement lifetimes in mapped worlds too.

These tests establish private inexhaustible targeting and world-scoped mapped depletion. They do not establish finite private or independent co-anchored named depletion: existing timer keys are tile-based and temporary replacements are world/shape overlays. The concrete remaining API and compositor work is recorded in [RESOURCE-NODES.md](RESOURCE-NODES.md).

### Bound named overlay projection (internal)

The shared geometry reducer now understands a named temporary record bound to an exact base source (`targetSource` provenance). It replaces/removes only that named source, retaining co-anchored named and unnamed siblings. Hidden named tombstones remain until scopes finish composing, allowing private overlays to override shared hides of the same parent. The canonical temporary-layer selection rejects absent, ambiguous, moved, wrong-ID or replaced parents before lookup, collision and zone replay consume them. Only base declarations can be bound; overlay-on-overlay parent chains are not an authoring contract.

Shared named declarations now receive persisted monotonic `sourceToken` values on both named transactions and legacy ID-based edits. Identical rewrites, remove/recreate and change/restore cannot revive old bindings. Counter exhaustion fails before geometry, revisions or state publish; legacy checkpoints default the counter to zero, and the deterministic root includes it when nonzero.

`bound_named_overlay_records_share_lookup_collision_and_replay_selection` loads internal bound-record fixtures through checkpoints, verifies owner/peer lookup, sibling collision, full source-footprint removal and keyed replay, then reauthors identical source geometry and checks all projections retire the stale overlay. It covers shared/private overlays and a private replacement over a shared hide. Reducer tests cover shared and temporary parents. `named_source_tokens_survive_recovery_and_never_repeat_on_reauthoring` covers token persistence, identical writes, restoration, recreation and atomic exhaustion.

This is internal projection support, not a public authoring API. Remaining: atomic source-selected temporary write/cleanup validation and receipts, animation-source ownership integration, client acceptance through actual rendering, and resource timer keys scoped by source and owner. Finite private/named resource support remains open under ENG-88/KIT-26.

### Source-selected temporary authoring and animation ownership

`locs.replaceTemporary` and `locs.removeTemporary` now accept `targetSourceKey` to select an existing named base in an explicit world/owner scope. This is mutually exclusive with `sourceKey` (which declares an addition). ID, tile, plane, orientation, lifetime, owner and unique source resolution are validated before changing geometry or consuming an ownership token. Orientation inherits from the selected base. The internal provenance field cannot be supplied by callers. Same-scope writes supersede the prior overlay while retaining the base and siblings. Source reauthoring invalidates the old overlay.

Cleanup supplies the receipt's token and source key; stale tokens and ambiguous name-only cleanup do nothing. Base temporary declarations and their overlays remain separate records, so clearing an overlay restores its base. Expiry and checkpoint recovery use the same ownership.

```ts
const change = host.locs.removeTemporary(
  { worldViewId, ownerPlayerId: player.id }, resourceId, tile, level,
  { targetSourceKey: 'garden.reed', lifetimeTicks: 8 },
);
host.locs.clearTemporary(change.scope, change.oldId, change.tile, change.level,
  change.oldShape, change.token, change.sourceKey);
```

Named animations now bind to the effective valid overlay in the requesting scope. A shared animation cannot borrow a same-ID private overlay; it remains available to peers and resumes for the owner when the overlay clears. Overlay-bound animations retire with that overlay, while unrelated named and legacy animation slots are preserved.

Native `source_selected_temporary_writes_and_cleanup_preserve_named_bases` covers shared/temporary bases, shared/private scopes, inherited orientation, stale cleanup, checkpoints, expiry, base reauthoring and atomic invalid-write rejection. `named_overlay_animations_bind_to_effective_owner_and_preserve_siblings` covers shared/private delivery, same-ID overlay identity, sibling retention, checkpoint replay and cleanup. Source/owner-scoped resource timers remain open.


### Named overlays through client scene rebuilds

`named-overlay-rendering.test.ts` sends canonical base/shared/private replay through the actual renderer handlers and worker projection, then builds overworld and instance scenes. It checks render extraction, picking identities and movement/projectile collision for replacements, hides, restoration, private replacement over a shared hide and private hide over a shared replacement. Rotated rectangular bases lose their full footprint while independent named and cache contributors remain. Repeated zone resets and scene rebuilds retain exactly the final sources, including punctuation and Unicode in source names.

The fixture uses model-free scene construction; it does not claim GPU or asset appearance coverage. The full client suite passes all 113 discovered files. Client fixture typechecking still has the 21 existing errors tracked in TST-24; this regression adds none. Finite private/named resource adoption still requires source/owner-scoped timers under ENG-88/KIT-26.


### Shared finite named resource adoption

Shared depletion now keys named nodes by an unambiguous JSON tuple of world, plane, tile and source key; unnamed nodes keep their legacy persisted keys. `ResourceNode` checks that same key before attempting another reward. Temporary hide/replacement writes select the named base with `targetSourceKey`, and early cleanup passes both receipt token and source key. Names validate the native 256-byte UTF-8 limit before writing timers.

Runic tests cover independently harvesting co-anchored sources, duplicate suppression, staggered expiry, reharvest, newer overlay retention and owned unmount cleanup for both hides and replacements. Native `resource_depletion_rebinds_saved_deadline_and_restoration_in_a_fresh_runtime` now exercises named and unnamed sources across overworld/mapped instances and normal/superseded hide/replacement cases. It verifies preserved siblings, saved deadlines, fresh-runtime expiry and no repeated rewards.

Finite private nodes remain open: owner lifetime must survive appropriate recovery without transferring depletion through reused player IDs. Source reauthoring policy also remains explicit follow-up: named timers currently retain the logical name's cooldown until expiry, while native overlays bind to a particular base lifetime.


### Per-player finite depletion and logical resource cooldowns

`ResourceNodeDefinition.depletionScope` selects `world` (default) or `player`. Private requests capture the native `player.sessionIdentity` together with the player ID; timer keys include that ownership, temporary overlays use the owner scope, and transaction/presentation/cleanup checks reject a retired session. Native session generations are checkpointed and included in deterministic roots. Full logout advances the generation before ID reuse; exhaustion fails closed. They do not change on death or scene transfers. This matches the existing lifetime of private location geometry.

A named resource's cooldown belongs to its logical world/plane/tile/name, plus session for private depletion. Reauthoring the same source does not reset the timer. Its old visual overlay retires with the authored base, but another reward remains unavailable until the original deadline. A new source key denotes a new resource.

`finite_private_resources_preserve_owner_sessions_across_recovery_and_id_reuse` exercises shared and private named bases, hide/replacement depletion, independent players, overworld/shared mapped instances, fresh-runtime recovery, reauthoring, logout/ID reuse and old expiry preserving the new occupant's overlay. `player_session_identity_survives_scene_changes_and_rejects_exhaustion` covers stable ownership across view changes and saturation through recovery and ID reuse. Runic tests cover unnamed/named private timer keys, captured-request immutability, stale prepared plans and early cleanup refusing recycled owners.

Finite resource ownership is implemented. ENG-88 remains open for declaration-driven collision and authoring acceptance in entity/custom scenes alongside CLI-35.


### Entity-extra appearance and collision acceptance

`entity_appearance_transforms_preserve_declared_collision_through_recovery_and_replacement` verifies two riders with opposite visible/hidden varp states. Live lookup resolves the appearance per viewer or rejects the hidden target, while movement/projectile collision continues to use the authored 3×1 root. The appearance child deliberately has a larger 7×8 nonblocking definition. Explicitly replacing the declared root selects the child collider and removes the previous footprint; restoring the root restores its collider. Every phase checkpoints and restores, with both rotations and entity base planes 0/1.

The expanded `world-entity-extra-collision.test.ts` executes the actual worker injection and scene builder alongside the real transform resolver. It verifies the matching root/child/root rebuild sequence, full footprint, movement/projectile flags and isolation from the other plane for visible/hidden appearances. This is model-free collision acceptance, not GPU appearance verification. Both focused tests pass; client fixture typechecking retains only the 21 existing TST-24 errors.

The remaining entity generalization work is independently keyed extras and shared/private live edit routing/replay with matching dynamic collision. This acceptance establishes the appearance-transform policy; it does not claim those mutation paths already work.


### Renderer slot identity versus authored interaction identity

The connected entity-source audit exposed an ordinary-spawn defect: worker injection used the renderer's storage key as the scene source key, then picking forwarded that storage key to the server. Named interaction lookup expects the authored name, while unnamed spawns must omit a source key entirely. Earlier rendering tests expected the storage key and menu tests supplied authored names directly, so neither isolated test exposed the mismatch.

`SceneBuilder` now retains an explicit mapping from renderer slot keys to authored interaction names. Scene slots remain independent, but the worker translates picking metadata before transfer, and animation lookup resolves the authored name through the same mapping. Clearing spawns clears these aliases on rebuild.

The expanded `named-overlay-rendering.test.ts` connects canonical replay, actual worker injection, scene construction, picking, menu dispatch and binary upstream decoding. It verifies Unicode names and unnamed spawns across hide/replacement/reset/rebuild cases in overworld and instance scenes, plus named animation selection without borrowing a sibling's animation. All 113 client test files and production client TypeScript pass; the 21 existing fixture TypeScript errors remain under TST-24. Entity extra source keys and live edit routing remain tracked by ENG-88/CLI-35.


### Named entity extra declarations

`WorldEntitySpec.locs[].sourceKey` now names an extra within its entity view and deck-relative plane. Names are 1–256 UTF-16 units with no NUL; duplicate names and conflicts with other shared/temporary declarations reject before geometry or generation changes. Temporary additions cannot claim an entity extra's name; `commitChanges` edits that existing source. Native scene reads retain each extra's authored provenance and name rather than flattening it into an anonymous cache placement. Unkeyed ambiguous-ID reads still reject.

The rebuild wire record carries the optional key through the actual inbound subscription, presenter, entity coordinate translation, worker injection and scene picking. Named walls retain independent slots and collision when one sibling is omitted from a replacement build. This wire change requires matching client/server builds. Unnamed checkpoint records still deserialize, and their Debug encoding remains unchanged because it participates in native deterministic roots.

`named_entity_extras_preserve_independent_lookup_rebuild_and_recovery` verifies co-anchored same-ID sources, distinct identities, an actual named click reaching the shared resource handler, checkpoint stability, owner/rider/observer rebuilds, separate entity views, atomic invalid-write rejection, name conflicts in both directions and whole-entity replacement retiring previous lifetimes. Protocol coverage pins the named rebuild bytes and legacy unnamed encoding. Client observer/animation-worker/extra-collision tests exercise the forwarding and picking paths.

Replacing a whole entity starts a fresh lifetime for every extra. Source-specific baseline edits are supported below. Source-selected temporary overlays now use the per-viewer scene projection below; unnamed/template edits remain ENG-88/CLI-35 work.


### Named entity animation ownership

Named animation source capture now includes entity extra declarations and their entity generation. Shared authoring and retention validate canonical geometry without borrowing a viewer's transform state; actual delivery still resolves geometry and visibility for each owner, rider or observer. Private requests override shared playback only for their owner. Whole-entity replacement retires the captured source lifetime.

`named_entity_animations_bind_sources_and_replay_for_owners_riders_and_observers` verifies co-anchored sources with independent rotations/sequences, shared/private precedence, hidden observers, invalid-name/orientation refusal without state changes, checkpoint replay with original request clocks, reappearance and replacement retirement. The expanded client `world-entity-loc-animation.test.ts` feeds actual named animation handling through entity coordinate conversion, worker override projection and extra injection, checking independent sequences and replay start cycles.

This closes the animation-binding gap found while tracing per-source mutation. Source-bound temporary extras now replay through entity snapshots. Broader shared/private entity geometry remains under ENG-88/CLI-35; ordinary zone geometry packets still lack an explicit scene destination.


### Atomic edits to named entity extras

`locs.commitChanges` selects an existing entity extra by `worldViewId`, deck-relative `level` and `sourceKey`. A nonzero `oldId` must match its current ID and old tile; a supplied `oldRotation` must match too. `oldId: 0` upserts that named source. `newId: 0` removes it. Replacement inherits shape/rotation unless supplied, and validates deck coordinates and planes before publication. After removal, the name remains reserved to the entity until whole-entity replacement, so an upsert restores an extra rather than creating an ordinary zone spawn. Previously undeclared names in an existing entity view now create an entity extra in the same transaction. Names already held by legacy zone declarations retain their existing path; those declarations still need scene-aware routing.

All leaves and state preconditions validate against the original state. Invalid mixed batches consume no source token or state write. Successful edits advance only the selected source lifetime, including same-geometry replacements, and checkpointed tombstones prevent remove/re-add from reviving captured interactions. Entity generation and untouched siblings remain stable.

Native extra collision is rebuilt synchronously. Owners, riders and visible observers receive a `RebuildWorldentity` for the explicit entity view, followed by surviving animations with their original clocks. This uses the existing client entity rebuild path; it does not send ordinary zone geometry packets for the edited extras. Source-selected shared/private temporary extras now use the projection below; unnamed additions and unnamed/template edits still need their own routing.

`named_entity_source_commits_are_atomic_and_preserve_siblings` covers stale/duplicate/invalid-geometry batch rejection, atomic world state, source reauthoring, immediate authoritative collision flags, sibling collision/identity/animation preservation, owner/rider/observer delivery, removal, checkpointed tombstones and re-addition. Existing client entity worker/picking/collision regressions cover this rebuild message's rendering path.


### Independent named interaction histories

A connected resource regression found a gap beyond animation ownership: live interaction hashes still included tile-wide shared/personal revisions. Source-selected depletion correctly preserved sibling geometry but cancelled the sibling's queued work. Named source identities now use checkpointed `(world, owner, plane, name)` histories plus their effective provenance. Source-selected commits and temporary writes/cleanup advance only that name. Tile revisions continue ordering geometry/replay and guarding unnamed targets. Unselected shape/tile edits conservatively advance the named sources at the affected original/current anchors.

Histories persist through temporary removal/expiry and restoration, so returning to identical base geometry cannot revive an old interaction. Private mutations do not change peers' identities; player-owned histories retire on logout. Saturated source histories fail closed independently. These changes revise named interaction hash encoding: a continuation saved by the previous build must be reselected after deployment; new-build checkpoints retain identity.

`source_selected_temporary_writes_and_cleanup_preserve_named_bases` now compares sibling identities through shared/private overlays, shared/temporary parents, ownership-checked cleanup, checkpoint recovery and expiry. `resource_repeats_revalidate_checkpointed_named_sources` proves an actual queued resource repeat survives same-ID sibling replacement/depletion/expiry, while changing and restoring its own source cancels the old repeat. `named_interaction_histories_are_scoped_and_fail_closed_after_recovery` covers overworld/mapped scenes, unselected shape removal/restoration and independently saturated histories.

This closes a prerequisite for source-selected entity overlays. The projection below implements their shared/private geometry; broader scene edits remain under ENG-88/CLI-35.


### Source-bound entity depletion and private projection

`locs.replaceTemporary`/`removeTemporary` now accept `targetSourceKey` for a named entity extra. Its canonical parent includes the entity generation, per-source revision and authored deck geometry. ID/tile/orientation/lifetime validation precedes writes; receipt-scoped cleanup cannot clear a superseding overlay. Reauthoring the base invalidates old overlays even when geometry is unchanged.

Live lookup and entity scene snapshots use the same reducer. Shared overlays compose before viewer-owned overlays, so an owner may show a replacement while peers see a shared hide. Unrelated extras and their identities remain intact, including below-deck geometry. Collision derives from these composed extras on the final deck plane, retains static template/bridge contributors, and updates immediately. Checkpoints retain scoped collision and pending scene invalidations.

End-of-tick replay coalesces temporary edits into an explicit `RebuildWorldentity` per affected viewer. Private writes rebuild only their owner; shared writes reach owners, riders and spectators. Boarding and newly visible entity snapshots use the same projection. Bound extra changes never emit main-scene location packets. Authoritative client snapshots clear old animation requests/clocks/timers, then surviving native requests replay their original clocks; internal renderer reloads preserve those requests. This prevents hide/restore or same-ID reauthoring from reviving retired animations.

Native acceptance:

- `entity_source_overlays_compose_private_collision_replay_and_recovery`: shared/private hide/replacement, private-over-shared precedence, immediate collision, preserved siblings, owner/rider/observer scene delivery, no ordinary zone packets, checkpointed dirty replay, superseding receipts, expiry, base reauthoring and atomic rejection.
- `declarative_entity_resources_deplete_and_recover_in_a_fresh_runtime`: actual JSX resource clicks, one reward, shared/private hide/replacement, sibling identity preservation and restoration after loading/reattaching a fresh content runtime.
- Expanded `entity_template_collision_composes_deck_extras_bridges_and_legacy_movement`: bound hide/clear across real decoded bridge/template geometry and checkpoint recovery.

Client acceptance traces the actual server subscription and presenter reset flag, then worker construction after a server reset plus surviving named animation replay. It verifies retired animation does not return on restored geometry, the sibling clock survives, and internal renderer reloads still preserve active requests.

Remaining: unnamed additions, legacy zone declarations and unnamed/template shared/private geometry need scene-aware routing and matching collision/replay acceptance. This is not yet a blanket guarantee for ordinary zone edit APIs inside entity scenes.


### Adding named extras to a live entity

A `locs.commitChanges` leaf with a previously undeclared `sourceKey`, `oldId: 0`, and an existing entity `worldViewId` now adds to that entity's extra list. The new tile/plane use deck coordinates; the entity's base plane and bounds are validated before publishing the entire geometry/state transaction. ID, shape and rotation use the same validation as existing extra edits. Names are independent per entity view and plane. A name held by any temporary declaration is rejected instead of transferring ownership.

New additions immediately update collision and reach owners/riders/observers in `RebuildWorldentity`; they never become ordinary zone roots. They preserve entity generation and sibling lifetimes, can be selected for resource depletion, and persist through checkpoints. Whole-entity replacement owns the complete extra list and removes additions omitted from its new declaration. Existing legacy zone roots are not silently migrated or reinterpreted; broader scene routing remains open.

`new_named_entity_sources_are_atomic_scene_additions` verifies co-anchored sources, repeated names on separate planes, nonzero base planes, atomic world state, invalid/duplicate/stale/conflicting-name refusal, token exhaustion, immediate collision, checkpointed identity/replay, observer delivery, bound cleanup and complete-list replacement. The fresh-runtime resource regression now also creates its private hidden resource after the entity spawns through `commitChanges`, then exercises real gathering and recovery.


### Named temporary additions in entity scenes

`locs.replaceTemporary` with `oldId: 0` and `sourceKey` now creates an extra when its world view belongs to an entity. It validates deck bounds/plane, owner, orientation and lifetime before replacing any previous declaration. A private addition is visible only in that player's entity scene; separate private owners may use the same name. This also works on a plane with no baseline extras.

An internal generation marker binds the addition to the current entity lifetime and cannot be supplied by callers. Lookup, named animation ownership, collision and scene projection filter stale generation records. Whole-entity replacement/removal retires these additions and their source-selected overlays; replacement may deliberately reuse the name in its new baseline. Checkpointed receipts cannot clear a new addition in a reused view. Legacy unmarked zone declarations retain their prior path until reauthored.

The existing source reducer composes temporary additions and their bound depletion overlays. Scoped collision changes immediately; end-of-tick replay sends only explicit entity rebuilds to affected viewers. Expiry and receipt-scoped cleanup restore the remaining geometry. Baseline extra declarations remain unchanged.

`named_temporary_entity_additions_own_scoped_scenes_and_entity_lifetimes` verifies shared/private visibility, independent private owners, collision before and after recovery, source-bound replacement/cleanup, animation replay, atomic invalid geometry/owner/lifetime refusal, expiry, superseding receipts, stale recovered records, whole-entity replacement, name reuse and view reuse. `declarative_entity_resources_deplete_and_recover_in_a_fresh_runtime` additionally exercises real private resource depletion over a shared temporary entity base and restores it after loading a fresh content runtime.

## Unnamed entity edits: implementation constraint

Source inspection after the named-addition work confirms that unnamed temporary writes cannot safely adopt the extra-only projection unchanged. In `locations.rs::compose_sources`, an unnamed temporary record masks both the old and new shape at its tile and removes matching non-root placements before inserting its result. A named addition instead appends an independent source. Thus `oldId: 0` alone does not establish independent-addition semantics for the existing unnamed API.

`entities.rs::visible_extras` starts from entity extras, not decoded template locations. Its collision counterpart compares `deck_collision` with different extra sets while retaining the template contribution. Merely stamping unnamed records with `entityGeneration` and suppressing zone packets would therefore project only part of the shape-layer mutation: a template location could remain visible or blocking after lookup considers it masked. The ordinary temporary writer also currently copies the generation marker only for named records.

ENG-88/CLI-35 acceptance must exercise a decoded template location and an extra at the same anchor/shape, then an unnamed shared and private write, cleanup and expiry. Compare canonical lookup, worker geometry/picking and native collision for the owner, rider and observer. The implementation must carry template suppression as well as resulting placements to the explicit destination scene, with the same composition rules on both sides. An empty-template addition test alone cannot establish this contract. These are implementation constraints for the existing backlog items, not additional completed coverage.

## Below-deck named location planes

Named persistent edits, temporary additions and source-bound temporary overlays preserve signed deck-relative levels. Validation uses `level + basePlane` to check the physical scene plane; it does not reject a valid hold at level `-1` or silently store it at level `0`. Receipt cleanup selects the same authored level. Entity collision reads also preserve relative levels, while ordinary instances retain their absolute cache-plane convention. Unnamed zone mutation routing remains under ENG-88/CLI-35.

`temporary_entity_locations_preserve_below_deck_planes` covers shared/private additions at a negative level, owner/observer rebuilds, collision isolation from the deck above, source-bound hiding, checkpointed expiry, receipt cleanup and atomic invalid-plane rejection. It also creates and removes a persistent named extra below deck and temporarily hides/restores it. The regression exposed the independent collision-reader clamp after the temporary write validation was corrected.

## Entity template snapshot transport

`RebuildWorldentity.templateLocChanges` carries a complete list of template overrides in deck coordinates and relative planes. The client forwards it through the presenter, translates both source and destination anchors into worker coordinates, and combines it with that entity's animation overrides without mutating animation ownership or ordinary-world maps. Worker recovery and animation-driven rebuilds retain the snapshot; a new snapshot with no edits restores the template. Overrides use the existing worker ID/shape/rotation selectors and are applied during template decoding, before bridge collision projection. Injected extras keep their separate path.

`world-entity-template-overrides.test.ts` connects the actual entity loader, worker override installation, decoded rotated cache template, picking and collision. It checks hide, shape-mask, selector mismatch, move/rotation, replacement and restoration on ordinary and bridge templates, including an independently injected sibling and another entity. The observer test covers binary decoding and presenter forwarding; the pending-load test verifies retry retention and replacement clearing. Native wire fixtures pin the new signed-plane field. Deploy matching client/server builds.

Shared cache-root edits now populate this transport through the native implementation below. Private/temporary template composition, unnamed additions and legacy spawn projection remain part of ENG-88/CLI-35; the transport alone does not establish those paths.

## Shared entity template edits

`locs.commitChanges` and `locs.emitChange` now resolve template roots through the entity's anchored mapping and signed relative plane. A shared hide, replacement, move or rotation publishes explicit template overrides to owners, riders and observers. Invalid destinations and ambiguous cache/extra sources are rejected before publishing geometry or state. Legacy emission also rejects a second alias claiming an existing cache root. Whole-entity replacement/removal retires edits to its old template.

Derived collision version 5 rebuilds older checkpoints before movement, including version-4 saves that retained entity edits without mapped collision. Native overlay construction reads mapped template placements, converts their planes into the entity frame, and projects bridge collision using the physical base plane. The final deck patch applies template changes before reasserting effective extra collision, so hiding a template footprint cannot erase a surviving extra's collision bits. Entity views no longer enter ordinary zone synchronization: those packets have no destination view and cannot safely represent an entity scene. Unsupported legacy spawn/private/temporary projection remains tracked by ENG-88/CLI-35 rather than leaking into the overworld.

The expanded `entity_template_collision_composes_deck_extras_bridges_and_legacy_movement` uses decoded rotated templates with and without bridges. It verifies atomic ambiguous/out-of-scene rejection, shared hide/restoration and move/rotation, overlapping extra collision, owner/rider/observer snapshots without zone geometry, restored checkpoints with stale zone metadata, observer reattachment, below-deck cache edits, and entity replacement/removal retiring old template edits. Client template override tests independently exercise the corresponding decoded worker geometry, picking and bridge footprint. Full shared/private layer composition and the remaining resource/interaction acceptance still govern backlog closure.

## Private exact entity template edits

`locs.sendChangeToPlayer` now resolves an entity cache target to its authored root, even when addressed through a visible replacement ID at a moved tile. The saved private declaration stores that root separately from its requested destination, so later shared restoration cannot orphan it. Invalid or ambiguous roots reject before state publication. Shared and private source/destination components drive the same lookup and collision reducer used to produce per-viewer template snapshots. A stale private component cannot suppress valid private geometry elsewhere.

Only the affected viewer rebuilds after a private write; shared changes rebuild every viewer using their own effective template. Explicit destinations participate in interaction revisions, animation retirement and collision composition. Entity replacement/removal retires its private exact declarations. Collision version 6 rebuilds older saved projections with private destination edges before movement.

The decoded template regression now covers replacement-ID chaining at a moved tile, stable authored-root storage, private destinations surviving shared restoration, version-5 collision migration, owner/peer lookup and collision, isolated owner snapshots, checkpointed scene replay, stale unrelated private records, atomic invalid-target rejection, private hide/restoration and entity-lifetime cleanup. This completes the private exact cache-root path; temporary shape layers, unnamed additions and legacy spawn projection remain under ENG-88/CLI-35.


## Unnamed temporary entity lifetime and planes

Unnamed temporary shape layers now validate entity-relative geometry, IDs, orientation, lifetime and live private ownership before publishing state, using the same bounds as named additions. Signed below-deck planes survive storage, lookup, collision and token-checked cleanup. Every new temporary entity declaration carries its entity generation; replacing/removing that entity retires both the record and its legacy collision-store entry. The generation marker does not turn an unnamed shape mask into a named extra.

`unnamed_entity_temporary_layers_own_signed_planes_and_entity_lifetimes` covers shared/private native collision, below-deck lookup, rejected writes without content mutation, checkpoint recovery, expiry, stale cleanup tokens and entity replacement. This is a prerequisite for temporary template projection, not evidence of client replay: unnamed shape additions/replacements still need authoritative scene projection and worker/native bridge acceptance. Existing unbound records still require the KIT-30 migration policy; their original plane cannot be recovered from a previously clamped value.


## Composed temporary entity snapshots

Entity template snapshots now compose shared changes, ordered shared/private temporary shape layers and private exact edits through the same reducer used by native lookup/collision. Cache roots are hidden or replaced explicitly; final unnamed placements are encoded as oldId 0 with shape/orientation and installed through the worker's pre-bridge spawn path. Already-composed spawns bypass cache-root overrides, so a same-ID replacement cannot hide itself. Worker reuse clears expired/absent spawns, and renderer slot keys remain distinct from authored interaction identities.

Temporary writes, clearing and expiry now dirty the destination entity scene instead of ordinary zones. Generic shape masks also compose into entity extras, removing their geometry and collision together; collision version 7 rebuilds older saved projections. Named extra additions retain their post-bridge semantics, while generic template replacements use template bridge collision.

Native decoded-template acceptance covers shared/private same-ID replacements, owner/rider/spectator snapshots, overlapping extras, rotated footprints, bridges, checkpoint replay, cleanup and version-6 migration of masked extras. The below-deck temporary test covers signed snapshot planes and expiry restoration. The actual worker regression covers same-ID replacement, picking, bridge collision and clearing spawns on worker reuse. Unnamed authored-extra mutations, legacy declarations and the remaining op/item/spell/resource acceptance paths still keep ENG-88/CLI-35 open.


## Exact unnamed authored-extra edits

Exact shared commits, legacy `emitChange`, and per-player changes now resolve a unique authored unnamed extra as well as a cache root. Named extras require their source selector; cache/extra coincidences and duplicate unnamed roots reject before any state or collision publication. Shared/private records stay bound to the original authored extra through replacement IDs, movement, hide and restoration, and entity replacement retires them.

Extra-root edits compose into the post-bridge extra list and collision. They are excluded from template edits and pre-bridge collision, preserving source semantics and preventing duplicate geometry. Named sibling commits recompose outstanding unnamed edits. Collision version 8 rebuilds old saved projections before movement.

`unnamed_entity_extras_compose_exact_shared_and_private_edits` covers shared movement/rotation, owner-only private snapshots, private destinations surviving shared restoration, overlapping named siblings, below-deck planes, checkpoint replay/migration, changed identity after restoration, atomic batch refusal, duplicate sources, entity replacement and legacy writes. The decoded-template regression separately rejects a coincident cache/unnamed-extra source for both shared and private writes. Remaining ENG-88/CLI-35 scope includes legacy declaration projection and the full interaction/resource/animation acceptance matrix.


## Legacy private shape declarations

`spawnForPlayer` now validates entity IDs, shapes, rotations and signed scene bounds before publishing. Its shape layers mask both cache roots and authored extras. Final private spawns remain pre-bridge template geometry; masked extras disappear from the post-bridge extra list and collision. Exact replacement chains resolve a private spawn's own base, including when its ID/anchor coincides with an authored extra. Root classification includes the owner, so the same key can remain a shared extra edit and a private spawn edit without crossing projection paths.

Entity replacement/removal now retires all private declarations in its view, including shape masks and explicit oldId-zero spawns. Collision version 9 rebuilds saved private masks before movement. `private_entity_shape_declarations_mask_extras_and_keep_spawn_ownership` covers owner/peer isolation, moved shared roots, named siblings, exact private replacement/hide/restoration, signed planes, atomic malformed-write rejection, checkpoint migration, shape supersession and entity reuse.

Legacy shared/named declaration projection remains open. Its acceptance must also check explicit oldId-zero spawn occupancy against the complete composed scene, source-bound animation replay, and op/item/spell/resource guards across every declaration path; a valid empty-tile spawn alone does not establish that contract.


## Private exact-write preflight and explicit-spawn occupancy

Private exact writes now preflight the proposed record through the same connected-component reducer as lookup, preserving the persisted ordering of shape and exact layers. The preflight includes cache roots, authored extras, moved shared roots, temporary layers and other private records. Missing/ambiguous sources and occupied oldId-zero spawns reject before records, revisions, animation retirement, collision or replay are changed. No temporary world-state mutation or rollback is needed.

Rewriting an existing explicit spawn excludes its prior record during validation. Deleting it removes the record instead of retaining an oldId-zero/newId-zero tombstone; deletion remains possible when a later shared declaration has invalidated the private spawn. Collision version 10 retires these no-op tombstones from older checkpoints before movement.

`private_explicit_spawns_validate_composed_occupancy_before_publication` covers ordinary worlds and deck/below-deck entity scenes, moved occupancy, viewer-specific masks, peer isolation, rewrite/recovery, named declarations, invalidated-spawn cleanup and checkpoint migration. Replay fixtures now provide real authored sources. The stale-layer regression injects historical state directly, and the root-chain regression verifies that one hidden root does not make an otherwise occupied tile available. Shared/named legacy projection and cross-path interaction/resource/animation acceptance remain open.


## Named legacy declaration projection

Composed template spawns now carry optional authored `sourceKey` through `WorldLocChange`, its generated binary codec, entity snapshots and worker spawn installation. Named shared/temporary zone declarations from older checkpoints therefore retain source-selected lookup and picking instead of disappearing from the entity snapshot. Coincident same-ID declarations remain independent renderer slots with separate authored interaction names. Existing source-bound temporary overlays compose before projection.

Legacy shared `emitChange` spawns validate entity IDs, relative planes, bounds and orientation before publication. Anonymous shared commits now accept valid below-deck planes. Whole entity replacement/removal retires every shared, private and temporary declaration in that view, including older declarations without generation markers; partial named-extra edits preserve their lifetime.

`legacy_named_entity_declarations_project_sources_and_retire_with_the_scene` restores old named shared and temporary records, verifies owner/rider snapshots and collision, moves one coincident source, privately hides another, exercises legacy anonymous writes, rejects malformed geometry atomically and verifies complete retirement on view replacement. The wire fixture includes a Unicode named template spawn; observer tests pass it through binary decoding and the presenter. The real worker test verifies two same-ID/same-tile names, bridge collision and independent picking identities. It also installs distinct named animation overrides through the actual worker and checks each resulting `LocEntity` sequence, replay start cycle and deterministic start policy on ordinary and bridge planes. Reusing the worker for an unedited scene restores the cache animation without inheriting either named override. This proves client installation and isolation. The native regression additionally verifies shared/private animation precedence for owners, riders and spectators on deck and below-deck planes, stable local identity after pose movement, checkpoint replay retaining request IDs while advancing elapsed time, source-move retirement, private-hide suppression and shared-clock restoration, and complete animation retirement on base-plane replacement. These checks cover historical shared and temporary named declarations; they do not establish the remaining unnamed interaction/resource paths.

This extends the wire schema: deploy matching client/server builds. The remaining ENG-88/CLI-35 gate is cross-path interaction/resource/animation acceptance, including pose/base-plane changes and recovery; passing geometry projection alone does not close it.

## Unnamed entity interaction and below-deck movement acceptance

The click/item/spell matrix exposed two runtime gaps. Path search, player step checks, NPC steps and projectile line of sight clamped relative plane -1 to cache plane 0 before reading collision. These paths now preserve the requested plane and let `CollisionWorld` apply the scene's convention; ordinary world/instance cache normalization remains at that boundary. Queued location approaches also checked only scene and plane before movement, allowing a step toward an invalidated source before cancellation. The pre-movement hook now verifies effective location identity before consuming a path step.

`unnamed_entity_interactions_revalidate_effective_sources_after_recovery` covers five unnamed declaration paths (authored extra, legacy shared spawn, temporary spawn, private shape spawn and private exact spawn), click/item/spell execution, deck and below-deck planes, then checkpoint restoration and owner-specific hiding/removal. It requires real successful approach/execution, cancellation before further movement, no further inventory reward or charge, and retirement of pending interaction/spell state. Private declarations are removed through their own layer because they take precedence over temporary masks.

`routing_steps_and_projectiles_use_entity_relative_planes` verifies waypoint and per-tile routes, player/NPC steps and projectile clearance against different deck/below-deck collision, an intervening blocker, and ordinary-world compatibility. Decoded-template mutations, resource continuation acceptance and same-geometry replacement/re-authoring remain part of the ENG-88/CLI-35 gate; this matrix does not close those items.

Validation: all 460 native/protocol tests and all 3 server hello/epoch tests pass, along with no-combat compilation, Rust formatting and whitespace checks. No client production code changed in this slice.

## Template interactions and signed resource locations

The unnamed interaction matrix now covers eight paths: authored extras, legacy shared spawns, temporary spawns, private shape/exact spawns, decoded templates, and shared/private template replacements. Its 48 cases exercise real click/item/spell approach, execution and checkpoint invalidation on deck and below-deck planes. A shared setup helper builds real cache bytes for template cases.

Resource acceptance found two nonnegative-plane validators in the shared kit. Gathering target capture and depletion preparation now use the same signed native-coordinate validation; live source lookup still validates the actual scene and plane. All native fixture packs were rebuilt from source; the named resource and door bundles changed. Unit coverage verifies signed-plane depletion keys, expiry and cleanup.

`unnamed_entity_resource_repeats_revalidate_restored_sources` covers all eight paths on both planes: unchanged checkpoints resume rewards, while a private hide/remove and identical-geometry restoration changes identity and cancels stale queued work. `unnamed_entity_resource_depletion_recovers_on_relative_planes` covers depletion/replacement, hiding, expiry and fresh-runtime recovery for the five non-private declaration paths.

Private declarations exposed ENG-92: temporary depletion is composed below the private base, so a reward may commit while the original resource remains live. `unnamed_entity_resource_depletion_composes_with_private_declarations` is explicitly ignored with that issue ID and retains the failing acceptance matrix; it is not passing evidence. ENG-92 is P1 and takes precedence over further P2 acceptance. ENG-88/CLI-35 remain open, including private depletion, scene replacement/replay and the remaining cross-path acceptance.

Validation: 462 native/protocol tests pass with the ENG-92 regression explicitly ignored; all 3 server hello/epoch tests, 25 Runic files and 63 content files pass. Kit typechecking fails on two missing protocol encoding globals, reproduced from pristine HEAD sources and recorded as TST-26. Formatting and whitespace checks pass.

## ENG-92: transactional depletion publication

Depletion geometry is authoritative state, so it now commits with its timer inside the reward transaction instead of being a best-effort postcommit effect. Resource execution revalidates its original source after timer writes and before geometry publication, then checks the effective hide/replacement before accepting the reward. Missing receipts and rejected or ineffective geometry cause reward compensation. Rollback clears only its owned temporary receipt and timer; it attempts both cleanup steps even if one throws and retains failed geometry cleanup for retry. Postcommit only attaches lifecycle cleanup after success.

The native compensation matrix covers private shape/exact spawns and private template replacements on deck and below-deck planes, retry and checkpoint restoration: ineffective depletion preserves the source and inventory, removes its overlay, and removes its timer before expiry. Private template hiding already composes correctly and has a separate passing fresh-runtime recovery test. Unit fixtures now model temporary visibility instead of returning every queried ID regardless of depletion; tests cover geometry-write rejection with successful retry and partial cleanup failures.

This addresses ENG-92's incorrect reward publication, but does not complete private resource support. The ignored full-support matrix remains: private shape/exact sources and private template replacements must gain owner-aware source-bound depletion rather than continuing to reject. ENG-92 remains P1/in progress.

Validation: 464 native/protocol tests passed before the final cleanup-hardening change; the final focused depletion suite passes (3 tests, the full-support ENG-92 case ignored). All 3 server tests, 25 Runic files, 63 content files and Runic test typechecking pass. Kit typechecking reports only the two known TST-26 encoding-global errors. Formatting and whitespace checks pass.

## ENG-92: private entity source binding

`TemporaryLocOptions.targetPrivateIdentity` binds an unnamed private declaration to its current live identity in an explicit owner scope. The native API validates that identity and scope before publication, captures the private source provenance and appropriate extra/template projection path, and composes the resulting overlay after the private base. Scoped revision and entity-generation checks prevent restored or re-authored sources from inheriting old overlays. Expiry removes the owned layer without rewriting the private base. The live placement API exposes `privateOwnerPlayerId`; resource declarations use that signal to request binding. Shared depletion cannot claim private geometry, so private resources require player-scoped depletion.

The previously ignored resource matrix is enabled. It verifies player-scoped replacement/hiding for private shape and exact spawns, template edits and authored-extra edits on deck and below-deck planes, including fresh-runtime recovery without repeated rewards. A native lifecycle matrix additionally verifies owner/peer collision and visibility isolation, correct extra/template snapshot projection, checkpoint replay, identical private re-authoring, stale-token cleanup rejection, expiry and entity reuse. Invalid identities and missing owner scopes reject without content mutation.

The binding currently requires an entity scene because those scenes already project authoritative composed snapshots. Overworld and mapped-instance zone replay still needs corresponding source-bound projection; an explicit regression confirms unsupported overworld binding rejects atomically. ENG-92 remains P1 for that remaining work, rather than claiming that passing entity acceptance establishes all-scene support.

Validation: the broad native/protocol run passed 466 tests with none ignored; the final focused binding checks cover the added unsupported-scope and wrong-owner rejection cases. All 3 server tests, 25 Runic files, 63 content files, Runic fixture types and no-combat compilation pass. Formatting and whitespace checks pass. Bound private records require the updated engine and content contracts; ordinary-scene support remains unimplemented rather than falling back to shape-only replay.


## ENG-92: private overworld and mapped-instance replay

Private source binding now accepts the owner's current ordinary or mapped scene as well as entity scenes. Zone replay validates bound overlays with the canonical location composer before folding them into their private declaration. Exact cache edits retain their cache root, hidden explicit spawns disappear after reset, and shape declarations retain their original base mask when a replacement changes shape. Private moved declarations connect both endpoint zones for reset/replay.

`private_resource_depletion_replays_in_overworld_and_mapped_scenes` covers 12 cases: two scene types, private shape/exact-spawn/cache-edit sources, and replacement/hide depletion. Each runs an actual resource interaction, checks one reward and peer isolation, restores a checkpoint into a fresh kit runtime, verifies authoritative replay, and waits for expiry without a duplicate reward. `location-mixed-layers.test.ts` runs the resulting private packet forms through actual renderer handlers in both rebuild modes, including repeated reset/reconnect and restoration. These handler checks do not establish worker collision parity.

ENG-92 remains open for moved/shape-changing declaration acceptance, all-scene re-authoring/stale cleanup and rollback coverage, and native/worker collision agreement. The earlier entity-only rejection is superseded; the new matrix replaces that rejection test.

Validation for this extension: all 467 native/protocol tests and the focused client replay test pass; no native tests are ignored. The no-combat build, Rust formatting and whitespace checks also pass.


## ENG-92 closure: lifecycle, moved declarations and worker collision

The ordinary/mapped resource matrix now covers 18 cases: the existing 12 replacement/hide cases plus six world-scope refusal cases against private sources. Private bases have a three-tile blocking footprint; depleted forms do not block. Owner collision loses and restores the entire footprint while peer collision stays unchanged. Shape-changing overlays replay an original-shape mask before the replacement. Re-authoring the same base retires its old overlay; old cleanup receipts cannot clear a newer overlay, and the current receipt restores the base. Refused world-scope depletion compensates inventory, timers and temporary writes on both the initial attempt and a retry after recovery.

`private_moved_depletion_replays_both_endpoint_zones_after_recovery` adds four persisted-declaration cases: overworld/mapped scenes and hide/replacement. A destination-only reset brings both endpoint zones into the same reset/replay component, preserves the authored cache root and moved destination, and never reintroduces the private base above depletion. Expiry restores the moved source rather than its original anchor. This tests the persisted moved-record format; it does not introduce a new private-move authoring API.

`private-overlay-rendering.test.ts` executes production worker override/spawn projection, cache and instance decoding, extra injection, scene construction, picking and collision. Its 60 rebuilds cover private shape declarations, exact spawns and cache edits in both scene modes through replacement, hide, restoration and changed shapes. Native and worker tests agree on the same three-tile blocking base and nonblocking depleted form. Shared depletion transaction regressions also pass, including cleanup failure/retry and reused owner sessions.

Together with the entity-scene acceptance above, this closes ENG-92. Broader scene interaction/animation acceptance remains ENG-88/CLI-35; this closure does not claim those workstreams are complete.

Closure validation: all 468 native/protocol tests and all 115 client files pass, plus focused gathering/depletion and resource-transaction regressions. No native tests are ignored. Client fixture typechecking still reports the 21 known TST-24 errors, with none in the new worker test. Rust formatting and whitespace checks pass.


## Unnamed animation lifecycle and duplicate delivery

`unnamed_entity_animation_sources_survive_pose_and_recovery_but_not_replacement` covers all nine source paths on deck and below-deck planes. Shared animations reach riders and spectators, private source animations remain owner-only, and a private request takes precedence for its owner. Pose movement preserves local identity; checkpoint replay preserves request IDs and advances elapsed time. A hidden viewer suppresses playback without retiring the request; visibility restoration resumes its clock. Identical entity replacement retires the previous lifetime's animations.

This matrix exposed duplicate persistent animation delivery from dirty-scene replay, first-visibility replay and the pending live queue in the same tick. Named and unnamed delivery now share a final-send check: an identical clocked packet already delivered after the last geometry reset is not sent again. A reset, a new request ID or an unclocked legacy request still permits delivery. The named legacy regression now rejects duplicate source plays instead of silently overwriting them in its assertion map.

The interaction and resource-repeat matrices now include private edits of authored extras, bringing them to nine source paths. Remaining ENG-88/CLI-35 work is the two checks in the current acceptance checkpoint above.

Validation: all 469 native/protocol tests and all three server hello/epoch tests pass, with no ignored tests. Focused client entity animation/worker tests and the no-combat build pass. Rust formatting and whitespace checks pass.


## Final continuation and composed-animation acceptance

The remaining two gates now pass. The queued action matrix captures an in-progress approach, restores a checkpoint, then moves the entity or replaces it with identical geometry on the same/different base plane. Pose cases finish their original click/item/spell; replacement cases retain no pending approach or spell and cannot move, reward or charge from the retired source. The resource matrix applies the same transitions to earned-and-queued repeats: stable local identity continues, while a new lifetime cancels old work.

The client template test now installs unnamed animation overrides on the effective render plane, verifies sequence 700 and replay start cycle 123 on restored/replaced/temporary geometry, and checks that a co-located independent extra retains its own sequence. Bridge cases use actual template decoding and pre-/post-bridge insertion; reusing the worker for an unedited entity restores the cache animation without the previous clock. No production changes were needed for these final gates.

Final validation: all 470 native/protocol tests and all 115 client files pass, with no ignored native tests. The preceding implementation commit also passed all three server hello/epoch tests and the no-combat build; this closure changes tests and documentation only. Rust formatting and whitespace checks pass. Existing strict-Clippy and fixture typecheck debt remains tracked separately.

## Item-on-location approach range

The optional gamemode hook `getItemOnLocApproachRange(locId, itemId)` now shares
location-operation range parsing and routing. It accepts a synchronous integer
from 1 to 32; undefined/null retains ordinary adjacency, including the existing
meaning of 1. Invalid values, callback failures and yielded scripts refuse the
input. Values above 1 use projectile line of sight to the effective placement's
footprint. The captured target retains this route across walking and queued
invocation, alongside its scene identity and inventory selection guards.
Content owns narrower launch regions and eligibility. This contract contains
no game-specific object or item identifiers.

Native checks exercise a real cross-water item interaction, malformed values
and callback failure, absent scene targets and a prepared projectile blocker.
The existing mapped-instance click/item/spell orientation regression still
passes. Waterfall's content fixture also exercises its actual placed rope
operations; route timing and exact presentation remain a game parity audit.

Operation and item-use capture also resolve bridge display sources. When the
actor or target column has bridge metadata, the reader considers the actor's
plane and the authored plane above it, composing visibility and overlays on
each. It requires one visible matching source across both planes. Source
identity and the event's `level` retain the authored plane; walking and reach
use the actor's physical plane. Revalidation requires the bridge relationship
to remain valid. `locs.isAdjacentToLoc` accepts that verified relationship.
Explicit-plane placement/edit readers remain exact; no nearest-plane fallback
was added to them. Native location-spell capture still has its separate plane
path and needs the same bridge audit.

Framework acceptance covers ordinary wrong-plane refusal, bridge sources on
the target column and just beyond it, both click and item inputs, exact-plane
lookup preservation and ambiguity across planes. The Waterfall tree rope is
outside a bridge column while its launch tile is on one; the barrel itself is
on a bridge column. They expose both cases in the pinned cache.


### Optional surface line of sight

Both location approach hooks also accept exactly `{ range: 1..32, lineOfSight:
"surface" }`. This opt-in ray ignores only the final facing tile's object
projectile mask so an opaque target can receive an interaction on its surface.
Endpoint walls, intervening objects, diagonal side blockers and unavailable
collision still refuse. Collision flags and movement clipping are unchanged.
Numeric hooks and NPC/combat projectile rays retain their existing semantics.
Malformed objects fail closed. Content still owns exact launch positions and
eligibility. Neutral world tests cover endpoint masks, footprint geometry,
range, overlap and preserved blockers; native input tests cover malformed forms.
