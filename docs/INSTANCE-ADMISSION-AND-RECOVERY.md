# Private-instance admission and death recovery

`preparePrivateInstanceEntry(player, host, spec)` is a neutral production
participant for entry from a public scene into a new private instance. It copies
the declaration, captures position/session/relocation generation, and refuses an
existing instance. Retiring an existing scene would destroy actors and mutable
state that compensation could not reconstruct.

A synchronous create is confirmed from the authoritative handle, expected base,
world view, destination and one relocation-generation advance, including a lost
response. A caller may compose its own actor/arrival postcondition. On failure,
rollback disposes only the confirmed instance while the same actor/session,
view, generation and arrival remain current. It returns to the original public
position as scripted travel. Refused compensation throws. An independent later
move, session or replacement instance is preserved. Classified physical travel
is not rewound when a later participant rejects entry.

`InstanceSpec.deathRecovery?: Coord` separately opts a private instance into a
public recovery location. The coordinate requires explicit integer x/y/level. The host validates it
before retiring any source scene.
Shared instances currently reject that field. It is checkpointed with the
instance and captured into pending death at the fatal hit; later scene disposal
or return-address changes cannot move the pending recovery destination. Old
instances and pending-death checkpoints default to no recovery override.

The game still decides whether a death's losses belong in held recovery. OSRS
uses its existing grave policy for dangerous non-Wilderness deaths when this
coordinate is present. Safe deaths and private PvP deaths retain their existing
rules. Ordinary recoverable items retain item state in the existing held-loss
record; configured supply piles use the public recovery tile. Existing graves
keep their original location when another death appends losses.

Instance disposal now removes this player's non-companion actors only in the
instance's own view. Unrelated public owned actors are preserved. Scoped ground
cleanup remains unchanged; public recovery items do not live in that retired
instance layer. No quest IDs, arena geometry, return-point selection or OSRS
item rules live in the generic admission/recovery implementation.

Acceptance combines participant fault tests, actual OSRS sigil entry, cancelled
confirmation, retained inventory/neck, classified travel, public teleport-out,
logout/reconnect retirement, an unrelated public owned actor and dangerous
combat death with recoverable losses. Existing ordinary graves and rune essence
shared-instance travel are checked separately. Exact game-specific grave placement
and encounter policy remain the content author's responsibility.

Validation covers 15 participant cases, 380 Runic cases, 59 simulator tests,
eight OSRS rules cases, SDK/game TypeScript and the no-combat build. The OSRS
sigil journey, ordinary public grave replay and shared-instance rune essence
journey pass; exact encounter/retail recovery placement remains a game audit.
