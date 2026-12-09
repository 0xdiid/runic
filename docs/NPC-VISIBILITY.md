# NPC visibility queries

`npcs.isVisibleTo(npc, player)` checks that the actor exists in the player's
owner/world scope and plane and that its cache multinpc chain resolves to a
present type for that player's variables. An absent or cyclic transform does
not become visible merely because the underlying actor still exists.

`nearby` and `findNearby` apply the same predicate before returning candidates.
Their type filter retains the authored root identity. Range and interaction
reach remain separate checks; `resolveNpcTarget` also verifies lifetime and
living state before a callback can act on a captured target.

`nearbyAt` intentionally queries an explicit world and plane without a selected
viewer. It returns all owners and forms. A caller choosing a viewer must apply
`isVisibleTo` itself.

A transform can hide an appearance without retiring the underlying NPC actor.
Transactions that intentionally hide their source must validate its original
identity and scope after commit rather than requiring the old appearance to
remain visible.

Native coverage uses two players with different variable selections and checks
hidden forms, nearest queries, private ownership and mismatched planes.
