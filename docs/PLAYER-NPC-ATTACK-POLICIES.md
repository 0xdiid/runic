# Player attacks against NPCs

`GamemodeHooks.getNpcAttackFailure(player, npc, type, spellId?)` now runs for
ordinary Attack input as well as manually selected NPC combat spells. It also
runs at the shared native launch boundary after attack-attempt listeners and
fresh reach/attack-kind/spell resolution. This covers melee, ranged, powered
weapons, manual spells, autocasts, queued specials and targets assigned without
an ordinary input. An input refusal does not start a new approach. A launch
refusal retires that player's original pursuit and facing target.

The old native caller existed only in the manually selected spell route. As a
result, the existing OSRS tutorial and Slayer predicates did not constrain
ordinary melee/ranged inputs. Their identifiers, quest lessons, skill levels,
transformed-NPC resolution and messages remain in OSRS content. The framework
only supplies the shared eligibility boundary.

## Contract and timing

Missing hooks and `undefined` retain ordinary native eligibility. Strings refuse;
an empty string is silent. The SDK validates results before serialization so
`null`, non-finite numbers, objects, booleans and promises cannot masquerade as
an absent answer. Exceptions and attempted effects also refuse. Reads use the
protected policy runner: gameplay writes, registrations, scheduling and random
numbers remain forbidden even if the callback catches the rejected operation.
Promise jobs drain under the same restriction.

Approved reads include equipment IDs/quantities, the existing skill-state read
and cached NPC definitions (`data.npcs.load`). The latter reads ruleset data
without changing world state and lets content resolve player-specific NPC
forms. Equipment setters remain separate, prohibited host methods. The existing
projected-skill getter and other approved policy reads remain available.

The core's neutral `CombatHooks.can_prepare_attack` runs before attack clocks,
manual-spell consumption and queued-special consumption. `can_launch_attack`
rechecks each prepared attack before rolls/payment, XP and committed launch
events, including when an earlier launch changed eligibility. A late refusal
does not rewind the clocks or queued inputs already consumed by preparation.
Both checks see the post-listener effective attack kind and spell. Native
geometry and actor-lifetime checks still apply. Native implementations are trusted; the adapter protects actor replacements and
independent retargets when retiring its original interaction. Visuals match
each prepared primary to a paid launch: a later refused queued special neither
animates itself nor suppresses an earlier accepted attack by the same actor.

Already committed projectiles retain their captured launch authority across a
later refusal and checkpoint restoration. This is an outgoing primary-launch
contract. It does not replace NPC targeting permissions, PvP admission,
secondary-area-target selection, hit/damage policies or scripted damage.

## Acceptance

A core test changes a pending melee attack to a manual spell in an attempt
listener, then refuses the freshly resolved launch. It verifies unchanged
clocks, charges, random stream and queued specials/manual input, with no
prepared/committed attacks or XP; restoring permission retains a usable target.
Another core case prepares a normal attack and two queued specials, then changes
permission when the normal attack commits; both later specials refuse before
rolls/payment. The SDK `combat:attack` notification keeps its existing deferred
ordering after combat bookkeeping; it is not an inline payment callback.

Five native simulator cases cover all five ordinary attack modes, changed
eligibility during an approach, a scripted target, an attempt listener,
read-only failures and invalid returns, untouched metadata/equipment/RNG, and
already committed projectiles across checkpoints. SDK tests validate result and
registration boundaries before serialization. The 134-case combat suite, 54
simulator unit cases, 53 spell cases and 296 other kit integration cases pass,
as do the kit-combat/kit-content suites, 27 policy SDK checks, kit/game TypeScript,
packing and a simulator build without combat.

The real OSRS pack passes the connected new-character tutorial journey, shared
rat-kill credit and incoming hitpoint-floor checks (three native cases, 130.58s).
A prepared Slayer-gated cache NPC check (24.78s) refuses low-level melee/ranged
inputs, accepts a visible boost and retires an existing pursuit when eligibility
drops. It isolates player attack permission from the spectre's incoming
mechanics; it does not prove acquisition, encounter combat or earned Slayer
progression.

The OSRS classic monkey-form adapter
now uses this boundary to refuse outgoing combat while transformed. Exact
area/teleport fidelity and Monkey Madness I's diplomacy, rescue and final battle
remain open under PAR-60.

The differential suite retains four existing failures, with identical actual and
expected byte arrays to the isolated `98d0b50b5` baseline recorded in
[NPC targeting policies](NPC-TARGET-POLICIES.md#existing-differential-failures).
The other four differential cases pass; TST-28 remains open and the frozen
captures are unchanged.
