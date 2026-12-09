# Conditional held-loss edits in inventory commits

`Host.inventory.commit` now accepts `PaymentPlan.heldLosses`:

```ts
heldLosses: { expected: oldRecord ?? null, next: updatedRecord ?? null }
```

Both values are required. Null denotes absence or clearing. Expected location,
timer and item payload must exactly match the target player's current held-loss
record. A replacement contains `location: {x, y, level}`, nonnegative safe-integer
`ticks` and an `items` JSON array. Coordinates fit signed 32-bit world coordinates.
Unknown record/location fields, malformed shapes, invalid timers and stale
expectations refuse before publication. Item payloads remain uninterpreted JSON.

Held losses publish with inventory/equipment replacements, bank costs, charges,
varbit projections and content state only after all preconditions pass. There are
no callbacks during publication. A failed expectation changes none of those
resources; a lost successful response is resolved through readback. This is a
generic resource boundary, with no item IDs, grave fees, service names or recovery
eligibility in the engine. Existing plans without this field retain their behavior.

Native acceptance binds an arbitrary tagged held payload to a physical debit and
receipt, rejects stale timer/item snapshots without partial writes, preserves
uninterpreted metadata, refuses malformed replacements and supports clearing.
All 332 native framework host tests pass. The OSRS consumer
(ordinary recovery settlement) is documented with that game.
