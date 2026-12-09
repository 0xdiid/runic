# Combat intent and accepted attack events

`combat:attack` reports an attack accepted by native combat after resource
payment and hit enqueueing. It includes discriminated attacker and target
references (`CombatTarget`), the captured attack type, optional declared spell
ID and launch tick. It covers player and NPC attacks, including misses. The
combat engine's separate `launched` output records acceptance; `prepared`
contains refused attacks too and must not establish a successful cast.

The simulation delivers these notifications after that phase's native damage,
XP and death bookkeeping. Listeners observe committed payment and may stop
future targeting without cancelling the launched hit. A refused payment emits
no event. Impact, damage and kill credit remain separate facts.

Delivery is best effort, not a durable transaction or acknowledgement. Listener
failure cannot undo payment or the attack, and restored pending hits do not
replay a launch notification. The bridge checks participant existence and the
captured combat lifetimes before hydrating references: an earlier listener
cannot make a later notification refer to a replacement actor with the same
ID. Content that needs recovery must persist its own accepted progression.

The vanilla Tutorial Island listener uses accepted Magic attacks on its chicken
pen to complete the Wind Strike lesson. Required spell, instructor proximity,
pen bounds, lesson and the decision to stop future targeting stay in OSRS
content. The unused OSRS kit `onNpcSpellCast` callback is retired. Native code
contains no tutorial, chicken, lesson or spell identifiers.

The spell regression checks no notification on refused rune payment, captured
spell/target facts, payment already visible to the listener, one manual launch
and no notification replay after checkpoint recovery. The frozen combat
recordings additionally require one launched fact per processed attack,
including misses, while preserving their original RNG, damage and XP results.

## Queued attack attempts

`combat:attempt` runs once per in-range combatant per tick before cooldown,
payment and preparation, including ticks when the cooldown prevents a launch.
It carries the same participant, type, spell and tick fields as the accepted
attack notification, plus `manualSpell` and `autocast`. It establishes intent
only: neither rune payment nor a launched hit can be inferred from it. Manual
spells remain manual while queued behind a cooldown.

Listeners can adjust a live encounter before accuracy and damage are rolled.
Preparation rechecks source context, participant lifetimes, targeting and reach
after the callback. Native actor relocation is visible to that reach check;
removed participants and cross-scene targets cannot produce the old attack.
This event is not a transaction: a listener's earlier effects do not roll back
if payment subsequently refuses. A restored queued interaction emits attempts
on later eligible ticks; restoring an already launched hit does not recreate its
original attempt.

`npc.combat.stat(name)` returns `{current, base}` for the five supported NPC
combat levels, using the live fighter and authored type respectively. Unknown
or unavailable stats refuse. It does not infer a level from max hit, equipment
or another NPC's profile.

Vanilla uses this boundary for Count Draynor's independent full-stat garlic
checks. Opening the coffin no longer applies damage or drains. Queued automatic
attacks with garlic drain full Attack/Strength by ten, full Defence by forty
and full HP by ten. Only the Attack drain prints the weakening message. Manual
spells and non-autocast Magic attempts do not invoke the effect. These rules
stay in content; no encounter or item identifier enters the framework. The
[encounter reference](https://oldschool.runescape.wiki/w/Count_Draynor) cites
Mod Ash's explanation of the independent checks and cooldown ticks. Exact
out-of-range behavior, +1 damage and reduced combat XP remain in PAR-62.

## Validation

On 2026-10-27 all 39 native spell tests passed (12.81 seconds), all 269 native
kit tests passed (117.60 seconds), eight frozen simulation differentials passed
(1.90 seconds) and seven combat fixture tests passed (0.14 seconds). The
no-default-features build and workspace typecheck passed. The JavaScript suite
passed 264 of 265 files in its first invocation; Vite's loopback listener was
denied by the sandbox. That one file passed when rerun with loopback binding
permitted. Formatting and diff checks passed.

The connected fresh-account tutorial passed through actual paid Wind Strike,
Home Teleport, exact starter supplies and the final reconnect in 89.72 seconds,
loading all 2,869 collision map squares. Its first full run reached departure
but a new bank assertion expected a compact item list; bank snapshots retain
empty slots and metadata. The corrected assertion checks exactly the occupied
contents and retains the complete snapshot for reconnect comparison. No bank
API or gameplay behavior was changed to accommodate the fixture.

The fresh vanilla bundle hash is
`2703a862fa4a27e50753fa8b119bdea424d7b0e87c29408f797f30b2de786f02`.
Exact OSRS tutorial presentation and wider progression acceptance remain TST-27.

## Queued-attempt validation — 2026-10-28

All 503 shared combat/simulation tests passed, including 41 spell tests, 282 kit
checks and the frozen combat/simulation recordings. The new spell cases verify
pre-payment observation, manual/autocast metadata, cooldown/checkpoint attempts,
stat reads and refusal to launch after listener removal or relocation. Workspace
typechecking, SDK runtime validation and the no-default-feature compile check
passed. All 272 discovered JavaScript test files passed across the full run and
two focused reruns: the generated host-method catalog needed its new stat method,
and the Vite listener required loopback permission outside the sandbox.

Native Count passive recovery and coffin/combat/reward/disposal checks passed.
The new independent-stat/cooldown/checkpoint garlic case passed in 50.72 seconds
with all 2,869 cached collision map squares. Its first version drained Strength
before aligning the clock, allowing a restoration tick before the tested input;
the fixture now aligns first, then drains. The encounter policy was preserved.
Fresh vanilla bundle: `e5d2eb9003dd6a7e28dacf0aff7bd17fbbe2411f726c828498236ccc0b9343a6`.
