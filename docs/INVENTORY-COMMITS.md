# Conditional inventory commits

`host.inventory.commit(player, plan)` exposes the existing native resource-plan
validator as a synchronous commit boundary. `PaymentPlan` can declare exact
inventory/equipment slot replacements, charge changes, conditional stored-state
edits and varbit projections. It now also accepts exact bank-stack debits.

Each bank debit supplies the server slot, full captured `player.bank.entries()`
snapshot and positive quantity. The engine rejects changed items, quantities,
metadata, tabs, placeholder/filler flags, duplicate slots and insufficient
quantity. Placeholders and fillers cannot pay. Bank changes are staged privately;
no resource or stored-state change publishes until every part of the plan passes.
Emptying a bank stack clears its item/state without compacting or moving slots.
The bank snapshot is queued for sync on success. Transactions without bank debits
do not copy the bank.

`bankSlots` declares exact slot replacements or read-only expectations when
`next` is omitted. `bankLength` can bind a plan to the whole storage size. These
guards let a caller validate its complete bank snapshot, including empty slots,
before publishing an insertion. Bank-slot edits and debits cannot overlap.
Replacements validate quantity/tab bounds, placeholder/filler form and canonical
physical metadata; grouped metadata requires the item's declared bank stacking
opt-in. Null replacements, extra fields and unsupported metadata refuse the
entire commit. Bankability and note conversion remain game policy.

The SDK snapshots JSON once before marshalling. Functions, promises, cycles,
sparse arrays and non-finite values refuse instead of becoming capabilities or
different stored values. The method is a mutation and cannot run inside a
read-only policy. A false result changes nothing. A lost response requires
readback of the conditional state and any delivered inventory; callers must not
refund or blindly repeat a successful commit.

Native tests cover mixed bank/item/state commits, rejected inventory expectations,
metadata, stored null, replay refusal, checkpoints, invalid bank quantities,
duplicate/stale slots, placeholder/filler refusal and full-stack depletion. All
329 host tests pass. Additional cases cover guarded insertion, matching
placeholders, metadata, stale unrelated slots, storage resize, invalid schemas,
duplicate/debit overlap and explicit state-stacking opt-in. SDK tests cover
reference binding and JSON normalization.
OSRS uses the primitive for paid retrieval without putting service prices or
storage schemas in Runic.
