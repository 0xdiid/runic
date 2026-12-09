# Atomic ground storage destinations

`GroundPickupPlan.storage` lets game content declare that part of a pickup goes
to saved player storage. Runic owns no item categories, container capacities,
container item IDs or storage schema. OSRS supplies those rules for open seed
boxes and gem bags; the unused gem-bag mutation callback is now removed.

The destination contains a positive quantity, optional exact inventory read
guards and explicit expected/next JSON-state edits. Missing state and stored
JSON null are distinct. At least one state write is required. The SDK captures
getters once and rejects invalid quantities, duplicate keys/slots, functions,
cycles, non-JSON values and malformed item metadata. Native validation repeats
the structural and range checks.

The pickup limit covers inventory plus storage. Discard applies only to policy
excess beyond that limit, never inventory-capacity overflow. The host collection
quantity is the inventory portion; storage is additional. A storage-only
transfer can succeed with zero free inventory slots. A requested inventory
portion that cannot fit rejects the whole host transaction.

Native collection validates state and inventory dependencies, the exact ground
snapshot, scene/plane, visibility and expiry before publishing anything. It
stages inventory, removes ground quantity, then applies the prepared state edits
without callbacks or further parsing. Receipts report collected/discarded/stored
quantities. Callers must not compensate or blindly retry a lost receipt.

Native Take and OSRS Telegrab share this destination. Take preserves uncollected
remainder, and Telegrab recalculates policy on arrival. The read-only policy
boundary rejects attempted writes even when content catches the exception.
Its allowlist now includes inventory snapshots, player lookup, current hitpoints
and lock-state reads so container proposals can inspect their live source.

Validation includes stale/missing-versus-null state, physical inventory guards,
full-capacity refusal, replay refusal, mixed inventory/storage/discard, hidden
foreign piles, capacity remainder and effectful policy rejection. The native
OSRS journey additionally exercises actual Open/Close item operations, ground
Take, reconnect persistence and a successfully earned Master Farmer reward.
Starting travel, Tithe points and cap-boundary counts are prepared fixtures.
These checks establish conservation and integration; they do not establish
complete OSRS storage, Telegrab or thieving parity.
