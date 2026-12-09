# Item instance identities

`Host.itemInstances.issue(player)` allocates an opaque identity from a persisted account stream. Content can store it in version-one `ItemState.instanceId`, including on related items that intentionally share an origin. The engine preserves the value and infers no gameplay eligibility from it. There are no game IDs, clue rules or quest policies in this primitive.

```ts
const instanceId = services.itemInstances.issue(player);
const metadata = { version: 1 as const, charges: 0, instanceId };
```

The ID is exactly 32 lowercase hexadecimal characters. Native storage keeps its 16 bytes alongside existing charge/tag/consumption fields. Inventory, equipment, bank, ground piles, native reward requests/receipts, payment snapshots, account saves and world checkpoints carry the identity. Canonical state encoding includes it. Old item-state JSON without the field still loads and exports without adding a field.

The SDK's previous extensible item-state shape did not imply native persistence of arbitrary fields: native storage only retained its declared charge/tag/consumption fields. `instanceId` is now an explicit shared contract. Additional metadata fields still require host support.

## Allocation and transactions

The allocator advances `runic.itemInstances.serial` in the account's persisted content state. It stores a decimal `u64` string, avoiding JavaScript number rounding, and derives the opaque ID from a domain-separated SHA-256 digest of the native account save key and counter. The allocator reads the account save key, rather than the current display name or connection ID. Native account keys remain private. Corrupt or exhausted cursors refuse without changing the cursor.

Allocation is a mutation, not a read-only planning operation. A refused action can leave an unused ID; gaps are harmless. Bind related inventory writes, progression and reward intent with shared production. A committed reward retry must reuse its stored metadata and sequence rather than mint another identity. The allocator follows normal account save/checkpoint ownership; it is not a cross-account transaction or an issued-item registry.

Malformed IDs reject before inventory writes or bulk bank replacement. Native payment metadata preserves the field and rejects malformed values, including an explicitly null identity. Deferred SDK reward intents validate the ID, save it and deliver the same value after recovery. Stateful inventory/equipment entries remain singletons. The later [bank state grouping contract](BANK-STATE-GROUPS.md) permits explicitly declared item types to group identical full metadata in the bank and split back into physical singletons on withdrawal.

## Acceptance

- The native host journey issues distinct IDs, deposits/withdraws and equips/unequips same-type items without merging different identities, drops and collects an identified item across a world checkpoint, replays a ground reward receipt, loads the account in a fresh server instance and continues the allocation stream. Another account receives a distinct identity.
- Native refusal checks cover malformed IDs, unchanged inventory/bank on rejection, corrupt allocation cursors and counter exhaustion.
- Item-state JSON/canonical tests and native payment snapshot tests cover identity preservation and malformed inputs. SDK tests cover player-reference binding and deferred reward recovery.
- All 304 native host integration tests and all 60 engine unit tests pass, along with the item/ground suites, 14 focused SDK/reward tests, kit/game type checks, the no-default-features item build and content-test compilation. The content pack builds. The differential suite still reports four failures (walk, combat, NPC death and drops); it is not green.

## OSRS consumer still required

The eleven locked medium cryptic steps need to associate a clue and its earned key using this field, commit the clue update with the owned key reward intent, and consume the exact matching key slot with trail progression. Actual combat-to-key-to-container journeys and drop-trick/stale-key recovery remain open. See medium cryptic solving.
