# Bank grouping of item instance state

`items[itemId].bankStateStackable: true` opts an item into bank grouping by identical full instance metadata. The pack defaults this rule to false; an explicit non-boolean value is rejected. The rule is exposed as `services.data.item(itemId).bankStateStackable` and as `ItemDef.bank_state_stackable` in the native item model.

A group shares one item ID and exactly equal state: association identity, charges, tag and optional lifetime consumption, including absent versus present zero. Different identities or any different declared metadata stay separate. A plain item never joins a stateful group. Ordinary stateless bank stacks and empty matching placeholders retain their existing behavior. Group totals remain bounded by the signed 32-bit stack limit.

Inventory and equipment stateful entries remain singletons. Neither inventory insertion nor payment metadata permits a stateful physical stack. Bank withdrawals split the requested group into individual inventory slots, bounded by available capacity, preserving each output's metadata. Unsupported stateful bank groups are rejected on account save loading and bulk bank replacement before any replacement writes. A save containing groups requires the same item policy on the receiving runtime; changing the declaration requires a content migration.

Only enable this policy for interchangeable physical units whose complete metadata is safe to copy on withdrawal. This is an item-storage policy, not permission to mint identifiers or a claim that items with equal IDs are equivalent. Mutable unique equipment and independently consumed balances should keep the default singleton policy.

OSRS enables the rule for the eleven medium Treasure Trails key item types in its own item-rule data. The banking adapter uses the declaration to group identical full states, including when dragging to a slot, and restores matching groups after a refused withdrawal. The native core contains no clue IDs or Treasure Trails eligibility.

The native item-model tests cover opt-in/default behavior, identity/charge/tag/consumption distinctions, stateless separation, capacity and overflow refusal, singleton withdrawal, partial groups, redeposit and save reload. The host policy test covers projection and refusal before bulk writes. The OSRS game's medium cryptic acceptance covers the game journey and remaining parity limits.
