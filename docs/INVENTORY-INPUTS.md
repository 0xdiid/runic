# Inventory input policy

A game can implement `GamemodeHooks.interceptInventoryInput(player, input)` to
consume a player's inventory option or item-use input before normal dispatch.
`InventoryInput` contains `kind: "option" | "use"`, the authoritative source
slot/item/quantity/metadata, an optional selected inventory target and the option
label when present. It contains no item IDs or rules supplied by the framework.

Return `true` when handled/refused. Return `false` to continue. An exception,
script return or non-boolean result refuses; it cannot authorize a normal item
effect. An absent hook preserves ordinary dispatch. Consuming policies own their
writes and should use shared verified production; the engine's refusal does not
compensate arbitrary callback side effects.

The native boundary validates both inventory selections before calling content.
After a false response it verifies the selected contents, player lifetime, world,
plane and teleport generation again. A callback cannot replace a selected stack,
change its metadata or teleport the player and then authorize the old input.
Ordinary callback-owned tracking state need not invalidate an otherwise unchanged
input. Item-use world targets retain their independent reach, identity and scene
checks; a callback moving a target out of reach cannot deliver the old effect.

Policy runs at acceptance and again before queued delivery or world-target
arrival. A false path must tolerate repeated validation. A handled input stops
without dispatching the old binding, wield fallback or unsupported-use response.
The callback can therefore implement special item behavior even when no ordinary
item-use binding exists. Item use checks both source and inventory target.

Queued options and item pairs retain exact selection snapshots in
`InvokeGuard::Inventory`. Approached interactions retain them in
`Interaction.inventory_input`; these survive checkpoints. Before delivery, native
code verifies the snapshot and the current binding, reruns policy and rechecks
world-target validity. A replaced/unregistered binding is never revived.
Legacy inventory jobs marked unrestricted, or item-use interactions without
selection proof, require a fresh click. They cannot safely reconstruct the
original metadata or bypass a newly installed policy. Non-inventory UI jobs
retain their ordinary dispatch. Content-revision migration is tracked by KIT-30.

This boundary covers native inventory options and item-use intents. Banking,
spell targeting and client-local presentation retain their own contracts. It is
not a global hook over every item read or internal production operation.

The old OSRS-kit-only `interceptInventoryItemInteraction(player, itemId)` hook
had no native caller and is removed. Migrate implementations to the generic
hook and its selected input payload; deploy matching SDK/engine/pack builds.

The original kit fixture exercises handled/refused callbacks, exceptions and
invalid responses, selected quantity/metadata changes, both item selections,
queued revalidation, target movement, checkpointed approach and legacy-job
refusal. The game policy below uses the same boundary without adding OSRS rules
to the engine.

## Dream logs

Vanilla's `scripts/items/dreamLogs.ts` supplies the item ID and supported dream
region. Outside that region, a valid option/use input involving a dream log
commits removal of every carried copy through shared production. A partial or
lost slot-write failure restores the attempted writes and still refuses the
original Drop/use; it never falls back to a ground transfer. A changed position,
world, plane or teleport generation also refuses. Unrelated input delegates.
Inside the region, normal Drop/use dispatch continues.

The [item reference](https://oldschool.runescape.wiki/w/Dream_log) sources deletion
on outside inventory interaction and the banking prohibition. The existing
vanilla bank restriction remains in `BankingManager`; single-item and deposit-all
UI routes refuse logs while permitted items can still deposit.

The original native item-policy acceptance supplies escaped logs. It exercises inside Drop/pickup, inside unsupported item use, outside
Drop, both source/target item-use orders, unrelated coin Drop, real banker access,
single deposit refusal, mixed deposit-all and reconnect. It checks no outside
log pile, exact remaining inventory, permitted bank contents and zero XP.
The 19 focused policy cases additionally cover region boundaries, metadata,
partial/silent writes, changed scope and presentation failure. The broader
policy audit remains in [PAR-65](BACKLOG.md).

The 2026-10-27 checkpoint passed all 87 content and 29 Runic unit-test files,
252 native simulation tests, 38 spell tests, seven Lunar native checks and the
ordinary Drop and Dream-log native checks. Workspace typechecking, the kit
runtime check, a fresh vanilla pack build and simulation compilation without
default features also passed. These targeted checks do not establish complete
quest or item-policy parity.


### Earned logs and actual death

`lunar_earned_logs_survive_protected_hurdle_death_then_expire_on_outside_drop`
starts at prepared dream milestone 170 with a rune axe, level-99 skills, low
health and an earlier completed chance lesson. It enters the tree trial through
the actual platform, starts through the owned Perceptive's conversation and
cuts four logs from four private trees. It abandons through the return platform,
drops the axe, toggles Protect Item through prayer-tab input and enters the race.
An ordinary failed hurdle supplies the fatal damage; the test injects neither
logs nor a death or random outcome.

Normal death must restore health outside the dream and retain all four protected
logs, remove the race guide and cancel the active race without awarding its
lesson. The earlier completion, quest milestone and XP remain intact. Reconnect
must preserve those logs and the earlier lesson. A real inventory Drop outside
then deletes every log without creating a ground pile. This exercises the escape
described by the [item reference](https://oldschool.runescape.wiki/w/Dream_log)
and the existing general death, prayer and disposal mechanisms together. It does
not establish every dream death, grave placement, Hardcore status policy or
full fresh-account progression.

The journey is the `lunar_earned_logs` test in the OSRS game's own suite, which is not part of this repository.

On 2026-10-27 the earned-log death journey passed against all 2,869 cached
collision map squares, including the prior-lesson and active-race assertions.
All 19 dream-log policy cases and Rust formatting/diff checks also passed.
