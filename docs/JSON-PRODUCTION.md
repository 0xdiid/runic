# Production in authored JSON scripts

Use a `produce` step to declare a recipe. Item and skill IDs are the game's string keys. The exchange uses the same `RecipeExchange` contract and pure planner as native production, with a count-inventory adapter instead of native slots.

```json
{
  "produce": {
    "exchange": {
      "take": [{ "item": "raw-fibre", "quantity": 2 }],
      "give": [{ "item": "woven-cord", "quantity": 1 }]
    },
    "requires": { "skill": "crafting", "level": 2 },
    "xp": [{ "skill": "crafting", "amount": 4 }],
    "count": 3,
    "interval": 2
  }
}
```

`count` defaults to one (maximum 1,000); `interval` defaults to zero (maximum 100 simulation ticks). With an interval, the interpreter waits before each unit, including the first. Tick duration belongs to the game. A late resume produces one unit and starts the next interval at the resume tick, rather than catching up all missed units at once.

Each unit checks its requirements, removes all declared inputs before granting outputs, and commits inventory, XP and optional `effects` together against a private player draft. Effects can include quest stages, flags and other existing effect types. A rejected unit stops the script and emits `rejected`. Earlier committed units remain earned. Success emits the same `effects` events as existing authored scripts; renderers do not need a separate production event protocol. A message following the step appears after the batch completes.

No live runtime runs these scripts today. Offline transcript simulation consumes the wait events immediately. Timed production is restricted to object scripts, like timed waits.

The schema validates quantities, counts, timing, XP and supported fields. Content rules inspect recipe requirements and all declared effects for references and usage; completion search sees produced items and recipe progression. Count inventories reject instance metadata they cannot represent. XP is checked for negative/nonfinite values and cumulative overflow before publishing a transaction.

Evidence: `content-load.test.ts` and `content-check.test.ts` (packages/world-authoring/test) cover schema/reference validation.

## Shared resources

Add `"resource": { "id": "fallen-reed", "respawn": 20 }` to a recipe to declare a shared resource it claims with its reward; the schema and content rules check it. Offline transcript simulation and completion search treat resources as replenished, just as waits are consumed immediately. They verify script/reward progression, not multiplayer contention or cooldown timing: the live claim ledger went with the removed runtime. The remaining custom resource/recipe audit is tracked in [BACKLOG.md](BACKLOG.md).
