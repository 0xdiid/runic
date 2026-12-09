# Shared quest transactions

JSON story authoring and native JSX quest content use the same pure condition, progression and inventory/reward policies. Their storage adapters remain explicit: a JSON count bag has no item-instance metadata, while a native inventory has slots, stackability and per-instance state. Game skill IDs, XP curves, quest stages, item IDs and rewards belong to content.

## Authoring

A JSX completion hand-in declares its inputs. The service plans their removal and all rewards before committing:

```tsx
<HandIn quest={quest} items={ingredients} message="Thank you!" />
```

An intermediate hand-in declares the expected stage, next stage and outputs:

```tsx
<HandIn quest={quest} items={ingredients}
  transition={{ from: 1, to: 2, give: craftedItems }} />
```

A stale or repeated intermediate request cannot consume its inputs again. The former `then` callback is removed: it split item removal from arbitrary progression. Use `Run` for game-specific scripting; its arbitrary host calls do not acquire transaction guarantees merely by appearing in a dialogue.

JSON scripts express the corresponding operation as one effect batch containing `take` and `complete`, or `take`, `give` and a quest-step update. The interpreter evaluates the batch against a private draft. Failed requirements or exchanges discard that draft. Derived levels and worn-item facts are refreshed inside drafts, so later conditions observe earlier effects without exposing a failed transaction.

Native quests may declare `rewards.state` for JSON-valued auxiliary state, such as initial follow-up claim flags. Those values commit with items, stage, points and the pending XP journal. Framework journal keys and the quest reward epoch are reserved. Item rewards may declare initial instance `state`; count bags reject metadata they cannot represent rather than discarding it.

`completeQuest(player, services, quest, requirements, selectedItem?)` can also
consume a selected plain singleton. Declare `{slot, itemId}` to free that slot,
or add `replacementItemId` to leave a byproduct there. Stale identity, stack
quantities and item-instance metadata are refused. This edit is planned before
ordinary requirements and rewards, then committed with the same inventory,
stage, points and durable XP transaction. A byproduct retains its slot's
capacity; it is not a completion-scroll reward. The caller still validates
the interaction source, lifetime and any game-specific capacity requirement.

## Commit and recovery

- `packages/kit/src/conditions.ts` evaluates conditions through game/storage fact adapters. Carried and worn items are distinct facts.
- `packages/kit/src/progression.ts` evaluates declared XP thresholds and independent level/XP caps.
- `packages/kit/src/exchange.ts` plans exchanges and quest rewards through count/slot policies. Inputs free capacity before outputs are planned; duplicate requirements are combined and invalid quantities rejected.
- `inventoryTransactions.ts` verifies native writes against the planned inventory, rejects stale snapshots, and compensates rejected writes. Failed client synchronization does not turn a committed reward into a failed transaction.
- `stateTransactions.ts` freezes auxiliary state writes, rejects stale state, verifies readback, and restores attempted keys when the enclosing transaction fails.
- `xpGrants.ts` records frozen pending grants with eligibility state. Native once-only receipts allow safe retry after a lost host response. Repeated dispatch actions use cumulative totals and bounded receipts per source/skill. The Runic root drains pending grants on login and every ten ticks.

These are synchronous content transactions with compensating writes, not an arbitrary distributed transaction around every host API. Native player persistence saves the committed state and XP receipts; recovery delivers only explicitly queued grants. Historical completed quests are not inferred to need another reward. Explicit admin resets change the reward epoch.

`quest:complete` is a best-effort postcommit notification. It is not persisted or replayed, and a throwing observer can interrupt notification delivery. Required rewards and progress belong in the transaction; consumers recover presentation from persisted quest state.

## Completion audit

The vanilla completion audit covered direct `completeQuest` callsites, the linear-step helper, JSX `HandIn`, and the unused desert-treasure completion wrapper. Final item hand-ins use the shared reward plan. Retryable earned claims retain their prerequisite state, and success-only scene actions follow successful completion.

Notable integrations include cleanup items in Plague City/Murder Mystery, the Restless Ghost skull, Observatory's persisted constellation choice, Underground Pass and Horror from the Deep's saved victories, charged Iban staff rewards, Goblin Diplomacy's legacy accepted-mail recovery, Hazeel Cult's scroll, Tai Bwo Wannai's deferred claims, and Count Draynor's final stake. Elemental Workshop's first shield commits the recipe and quest rewards together while preserving machine bits; later production uses dispatch. Jungle Potion's final herb commits with rewards and intermediate herbs use expected-stage exchanges.

## Evidence

- The OSRS game's tests (`quest-exchange.test.tsx`): JSON/native reward conformance, count/slot policies, duplicate completion, capacity, packed stages, instance state, stale plans, auxiliary reward state, pending XP, reconnect, historical saves, observer failures, and concrete quest handlers. Rejected writes include silent rejection and failure after mutation.
- `packages/runic/test/runic-store.test.ts`: dispatch rollback and cumulative XP recovery, including coalescing and lost responses.
- `packages/world-authoring/test/content-sim.test.ts`: private-draft effects and condition evaluation.
- Native kit host tests: once-only and cumulative XP receipts, payload validation and persistence through logout/login.

This closes KIT-25's shared semantics work. Gathering/production extraction, interaction lifecycle, cross-game acceptance and content-revision compatibility retain their separate scopes in [BACKLOG.md](BACKLOG.md).
