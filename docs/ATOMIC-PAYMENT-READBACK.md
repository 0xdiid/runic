# Atomic payment readback

The kit's `paymentTransactions` module adapts detached inventory drafts to native
`PaymentPlan` edits and handles an exception after a possibly applied commit.
`wirePaymentItem` produces the native item metadata shape;
`inventoryPaymentPlan` guards each original physical slot and describes the
planned replacement. Neither helper publishes changes.

`commitPaymentPlan(player, host, plan)` calls `inventory.commit` once. A returned
refusal remains a refusal. When a call throws, the helper reads every declared
postcondition before acknowledging success: inventory slots, equipment slots,
resource counters, state writes/read guards, held storage, bank stack debits,
bank replacements/read guards, storage length and varbit projections. Bank views
normalize optional defaults. Failed reads return false. The helper never
compensates or retries an uncertain native payment.

This is synchronous readback evidence, not a durable idempotency receipt. Callers
must still bind prompts and confirmations to their original source/session,
reject stale plans, and prevent duplicate action callbacks. Native validation
and atomic publication remain authoritative; this wrapper supplies no additional
payment callback or game policy.

The kit regression starts from all visible postconditions, then independently
removes each one and verifies that incomplete publication cannot acknowledge a
lost response. It also covers missing state, read-only guards and read failure.
The OSRS bow/mace journey exercises native item/resource payments and lost
responses; existing grave and Perdu consumers reuse the same helper through
their existing exports. No item identity, currency, charge capacity or account
rule is interpreted by this module.
