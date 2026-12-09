# Native combat progression policies

Native combat evaluates shared kit policies for XP, incoming-hit floors,
attack-roll adjustments and rolled-hit adjustments. The XP/floor hooks were previously OSRS kit declarations
without native callers. Engine code contains no tutorial, activity, skill-cap
or game-item identifiers.

## Award and damage boundaries

Each native combat XP drop calls `getSkillXpAward(player, skill, baseXp,
{source: "combat"})` immediately before the player record is updated. Ordinary
combat quantization still truncates each adjusted award to tenths. A missing
policy keeps the base award. Invalid, throwing, asynchronous or effectful
policies award zero. A cap can retain the whole award that crosses its threshold
and reject later awards; native tests exercise that transition and a multiplier.

The existing combat hit processor calls the native minimum-hitpoints policy
before applying ordinary incoming damage. Zero retains lethal damage. A valid
floor limits damage without healing: a floor above current health leaves health
unchanged. Missing policies retain zero; invalid/effectful policies block this
hit's damage. Pending hits use the current policy after checkpoint restoration,
and removing protection allows the next lethal hit.

This boundary covers ordinary incoming combat hits. Reflected damage, status
and explicit scripted damage use separate paths and still need the ENG-83 audit;
this change does not establish an all-damage floor.

## Opponent level in combat XP

`XpAwardContext.combat.target.combatLevel` carries the host/ruleset's opponent
level when XP is earned. The core captures it before applied-hit callbacks
and effects; later target changes do not rewrite the award. Missing or
noncombat actor levels remain null. Older contexts can omit it. No level
formula, NPC ID or award multiplier is added to the neutral combat engine.

OSRS content's `pvpXp.ts` implements the
[documented PvP multiplier](https://oldschool.runescape.wiki/w/Combat#PvP_bonus_experience):
damage XP gains 2.5% for each complete 20 opponent combat levels, capped at
12.5%. It uses the captured base combat level. Cast XP, NPC damage XP, quest
and skill awards keep their own rules. Tutorial and Clan Wars restrictions
run first; Leagues continues to multiply the resulting vanilla award.

Unit coverage checks both sides of every band and missing/malformed facts.
A core test mutates the host level in the applied-hit callback and proves the
original earning context is retained, with XP based on clipped HP loss.
Native acceptance uses a prepared arena without combat-level admission limits,
legal prepared opponent skill records and natural paid attacks. It checks all
band boundaries, long-range Ranged/Defence sharing, Magic cast-versus-damage XP,
HP clipping, pending-hit restoration and no repeated awards. Opponent low HP
and regeneration timing are prepared to isolate the award boundary. This does
not prove world admission, earned skill progression or every activity exception.
It retains the native base XP coefficients and per-award tenths truncation;
exact fractional-rate/client-drop calibration remains a separate fidelity audit.

## Data-authored ordinary attack rolls

`npcTypes[type].combat.normalRoll` uses the same roll parser as a weapon's
`normalRoll` and special `roll`. Missing/non-object declarations retain ordinary
single-hit combat. `hitCount` and `maximumHitSplitCount` accept integer values
1..32; invalid values preserve the plan's defaults. The former evaluates that
many hits; the latter divides the maximum before damage RNG. An odd maximum
of 23 split in two produces independent ranges 0..11 and 0..12. This is not
a division of one rolled damage value. Accuracy is independent unless
`sharedAccuracyRollAcrossHits` requests sharing or a dependency is declared.

`accuracyMissFallback: {defenceType, damageType, ignoreProtectionPrayer?}`
retries failed accuracy once against another defence category, using the same
attack roll and maximum hit. Only failure of every primary accuracy roll
triggers it; an accurate zero or a hit reduced to zero by protection does not.
The retry does not rerun attack procs or draw damage for the failed primary.
Its damage category and optional protection bypass apply only to the fallback.
Shared accuracy also shares the selected category and the final accuracy
outcome; dependent blocked hits cannot retry. Missing or incomplete/unknown
categories leave the ordinary plan intact. Queued hits retain the resolved
category across snapshots; damage callbacks see that category while launch
traits retain the original attack type.

`hitDelayTicks` adds a delay for each hit to the normal flight. One launch
retains its attack clock and launch facts; queued hits retain their rolled
damage and reveal times across snapshots. Protection and flat armour apply
per hit using the existing evaluator. No NPC IDs or encounter rules are in
the parser. Seeded core tests cover draw order, independent misses, odd maxima,
protection and per-hit negative armour. The native simulation fixture queues
two delayed NPC hits and checks checkpoint delivery without replay.

Weapon profiles returned by `getCombatProfiles()` may also declare `normalRoll`,
so ordinary passives do not require a special-attack definition. The parser
honors the player's style slot. For compatibility, a legacy special registry
`normalRoll` takes precedence when both are present. Special attacks retain
their special plan; manual, autocast and powered spell attacks ignore ordinary
weapon plans. The latter also prevents a held weapon's legacy ordinary passive
from changing a spell's accuracy or damage rolls. The separate physical damage
stat override continues to compose with ordinary weapon plans.

The simulation fixture checks a weapon with no special definition, same-launch
paired hits with odd maxima, a normal cast's single hit and one rune bill,
special-plan isolation and legacy precedence. A separate powered-cast regression
reproduced two hits before excluding Magic attacks without a spell ID; it now
requires a single hit and a single charge payment. OSRS authors Torag's five usable
hammer forms, sulphur blades, glacial temotli and earthbound tecpatl in weapon
data. Their prepared native acceptance uses real Wield operations, checks
paired rolls and applied HP damage, preserves four/five-tick cadence through a
checkpoint and spends no special energy. This does not verify degradation,
set effects, animation mappings or an earned equipment/supply journey.
The target has prepared HP and the player uses supplied Protect from Melee.

`accuracyRequiresPreviousHit: true` makes later hits conditional on the preceding
hit's successful accuracy. Failed dependencies still emit misses at their
declared impact times, with zero successful rolls and zero damage. They skip
accuracy/damage RNG, pre-accuracy procs and the rolled-hit callback. Profile and
damage-range facts still determine their maximum. Later guaranteed-roll flags
or procs cannot bypass the dependency. Accurate zero rolls and protected hits
continue the chain; neither positive HP loss nor damage is the condition.
Missing, false and non-boolean declarations preserve independent rolls.

Seeded core tests cover three-hit chains, exact framework RNG consumption,
accurate zeros, protection, negative armour and later-guarantee refusal.
The native simulation checks natural first-hit success/failure, delayed
impacts and snapshots between strikes. The full-pack Wield test also covers
the dual macuahuitl's four-tick cadence, split maximum and one-tick monster
impact spacing, including a checkpoint with only the second hit pending.

OSRS now authors item 28997 with the spiked/mace style menu, including controlled
Stab, and a dependent two-hit plan. Its [weapon reference](https://oldschool.runescape.wiki/w/Dual_macuahuitl)
records developer confirmation of the accuracy dependency and odd-maximum
remainder; the [Wiki calculator](https://github.com/weirdgloop/osrs-dps-calc/blob/main/src/lib/PlayerVsNPCCalc.ts)
models the same conditional distribution. The pinned cache confirms two-handed
wear positions, 70 Attack/75 Strength requirements, +81 Strength and speed four.
[RuneLite](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/AnimationID.java)
names sequence 10989 `PMOON_MACUAHUITL_CRUSH`; the pinned sequence
decodes with priority six and eleven frames. The Stab animation retains the
existing mace fallback pending verification.

Blood Infusion's ordinary-world implementation is described below. The authored one-tick impact spacing currently also
applies against players; only monster spacing is established by the reference.
PvP timing, revision-specific RNG/proc ordering, rendered presentation and
encounter exceptions require gameplay traces before claiming full parity.

## Paid-launch attack-delay procs

`getCombatAttackDelayProc(context)` runs once after a primary launch pays, after
its primary hits roll, before they are queued. It receives captured launch
equipment, the current target, `special`, `baseDelayTicks` and a detached `hits`
array (`landed`, rolled `damage`, `maxHit`). Damage is before impact mitigation
and HP clipping. Secondary area opponents and later impacts do not rerun it.
The return is null or `{chance, rolls, deltaTicks}`. Chance must be finite in
[0,1], rolls an integer in [0,32], and delta a signed 32-bit integer. Read-only
capability checks reject writes, RNG, async results and deferred effects.

Positive chance, positive rolls and nonzero delta consume every requested
native trial, including chance one and trials after an earlier success. If any
succeeds, delta applies once. Zero/null/invalid/effectful policies consume no
chance RNG. The delta composes with the roll plan's speed delta, clips the cycle
at one tick and only changes the regular cooldown owned by this launch.
Snapshots preserve the resulting cooldown and queued hits; no proc receipt
is replayed at impact. IDs, equipment membership and probability stay in game
content. Core tests establish payment refusal, one call despite multihit/area
damage and delay composition/clipping. Simulation tests cover captured gear,
accurate zeros, checkpoint delivery, all-trial RNG and invalid/effectful results.

OSRS uses the hook for ordinary Bloodrager: full Blood Moon armour plus either
cached macuahuitl form declares chance .33, one trial per accurate hit and a
delta of -1. Two successes shorten by one tick, not two. This implements the
reference's 0..99 roll with success at 32 or below, giving 55.11% activation
when both hits are accurate. The [armour reference](https://oldschool.runescape.wiki/w/Blood_moon_armour)
also confirms broken pieces retain the effect. The content table includes
fresh, used, broken and LMS forms; cache inspection confirms their identities
and wear positions. LMS weapon 29850 now shares the ordinary weapon profile.
This does not implement LMS equipment confinement, activity progression or
degradation/repair.

`bloodrager_uses_each_accurate_hit_and_shortens_only_one_tick_through_checkpoints`
uses real Wield operations for fresh/used sets, prepared level-99 gear access,
Protect from Melee and a high-HP target. Broken pieces have no Wear option in
the pinned cache: that phase prepares their on-body break transition instead,
verifies the actual worn IDs and zero armour Strength bonus, then tests haste.
It checks natural proc/no-proc branches in fresh/used/broken
sets, no haste with a missing piece, actual three/four-tick cadence and saved
cooldowns. This is isolated mechanic acceptance, not an earned supply journey
or independent probability calibration. Exact OSRS RNG/proc ordering, set-effect
graphics, PvP timing and activity-specific exceptions remain open.

## Current-health launch costs and conditional timing

Roll plans may declare `currentHealthCost: {numerator, denominator}`. Both are
unsigned 32-bit integers, with a positive denominator and numerator strictly
smaller than denominator. A malformed declaration remains invalid and core
rejects the plan before accuracy/damage evaluation and payments, rather than
silently granting an attack with no health bill. Missing declarations retain
ordinary behavior. The valid nonlethal bill is `floor(currentHP * numerator /
denominator)`, charged once to the live source after other launch payments
succeed and before hits are queued. It uses current health, including excess,
and can round to zero at low HP. It is a resource debit, with no combat XP,
reflected hit, protection adjustment or on-hit callback. Native HP synchronization
publishes the changed skill state and saves it with pending hits.

`attackSpeedDeltaOnHitTicks` adds one signed cycle delta if any primary hit
passes accuracy, including accurate zero/protected hits. It composes with the
static and paid-launch delay policies, clips at a one-tick cycle, and consumes
no chance RNG. Extra area targets do not duplicate the bill or conditional
delta. Core tests cover low/current/excess health, payment refusal, invalid
fractions, misses, accurate zeros, multihit/area costs and exact RNG consumption.
Native simulation checks malformed plans, powered-charge refusal, both special
hits passing/failing independently over a dependent ordinary passive, and
checkpointed impacts that cannot charge again.

OSRS now registers Blood Infusion for both macuahuitl forms: 25 special energy,
a quarter of current health, 1.25 accuracy and maximum multipliers, then two
independent half-maximum rolls with monster impacts one tick apart. Full Blood
Moon gear is required, including already worn broken pieces. Any accurate
primary hit guarantees a one-tick shorter cycle through the conditional plan;
the ordinary Bloodrager chance hook remains disabled for specials.
The [weapon reference](https://oldschool.runescape.wiki/w/Dual_macuahuitl)
records developer clarification that the multiplier precedes splitting and
the advertised quarter-maximum minimum is not implemented. The authored
minimum therefore remains zero before the existing accurate-zero policy.

The full-pack `blood_infusion_pays_health_once_requires_the_set_and_guarantees_haste_on_accuracy`
case checks fresh/used/already-worn broken gear, low HP, both misses, missing
gear and insufficient energy. It verifies split maxima, no invented minimum,
the actual HP skill message, three/four-tick cooldown and no repeated bill after
a checkpoint. Prerequisites, levels, gear and target HP are prepared fixtures.
RuneLite's [spot-animation names](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/SpotanimID.java)
identify graphic 2792; the actual client decoder maps its pinned-cache config
to sequence 11054/model 51225. Sequence 10989 remains the attack animation.
This establishes asset mapping, not rendered-animation fidelity.

The Nightmare Zone absorption substitution is still absent. Exact PvP timing,
resource/proc ordering, activity exceptions and presentation need gameplay
traces before claiming complete Blood Infusion parity.

This acceptance also exposed an Eclipse set-slot error: `requiredEquipment`
used cache leg position 7, whereas native equipment records use canonical slot
6. The game rule and old prepared fixtures now use 6; the fresh-set native burn
case performs real Wear from inventory and asserts the resulting slot. Native
ordinary burn/capture/checkpoint and special conversion/refusal cases exercise
the corrected rule.

## Pre-accuracy chance policies

`getCombatAccuracyProc` receives detached launch attacker facts, the actual
opponent, attack type, optional spell/weapon IDs and tick. Optional actor
`protection` is the protected attack type observed from the native fighter;
absence means none. The hook returns null or `{chance, guaranteedHit?,
ignoreProtection?, maxHitCap?}`. Chance must be finite in [0,1], flags must be
booleans and the cap an integer in [0,2^31-1]. Invalid, throwing, asynchronous
or effectful results grant no proc and consume no proc RNG. Read-only capability
and deferred-job rejection apply as for the other combat policies.

A positive valid declaration consumes exactly one draw from the native rolling
stream, including chance one. Success can skip accuracy rolls and bypass
protection. A cap clips both RNG bounds after special-plan scaling/bonuses but
before the damage-range hook. Null/zero preserve the ordinary stream. Resolution
is per opponent/hitsplat, and queued hits retain the result without re-rolling
at impact or restore. Rune/ammo/charge payment remains unchanged. The core has
no actor IDs, game-specific chances or prayer constants.

Core seeded tests check proc/accuracy/damage RNG order, successful and failed
branches, full capped support, zero chance and clipping both bounds. The native
kit fixture rejects malformed/effectful declarations, including caught writes,
RNG, async returns and deferred writes, then checks a real paid cast and saved
hit. OSRS uses the hook for Verac's Defiler.

## Life leech from applied damage

`getCombatLifeLeech(context)` returns null or `{chance, damageFraction}` for a
positive applied ordinary hit from a living, identity-bound source. Both numbers
must be finite in [0,1]. Invalid/throwing/asynchronous/effectful results grant no
healing. This uses the same read-only policy capability and deferred-job checks.

`CombatAppliedHitContext` retains captured launch attacker facts and observes
the target at impact. `damage` is the actual HP removed after protection,
mitigation, minimum-HP policy and overkill clipping; `rolledDamage` is the saved
post-protection pending damage. Source `attackType` and actual `damageType` are
separate, as are launch `tick` and `appliedTick`. Missing/mismatched legacy launch
facts cannot grant leech. A source must remain alive and match the attack's
lifetimes, scene and visibility contract.

A valid positive chance/fraction consumes one native impact draw, even at full
HP or chance one. Success heals `floor(damage * damageFraction)`, capped at the
source's native maximum, preserving any existing excess. Zero damage, zero
chance/fraction and invalid policies consume no leech draw. There is no revival,
XP or reflected/status-damage leech. It runs before the game adapter's existing
hit side effects, including recoil; this is a defined framework order, not proof
of every OSRS simultaneous-effect ordering.

Native fixture acceptance uses accepted cast launch identity and prepared saved
hits to distinguish actual from pending damage, fractional flooring, maximum
clipping, existing overheal, dead/stale/mismatched sources, legacy facts and
zero damage. Checkpoints before and after impact prove healing is not replayed.
Captured eligibility remains fixed when live state changes during flight.
Separate schema tests reject invalid values, RNG, caught writes and asynchronous
or deferred effects. OSRS declares Guthan's healing
in content; the framework contains no brother IDs, one-quarter chance or OSRS
healing rules.

## Target skill drains

`getCombatTargetSkillDrain` receives `CombatSkillDrainContext`: the same
identity-bound launch/impact facts as life leech, plus detached `targetSkills`
entries `{id, current, base}`. Current combat-role levels come from the live
fighter, and HP comes from impact-time health. It runs on applied hits against
living players, including misses and blocked zero-damage hits. Content decides
whether accuracy or positive damage is required.

Return null or `{chance, skillId, amount}`. Chance must be finite in [0,1], the
skill must exist in the configured skill table and cannot be the HP role, and
amount must be an integer in [0,2^31-1]. Invalid/throwing/asynchronous/effectful
policies consume no drain RNG or levels. Positive chance/amount uses one impact
draw, including chance one. Success respects the configured skill minimum without healing an already lower value, changes no XP
and immediately updates the record, combat stat role and skill output. Later
hits in that tick observe the reduced value. Zero chance/amount does not draw.

Native fixtures cover blocked zero hits, misses, same-tick repeated drains,
combat Defence synchronization, configured-minimum clipping, unchanged XP and checkpoint
recovery before/after delivery. Schema tests reject HP/unknown/fractional skill
IDs, invalid amounts/chances, caught effects, RNG and async/deferred writes.
Karil's Agility ID, 25% chance and proportional amount are content-owned; there
are no NPC IDs, Agility roles or one-fifth rules in the generic implementation.

## Target movement-energy drains

`getCombatTargetRunEnergyDrain` receives identity-bound applied-hit facts and
returns null or `{chance, amount}`. Player actor facts now expose optional
`runEnergy: {current, max}` in native units. Attacker energy is captured at
launch; target energy is observed when the policy runs, including earlier
drains and movement regeneration. Older callers may omit it.

Chance must be finite in [0,1] and amount an integer in [0,2^31-1]. A valid
positive declaration uses one native impact draw, including chance one. Success
clips target energy at zero and marks it dirty for the next movement-frame
projection. It transfers no energy to the attacker and awards no XP or damage.
The policy can choose whether misses and protected zero-damage hits qualify.
Invalid/throwing/asynchronous/effectful or zero declarations do not draw/drain.
The same live-source/target and saved-launch identity contract as other impact
policies applies; reflected/status damage is excluded.

Native fixtures check current versus captured energy, same-tick repeated drains,
zero/low energy, clipping, no transfer, unchanged HP and checkpoints before/after
delivery. Their movement regeneration is explicitly disabled to isolate unit
arithmetic. Schema tests reject invalid values, caught effects, RNG and async
or deferred writes. Torag's separate full-pack acceptance leaves regeneration
active and checks its actual impact observations and client projection.
The generic layer contains no brother ID, 25% chance or 20% formula.

## Rolled-hit adjustments

`getCombatHitAdjustment(context)` receives detached attacker/target facts, the
source attack type, optional spell/weapon IDs, launch tick, accuracy result and
normalized rolled damage/maximum. Player facts include carried item quantities
and optional detached worn-item facts (`slot`, `itemId`, `quantity`, `charges`);
`charges` is the native item-type charge balance, not item-instance metadata.
NPC facts include their actual type. The attacker snapshot is captured before
payment and reused for secondary sweep targets, so spending an item cannot
change eligibility midway through one attack. Each target receives its own
facts. This policy runs after special-hit shaping and before hit enqueueing.
It does not change accuracy or the random stream.

Return integer `{damage, maxHit}` with `0 <= damage <= maxHit <= 2^31-1`.
A miss must retain zero damage. Missing policies preserve the roll. Invalid,
throwing, asynchronous or effectful policies suppress damage for that hit;
they do not waive attack costs. Host access uses the same read-only capability
and failed-job drain as XP/floor policies. Mutating detached input cannot change
inventory. Delayed hits store the result, including its maximum, and never
recalculate it at impact or after checkpoint recovery.

Vanilla's Count Draynor adapter adds one to rolled damage on landed hits and
one to maximum damage when the attacker carries garlic. Misses remain zero.
This applies across the native attack styles, separately from the automatic
attack stat debuff. The item/type IDs and arithmetic stay in content. The
[encounter reference](https://oldschool.runescape.wiki/w/Count_Draynor) describes
+1 damage and cites Mod Ash's confirmation of the maximum-hit increase.
Revision-specific minimum-hit/bonus ordering and unrolled damage paths remain
part of PAR-62; this mechanism does not itself transform poison, reflection or
scripted damage. Other encounter deficits remain in [BACKLOG.md](BACKLOG.md).

## Read-only evaluation

Policies may read persisted player state (`get`/`has`), variables, skill facts,
position and the canonical tick/time. They cannot write player/world state,
register or unregister handlers, schedule timers/microtasks, or consume the
simulation random stream. `Host.authorize` also guards sandbox-owned operations,
which otherwise bypass an engine host's `call` method. The prelude captures the
capability function privately, alongside its existing transport functions.
Diagnostic logging remains available.

Rejected operations invalidate the result even when a callback catches the
error. Promise jobs run under the same policy host, so a deferred write cannot
escape into a later normal entry. The native refusal matrix checks state writes,
registration, both random APIs, timers, timer cancellation, microtasks, promise
writes/results, invalid numbers and thrown errors. Failed policy calls also drain
pending Promise jobs under the restricted host before leaving the entry. A
regression first reproduced a write escaping after a queued job plus a thrown
error; throw and fuel-exhaustion cases now verify no later write, with the
sandbox remaining usable. It verifies unchanged random
state and registry size, and checks for escaped writes on the next entry.

## OSRS adapter evidence and remaining work

The existing vanilla declarations retain tutorial health at one, suppress awards
once a tutorial skill is already base level three, and disable combat XP under
the Clan Wars preference in its overworld activity. Hitpoints starts above that
cap, so tutorial combat must not add Hitpoints XP. The
[Tutorial Island reference](https://oldschool.runescape.wiki/w/Tutorial_Island)
supports the nonlethal combat rule, level-three training limit and no Hitpoints
training. These rules remain in vanilla content.

`tutorial_native_hitpoint_floor_protects_against_a_real_rat` prepares the melee
lesson and one health point, disables auto-retaliation through the real widget,
initiates an actual placed rat fight and walks away to stop the player's attacks.
The surviving rat keeps attacking while health remains one. Removing only the
prepared policy state lets that same ongoing attacker kill the player. This is
a prepared policy boundary, not fresh-account tutorial completion.

The connected new-character journey now also requires unchanged Hitpoints XP
across its earned melee and ranged kills. The separate Clan Wars check uses the
actual Disable-XP dialogue and white-portal entry, then checks native policy
outputs for combat/skill sources, activity membership and world-view isolation.
It does not prove a complete PvP encounter or all portal/refusal behavior.

Snapshot-only payment planners use this same capability and failed-job boundary.
Their former `Host.call` guard missed sandbox-owned registration, random draws
and timers. Native refusal/recovery tests now cover those operations and a
Promise write queued before a thrown planner error, without consuming runes,
changing locations or corrupting later valid retries.

The [shared XP award contract](XP-AWARDS.md) now freezes policy-adjusted
skill/quest rewards with earning transactions and applies the same policy to
immediate kit and native location-spell awards. Original and adjusted totals
remain separate, delivery never re-evaluates the decision, and pending awards
participate in native combat cap reads without counting receipted XP twice.
ENG-83/TST-27 retain the broader combat, damage-path and tutorial-fidelity audits.

## Validation

On 2026-10-27 all 269 native kit simulation tests passed in 113.77 seconds,
all 38 native spell tests passed in 15.12 seconds and all 13 sandbox checks
passed in 2.04 seconds. All eight frozen differential scenarios passed in 1.87
seconds. Compilation without default features, workspace typechecking, all 89
content test files and formatting/diff checks passed. The refusal matrices
include caught internal operations and jobs queued before both exceptions and
fuel exhaustion; subsequent normal entries remain usable.

The three tutorial native checks passed together in 142.57 seconds, covering
prepared departure, real-rat protection/removal and the connected fresh account
through mining, smithing, both combat lessons and the bank. The portal/preference
and native XP policy boundary passed separately in 21.37 seconds. Each loaded
all 2,869 collision map squares. A fresh vanilla build retained pack hash
`f05648f638ed60585be67fad273bb4f7abbc3a4f96d0982637df27431d8f1d62`;
this checkpoint activates existing content policy declarations rather than
introducing game rules into the engine.

## Rolled-hit validation — 2026-10-28

All 506 shared combat/simulation tests passed, including 43 spell checks and
target-specific primary/sweep finalization. The policy refusal matrix covers
invalid bounds, fractional/nonfinite values, miss-to-hit conversion, caught
writes, Promise writes, thrown callbacks, randomness and detached-input mutation.
A delayed spell retains adjusted damage after changing eligibility and restoring
a checkpoint; the strengthened focused case requires a landed positive hit and
checks its actual health delta. All 273 JavaScript test files, workspace
typechecking, SDK runtime validation and the no-default-feature compile check
passed. The OSRS unit matrix covers all three attack styles, accurate zeroes,
misses, absent/zero-quantity garlic and other actor/target identities.

Native Count stat reapplication, passive recovery and coffin/reward/disposal
regressions passed. The new prepared bow check passed in 26.78 seconds with all
2,869 cached collision map squares, including item removal in flight and stored
hit preservation. The stationary coffin tile has no projectile line of sight
from the initially chosen neighbour; the fixture now selects a cache-validated
pair instead of changing collision or bypassing native targeting.
Fresh vanilla bundle: `4a6949277f8145bdade8f95e3eaab9a7c530da1e8db5b421977443b7a039c961`.


## Elemental tome damage

Vanilla applies the authored standard elemental spell damage bonuses through
`getCombatMaxHitAdjustment`, before damage RNG. The native maximum is first
adjusted for Slayer eligibility, then the charged tome. Fire retains 1.1 in PvM
and 1.5 in PvP; water retains 1.1/1.2; earth retains 1.1 in PvM and no PvP damage
bonus. Each stage floors its maximum separately. The ordinary rolled-hit policy
now handles vampyre rules without tome rescaling, preserving the expanded native
damage range. Item IDs, spell sets, charge checks and factors remain in OSRS content.

The [maximum-hit formula](https://oldschool.runescape.wiki/w/Maximum_magic_hit)
and the Wiki calculator's
[`getPlayerMaxMagicHit`](https://github.com/weirdgloop/osrs-dps-calc/blob/main/src/lib/PlayerVsNPCCalc.ts)
implementation (inspected 2026-10-29) place the tome in the pre-roll maximum.
The general [magic damage page](https://oldschool.runescape.wiki/w/Magic_Damage)
has conflicting post-roll wording. The previous implementation followed that
wording; the explicit formula and calculator are the evidence for this correction.
Continue comparing revision-specific traces, especially PvP and minimum-hit rules.

Source equipment is captured before payment, so the last charge retains its
bonus after payment empties the tome. Payment/accuracy/curse eligibility is
unchanged. The content multiplier getter shares the same factor selection. The
legacy equipment-ID-only summary no longer assumes a charged fire tome always
supplies 50%; charge and opponent-kind facts are required by the rune policy.

Unit coverage checks all three tomes, PvM/PvP, wrong spells, non-magic/built-in
attacks, empty/stacked gear and invalid charge facts. A staged 31-maximum test
distinguishes Slayer-then-tome (38) from the reverse ordering (39). Native fixture
acceptance casts paid Fire Wave repeatedly with ordinary RNG and requires damage
10 and 21, which post-roll `floor(damage * 1.1)` could never produce. Real rune
bills and charge counts are checked, alongside the zero/last/two-charge pending-hit
checkpoint cases.

Full-pack acceptance independently observes the production maximum and rolled-hit
policies, preserving their results. Ordinary-RNG Fire Wave casts must reach both
previously skipped values. The native maximum is 22 before rolling; the later
vampyre policy leaves ordinary Giant hits unchanged. Protected-PvP controls verify
fire/water/earth maxima, final-charge debit/empty-form transitions, cast XP,
non-elemental rune costs and saved hits without a second debit. The older full-pack
uncharged/last/two-charge Fire Wave acceptance remains in place. The spell fixture
bundle and manifest are regenerated with the new maximum policy.

PAR-66 remains open for complete combined-modifier ordering, sunfire resource-priority traces,
encounter exceptions and
revision-specific traces. This correction establishes tome range selection,
not complete elemental-spell fidelity.

## Searing page preparation

Using burnt pages (20718) with sunfire runes (28929), in either direction,
opens a quantity prompt and converts the selected batch into searing pages
(28931). Each output consumes one page and 100 runes, with no skill gate or XP.
The material ratio and item identity follow the
[Wiki creation recipe](https://oldschool.runescape.wiki/w/Searing_page?oldid=14797239)
(inspected 2026-10-29); the pinned cache independently verifies all three genuine,
stackable item forms. The quantity prompt uses the existing crystal-dust pattern.
Its exact presentation and batch cadence still need revision-specific comparison
under [PAR-66](BACKLOG.md).

The OSRS recipe uses Runic's existing atomic production/exchange path. It
revalidates selected slots, item metadata and quantities after the prompt,
then plans both debits and output insertion together. Full inventories may reuse
exhausted input slots or merge output; capacity/overflow refusals preserve both
inputs. Focused tests include stale prompts and compensated failed writes;
full-pack native acceptance checks real item-use/count inputs, exact balances,
level-one creation without XP and output preservation through checkpoint recovery.
This supplies the item creation route; tome storage is described below, and
PAR-66 tracks remaining sunfire priority/encounter traces; the resource and range policies are described below.

## Elemental tome page storage

Fire, water and earth tomes load matching pages through a shared OSRS handler.
Each page supplies 20 charges, up to 20,000 charges. Removing pages refunds only
`floor(charges / 20)` intact pages and discards a partly used page. Fire tomes
also accept searing pages, with one page type at a time. These rules follow the
[fire](https://oldschool.runescape.wiki/w/Tome_of_Fire) and
[water](https://oldschool.runescape.wiki/w/Tome_of_Water) references inspected
2026-10-29; exact menu/presentation comparisons remain tracked by PAR-66.

New loads write the selected book's existing generic item-instance state, rather
than adding to a shared item-ID charge ledger. Distinct books keep distinct
balances. Searing fire tomes use the existing content-defined state byte (tag 1),
whose legacy wire name is `compostType`; ordinary page types use an absent tag.
The native item schema, saves and inventory exchange already support this state;
no tome IDs or page rules are added to Runic. The generic combat actor snapshot
now prefers an equipped item's instance charges, falling back to the ledger only
when instance state is absent. Rune-source checks, content multipliers and atomic
spell payment use the same precedence, including exhausted instances. Final-charge
payment clears the instance and changes the physical item to its empty form.

Loading and refunding use the existing production/exchange transactions, including
worn-book changes and legacy ledger migration. A caught or rejected inventory,
equipment or ledger write restores the entire operation. Confirmation callbacks
revalidate the selected book and its balance. Stateless legacy charged books keep
the old ledger behavior until a load/refund transaction moves or clears that pool;
this preserves existing saves without copying the balance into multiple instances.
Broader legacy save migration remains tracked by KIT-30.

Focused tests cover all three tome families, searing/burnt separation, independent
books, whole-page capacity, malformed metadata, refund space/overflow, worn edits,
failed-write compensation and instance/ledger payment precedence. Full-pack
acceptance loads two pages into a real book, leaves a second book empty, wields
it, casts a paid Wave spell and preserves the queued hit and 39-charge book through
checkpoint recovery. Actual Remove and Pages inputs then refund one intact page.
Prepared one-charge instances with stale 100-charge ledgers verify retained launch
bonuses, empty-form transitions, exact costs and saved hits for all four page cases.
Exhausted-instance controls with those same stale ledgers require ordinary maxima
and physical elemental rune payment, distinguishing precedence from another
positive-charge observation.
The preserved page type also drives the captured searing-page range policy below.
Direct sunfire-rune selection/payment uses the resource policy below.

## Damage RNG ranges and searing pages

`getCombatDamageRange` is an optional read-only policy immediately before damage
RNG, after native plan scaling/caps and pre-accuracy procs. It receives detached
attacker/opponent facts, the current inclusive `minHit`/`maxHit`, and `baseMaxHit`
(the sourced formula maximum before the maximum policy or plan damage scaling).
It returns inclusive integer bounds satisfying
`0 <= minHit <= maxHit <= 2^31-1`. Missing hooks or an explicit null retain native
bounds, including unusual special-plan ranges. Invalid, asynchronous or effectful
callbacks use `[0,0]`; payment/accuracy still proceed. The callback cannot consume
RNG. The core still uses its one ordinary inclusive uniform damage draw; rolled
transforms, protection and impact-time damage rules remain later stages.

Captured equipment facts now include detached optional item-instance state as well
as the resolved charge balance. It is copied before payment and saved with launch
data. OSRS content selects charged, single-item fire tomes containing searing pages
for the five standard fire spells. Stateless legacy facts do not guess a page kind.
The minimum is `floor(preTomeMaximum / 10)`, preserving stronger existing lower
bounds and respecting the final maximum. The pre-tome maximum uses the same pure
captured Slayer decision as the maximum policy, after the native equipment/prayer
and elemental-weakness formula. The tome's multiplier affects only the maximum.
The [searing-page reference](https://oldschool.runescape.wiki/w/Searing_page?oldid=14797239)
and [Wiki calculator](https://github.com/weirdgloop/osrs-dps-calc/blob/main/src/lib/PlayerVsNPCCalc.ts)
were inspected 2026-10-29 for the pre-tome minimum. This is a true roll range,
not a floor on damage already rolled. The existing successful-zero rule still
runs after RNG, including when ten percent rounds down to zero.

Seeded core acceptance checks every resulting value against an independent uniform
range oracle, distinguishes post-roll clamping, applies protection afterward and
checks unchanged RNG draw count. Content checks cover all five spells, pre/post-tome
rounding thresholds, Slayer composition, PvP, existing stronger bounds/caps and
ineligible/legacy/empty/malformed equipment. Native fixture refusal checks cover
null/missing policies, bounds, fractions, overflow, async work, forbidden writes/RNG,
misses, protection, paid casts and saved hits.

Full-pack acceptance creates searing pages from raw materials through real count
input, loads the tome and casts paid Fire Wave with ordinary RNG. It observes the
production range `[2,22]`, exact rune/base-XP costs and a natural two-damage hit.
Removing source gear and restoring the pending hit preserves its captured page
kind/balance and the actual two-damage impact. Protected PvP Fire Blast uses
`[1,24]` from a pre-tome maximum of 16; a natural one becomes zero after protection,
which distinguishes the minimum from the post-tome alternative of two. The final
charge retains those bounds after the item becomes empty, with no second payment
on restore. Broader modifier/encounter fidelity remains tracked by [PAR-66](BACKLOG.md).

## Sunfire cost selection and payment binding

The optional `runes.costs` provider selects raw resource costs from detached
`{spellId,costs,supplies,negated}` facts, before ordinary allocation. Null retains
authored costs; false, invalid arrays, asynchronous work or forbidden effects
refuse. Replacement recipes allow at most 64 entries; IDs and quantities must be
bounded integers, with duplicate quantities checked for overflow. Native combat
preflight and launch payment both run the policy. Content-driven
`magic.validateCast` asks the native validator for cost inputs, runs the same
read-only policy and revalidates a changed recipe. The selection-pass payload stays
internal to the runtime; ordinary validation results keep their existing shape.
No sunfire item IDs or spell sets are added to Runic.

OSRS also registers the missing fire-rune-on-Shrine-of-Ralos production route
(loc 52405), using the existing generic production exchange and receipted XP
contracts. It checks the selected inventory slot, requires effective Runecraft 33,
and consumes one physical fire rune, one sunfire splinter and one pure/daeyalt
essence per unit. Output is one/two/three runes at levels 33/49/98, with 9 XP per
pure essence or 13.5 per daeyalt essence. Daeyalt is consumed first and leaves pure
essence for a subsequent action. Twisted extracts add sixty output each, capped
at the level-multiplied base yield; the outfit bonus applies only to base yield,
with no additional ingredient costs or XP. Cache names in the appropriate worn
slots include dyed Raiments variants. Fractional outfit yield uses stochastic
rounding; exact rounding/RNG ordering remains a revision-trace requirement.

Sources inspected 2026-10-29: [sunfire rune](https://oldschool.runescape.wiki/w/Sunfire_rune),
[Shrine of Ralos](https://oldschool.runescape.wiki/w/Shrine_of_Ralos),
[twisted extract](https://oldschool.runescape.wiki/w/Twisted_extract),
[Raiments of the Eye](https://oldschool.runescape.wiki/w/Raiments_of_the_Eye) and
[daeyalt essence](https://oldschool.runescape.wiki/w/Daeyalt_essence). Native
acceptance verifies the pinned cache's shrine, supplies and outfit definitions,
actual placed-loc item-use, level thresholds, exact bills/base XP,
extract and full-outfit yield, two-action mixed essence and atomic overflow refusal.
Content tests verify malformed/stale inputs, failed output compensation and
once-only XP recovery before/after lost acknowledgement. This does not establish
complete Runecraft parity: acquisition, essence-pouch handling, lantern/pet effects,
presentation/timing and mixed-resource boundary traces remain under PAR-61.

OSRS declares sunfire rune 28929 and selects a full available enhanced fire bill
for the five standard fire spells, including with an infinite fire source. Other
fire-consuming spells can fall back to a full sunfire bill when ordinary physical
fire supplies are insufficient and fire is not free. This follows the
[sunfire reference](https://oldschool.runescape.wiki/w/Sunfire_rune), inspected
2026-10-29, for fire substitution, minimum damage and consumption alongside infinite
sources. Exact partial-stack, combination-rune and searing-page overlap priorities
still require revision-specific traces under PAR-66; the declared full-bill
selection is not proof of those boundary rules. Direct `magic.checkCost` calls
now run the same read-only selector against the native allocator's resolved
supplies and infinite-source exclusions. They accept an optional spell ID;
anonymous utility checks use ID zero. The native boundary strictly validates
selected costs before allocation, and the internal selection request is stripped
from the public result.

`magic.maxCasts` also accepts an optional spell ID (zero for anonymous utility
quotes). With a cost selector it allocates against a private copy of the supplied
stacks, subtracts each quoted bill and reselects against the remaining supplies.
Missing selectors retain the native static-cost fast path. Missing
`runes.costBatchSize` hints recheck after every cast; optional read-only hints give
a positive safe-integer bound on consecutive identical bills. The runtime clips
that bound to affordability and the requested limit, rejects invalid/effectful
hints and isolates callback arguments from its private accounting. Quotes never
pay or reserve resources, and real casts validate and pay separately.

OSRS bounds quotes at full-sunfire exhaustion or the ordinary-fire fallback
threshold. The latter counts the actual combination-rune drain, which can exceed
the nominal fire cost when the same runes also pay another element. Native tests
compare large resource phases, no-hint price changes before exhaustion, null and
missing policies, callback isolation and invalid/effectful hints. Full-pack
acceptance quotes maximum-sized ordinary/sunfire stacks, combination-rune and
standard-fire transitions, and infinite fire. Real bolt-enchant button/Make-X
input then creates forty ruby bolts (e) from four sets funded by two ordinary-fire
and two sunfire casts, with exact source bolts, other runes and Magic XP. Exact
revision-specific partial-stack priorities remain under PAR-66.

Launch context captures a versioned sunfire choice from detached inventory facts
and the accessible rune-pouch slots, composing with existing Slayer facts. The
range policy accepts that choice as well as charged searing pages. Atomic payment
receives both the selected costs before rune-saving and the captured game-owned
launch context. It recomputes accessible funds and rejects a different sunfire
choice or selected recipe. Loose runes pay first, then accessible pouch funds.
A validated rune-saving outcome may waive the bill while retaining the selected
spell variant; equipment charges still pay normally. Broader conservation traces
remain part of PAR-66.

Focused tests cover all five fire spells, infinite sources, utility fallback,
partial controls, pouch ownership, changed/missing launch facts, changed recipes
and saved bills. The generic native fixture exercises both validation paths,
forbidden writes/RNG/jobs, async values, integer/overflow/length limits, refusals
without XP/payment and the ordinary null fallback. Full-pack acceptance verifies
loose and loose-plus-pouch final bills, a fire staff, partial ordinary/infinite
controls and simultaneous last sunfire/tome costs. It checks real costs/base XP,
selected ranges and captured facts through restoration. Hiding sunfire from a
legacy source callback after capture must refuse the ordinary-fire replacement
without paying or granting XP. Actual High Level Alchemy input also pays five
sunfire runes and one nature rune, consumes its knife, awards 65 Magic XP and
creates the three cache-valued coins through the content validation path.
Direct-cost refusal tests exercise malformed and effectful selectors alongside
native casting. Actual Shadow Veil button acceptance covers loose/pouch sunfire
fallback, ordinary-fire preference, an infinite fire staff, partial-bill refusal,
exact costs, 58 Magic XP and cooldown refusal.

## Successful damage rolls

The optional, read-only `getCombatDamageRollAdjustment` policy runs immediately
following damage RNG through the existing generic `CombatHooks::transform_roll`
stage. It receives detached launch attacker facts and the actual rolled opponent,
plus `landed`, `damage` and `maxHit`. Its integer result must satisfy
`0 <= damage <= maxHit <= 2^31-1`; misses must retain zero damage. Missing policies
retain the native roll. Invalid, asynchronous or effectful policies use zero
damage and maximum at this stage. The policy cannot draw RNG or mutate state.
Protection, flat armour, special-hit shaping and impact-time immunity remain later
stages; this policy cannot revive damage suppressed by those stages.

OSRS content maps successful player zero rolls to one when the rolled maximum is
positive, across melee, ranged and magic, for both NPC and player opponents.
Misses, NPC attacks and non-damaging zero-maximum spells stay unchanged. This
preserves the doubled probability of one from rolling either zero or one; it does
not replace the native inclusive `0..maximum` RNG with a uniform `1..maximum` roll.
The evidence is the [successful-hit history](https://oldschool.runescape.wiki/w/Successful_hit)
and [maximum-magic-hit formula](https://oldschool.runescape.wiki/w/Maximum_magic_hit),
inspected 2026-10-29. Continue checking revision-specific zero-maximum equipment
edge cases and special cascades rather than applying a final one-damage floor.

Unit checks cover each style, opponent kind, source kind, misses, positive damage
and zero maximum. Generic native fixture checks cover missing/invalid/effectful
policies, protection ordering, paid casts and pending-hit restoration. Full-pack
acceptance observes the production callback without changing its results and
requires both natural accurate zero rolls and natural misses. Unprotected accurate
zeros become one; Protect from Magic reduces the same pre-protection one to zero.
Rune bills and saved queued results are verified independently.

## Attack-roll adjustments

`getCombatAttackRollAdjustment(context)` is an optional read-only policy over
detached attacker facts, the rolled opponent's `targetKind` (`player` or `npc`),
attack type, optional spell/weapon IDs, launch tick and `attackRoll`. Native
contexts now also include detached `target` identity/equipment facts and
`targetStatus` observations (hitpoints, freeze deadline and stun deadline).
These additions are optional in the SDK context type for older callers. The
core `RollCtx.target_ref` identifies the actual opponent of every primary and
secondary roll; the host reads status directly from that roll's fighter rather
than a stale world copy. No live target handle crosses the policy boundary.
The policy runs after native area/elemental-weakness adjustments and before
special accuracy stages and random accuracy evaluation. Attacker equipment uses
the same pre-payment snapshot as rolled-hit adjustment.

Return a safe integer from zero through `Number.MAX_SAFE_INTEGER`. A missing
policy retains the native roll. Invalid, throwing, asynchronous or effectful
results use a zero accuracy roll. Costs are still paid and special accuracy
rules, including forced outcomes, still apply. Policy evaluation cannot consume
RNG, write host state or leak queued Promise jobs into a later entry. The landed
result and damage are already frozen in pending hits, so this policy does not
run again at impact or checkpoint restoration.

Vanilla's water tome increases standard water spell accuracy by 10% in PvM and
20% in PvP, and standard binding/curse accuracy by 20%. Other tomes, zero charges,
other spells and non-magic/built-in attacks retain the roll. The content-side
accuracy getter shares this rule. The previously authored earth accuracy boost
is removed: the [earth tome reference](https://oldschool.runescape.wiki/w/Tome_of_earth)
lists a PvM damage effect, while the [magic damage table](https://oldschool.runescape.wiki/w/Magic_Damage)
and [standard spellbook reference](https://oldschool.runescape.wiki/w/Regular_spellbook)
describe water accuracy and curse/binding effects. Exact combined modifier order
and curse-strength timing remain PAR-66.

The full-pack native Water Wave check observes the actual policy's detached
input/output through test-only instrumentation that preserves its result. It
compares no charges, one charge and two charges, checks exact attack-roll
arithmetic and pre-payment equipment, and verifies actual rune costs and empty
tome transitions. Observation is published by a later tick handler; the policy
performs no host writes. It passed on 2026-10-29 in 20.70 seconds against all
2,869 cached collision maps. All 49 spell and 66 combat tests, eight affected
JavaScript test files, SDK checks, workspace typechecks and the no-combat build
pass. Native policy tests also cover missing-policy defaults, malformed values,
forbidden writes/RNG, queued-job isolation and accepted-cast costs/base XP after
accuracy refusal.


## Launch facts for delayed effects

Shared combat attacks now carry optional host-owned `launch_data` bytes. The
core captures them before rolls/payment and carries them through primary,
secondary and follow-up hits and serialized pending hits without interpreting
them. The default is empty; deserializing an older hit without the field also
produces empty data. Ownership is the queued attack's existing origin/lifetime
contract, and discarding that hit discards its payload.

The native host uses this facility for detached attacker facts captured before
payment on every accepted attack, including ordinary arrows and powered-staff
shots. Provider contract version 4 changes
`spells.debuffPercent(source, spellId, base)` from a live player argument to this
captured actor. It runs through the shared read-only provider boundary. Return a
finite percentage in `[0,100]`; a missing provider keeps the base value, while an
invalid/effectful provider refuses the stat drain. Independent spell effects,
accepted-cast costs and base XP remain separate. Custom providers must migrate
to the detached argument and matching SDK/engine builds.

Vanilla's water-tome curse modifier now reads the launch shield and charge
balance. A final paid charge retains the boost, removing the tome during flight
does not erase it, and equipping a tome after launch does not add it. The same
facts survive checkpoint recovery. Ancient sceptre curse strength also reads
the captured weapon. Legacy hits with no launch facts use the base percentage;
the engine cannot reconstruct their former equipment and does not guess from
current gear. Revision migration remains KIT-30.

The audit also exposed standard curses being rejected before launch because
their UI category is `utility`. Spell declarations now support an explicit
`combat` boolean, defaulting to the existing category rule when absent. The six
standard stat curses declare `combat: true` while retaining their utility
category. This routes manual casts through native target, reach, level, payment,
accuracy and deferred-effect processing. The [water tome reference](https://oldschool.runescape.wiki/w/Tome_of_Water)
specifies the 50% curse-strength boost and examples of 7%/15% drain.

Full-pack native acceptance casts Confuse, Weaken, Curse, Vulnerability, Enfeeble
and Stun against prepared targets through cached projectile reach. Each pays the
final tome charge and exact non-substituted runes, earns exact base XP, restores
its pending hit and drains the correct stat by the boosted percentage. Misses
pay their normal costs; the check uses naturally landed casts. This is prepared
spell acceptance, not earned equipment or account progression. It passed on
2026-10-29 in 49.86 seconds against all 2,869 collision map squares. Core coverage
checks primary/secondary/follow-up payloads and legacy deserialization; native
checks cover in-flight equipment changes, checkpoint recovery, legacy fallback,
effectful/malformed percentages and preservation of an independent freeze effect.

Validation for this checkpoint: all 506 simulation tests and ten core combat
tests pass. The final 51-spell rerun includes independent-effect preservation
after a rejected curse modifier. Eleven affected JavaScript test files, SDK
runtime checks, workspace typechecks, the no-combat build, formatting and
whitespace checks pass. All native fixture bundles were regenerated.


## Binding equipment at launch

Binding-duration bonuses now use the same detached launch equipment as curse
strength. The game adapter matches captured slot/item/quantity facts against the
spell's `bindingEquipmentBonuses`; it no longer reads the caster's live worn
items when a projectile lands. Removing qualifying gear during flight preserves
the bonus, and gear equipped after launch supplies none. Checkpoint restoration
retains this decision's source facts; legacy pending hits without launch data
use the base binding duration.

The [swampbark reference](https://oldschool.runescape.wiki/w/Swampbark_armour)
gives two extra ticks each for the helm, body and legs, producing 14/22/30 ticks
for Bind/Snare/Entangle. The [ice spell reference](https://oldschool.runescape.wiki/w/Ice_spells)
gives Ancient sceptre extensions of one, two and three ticks for Ice
Burst/Blitz/Barrage. Spell sets, equipment IDs and tick bonuses remain declared
by OSRS content; this change reuses the existing shared launch-data mechanism.

Prepared full-pack acceptance covers all six spell durations after gear removal
and pending-hit restoration, plus late-equipping refusals for Bind and Ice
Burst. The spell/gear/unlock supplies are prepared; spell launches and their
naturally landed hits use native input. A focused fixture also covers legacy
hits without source facts. Combined modifier ordering and the remaining spell
effect audit stay PAR-66.

Binding snapshot validation on 2026-10-29: all 67 combat tests, 51 spell tests and
five OSRS ruleset tests pass. Full-pack acceptance passes in 61.25 seconds with
all 2,869 cached collision maps. Formatting and whitespace checks pass. This
reuses provider contract version 4 without adding a new SDK or host method.


## Blood-spell healing

The four standard Ancient blood spells share `BLOOD_HEALING_RULES` in OSRS
content. The OSRS adapter heals from the landed, rolled damage before target
HP clipping or incoming damage suppression. A spell's optional
`healTargetImmunityFlag` names a combat-definition flag; the imported Sotetseg,
Zebak, Warden and DT2 wight variants declare it. Ordinary damage immunity alone
does not block blood leech. These tags apply to blood spells, not the separate
Sanguinesti or blood-fury effects.

Equipment matching uses the same detached launch facts as binding duration:
slot, item and quantity one. Bloodbark adds 200 basis points per piece to the
base 2,500; supported Ancient sceptres multiply by 11/10 and activated Zuriel
staff variants by 3/2. Current arithmetic combines that rate before flooring
`rolledDamage * rate / 10_000`. Blood ancient sceptres declare a cap bonus of
1,000 basis points of **base** HP, giving 108 at level 99. The cap cannot compound
from an existing boost; healing also cannot reduce an already higher HP value.
Legacy pending hits without launch facts receive the base rate and cap.

References: [blood spells](https://oldschool.runescape.wiki/w/Blood_spells),
[bloodbark](https://oldschool.runescape.wiki/w/Bloodbark_armour),
[blood ancient sceptre](https://oldschool.runescape.wiki/w/Blood_ancient_sceptre),
and Jagex's [9 April 2025 fix](https://secure.runescape.com/m=news/farming--autocast-qol-improvements?oldschool=1).
The Wiki retains an early-rounding note citing 2023; Jagex's
[October 2024 investigation](https://secure.runescape.com/m=news/gielinor-gazette---october-2024?oldschool=1)
identified inherited bloodbark rounding code, followed by the 2025 sceptre fix.
Combining the nominal rates before flooring is our interpretation of the later
fix, not a verified revision-237 integer trace. Resolve that discrepancy in
PAR-66 before claiming exact blood-healing arithmetic parity. Zuriel world/area
eligibility and broader encounter/phase behavior also remain open there.

Runic's combat-to-player-state synchronization raises the existing generic
health boost when a combat effect exceeds the previous maximum. Earned HP XP
preserves current overhealed health; explicit XP resets retain their documented
clamp. Skill save/load and subsequent healing/damage then see consistent health.
No spell or equipment IDs enter that framework path.

Validation: fixture acceptance covers base and individual/full bloodbark rates,
Ancient and Zuriel multipliers, in-flight gear swaps, overkill, damage immunity,
blood-leech immunity and checkpoint restoration. Native full-pack Blood Blitz
acceptance covers six gear/cap cases, exact rune payment, both in-flight and
post-impact checkpoints, and all 37 imported immunity tags against cached names.
A separate generic skill test covers XP, level-up, persistence and later damage.
These checks validate the declared implementation, not the unresolved reference
rounding or complete encounter fidelity.


## Shadow-sceptre stat drains

All four shadow spells now declare `statDebuff.additionalStatsEquipment` through
`shadowStatDebuff`. Supported working shadow sceptres (28266 and locked 28476)
add Strength and Defence to the ordinary Attack drain. The OSRS adapter selects
those stats from authenticated launch equipment (slot, item and quantity one),
deduplicates them and uses the existing read-only `debuffPercent` provider once.
The existing Ancient-sceptre multiplier therefore applies to all eligible stats:
11% for Rush/Burst and 16.5% for Blitz/Barrage. IDs and spell declarations stay in
OSRS content; Runic's launch-fact and provider contracts are unchanged.

Each stat independently refuses another spell drain while below its base level.
An already reduced Attack level does not prevent draining an untouched Strength
or Defence level. Players retain the existing minimum level of one; NPC drains
use their native stat profiles. Removing the sceptre in flight preserves its
extras; equipping it after launch does not add them. Legacy pending hits without
launch facts retain the ordinary Attack-only base drain. Invalid read-only
provider results refuse the entire stat-drain component, preserving independent
spell effects as before.

References: the [Ancient sceptre effect table](https://oldschool.runescape.wiki/w/Ancient_sceptre)
and [shadow ancient sceptre](https://oldschool.runescape.wiki/w/Shadow_ancient_sceptre).
Full-pack acceptance casts all four spells through cached geometry, verifies
exact rune costs and restores pending projectiles after removing the weapon.
Additional cases cover ordinary sceptres, late equipping and a pre-existing
Attack drain. The fixture checks Rush and Blitz against level-99 players and
NPCs across 32 gear/legacy/per-stat cases, including all three stats already
reduced. Its Blitz expectation distinguishes a 16.5% drain from truncating the
percentage to 16%. Boss-specific stat-drain immunity, caps and recovery policies
still need the PAR-62/PAR-66 encounter audit; this checkpoint does not establish
them.


## Smoke-spell poison

The four smoke spells now declare a 1/8 poison chance and severity 10
(Rush/Burst) or 20 (Blitz/Barrage), rather than guaranteed poison with only an
initial damage value. `smokePoison` declares the supported Ancient sceptres'
11/10 severity multiplier. The OSRS adapter matches authenticated launch gear,
so removal in flight preserves the bonus and late equipping does not add it;
legacy projectiles without launch facts use base severity. Player-applied
poison requires positive applied damage, independently of the rolled damage
used by blood healing. Native poison immunity, an active immunity timer and
existing venom refuse poison before its chance roll. Legacy `poisonDamage`
declarations remain supported, with guaranteed chance when none is declared.

The adapter maps severity to the existing damage-tier/progress state:
`damage = (severity + 4) / 5` and
`hitsSinceDecrease = (5 - severity % 5) % 5`, using integer division.
At a 30-tick interval, severity 11 starts with one hit of 3, then five of 2 and
five of 1 (18 total); severity 22 starts with two hits of 5, then five at each
lower damage tier (60 total). These are ordinary saved poison fields, requiring
no new checkpoint format or OSRS-specific severity arithmetic in Runic.

Runic adds `inflict_poison_with_progress` for applications that compare remaining
decay progress within the same damage tier. A stronger application can restore
that progress; a weaker one cannot shorten it. The existing next-hit timer,
venom/immunity guards and legacy `inflict_poison` behavior remain intact.

References: [smoke spells](https://oldschool.runescape.wiki/w/Smoke_spells),
[Ancient sceptre](https://oldschool.runescape.wiki/w/Ancient_sceptre), and
[poison](https://oldschool.runescape.wiki/w/Poison). Fixture acceptance checks
base/boosted severity, full resulting decay, PvP/PvM, gear swaps, legacy launch
facts, declared zero/certain chance, immunity timers, NPC immunity and zero
applied damage. It restores both pending hits and the resulting poison state.
Full-pack acceptance uses unmodified production chance, actual casts against
private Hill Giants, all four smoke spells, paid runes and restored projectiles;
it requires naturally observed procs and non-procs. This is not a statistical
measurement of the probability or a complete world-timing trace.

Remaining PAR-66 work includes smoke-sceptre healing suppression, Zuriel
modifiers/eligibility, poison-protective equipment, NPC idle poison clearing,
and exact first-hit clock/reapplication behavior against revision-specific
recordings. The focused decay evidence does not establish those behaviors or
all NPC immunity classifications.


## Poison-protective equipment

`CombatRules::poison_immunity(world, target)` is a neutral framework query for
resistance to **new** poison/venom applications. The default returns no
resistance. Native `player.skills.inflictPoison` consults it before updating the
status, so scripted hazards and native OSRS hit effects can share the game rule.
It neither cures existing statuses nor installs a lasting immunity timer.

The OSRS adapter retains NPC type immunities and interprets the content-owned
`ruleset.poisonProtectionEquipment` rows for players. Each row matches the
current equipment slot, one physical item, its item ID and minimum item-type
charge balance. The three working serpentine/tanzanite/magma forms declare
poison immunity and full venom immunity with at least one scale. Empty forms,
zero charges, wrong slots and stacked items do not qualify. Defensive protection
is checked at application time: equipping before impact protects; removing or
depleting before impact removes protection, including after checkpoint restore.
No OSRS IDs or equipment rules enter the framework query or host route.

Reference: [serpentine helm passive effects](https://oldschool.runescape.wiki/w/Serpentine_helm).
Fixture acceptance checks all three forms across seven equipment states for
both poison and venom hit effects, plus scripted poison and the neutral ruleset.
Full-pack acceptance checks all three charged/empty forms, native scripted
poison refusal, existing poison and venom damage through restored checkpoints,
and re-equipping. Equipping a charged helm does not cure or pause a pre-existing
status. The immunity query does not itself spend scales.

Remaining work is explicit in PAR-66: exact final-charge ordering, gear-swap
charging policy, offensive venom weapon-class coverage, other protection
items/hazards and broader encounter immunity data. The current
checks establish protection from the declared current balance; they do not
establish complete serpentine-helm or poison-system parity.


## Equipment combat charge drains

`combatChargeDrains` now supports an explicit `slot` and `chargeSource`:
`instance` spends the worn physical item's state; `itemType` spends its existing
item-type charge ledger. An omitted slot/source retains the legacy weapon-slot
instance drain and its saved timer. Explicit rules use independent clocks bound
to slot and item. Only one correctly slotted physical item qualifies. A debit
clamps the balance at zero and can replace the item with its declared empty form.

The new runtime clock map is saved with the player and included in replay roots.
Snapshots without the field default to an empty map while retaining the legacy
weapon timer. Pending explicit clocks survive checkpoint restoration and native
reattachment, so reconnect cannot repeat the entry cost or restart its interval.
Clocks retire when the item is removed/replaced, its rule disappears, or the
existing active-combat window expires. Returning to combat or equipping an
eligible item starts its declared entry debit. These are framework scheduling
rules; game IDs, slots, costs, intervals and empty forms arrive as content data.

OSRS declares serpentine, tanzanite and magma headwear against the same item-type
scale ledger used by charging and poison protection: ten scales on entry, then
ten every 90 active combat ticks, converting to the matching empty form at zero.
The existing toxic-staff weapon declaration retains its independent 100-tick
period. Reference: [serpentine helm costs](https://oldschool.runescape.wiki/w/Serpentine_helm).

Fixture acceptance runs ledger headwear, legacy weapon-state charges and an
explicit-slot instance item concurrently at 90/100/20-tick intervals. It checks
checkpoint/reconnect continuity, root sensitivity to pending debit times, legacy
snapshot defaults, idle cost, disengagement/removal and malformed slot/quantity
refusal. Full-pack acceptance uses real incoming Hill Giant attacks with player
auto-retaliation off, verifies the 90-tick boundary through restore/reattachment,
all three empty-form transitions and loss of poison protection after depletion.

Debits run in native post-combat bookkeeping, alongside legacy weapon billing.
Exact last-scale ordering within a batch of incoming effects, gear-swap charging
policy and the active-combat window still need revision-specific recordings.
Remaining offensive venom weapon classes and other charged equipment remain in PAR-66;
these checks do not establish every depletion or equipment-use rule.


## Venom weapon launch equipment

Declared venom weapons now select their helm modifier from authenticated native
launch facts. The matching head item must have quantity one and positive
item-type charges at launch. Removing it or spending its last scales afterward
preserves that attack's modifier; equipping or refilling it during flight does
not create a bonus. The source ID/kind must match the attack. Legacy payloads
without facts and mismatched sources use the weapon's base chance, rather than
reading current gear. Defensive target immunity still reads current target
state at impact.

The native host now serializes its existing pre-payment actor facts on **all**
accepted attack kinds, using the same generic opaque launch-data channel and
checkpoint/lifetime contracts. This fixes missing context on arrows and built-in
powered-staff attacks without putting item IDs or status rules in Runic. Spell
provider contract version 4 and the payload's optional legacy default are
unchanged. Intrinsic weapon chance, target-kind overrides and eligible styles
remain in OSRS `weaponVenom` data.

Fixture acceptance declares base chance zero and an NPC helm chance of one to
isolate modifier selection, with a separate explicit zero-damage boundary. Twenty
arrow/spell cases cover removal, late equip/refill, empty/stacked headgear,
missing/mismatched source facts, PvP base chance, zero applied damage, NPC
immunity and conversion to poison. Full-pack acceptance pays the final Trident of the Swamp charge and
checks real powered attacks after helm removal/depletion and checkpoint recovery.
It covers all three helm forms, including the attack that spends the helm's last
scales, and naturally observes non-guaranteed venom for late/refilled/legacy
helm facts at the production base chance.

References: [serpentine helm](https://oldschool.runescape.wiki/w/Serpentine_helm),
[venom weapon table](https://oldschool.runescape.wiki/w/Venom), and
[noxious halberd](https://oldschool.runescape.wiki/w/Noxious_halberd).

## Helm-only venom and poisoned ammunition

OSRS data now declares a 1/6 helm chance for ordinary melee and a 1/2 chance for
poisoned melee weapons, thrown weapons and consumed poisoned quiver ammunition.
These additional classes require an NPC target and a charged, single-item helm
in authenticated launch facts. A poisoned arrow merely carried while throwing
an ordinary dart does not qualify; weapons using internal stores/charges do not
read unrelated quiver ammo. Last-arrow and last-dart attacks retain their class
after payment. Missing launch facts cannot create a helm-only proc.

The explicit catalog contains 158 poisoned weapon IDs and 75 ammunition IDs in
25 base families, checked against revision-237 cache names, equipment positions
and template flags. Four unused poison prototypes are excluded. Names are used
only in acceptance auditing, never runtime classification. Each ammunition
variant inherits its base weapon-tier compatibility and projectile. Blurite
crossbow and blurite/silver bolt compatibility are also declared; the rune
crossbow rejects dragon bolts and their poisoned/enchanted forms. Existing
explicit poisoned-thrown visuals retain precedence.

[Jagex's November 2017 update](https://oldschool.runescape.wiki/w/Update:Buy_50,_Item_Changes_and_QoL)
explicitly excludes the emerald-bolt poison ability and requires positive damage
for the helm enhancements. `helmMinimumDamage` now gates helm modifiers,
including intrinsic venom-weapon boosts; it does not change intrinsic base venom
eligibility. The dedicated helm page limits its passive to NPCs, while the Wiki's
[passive-effect summary](https://oldschool.runescape.wiki/w/Passive_effect)
claims ordinary non-poisoned melee can envenom players. The implementation
follows the dedicated page; resolve that conflict with revision-specific traces
before treating ordinary-melee PvP as settled.

Twenty-six additional fixture cases isolate the two declared rate classes with
0/1 boundaries while preserving natural accuracy and damage rolls. They cover
weapon/ammo classes, unused quiver ammo, payment, impact-time swaps, emerald
exclusion, empty/late helmets, PvP exclusion and restored pending hits. The zero
applied-damage boundary explicitly replaces one queued damage value. Full-pack
acceptance audits the cache catalog and uses actual sword, poisoned dagger,
last-dart, last-arrow and last-bolt attacks, unchanged production proc rates,
helm removal and pending-hit restoration, observing natural procs and non-procs.

PAR-66 still needs complete poisoned/venom weapon variant/style coverage, the ordinary-melee PvP reference
conflict, the authored Noxious halberd PvP exception's revision-specific comparison,
intrinsic zero-damage eligibility and exact activation/roll timing. These checks
do not establish complete offensive poison/venom parity.


## Ordinary poisoned weapon and ammunition hits

`ruleset.poisonedEquipment` is now the shared catalog for ordinary poison and
helm-only venom. Its 158 weapon IDs have explicit styles and severities; its 25
ammunition families share ordered poison severities 6/11/16. Compatibility and
projectile generation consume the same ammunition families. Native cache audits
check the IDs, suffix grades, styles and template exclusions. Runtime code does
not infer effects from item names.

`weaponPoison` declares melee chance 1/4, ranged chance 1/8 and minimum applied
damage one. Ordinary melee grades use severity 20/25/30, karambwan poison uses
30, and the abyssal tentacle uses 20. Ranged grades subtract 14 severity: the
partial first damage tier gives totals **7/18/34**, rather than five full ticks
at every damage tier. The existing generic progress-aware status API represents
this without new OSRS rules in Runic. These values follow the
[poison mechanics and weapon table](https://oldschool.runescape.wiki/w/Poison),
[karambwan poison](https://oldschool.runescape.wiki/w/Karambwan_paste), and
[abyssal tentacle](https://oldschool.runescape.wiki/w/Abyssal_tentacle) references.

Weapon IDs/styles come from the accepted pending attack. Quiver classification
requires authenticated captured equipment and a weapon that actually consumes
the quiver; it survives the last-ammo payment and subsequent swaps. Legacy
payloads retain direct poisoned-weapon effects, but cannot infer their former
quiver from current equipment. Target poison protection, timed immunity, living
status and existing venom are checked at impact before the proc roll. Existing
venom cannot be downgraded. The current adapter processes helm venom first and
ordinary poison afterward; exact RNG/effect ordering remains a trace comparison.
An authored special-attack poison effect replaces the ordinary weapon roll,
preserving Binding Tentacle's independent special chance.

Fifty-four PvP/PvM fixture cases exercise all three melee/ranged grades,
karambwan poison, tentacles, thrown weapons, arrows and bolts, full decay totals,
last-ammo payment, gear swaps, legacy/mismatched facts, unused quiver ammo,
current protection, timed immunity, existing venom, zero damage/chance,
stronger-poison preservation, progress refresh and special-roll replacement.
Only proc rates are set to 0/1; the zero-damage boundary explicitly changes one
queued hit. Production full-pack acceptance also observes natural poison
procs/non-procs for dagger grades, darts, arrows and bolts through payment and
pending-hit restoration alongside the existing helm-venom cases.

Remaining work includes poisoned ammunition in weapon stores, swamp-lizard
melee poison, remaining coating/recoating details, complete special/area exceptions and
comparison of effect order, NPC poison clearing, first-tick clocks and
reapplication against revision-specific recordings. Declared intervals and
fixture decay totals are not proof of exact live-server timing.


## Poison coating and cleaning

The shared catalog now declares 47 weapon families in addition to the 25 ammo
families. Ordinary weapon-poison grades 187/5937/5940 coat one melee item or up
to five darts, knives, arrows, bolts or javelins per vial. The selected input
stack supplies the batch; another matching slot cannot pay for a stale click.
The current recipe replaces the reagent with an empty vial and grants no XP.
The batch limit follows the [weapon-poison reference](https://oldschool.runescape.wiki/w/Weapon_poison%28%2B%2B%29).
Confirm exact empty-vial byproducts, direct recoating/grade changes, relevant
world restrictions and messages against revision-specific recordings; those
behaviors are not settled by the cache or recipe tests.

Coating uses generic production `beforeExchange` plus exchange outputs: selected
slot costs, output merging, capacity and overflow checks commit together.
Refused or partially acknowledged writes compensate through the existing
production contract. Partial stacks need room for their poisoned portion;
consuming the whole input stack can release its slot. Unrelated item metadata
is not rewritten. Stateful input weapons/reagents are refused rather than
silently losing instance data.

Cleaning and existing karambwan coating now derive their family mappings from
the same catalog. This adds the previously omitted Keris and corrupted
spear/dagger variants to cleaning while preserving Bounty Hunter upgrades.
The cloth cleans the selected entire ammunition stack and remains reusable;
intrinsically poisonous tentacles are excluded. Silk can now be soaked with
regular or sliced-banana Karamjan rum to make the cloth, retaining the rum as
in the [cleaning-cloth guide](https://oldschool.runescape.wiki/w/Cleaning_cloth).

Content acceptance coats and cleans all 216 ordinary family/grade pairs and all
15 karambwan families, with separate checks for partial stacks, both click
directions, capacity, overflow, stale inputs, metadata and failed-write rollback.
Native full-pack acceptance audits all 231 removable poison identities against
the pinned cache and uses actual inventory-use packets for cloth creation,
coating and cleaning across melee weapons, thrown ammo and quiver ammo,
including Keris, Bounty Hunter and corrupted forms. Saved coated outputs survive
restoration; full-bag cases distinguish whole and partial input stacks. Inputs
are prepared fixtures, so these checks do not prove every supply acquisition or
Herblore brewing route. Full skill progression remains PAR-61.


## Weapon-poison brewing supplies

Herblore now includes both coconut-milk poison routes. A cactus spine makes
weapon poison+ (unf), finished with red spiders' eggs at level 73 for 165 XP.
Cave nightshade or farmed stackable nightshade makes weapon poison++ (unf),
finished with poison ivy berries at level 82 for 190 XP. Unfinished mixing gives
no XP. The existing ordinary weapon-poison route remains level 60/137.5 XP.
References: [weapon poison(+)](https://oldschoolrunescape.fandom.com/wiki/Weapon_poison%28%2B%29),
[weapon poison(++)](https://oldschool.runescape.wiki/w/Weapon_poison%28%2B%2B%29),
and [cave/farmed nightshade](https://oldschool.runescape.wiki/w/Cave_nightshade).
The dedicated poison(+) recipe's 165 XP is retained; the red-spiders'-eggs page's
190-XP description conflicts with that recipe and is not used for the rate.

The existing production/Make-X path owns timing, selected first-unit slots,
batches, interruption, costs and XP receipts. Unfinished recipes can now declare
stackable primary ingredients instead of requiring quantity one. Alternative
primaries for the same unfinished output have separate queued action identities;
existing unfinished action names are unchanged. Each potion consumes one
nightshade from its selected stack. Quest and effective-level checks still run
when the menu opens and when each scheduled unit executes.

Content checks make two-unit batches from all four ordinary/extra-strong/super
routes, check exact costs/XP, boosts, gates, metadata, selected slots and depleted
batches, and verify queued interruption and failed-write compensation for
stackable nightshade. Native full-pack acceptance starts with prepared raw
supplies and a Druidic Ritual unlock, cracks coconuts, pours milk, uses real
Make-X packets to brew each new route, then coats and cleans arrows with the
earned poison. Unfinished and finished queued work both survive checkpoint
restoration/reattachment with exact costs and one XP grant. Native refusal checks
also cover missing quest unlock and insufficient effective levels.

These prepared inputs do not establish complete Farming, Skavid-cave access,
ingredient gathering, fresh-character quest progression or every Herblore
method. Those remain in PAR-60/PAR-61 and the skill-method matrix audit.


## Ice-sceptre accuracy and target observations

The composed spell-equipment attack-roll policy gives working Ice ancient
sceptres 28262/28474 a 10% accuracy increase for Ice Rush/Burst/Blitz/Barrage
against living, unfrozen targets outside the declared five-tick freeze-immunity
window. The source must be a single equipped weapon in the captured launch
facts. Ordinary Ancient sceptres, other spells, stacked gear and legacy contexts
without target observations retain their prior roll. Water-tome policy remains
spell-specific; ice spells do not gain its standard-water accuracy bonus.

OSRS data now declares freeze immunity for the two Champion of Scabaras forms
and The Forsaken Assassin (11482/11483/12328). Both the accuracy policy and actual
freeze application consult that same declaration. The runtime still lacks a
complete NPC freeze-resistance catalog; absence of a declaration preserves the
prior model's behavior and does not prove an NPC is freezable in OSRS. The zero
freeze deadline is now treated as never frozen, fixing an artificial immunity
window during the first five world ticks. Actual thaw deadlines retain their
immunity window. Accuracy reads the target at the roll; freeze application
checks its current state at impact, so immunity can expire during flight.

Content checks cover all four spells, both sceptre forms, PvP/PvM, frozen/grace/
exact-thaw boundaries, never-frozen targets, declared NPC immunity, wrong gear,
missing facts and tome composition. Four native fixture cases exercise actual
binding effects before world tick five, distinguishing never-frozen, currently
frozen, grace-period and declared-immune targets. A neutral core regression gives primary
and secondary NPC/player opponents different hitpoints/freeze deadlines and
verifies each roll's identity/status pairing. Full-pack native acceptance
observes the unmodified policy for all four paid ice spells, frozen/grace/immune
targets and an ordinary-sceptre control. It verifies exact attack-roll arithmetic,
actual rune costs/base XP and pending-hit restoration after source-weapon
removal, including the captured duration bonus.

References: [Ice ancient sceptre](https://oldschool.runescape.wiki/w/Ice_ancient_sceptre),
[freeze mechanics](https://oldschool.runescape.wiki/w/Freeze),
[Champion of Scabaras](https://oldschool.runescape.wiki/w/Champion_of_Scabaras),
and [The Forsaken Assassin](https://oldschool.runescape.wiki/w/The_Forsaken_Assassin).
PAR-66 still requires complete NPC resistance/encounter-phase coverage, partial
resistance durations, Grasp's source-specific immunity interval, PvP
caster-distance release, and revision-specific combined-modifier ordering.
Native area bonuses, elemental weakness and game-owned spell-base formulas now
read the actual opponent from each roll, including secondary targets. A native
fixture sweep gives the two NPCs different area/weakness eligibility and checks
exact accuracy and maximum-hit arithmetic in both directions, separately and
combined; enchanted Magic Dart likewise distinguishes each NPC’s task status.
The fixture observes accuracy without replacing its result. These authored
sweep tests complement the native spell area path below; neither establishes
complete freeze or spell-modifier fidelity.


## Native spell area targets

Games may author `SpellData.areaTargets`: a square radius around the primary
opponent's root tile, a total target cap, optional candidate footprint overlap,
same-kind selection and a multi-combat requirement. Missing or malformed
metadata retains single-target casting. The neutral combat hook
`additional_targets` receives live combat state and merges unique opponents
into the roll plan. Each secondary rolls independently and retains its own
lifetime, identity and launch facts through pending-hit persistence. All hits
share the original successful cast payment and travel time. Accepted launch
records include secondary opponents so PvP engagement and combat notifications
observe them; refused resource payments establish no accepted launch.

OSRS `withSpellRules` declares radius one, nine total targets, footprint overlap,
same-kind targets and multi-combat for all four burst and four barrage spells.
Runic contains no Ancient spell IDs. The native selector excludes the source,
primary, dead actors, other planes/scenes, another player's private NPCs,
non-attackable NPCs and single-combat candidates before filling the cap. Each
secondary player also passes current PvP area, level, initiation/skull-prevention
and content eligibility checks. Players and NPCs are traversed in stable ID order.

Fixture acceptance covers stacked opponents, candidate footprint edges, outside
geometry, planes, dead/non-attackable/private NPCs, scene views, all three
multi-combat boundaries, absent/invalid metadata and refused rune payment.
PvP checks cover safe/locked/private-view opponents and retaliation with skull
prevention; NPC-targeted area casts do not spread to players, or vice versa.
Full-pack acceptance casts all eight real spells at thirteen stacked NPCs with
three invalid low-ID candidates. It verifies the nine-target cap, independent
secondary hits after a primary splash, exactly one rune bill/base-XP award,
restored per-target Ice freezes and Shadow drains, and Blood healing from every
rolled opponent. Contrasting NPC defence stats exercise genuine random rolls;
the test does not replace RNG or hit results.

Reference: [Ice Barrage](https://oldschool.runescape.wiki/w/Ice_Barrage) describes
nine targets, the 3x3 area and independent accuracy; the
[multicombat reference](https://oldschool.runescape.wiki/w/Multicombat) describes
large-target true-tile anchoring. Primary-target Slayer damage carryover is implemented below. Remaining PAR-66
work includes exact target priority, footprint and
line-of-sight edge cases, multi/single boundary exceptions, encounter rules,
and movement between selection and impact. Stable ID order is deterministic,
not evidence of the reference game's priority. Compare these details with
revision-237 traces before claiming complete area-combat fidelity.


## Captured game context and maximum-hit policies

`getCombatLaunchContext(context)` runs once before rolls or payment with detached
source, primary opponent, attack type, optional weapon/spell IDs and attack tick.
The optional result becomes `attacker.context` in subsequent roll policies and
the native saved launch payload. It is game-owned JSON: Runic does not interpret
its fields. Nested wire-reference keys beginning with `$` are rejected. Missing,
throwing, asynchronous or effectful callbacks omit the context. Existing read-only
policy restrictions prevent writes, RNG use and queued-job leaks. The SDK now
rejects callback Promises instead of silently serializing them as empty objects.

`getCombatMaxHitAdjustment(context)` runs before damage RNG over detached actors,
attack metadata and the native maximum. It returns an integer in `[0, 2^31-1]`;
invalid/effectful results use zero, while absent callbacks retain the maximum.
Explicit roll-plan maximum overrides retain their existing precedence. This
seam changes the damage range before rolling rather than multiplying an already
rolled value and skipping possible damage values. Accepted damage/maxima and
captured context survive pending-hit checkpoints without re-running either hook.

OSRS captures native Slayer assignment variables and the primary NPC identity
for magic attacks made with imbued headwear. Its pure task matcher is shared
with existing live task matching. A pinned-cache audit identifies all 72 equipable
imbued mask/helmet forms, including mask charge states and alternate imbue/recolour
forms; both native magic and existing equipment code use the authored catalog.
Eligible magic accuracy increases by 15% for each actual on-task NPC. Maximum
magic damage increases by 15%, rounded down before RNG; for all eight burst and
barrage spells, that decision follows the primary opponent's assignment even
when a secondary is off-task. An off-task primary cannot acquire carried damage
from an on-task secondary. PvP, unimbued headwear, exhausted/invalid assignments
and legacy hits without captured facts receive no new bonus.

Content checks cover the full headwear/spell matrix, off-task primaries and
secondaries, exact flooring, single-target/built-in attacks, malformed task
counts, ordinary gear, PvP and absent launch facts. Native fixture checks cover
once-only capture, saved launch data, rejected reference/Promise results,
forbidden writes/RNG and queued-job isolation, with accepted rune payment even
when the maximum policy refuses. Full-pack acceptance observes the production
launch, maximum and accuracy policies for helmets, all three mask imbue sources,
unimbued/no-headwear controls, off-task primaries and exhausted assignments;
it checks real rune/base-XP costs, per-target arithmetic and checkpoint recovery
after removing the helm and clearing the live assignment.

References: [Black mask (i)](https://oldschool.runescape.wiki/w/Black_mask_(i))
for the 15% magic bonus and charge/imbue forms, and
[Ice Barrage](https://oldschool.runescape.wiki/w/Ice_Barrage) for primary-target
damage carryover and independent accuracy. This does not complete native target
modifiers: Salve precedence/additive magic-damage rules are implemented below;
compare combined Tome/weakness/equipment ordering and audit player-specific transformed task forms
and encounter exceptions against revision-237 traces. Melee/ranged target-bonus
integration remains separate. No Slayer IDs, task variables or multipliers were
added to Runic.


## Additive target damage and Salve magic

`getCombatDamageBonusPercent(context)` receives detached actors, attack metadata
and `baseMaxHit`. The native magic profile adds its returned percentage points
to equipment and prayer damage before the single flooring step. Fractional
values are supported. The optional hook accepts finite values from -100 through
`2^31-1`; absent, malformed, asynchronous or effectful results add zero. The
existing maximum policy still runs afterward, before damage RNG. The neutral
core hook is `magic_damage_bonus_percent`. Game-specific item rules and attribute
names are absent from Runic.

NPC roll/launch facts now include optional `species`, copied from the game's
authored combat attributes using the existing native normalization. OSRS applies
Salve only to the actual opponent with the `undead` attribute, rather than
inferring susceptibility from appearance or NPC names. The three ordinary
imbued Salve forms declare 15%, and the three enchanted imbued forms declare
20%; the pinned-cache acceptance audits every eligible item ID, equipment slot
and non-noted/non-placeholder form. Unimbued amulets add no magic bonus.

Salve accuracy replaces Slayer accuracy on an affected opponent. Salve damage
joins the additive equipment/prayer phase and suppresses the later Slayer
multiplier. For area spells, Salve is evaluated separately on each opponent;
living targets never inherit it. A primary whose Salve bonus overrides Slayer
cannot carry that suppressed Slayer multiplier to living secondary targets.
Captured primary species supports that decision alongside the captured task.
Equipment is captured before payment, and queued results remain fixed through
later gear removal, assignment clearing and snapshot restoration.

Content checks cover all six amulets and all eight area spells, both target
directions, stacking/precedence, ordinary amulets, malformed/stacked equipment,
PvP and missing/non-undead attributes. All six authored Barrows brothers are
spectral without the undead attribute and receive no Salve bonus. Generic
fixture acceptance distinguishes additive flooring from multiplying an already
rounded maximum: base 30, equipment 20% and extra 20% yield 42 rather than 43.
It also checks fractional/negative inputs, invalid bounds/NaN/infinity, forbidden
writes/RNG, async/queued-job refusal and accepted rune costs. Full-pack acceptance
uses real spells and damage equipment, all six imbue variants, ordinary/no-helm
controls, living/undead primary and secondary opponents and a Barrows spectral
control; it observes exact production bonus/accuracy/maxima, one real rune/base-XP
bill, saved launch facts/maxima and no policy re-evaluation at impact. The real
gear case also requires a result that distinguishes additive from multiplicative
rounding.

References: [Maximum magic hit](https://oldschool.runescape.wiki/w/Maximum_magic_hit)
for the additive phase, [Salve amulet(ei)](https://oldschool.runescape.wiki/w/Salve_amulet(ei))
for non-stacking and multi-target behavior, and
[Undead attribute](https://oldschool.runescape.wiki/w/Undead_(attribute)) for
susceptibility versus spectral appearance. Continue auditing complete NPC/encounter
attributes, combined modifiers and revision-specific area boundaries. Fractional cache equipment percentages are now preserved as described below.
Melee/ranged
Salve integration and the rest of PAR-66 remain open.


## Fractional equipment bonus precision

Runic retains existing integer equipment bonus columns and adds optional signed
`bonus_milli` residuals, measured in thousandths of a point. The cache adapter
splits the already-declared tenths-of-a-percent parameter without discarding its
remainder. Equipment aggregation sums residuals in integers and carries whole
points into the original bonus columns; opposing signs remain meaningful.
Player combat inputs retain the residual array, and `equipment.bonuses()` exposes
the combined numbers, including fractional percentages. Integer-stat formulas
floor the combined bonus at their existing integer boundary. Magic percentage
damage keeps the remainder through the final damage calculation instead.

Magic damage combines equipment, prayer and the generic additive target bonus
at thousandth-point precision. Declared floating percentages are rounded to the
nearest supported subunit; wide integer arithmetic performs the final division
once. This also prevents binary floating-point under-rounding such as
`floor(200 * 1.005)` becoming 200 instead of 201. Bounds/saturating arithmetic
retain finite integer output for extreme native declarations. OSRS item IDs or
new OSRS mechanics are absent from these framework changes.

Legacy player combat snapshots default missing residuals to zero. Zero-only
residuals are omitted from serialized combat inputs, and equipment aggregates
omit the extra vector when empty. Both old whole-point fields and the SDK's
number-array equipment API remain supported. Same-build state roots include
the new cached fractions, detect mutations after a cached root and survive
snapshot restoration. Already queued damage/maxima remain fixed after gear
removal or restoration.

The pinned-cache audit finds exactly six equipable fractional magic-damage item
forms: Seers ring (0.2%), four Seers ring (i) cache forms (0.5%), and Nature's
reprisal (12.5%). Full-pack acceptance covers every form through actual equipment
loading, the public bonus readout, paid Ice Barrage/Fire Surge inputs and
checkpoint/reattachment. Ward/boots/ring/weapon combinations distinguish lost
remainders at real maximum-hit thresholds; eight cases gain a maximum hit and a
ninth verifies two half-points carrying into a whole point. Slayer and Salve
cases verify their existing stages after the retained equipment fraction. Real
rune/base-XP bills, state roots and in-flight gear removal are checked.

Neutral core checks cover exact 0.5% thresholds, mixed signs, prayer/additive
composition, physical integer rounding, legacy JSON defaults and fractional
serialization. Native fixture checks cover aggregation, public display, negative
clamping, rooted cache mutation and checkpoint recovery. References:
[Seers ring](https://oldschool.runescape.wiki/w/Seers_ring) documents the 0.2% to
0.5% imbue change; other item values are audited directly from the pinned cache.
Continue PAR-66's combined modifier/order, encounter, transformed-target and
melee/ranged integration work; these checks establish this precision path,
not complete combat parity.


## Defensive level policy

`getCombatDefenceLevel(context)` supplies the defender's current Defence level
before the native defensive prayer, stance and formula constants. The underlying
`CombatHooks.defence_level` defaults to the supplied level. It runs once per roll
profile for both player and NPC defenders, including each actual area-attack
secondary target. Native formula handling still owns melee/ranged equipment
columns, magic's level blend, prayer/stance flooring and plan roll multipliers.
Only the Defence input changes; the Magic level and equipment bonuses do not.
The live fighter, visible skills, equipment gates and XP are not mutated.

The optional read-only gamemode hook receives detached `attacker` and `target`
facts, `attackerPosition`/`targetPosition` (`x`, `y`, `level`) from that roll's
fighters, attack type, optional spell/weapon IDs, launch tick and `defenceLevel`.
The attacker retains the existing captured launch facts; `RollCtx.target_ref`
selects the current actual opponent. Positions are native combat coordinates;
canonical remapping of instance coordinates is not part of this context.
There are no live actor handles in the input. Game policy may perform authorized
fact reads using the actor IDs, including native player unlock varbits.

Return an integer from zero through `2^31-1`. A missing policy retains the native
level. Invalid, fractional, overflowing, throwing, asynchronous or effectful
results also retain that level and log a refusal. Attempted host writes and RNG
remain forbidden even when the callback catches their errors; queued jobs cannot
leak effects into later entries. This fallback neither grants an arbitrary
maximum defence nor sets it to zero. A valid zero is accepted. The policy draws
no random numbers. Accuracy/damage already frozen in a pending hit are not
recomputed on impact or restoration, even if the defender's policy state changes.
Accepted spell costs still commit normally.

Fifteen combat fixture tests pass, including new player/NPC and all-style checks
that establish pre-prayer/stance/magic-blend placement, unchanged source stats
and each primary/secondary target identity. Native policy acceptance covers zero,
normal, invalid, caught effect/RNG, asynchronous and missing-hook results while
preserving RNG and inventory and refusing delayed writes. A separate native PvP
spell check pays its rune bill, observes the actual defender/coordinates, changes
policy state after launch, restores the world with the projectile pending and
verifies unchanged landed/damage/maximum and no second policy call. Its fixed
accuracy/damage and four-tick flight are fixture preparation, not OSRS rules.
The non-combat `kit-sim` build also passes. All eleven SDK fixture packs were
rebuilt after the API addition.

Vanilla uses this hook for the
[Charm of Defence](https://oldschool.runescape.wiki/w/Charm_of_Defence), whose
reference states five defensive levels against Camdozaal golems. Content checks
active types 10689/10691/10693, player defenders, canonical Camdozaal coordinates
and native ownership varbit 12101 before adding five, capped at the native integer
limit. Other NPCs/rubble, player attackers, NPC defenders, planes and out-of-ruins
positions retain the native level. The coarse canonical region gate and its
behavior in relocated/mapped scenes need additional traces. Five levels are
reference-backed; insertion before prayer rather than another invisible-bonus
stage remains a content-ordering choice to verify against revision-specific
OSRS recordings. No golem IDs, area boundaries, varbits or charm rules were
introduced into the framework.


## Golembane weapons

Vanilla now composes a pure target-tag policy into the existing attack-roll and
maximum-hit hooks. Barronite mace 25641, its equipable locked form 25643 and
unnoted granite hammer 21742 require a captured single main-hand item matching
`weaponId`, a player melee attacker and the actual NPC opponent's `golem` tag.
The four active Camdozaal forms now declare that missing tag; their rubble does
not. Existing tagged targets elsewhere use the same policy without a location
or NPC-ID whitelist. Tag coverage outside these corrected forms still needs the
data audit in DAT-10.

The published [weapon contract](https://oldschool.runescape.wiki/w/Golembane_weapons)
and [mace reference](https://oldschool.runescape.wiki/w/Barronite_mace) give 15%
accuracy/damage for the mace and 30% for the granite hammer. Each applies to the
current integer roll/maximum and floors separately. The maximum changes before
native damage RNG, preserving all intermediate damage values. The existing
special plan still applies its later accuracy/damage stages. Ranged, magic,
NPC attacks, PvP, carried/offhand items, mismatched worn facts, noted items and
placeholders retain their input values. All OSRS item IDs and eligibility live
in content; the framework's detached read-only contracts are unchanged.

There is an unresolved source discrepancy: the
[Wiki calculator implementation](https://github.com/weirdgloop/osrs-dps-calc/blob/main/src/lib/PlayerVsNPCCalc.ts)
currently includes the mace's 23/20 damage stage but only the granite hammer's
13/10 accuracy stage. This policy follows the published weapon contract for
mace accuracy. Exact revision-237 accuracy, rounding order with other physical
equipment bonuses, melee Slayer/salve stacking and special-attack exceptions
remain under DAT-10/PAR-62. Tests establish the declared policy and native hook
placement, not a direct comparison with the live OSRS server.

Validation: 91 focused content tests cover eligibility, integer flooring, input
immutability and existing Slayer/tome/sunfire composition. The native golembane
fixture uses unmodified RNG and captures base/result rolls and the subsequent
damage bounds for all three supported weapon forms against four Camdozaal forms,
a Gargoyle and an untagged Goblin. At accurate style/99 stats, mace maximum
17 becomes 19 and granite maximum 20 becomes 26 against tagged targets; the
untagged target retains its base values. Native last-tome-charge and captured
Slayer-task/per-target-area-accuracy regressions also pass. Equipment and actors
are prepared; this does not establish earned weapon acquisition or complete
encounter/special/Slayer parity. Content typecheck, pack build and Rust formatting
pass without framework contract changes.


## Physical Slayer and salve policies

Vanilla now captures assignment facts once through `getCombatLaunchContext` for
eligible physical headwear. Roll callbacks use those detached facts and the
actual opponent, without querying live player variables. The cache-authored
catalog has 96 melee mask/helmet variants, including all 72 imbued forms used for
ordinary ranged accuracy/damage. Carried headwear and invalid quantities do not
qualify. The cached task matcher and its remaining/original-count checks are
shared with the magic policy and native Slayer consumers.

Melee Slayer scales each integer attack roll and maximum by 7/6; ordinary ranged
Slayer requires an imbue and scales by 23/20. Eligible Salve takes precedence:
basic variants use 7/6 and enhanced variants 6/5. All eight Salve forms work for
melee; ranged accuracy and ordinary ranged damage require an imbued form.
The cache's Eclipse atlatl variants and hunter's spear use melee-style headwear
and Salve eligibility for their Strength-scaling maximum, while their accuracy
retains ranged eligibility. The three declared Strength-scaling base weapon inputs are now implemented
below; other nonstandard base weapon formulas remain separate. References: [Slayer helmet](https://oldschool.runescape.wiki/w/Slayer_helmet),
[Salve amulet(i)](https://oldschool.runescape.wiki/w/Salve_amulet%28i%29), and the
[Wiki calculator](https://github.com/weirdgloop/osrs-dps-calc/blob/main/src/lib/PlayerVsNPCCalc.ts).

The shared native contract now supplies optional non-magic observations:
`baseAttackRoll` or `baseMaxHit` before its environment stage, and
`environmentBonusPercent` already included in the ordinary input. These are
numbers in detached read-only facts; they expose no new host capability and
contain no OSRS identifiers, coefficients or assignment logic. Magic retains its
existing facts because its weakness/additive stages need a separate contract.
Callbacks still receive the adjusted input and defaults/refusals retain native
behavior. Older callers may omit the observations; accurate environment
recomposition requires the matching native update.

The physical content policy floors its factor before reapplying the declared
native environment percentage. Ordinary ranged Slayer damage instead adds that
percentage to its 15% bonus: formula maximum 20 with a 50% environment bonus yields
33. Salve stays multiplicative with the environment. Golembane follows the
physical target policy as a separate floored stage. Craw's charged bow 22550 now
has its missing `wilderness_bow` profile, matching its existing charged-ammo rules;
previously it fell back to melee. The profile has four-tick base speed and the
shared bow animation/projectile family.

The policy also captures chinchompa primary facts, carries primary task maxima
and excludes primary Salve from secondary maxima. This has content-level tests;
shared chinchompa accuracy, secondary eligibility, the suppressed-primary-Slayer
fallback and full native area acceptance still require revision-237 traces under
PAR-66/DAT-10. Other physical weapon formulas, special overrides, Avarice/surge
precedence, dragon/demon/crystal modifiers and exact cross-stage rounding remain
part of PAR-62/DAT-10. This is physical target-bonus progress, not complete Slayer,
equipment or multi-target parity.

Validation covers 179 focused content tests, including all catalogued headwear,
Salve style gates, immutable captured assignments, environment arithmetic,
chinchompa modifier context, Strength-scaling ranged modifiers and existing
magic/golembane/sunfire composition. The native physical fixture compares the
96-item catalog against equipable cache records and drives fifteen real attack
scenarios with whip/shortbow and charged Wilderness weapons. It observes the
native formula basis, adjusted input, returned maximum/accuracy and subsequent
damage RNG bounds. Charged weapons use prepared per-instance state and the
runtime's configured ammo slot; access, equipment and assignments are prepared.
The fixture does not prove complete earned Slayer progression or final-ether
charge/form-transition behavior.

Shared read-only policy validation, full typecheck, SDK checks, fixture-pack
builds and combat-disabled compilation pass. Native spell/golembane regressions
cover last-tome-charge damage and captured-task/per-target area accuracy without
changing their existing contracts.


## Crystal bow armour modifiers

Crystal armour now modifies native ranged accuracy and maximum damage through
the existing detached combat policies. All identifiers and weighting stay in
the OSRS game: head/body/legs contribute weights 1/3/2, each granting 5% accuracy
and 2.5% damage. The [published piece bonuses](https://oldschool.runescape.wiki/w/Crystal_equipment)
give a complete set 30% accuracy and 15% damage, without an additional set bonus.
The old provider's equal piece weights and reversed accuracy/damage totals are
replaced by the same content-owned calculation.

The [OSRS Wiki calculator](https://github.com/weirdgloop/osrs-dps-calc/blob/main/src/lib/PlayerVsNPCCalc.ts)
applies Crystal before Slayer/Salve and floors each stage. The native policy
uses its supplied formula basis before the environment stage so target bonuses
cannot erase Crystal. At 99 Ranged on Accurate, Faerdhinen with body/legs and an
imbued on-task Slayer helmet goes from base maximum 29 to Crystal 32 to Slayer
36; reversing those stages would give 37. Accuracy uses the same stage ordering.
Partial sets work independently, and unrelated bows, inactive armour, Gauntlet
forms, inventory-only pieces and incorrect equipment slots do not qualify.

The pinned-cache catalog includes active ordinary and recoloured armour plus
Crystal/Faerdhinen bow forms. Previously missing corrupted/recoloured bow profiles
now retain their family's ranged styles and five-tick base cycle. Crystal
bow charge lifecycle, earned quest access and revision-specific
projectile/animation fidelity remain under PAR-66/DAT-10. Faerdhinen launch
charges, armour recharging and positive incoming-NPC charge consumption are
covered separately below. Authoritative combat facts now exclude empty normal
armour stores from the modifier; BR forms remain charge-free. The legacy
ID-only provider still uses active identity when no balance is supplied.

Acceptance covers all eight armour subsets, variant eligibility, immutable facts,
exclusion gates and stage-sensitive Slayer/Salve arithmetic. The native fixture
performs real Wear/Wield inputs in eight prepared attack scenarios, checks
formula inputs and damage RNG bounds, and restores a checkpoint during combat.
A separate native cache check compares all four catalog groups with the pinned
definitions, excluding notes, bought templates and placeholders. These tests use
prepared levels/equipment/assignments; they do not establish earned progression.

## State-backed ammunition depletion and Faerdhinen

The shared ammunition declaration now accepts `depletedItemId` alongside
`charged`. A weapon's instance state supplies its ammunition count; after a paid
positive-to-zero transition, the configured item replaces it in the same worn
slot, with quantity preserved and instance state cleared by default.
Opted-in consumption tracking retains the state/history through replacement.
Appearance follows that replacement. No additional resource is debited at impact, so already paid
queued hits survive depletion and checkpoint restoration. An omitted or invalid
successor leaves the old item with zero charges; malformed successor data never
silently removes the ammunition bill. If a launch callback has replaced the worn
weapon, projection of the old ammunition store cannot overwrite its replacement.
All item identifiers, resource rules and messages come from game content.

The [published Faerdhinen degradation rule](https://oldschool.runescape.wiki/w/Bow_of_Faerdhinen)
spends one charge per shot, successful or missed; neither Ava's equipment nor an
elven signet preserves these charges. The content ammo table now declares that
bill for active 25865 and its inactive successor 25862. Inactive/empty bows cannot
use arrows instead. Missing charge state grants no implicit balance. Corrupted
forms retain their charge-free attacks. The empty-charge message is authored;
exact native wording remains unverified.

Framework acceptance exercises a final-charge two-hit launch, guaranteed ammo
recovery that cannot preserve internal charges, untouched quiver ammunition,
appearance, depletion, zero-charge refusal and queued-hit checkpoint recovery.
The native fixture covers two charges, a forced missed final shot, absent/zero
state, inactive-with-arrows refusal and a corrupted-bow control, with an assembler
and elven signet equipped. The existing Crystal armour fixture now explicitly
prepares Faerdhinen charges instead of relying on free attacks.

Bank charge configuration, corruption progress and its conversion cost,
inactive item stats and revision-specific projectiles are not established by
the launch-cost change. Creation, inventory recharging and armour's positive
incoming-NPC charge drain are covered below. Crystal bow signet savings and
remaining armour damage-source/zero-hit fidelity remain under PAR-66/DAT-10.

## Faerdhinen inventory recharging

Using crystal shards on an inactive or active Faerdhinen now opens a count
prompt. The [published recharge rule](https://oldschool.runescape.wiki/w/Bow_of_Faerdhinen)
adds 100 charges per shard, with a 20,000-charge capacity. The selected bow is
replaced in place by its active form and instance charge balance. The same
content-owned pure planner reserves payment across carried shard stacks; it
rejects corrupted/noted forms, invalid state, stateful materials, placeholders,
invalid counts and insufficient payment. Recharging does not grant creation XP
or assume an initial 10,000-charge balance for an item missing charge state.

The adapter uses the shared inventory commit contract to verify every write and
compensate failed or lost write responses. It reserves no new inventory space,
so a full inventory can recharge in place. A stale bow or selected shard stack
at count return refuses without payment; subsequent attempts use current
resources. Check uses the pinned active item's native operation; the inactive
item has no Check operation, so the adapter does not add one.

The planner permits a final shard when fewer than 100 charges fit and clips to
20,000. This is an inference from the stated conversion/cap, not a recorded
native-game boundary trace. Exact near-cap waste/confirmation behavior, count
clamping, prompt/message wording and worn/ground interaction routes still need
revision-specific comparison. Inventory recharging itself adds no unverified
82 Crafting/Smithing gate; the source establishes those levels for singing the
weapon, not for adding shards. Earned shard/seed/quest access, bank configuration and corruption
progress/conversion remain open under PAR-66.

Acceptance checks pure reservation, cap/partial-cap arithmetic, split materials,
invalid inputs, full inventory, six independent write/refusal/lost-response
cases and exact rollback of existing charge metadata. The native fixture drives
actual item-use/count inputs in both directions, active/inactive charging,
capacity and stale/cancel/excess refusal. It reconnects charged accounts, wields
a recharged bow, pays one real attack charge and verifies checkpoint persistence.
These are Runic native acceptance tests with prepared supplies, not OSRS golden
recordings or proof of the complete earned equipment lifecycle.

## Faerdhinen crystal singing

The existing singing recipe table now includes enhanced crystal weapon seed
25859 plus 100 crystal shards, producing an active Faerdhinen 25865 with 10,000
instance charges. Both Crafting and Smithing require effective level 82 and
receive 5,000 XP per weapon. Song of the Elves completion remains required.
The [published launch update](https://oldschool.runescape.wiki/w/Update:Phosani%27s_Nightmare)
confirms the recipe and 150-shard NPC-assisted alternative, which grants the
same charge balance with no XP and no Crafting/Smithing level requirement.

The recipe uses the existing shared exchange/production and recoverable XP
contracts. No new payment, scheduling or charge initialization path is added to
Runic. Bowl Make-X and nearby crystal singers discover the new recipe from the
same game-owned table. The bowl action rechecks current requirements, materials
and source reach after its scheduled delay, before paying or granting XP.

The recipe participates in the existing full-inventory batch/refusal matrix,
including metadata restoration and both skill awards. Native acceptance uses
the placed Prifddinas bowl and its cache operation, real Make-X inputs and the
placed singer's cache-derived Sing operation. It covers ordinary and boosted
creation, pre-menu quest/individual-level refusals, changed level/quest/reach
while singing is queued, exact seed/shard payment, both XP awards, 10,000 charges,
reconnect and Wield. The assisted route uses prepared quest/learned-dialogue flags
at level one and checks the 150-shard bill and zero XP.

Supplies, levels and quest completion are prepared in these fixtures. They do
not prove earned Gauntlet seed/shards, Song of the Elves completion, exact native
dialogue/menu order or animation timing, or corruption/reversion/bank charge
configuration. Those remain part of PAR-60/PAR-61/PAR-66 and DAT-10.

## Crystal armour singing

The shared bowl/singer recipe table now creates base Crystal armour from seed
23956. Helm 23971 uses one seed and 50 shards at effective level 70 in both
Crafting and Smithing, awarding 2,500 XP each; legs 23979 use two seeds/100 shards
at 72 for 5,000 XP each; body 23975 uses three seeds/150 shards at 74 for 7,500 XP
each. All start with 2,500 instance charges. These values follow the
[armour seed recipe table](https://oldschool.runescape.wiki/w/Crystal_armour_seed).
Armour assistance adds 60 shards per finished piece: 110/160/210 total,
with no skill requirement or XP. Song of the Elves remains required for both
routes. The [helm](https://oldschool.runescape.wiki/w/Crystal_helm) and
[legs](https://oldschool.runescape.wiki/w/Crystal_legs) and
[body](https://oldschool.runescape.wiki/w/Crystal_body) creation tables specify a
five-tick whole-inventory batch; that delay is authored for these three recipes.

Recipe-specific seed counts, assistance prices and delays stay in OSRS content;
Runic's existing exchange, scheduling, rollback and recoverable XP contracts
handle the work. Native acceptance covers the placed bowl's real Make-X choices,
full-inventory creation, boosted levels, live level/quest/reach/material refusal,
both XP awards, reconnect and Wear into canonical slots. The placed singer's
Sing/choice/confirmation route checks all three prices, cancellation and zero XP
at level one. When more than four recipes are affordable, the singer uses the
existing 187 scroll menu so the native five-choice cap cannot hide recipes or
Cancel. Native acceptance carries supplies for all nine recipes and confirms the
last recipe while retaining every other family’s inputs. Wandering-singer
fixtures reopen real interactions near its current location after reach refusal.
Unit fault injection covers two-output batches and failed writes.

Fixtures prepare seeds, shards and progression. Earned resources, exact menu and
animation presentation, recolouring and bank configuration remain open.
Positive incoming-NPC charge loss and signet savings are covered below.

## Crystal armour inventory recharging

Crystal shards now recharge carried base, clan-coloured and Deadman armour in
both use directions. An authored catalog maps 27 active/inactive pairs to their
canonical slots. Pinned-cache acceptance audits the entire eligible family,
Check/Revert operations and wear slots; the BR forms 33166/33168/33170 lack those
operations and have no recharge handler. Active/inactive colour pairs agree with
[RuneLite's game-value catalog](https://raw.githubusercontent.com/runelite/runelite/master/runelite-api/src/main/java/net/runelite/api/gameval/ItemID.java).
Inactive forms activate into their matching colour; existing balances and other
instance metadata are preserved. Missing state supplies zero charges.

The [published charge rate and cap](https://oldschool.runescape.wiki/w/Crystal_equipment#Crystal_armour)
are 100 per shard and 20,000 per piece. The detached planner is shared with
Faerdhinen; shared Runic inventory commits verify payment and selected-item writes
and compensate failed mutations. It supports split material stacks and full
inventories. Count replies recheck the selected item, its metadata and the
selected material stack. Component unmount invalidates pending recharge replies
for both armour and Faerdhinen. Inventory/worn Check is registered for active
cache forms only. Message wording is authored.

Unit tests cover every form, refusal/rollback, capacity, bad inputs and prompt
lifetime. Native inputs activate and top up all 27 pairs, Check them carried
and worn, Wear/Remove, retain the duplicate piece, reconnect, and verify zero XP.
Further native cases cover stale selection/state/material, moved items, logout,
cancellation, excess counts and cap boundaries. Fixtures prepare items and
progression. A partial final shard clips at the cap, as in Faerdhinen recharging;
this is an inference from rate/cap, pending exact revision-specific waste and
confirmation evidence. Positive incoming-NPC depletion and signet saves are
covered below. Bank configuration, recolouring and earned supplies remain open.

## Crystal armour Revert

The pinned cache's inventory Revert operation now confirms destruction of the
selected active or inactive armour piece across the same 27 colour/form pairs.
Helms return one seed, legs two and bodies three. All loaded charges, consumption
history and instance metadata on that piece are discarded; shards and recolour
crystals are not refunded. The duplicate piece and other inventory contents are
preserved. This follows the [armour dismantling rule](https://oldschool.runescape.wiki/w/Crystal_equipment#Crystal_armour)
and the [seed recipe quantities](https://oldschool.runescape.wiki/w/Crystal_armour_seed).
BR copies lack Revert and have no conversion handler. Confirmation wording is
authored; the exact native presentation remains unaudited.

Armour seeds are **not stackable** in the pinned cache. The existing Runic
production exchange removes the selected slot on a private draft before
allocating each plain seed independently. Reverting a helm therefore works in a
full inventory; legs/body require one/two other free slots. Capacity refusal
leaves the piece intact, and verified writes compensate silent rejection or lost
acknowledgements. Exact full-inventory messaging and any native overflow policy
still require a revision-specific recording. The confirmation binds selected identity and metadata, is
consumed once, and rejects replies after cancellation or unmount. No XP is granted.

Unit acceptance covers every active/inactive form, capacity, all three seed
output writes failing, metadata restoration and stale/cancelled/unmounted
confirmations. Native cache-op/option inputs cover all 54 forms, non-stackable
outputs, minimum required space, duplicate preservation, reconnect, capacity
changes, moved/replaced/changed items, closed dialogues and reused actor IDs.
A native round trip feeds the three returned seeds into the placed bowl and
creates a fresh body with 2,500 charges and exactly 7,500 XP in each skill;
reconnect cannot restore spent seeds or repeat XP. Skills, quest flags and travel
are prepared. Earlier singing fixtures now also carry multiple seeds as physical
singletons rather than using invalid stacked seeds. This does not complete earned
resource journeys, recolouring, death conversion or bank configuration.
The following contract covers positive incoming-NPC charge consumption.

## Crystal bow launch charges and signets

Current Crystal bow forms 23983 and 24123 now declare one instance charge per
paid launch, with 23985 as their inactive successor. The inactive form keeps
ranged interaction routing and an incompatible resource rule, so arrows or
stale charges cannot fund it or trigger a melee fallback. Missing/zero stores
refuse firing. Launch depletion clears the ordinary bow's state; already-paid
queued hits remain valid across a checkpoint. External arrows and Ava's recovery
neither supply nor preserve these charges.

The [Crystal bow](https://oldschool.runescape.wiki/w/Crystal_bow) and
[signet](https://oldschool.runescape.wiki/w/Elven_signet) rules are game-owned.
A neutral ammunition-preservation hook captures a probability before attack
rolls, then tests it independently for each paid ammunition unit at consumption.
Preservation does not waive resource availability or secondary resource costs.
Zero, one and invalid probabilities draw no additional RNG; only eligible
fractional saving draws. The simulation declaration reuses the explicit worn
slot/item/quantity saving condition. Malformed optional conditions disable
saving without discarding the underlying bill. No item IDs enter kit-combat or
kit-sim.

OSRS declares 10% preservation from 23943, 25543 and 25545 in ring slot 9,
independent of stardust charges. Faerdhinen has no preservation declaration.
Core tests cover multi-unit payments, multi-hit/sweep launches, upfront refusal,
secondary stores, invalid probabilities and deterministic RNG. Content checks
cover both current active forms and inactive routing. Native full-pack acceptance
uses actual Wield/Wear actions, loaded declarations, natural saving/spending from
all three rings, unchanged arrows/stardust, depletion and restored paid flights.
The existing Crystal/Slayer acceptance now explicitly supplies bow charges.
These fixtures prepare gear and skills; they do not establish earned acquisition,
new-bow initialization/conversion, legacy-form migration, bank configuration or
exact revision-237 preservation stream ordering. Those remain in PAR-66.
The following contract covers current inventory refill, Revert and singing.

## Crystal bow inventory lifecycle

Current bow forms 23983, 23985 and 24123 now share the game-owned Crystal
equipment charging/seed-conversion surface with armour. Shards work in either
item-use direction. The count prompt binds the selected physical item and the
material stack, rejects changed/moved inputs and unmounted callbacks, and uses
the existing shard planner plus Runic's verified inventory commit. Charges stay
in the selected item instance; unrelated metadata and duplicate bows survive.
A refill canonicalizes 24123 to 23983. Inventory/worn Check reports the bound
balance. The common planner retains its existing partial-final-shard clipping
policy; exact wasted-shard confirmation at the cap remains unverified.

Revert confirms the loss of all charges and returns one non-stackable crystal
weapon seed (4207), verified against the pinned cache. The same shared
production exchange used by armour removes the selected item before allocating
its seeds, so a full inventory can use the freed slot. Cancellation, changed
items, closed/unmounted confirmations, duplicate replies and refused writes do
not consume the selected bow. No shards, coins or XP are refunded.

The [published Crystal bow recipe](https://oldschool.runescape.wiki/w/Crystal_bow#Creation)
now joins the existing bowl and singer tables: one seed plus 40 shards, boostable
level 78 Crafting and Smithing, 2,000 XP in each skill and 2,500 charges. It uses
the existing three-tick batch action and Song of the Elves gate. Nearby Reese
or Conwenna instead charges 60 shards, needs no skill levels, awards no XP and
still requires the quest. This adds no OSRS functionality to Runic's runtime.

Content tests cover all three input forms, canonical refill/metadata, seed
conversion, rollback, stale/cancelled/unmounted prompts, all recipe gates and
both skill awards. Native acceptance uses actual item-use/count, Check, Wield,
Remove and Revert inputs for the three forms. It reconnects charged items,
re-sings a seed returned by real Revert through the placed bowl/Make-X action,
checks both XP awards, reconnects, fires the made bow and verifies saved charge
spending. A placed singer also creates a bow at level one for 60 shards with
no XP. Existing native 27-pair armour recharge and 54-form Revert acceptance
exercise the extracted surface. Quest flags, skills, materials and travel are
prepared; this does not establish earned acquisition, Ilfeen's complete service/location
journey, Roving Elves rewards/earned prerequisites, bank configuration, new-bow default
initialization or obsolete-form migration. Track those under PAR-66.

## Crystal shield inventory and damage charges

Current shield forms 23991, 23993 and 24127 now use the same game-owned Crystal
inventory surface as bows and armour. Shards add 100 instance charges up to
20,000; refill canonicalizes 24127 to 23991 and retains unrelated metadata.
Inventory/worn Check reads that balance. Revert confirms charge loss and returns
one plain, non-stackable weapon seed (4207), using the shared production exchange
and the selected item's freed slot even in a full inventory. Identical copies
remain untouched.

The [published shield rules](https://oldschool.runescape.wiki/w/Crystal_shield)
require Song of the Elves for shard recharge, but no Crafting/Smithing level.
The Crystal surface now accepts optional content requirements and evaluates
them both before opening the count prompt and before committing its writes.
The shield declares varbit 9016 >= 200; a late quest failure cannot spend shards.
The detached planner remains side-effect free, and registered/direct charging
entry points enforce the live requirement.

The same source specifies one charge per non-zero combat hit and no stats when
inactive. Game data adds two instance-backed damage rules in shield slot 5,
with successor 23993 and player/NPC combat sources. Elven/celestial signets
23943/25543/25545 preserve with 10% probability independently of stardust.
Existing generic applied-hit billing, source filters, empty-store stat projection,
metadata/depletion and appearance/stat refresh contracts supply this behavior;
there is no shield identifier or quest policy in Runic.

The shield also joins the shared singing table: one weapon seed and 40 shards,
boostable level 78 Crafting/Smithing, 2,000 XP each and 2,500 initial charges.
Reese/Conwenna instead costs 60 shards with no skill requirement or XP, while
retaining the Song of the Elves gate. Weapon-seed menus offer both bow and
shield products, and assistance confirms the selected recipe.

Content acceptance covers current forms, quest loss during prompts, selected
state, duplicates, malformed/capped inputs, shared rollback/stale/unmount paths,
and both skill/payment routes. Native acceptance covers inventory use/count,
Check/Wield/Remove, cancelled/confirmed Revert, reconnect, a returned seed paying
for an actual bowl-produced shield, exact XP, real incoming damage, saved charge
spending and placed-NPC assistance. A parameterized native damage fixture keeps
all 27 armour successors and both active shields under the same contracts:
zero/protected hits, depletion, missing/zero-store defence, authenticated pending
hits, all three signets, unchanged stardust and saved balances. Native PvP hits
also debit the shield while preserving the worn armour's NPC-only balance.

Skills, materials, quest flags, travel and selected combat rolls are prepared;
these checks do not prove earned prerequisite journeys or natural encounter
behavior. Scripted/status/hazard eligibility, exact preservation RNG order,
Ilfeen's exact raw counter transitions, Islwyn's exact native purchase journey, bank configuration,
new-item default initialization/legacy migration and death conversion remain
under PAR-66. Scripted poison is currently outside this applied-combat-hit bill;
its exact live-game shield eligibility still needs revision-specific evidence.
The common partial-final-shard clipping policy also remains unverified at its
waste/confirmation boundary.

## Crystal bow and shield wield prerequisites

Current bows (23983, 23985, 24123) require base 70 Ranged; current shields
(23991, 23993, 24127) require base 70 Defence. Both families also require base
50 Agility and completed Roving Elves at the existing equipment unlock boundary. The game-owned policy uses the shared requirement evaluator; no
quest, skill or item identifiers enter the runtime. Boosts cannot supply missing
base levels, and drained levels do not remove an earned base-level unlock.
A prepared later quest flag does not substitute for the actual Roving Elves stage.

The published [bow](https://oldschool.runescape.wiki/w/Crystal_bow) and
[shield](https://oldschool.runescape.wiki/w/Crystal_shield) requirements are
combined with `ROVING_ELVES_QUEST = 402` from
[RuneLite's generated varp names](https://raw.githubusercontent.com/runelite/runelite/master/runelite-api/src/main/java/net/runelite/api/gameval/VarPlayerID.java).
Pinned revision-237 quest DB table 0, row 122 is named Roving Elves and gives
completion stage 6 in column 19. The policy reads that stage immediately before
equipping, after the existing cache-level checks and before inventory or worn
gear can change.

Content checks cover all forms, both skill boundaries, boosts/drains, unfinished
and completed stages, live changes and unrelated activity/Faerdhinen controls.
Native Wield checks cover 36 cases with a worn weapon and shield: refusals keep
both containers and selected-item metadata unchanged; acceptance performs the
real two-handed bow swap or retains the one-handed weapon when equipping a
shield, and preserves an identical second item. The charge,
refill/reversion/singing and armour-bonus fixtures now prepare the genuine quest
prerequisite and are rerun through native inputs. This does not implement the
Roving Elves earned quest/reward journey, legacy-form migration, activity/world
exceptions, earned shield acquisition or revision-specific failure-message
priority; keep those under PAR-66 and the quest parity audit.

## Damage-triggered equipment charges

Runic now accepts game-owned `damageChargeDrains`: explicit worn slot, cost,
instance or item-type ledger, optional depleted successor, attacker-kind filter,
and an optional worn-item preservation chance. Positive applied combat damage
captures the defender's equipment before effects; costs run after those effects
against the same actor lifetime, item, quantity and unchanged store. Replaced or
edited gear invalidates that bill. Canonical slot order owns fractional saving
rolls on the combat RNG stream. Ineligible/empty stores and invalid preservation
probabilities do not draw; preservation zero/one is deterministic. Depletion
clears instance metadata and updates appearance and live gear-dependent stats,
without resetting fighter HP, timers or queued hits. Empty declared stores use
their successor's bonuses even if a legacy item still has the active ID.
Existing timed drains are unchanged; the core contains no OSRS identities.
When charged ammunition and damage rules share a weapon instance, committed
launch spending is projected before the impact snapshot. An actual damage debit
then updates the lent fighter's ammunition balance, so end-of-phase projection
cannot refund it or count it as another shot. Launch depletion takes precedence
when the last charge was already paid; damage depletion retains its declared
metadata-clearing behavior. Preservation applies only to damage costs. The
regression matrix covers tracked/untracked shot history, optional successors,
last-charge launches, damage depletion, preservation and checkpoint recovery.
OSRS currently declares only non-weapon slots for these damage costs.

OSRS declares one instance charge per positive incoming NPC hit for the 27 normal
Crystal armour variants and their exact inactive successors. The
[published armour rules](https://oldschool.runescape.wiki/w/Crystal_equipment#Crystal_armour)
exclude damage completely negated by protection and non-combat damage. Worn
[elven](https://oldschool.runescape.wiki/w/Elven_signet) and
[celestial](https://oldschool.runescape.wiki/w/Celestial_signet) signets save with
10% probability: 23943, 25543 and 25545 in canonical ring slot 9, independent of
stardust charge eligibility. BR armour has no bill. Authoritative Crystal bow
modifier facts require positive normal-armour instance balances; a type ledger
cannot supply them, and zero/missing stores no
longer grant the damage/accuracy effect. The legacy ID-only equipment provider cannot
validate balances and retains its legacy active-ID convention.

Neutral tests cover bound instance/ledger payments, malformed/stale gear, source
filters, all RNG eligibility paths and reversed item-ID/slot ordering. A native
combat fixture checkpoints queued flights around positive/accurate-zero/missed
impacts, verifies exact cost and depletion, preserves HP and refreshes bonuses;
a missing store uses inactive bonuses and a disabled bill does not project them.
Full-pack acceptance uses real Wear and incoming NPC combat for every successor,
all three signets, protected hits, scripted poison, saved pending hits and
reconnect. Its NPC roll, speed and delay are prepared to isolate charge behavior.
The Crystal/Slayer fixture includes charged, zero and missing armor stores.

This is not full damage-source fidelity: accurate unprotected zero hits, PvP,
scripted monster hazards, strange-device damage, absorption, multi-hit edge
ordering and exact live-game preservation RNG sequencing still require
revision-specific evidence. Preservation is currently rolled per eligible piece
after hit effects; no golden trace establishes that stream order. No inferred
rule is assigned to those unverified damage sources. Earned resources, activity
restrictions and missing armour lifecycle surfaces remain under PAR-66/DAT-10.

## Account-owned combat preferences

The Crystal bow round trip exposed a fresh-login reset of auto-retaliation.
The host setter updated the live player/fighter, but account saves omitted that
preference. A fresh actor used the game's default and could accept a new target
and spend another bow charge after reconnecting near an aggressive opponent.

Saves now include version-1 `combatPreferences.autoRetaliate`. A valid boolean
restores before fighter construction and content login; missing, malformed or
unknown-version data keeps the configured game/account default. Derived weapon
profiles, live targets and roll stats are not copied into this preference record.
This contract is generic and contains no game widget, varp or item IDs.

Fixture acceptance reproduces the old reset and verifies both boolean values
through full departure, changed game defaults, runtime-ID reuse by another
account and re-entry under a different ID. Malformed/legacy saves retain game
defaults. The native bow journey checks that reconnect retains the spent balance
while an opponent remains nearby. Migration of older OSRS accounts whose only
preference is the client varp remains part of the existing login/parity audit.

## Account-owned combat status and actor retirement

The incoming-armour fixture exposed a cross-account status leak: fully departing
players left their `Fighter` under a recyclable runtime ID. A later account could
inherit its poison and take damage despite protecting against the new NPC.
A focused native regression reproduced that behavior independently of armour.

Full departure now retires the fighter and its route, clears other combatants'
references to that target and cancels their target-bound pending casts/instant
requests. Fresh actors always receive a fresh fighter. Durable status belongs to
the account's versioned `combatStatus` save instead: poison, venom, burn budgets
and per-stack cursors, plus status-immunity deadlines. Deadlines save as remaining
ticks and rebase on entry, so offline time neither advances those clocks nor
transfers them to an unrelated account. Empty status adds no save field; older
saves without it load with no status. Live orphan reconnection retains the live
fighter rather than restoring the save twice. No game IDs or names are used.

Core tests verify a genuinely departed poisoned account, a different account
reusing its ID without receiving poison, and the original account returning on a
different ID with its own remaining deadline and damage. They also cover target
retirement, immunity and every burn/venom cursor. World checkpoints retain their
existing absolute-clock representation. The ordinary-save representation is
separate and account-bound.

This establishes isolation and durable simulation state. Exact OSRS
login/world-hop timer reset rules, burn logout eligibility and offline immunity
policy remain unverified; the engine currently pauses saved status clocks. The
[published poison mechanics](https://oldschool.runescape.wiki/w/Poison) establish
that hopping does not cure poison, but do not prove this exact clock phase.

## Opt-in lifetime charge consumption

Runic item instance state now supports optional `consumedCharges`, a nonnegative
integer bounded by the item-state integer limit (2,147,483,647). It records past
resource use, never spendable ammunition. Absent and explicit-zero metadata are
distinct and round-trip unchanged. Existing version-1 JSON saves without this
field retain their original shape. Native snapshots, payment snapshots and
preconditions, ground/reward delivery, canonical encoding, bank copies and the
SDK preserve the field. Canonical item-state encoding includes its presence and
value; deterministic replay hashes require the matching engine build.

A state-backed ammo rule opts in with `trackChargeConsumption: true`. Projection
adds the actual balance decrease once, saturates at the metadata limit and does
not increment on impacts, retries or refused/empty attacks. A configured depleted
form retains the zero balance and lifetime metadata when tracking is enabled;
legacy opt-out declarations retain their existing state-clearing behavior.
Malformed tracking flags leave the original ammunition bill intact and do not
turn on tracking. No RNG draw, game identifier or corruption formula is added to
the framework.

Faerdhinen opts in. Its recharge planner carries prior consumption forward,
including from the configured depleted form, while adding only the paid shard
balance. Creation starts without guessed historical use. The
[published charge update](https://oldschool.runescape.wiki/w/Update:Game_Jam:_Charges_QoL)
establishes that prior use contributes to corruption; this counter supplies the
persistent observations needed by that future content calculation. It does not
implement a corruption percentage, price, eligibility check or conversion.

Acceptance covers legacy/zero/positive/max metadata, rejected values, canonical
state distinctions, payment snapshot round trips, saturation, a two-hit launch
with one charge bill, impact/refusal/checkpoint stability, preserved recharge
history and validated reward intent/delivery. Native reward publication and a
ground checkpoint retain both remaining and consumed amounts. Actual OSRS
attacks cover misses and charge-free corrupted controls; the depleted bow passes
through Deposit Worn, reconnect and native bank withdrawal with two consumed
charges intact. Recharging with a prior count retains it, and a recharged shot
saves its new count through checkpoint restoration.

The precise corruption discount/rounding and selection policy, Check percentage
presentation, zero-charge item identity and ordinary-bow progress loss on manual
uncharge or trade still need revision-specific evidence under PAR-66/DAT-10. Earlier usage
that was never recorded cannot be reconstructed and is not invented on load.
The current declared depleted-item policy remains in place pending that audit.

## Corrupted Faerdhinen Uncharge

The inventory Uncharge action now offers a confirmation for the base corrupted
Faerdhinen, its recolours and the usable Deadman form (33021 in the
[RuneLite gameval catalog](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/ItemID.java)). The
[published corrupted-bow contract](https://oldschool.runescape.wiki/w/Bow_of_Faerdhinen_%28c%29)
permits uncharging without returning the shards used for corruption. Acceptance
replaces only the selected bow with one inactive Faerdhinen 25862 and clears
instance metadata. It does not grant shards, XP or another item. The conversion
works in a full inventory because it reuses the selected slot.

The nine eligible IDs are recorded in the game-owned cache catalog. The pinned
LMS form 27187 has no Uncharge operation and receives no handler; a forged native
operation cannot convert it. Unwieldable/unused cache forms are excluded too.
The native catalog assertion compares names, equipment slots, templates and
actual inventory operations instead of assuming every corrupted ID has the
same menu.

The adapter snapshots the selected slot before opening the existing conversation
runner. Confirmation rechecks its contents and metadata; close, cancel, changed
contents and repeated selections cannot perform the conversion. A sandbox-only
mount guard disarms old callbacks when the component is disposed. This state
belongs to the transient UI lifetime described in DETERMINISM section 9, and is
not persisted as game progress. Shared inventory commit verifies the replacement
and compensates failed/lost write responses, including restoration of prior
consumption metadata. Retrying a refused write requires a fresh confirmation.

Focused content tests exercise every eligible form, full inventories, a duplicate
bow, no refund/XP, malformed inputs, six stale/lifetime cases and both write
failure modes. Native acceptance drives cached Uncharge operations, real option
resumes, all nine forms, cancellation, close, replaced items/metadata, reconnect,
repeated input and actor-ID reuse after logout. A returned inactive bow then
pays a fresh shard, becomes active with 100 charges and Wields with that balance;
its old corruption metadata does not return.

The confirmation wording is authored, not a revision-specific golden recording.
Ordinary active-bow Uncharge/refund/progress rules, corruption pricing/conversion,
equipment-menu variants, activity-specific restrictions and earned supplies
remain open under PAR-66/DAT-10. The corrupted-only rule is not inferred for the
ordinary bow from its similarly named operation.

## Charge eligibility across area-hit payment

Native area attacks evaluate their primary target before payment and secondary
opponents afterward. The declared area-weapon bonus now captures the game's
`runes.poweredCharges` eligibility once for each attack, before payment. Every
roll uses that captured eligibility while checking its own opponent's location.
This keeps final-charge secondary accuracy and damage consistent with the paid
attack, and the next attack captures the new balance. No weapon identifiers,
charge capacities, coefficients or payment rules were added to Runic.

The OSRS [Accursed sceptre reference](https://oldschool.runescape.wiki/w/Accursed_sceptre_%28a%29)
describes a 50% Wilderness magic accuracy/damage bonus and one ether per attack,
including combat spells. The native regression uses the actual alternate sceptre
27679, Ice Barrage, real rune payment and two identical NPC opponents in a
fixture-defined multi/Wilderness area. With one usable ether, it reproduced a
primary maximum of 45 and a secondary maximum of 30 before the fix. Both now have
45, matching the two-charge control. Both accuracy rolls also match. Two further cases put the secondary NPC one
tile outside the fixture Wilderness boundary: the primary retains 45 while
the outside target stays at 30, and its accuracy also stays unmodified. The
zero-charge boundary control gives neither target a bonus. Zero usable
ether leaves book spells available with neither bonus; each paid cast consumes
its rune bill once and at most one usable ether. Pending maxima and damage
survive world snapshot/restore unchanged.

This verifies the prepared final-charge area spell path, not earned ether/weapon
acquisition, all physical charge/form transitions, real map boundaries or mapped scenes
or complete encounter parity. The existing physical Slayer/salve and captured
magic-task area fixtures remain regression gates.


## Strength-scaling ranged weapons

The three cache-authored forms in `slayer-physical-equipment.json` now have
explicit ranged profiles: Eclipse atlatls 29000/29851 and Hunter's spear 29305.
Atlatls use the bow category, standard ranged defence and their matching dart
forms 28991/29852. Hunter's spear uses the thrown category and consumes its own
weapon stack. The pinned cache supplies speed/range 4/6 for atlatls and 6/5 for
the spear, before Rapid/Longrange adjustments; melee Strength bonuses are 40/48.
They previously had no profiles and fell back to unarmed melee.

The reusable profile field `physicalDamageStat: "strength" | "ranged"` selects
only the visible damage level and equipment Strength-bonus column. Accuracy,
prayer selection, stance, attack type, defence type and XP retain the attack's
category. Omission preserves the existing formula. Unknown profile values are
ignored. Roll plans can explicitly override the selection through the same
field on ordinary/special roll declarations; an explicit plan wins over the
profile default. The content declaration requires the matching native update;
older native loaders ignore it. Magic and authored NPC maxima retain their existing paths.
No weapon IDs, coefficients or game eligibility checks were added to Runic.

OSRS declares `strength` for these three forms. The native ranged formula thus
uses visible Strength plus melee Strength equipment, ranged damage prayers and
the ranged stance (Accurate +3, Rapid/Longrange +0). Accuracy still uses visible
Ranged and ranged accuracy equipment/prayers. This follows the
[Eclipse atlatl reference](https://oldschool.runescape.wiki/w/Eclipse_atlatl) and
[Wiki calculator](https://github.com/weirdgloop/osrs-dps-calc/blob/main/src/lib/PlayerVsNPCCalc.ts).
The existing physical target policies separately use melee Slayer/Salve maxima
and ranged accuracy eligibility. Reusing `physical_melee` alone would incorrectly
change the stance/prayer path.

Formula tests cover both damage-stat selections on melee and ranged attacks,
independent visible Strength/Ranged levels, distinct equipment columns and
prayer factors, and Accurate/Rapid/Longrange (48 combinations). Native full-pack
acceptance covers 18 scenarios: the shortbow control and all three hybrid forms,
all three styles, plus prepared Piety/Rigour states on the hybrids. Visible levels
are deliberately unequal. Read-only observations verify exact formula inputs;
actual attacks consume one arrow/dart/spear from the configured equipment slot.
Four added native target cases exercise normal/imbued Slayer headwear and basic
Salve precedence on these weapons. The full physical fixture now has 15 cases.

This establishes ordinary attack category, base damage inputs, prayer/style
selection and ammunition costs with prepared gear/stats/targets. The atlatl's
attack sequence and the weapons' projectile identities now have the additional
coverage below. Exact flight/hit timing, Hunter's spear attack sequence, impact
rendering/sounds, mapped-scene and LMS restrictions, acquisition, Eclipse special live validation and degradation, Void scaling and full
encounter/XP parity remain open.
The July-2026 PvP speed change postdates revision 237 and is not imported into
this pinned ruleset. Shared ammo recovery remains the existing mechanism; no
separate natural-rate validation is claimed here.


## Hybrid ranged attack visuals

Both Eclipse atlatls now declare sequence 11057
(`HUMAN_ATLATL_ATTACK_RANGED_01`), replacing the bow-category animation fallback.
Their matching dart forms emit projectile 2795 (`VFX_ATLATL_PROJECTILE_01`).
Hunter's spear emits launch graphic 2660 and travel graphic 2661
(`HUNTER_SPEAR_LAUNCH`/`HUNTER_SPEAR_TRAVEL`). They previously had no ammo visuals,
so successful native attacks emitted no corresponding projectile.

The identities come from RuneLite's cache-derived
[AnimationID](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/AnimationID.java)
and [SpotanimID](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/SpotanimID.java)
names. Native acceptance also requires the corresponding sequence/spotanim
records to exist in the pinned revision-237 cache. The 18-scenario attack fixture
now requires the declared projectile in actual native output, attributed to the
attacking player and selected NPC. The atlatl sequence is checked in the resolved
native weapon profile for every style. The existing thrown/ballista catalog
fixture includes all three new ammo forms and checks cache asset existence.

This identifies the assets and verifies native dispatch, not complete visual
timing or rendered-client parity. Atlatl flight currently uses the existing
ARROW archetype; Hunter's spear uses THROWN. Their exact launch delay, heights,
trajectory, travel lifetime and alignment with damage delivery remain under
DAT-10. Hunter's spear's exact attack sequence, atlatl impact 2796, sounds and
client rendering still need verification. This update adds only OSRS content
declarations and native acceptance, with no new Runic weapon logic.


## Ranged and powered-magic Longrange stance

Ranged Longrange now has zero offensive stance levels and retains three
Defence levels. Its accuracy and maximum match Rapid before speed/reach and XP
allocation; Accurate retains three offensive levels. Powered-magic Longrange
retains one Magic accuracy level. The shared native stance calculation previously
applied powered-magic's one-level bonus to ranged accuracy and damage as well.
The content style-bonus helper now reports three Defence, zero Ranged and one
Magic for the corresponding weapon formula to select.

References: [Combat options](https://oldschool.runescape.wiki/w/Combat_Options)
and the [Wiki calculator's ranged accuracy/maximum paths](https://github.com/weirdgloop/osrs-dps-calc/blob/main/src/lib/PlayerVsNPCCalc.ts).
No weapon identifiers or new OSRS content behavior were added to the framework;
this corrects the existing shared stance calculation.

The formula regression checks levels 1–99, four Strength bonuses and both
unprayed/prayed input states (792 combinations), with independent expected
maxima, equality of Rapid/Longrange offence and unchanged three-level Defence.
The powered-staff regression still checks Accurate +3, Longrange +1 and no
stance bonus for book spells. All 5,346 historical profile grid rows remain
checked: 459 player-ranged Longrange rows use the dump's otherwise-identical
Rapid row as their explicit corrected oracle, since the original TS dump
encoded the same error. The historical file remains unchanged.

Native full-pack acceptance selects all three real magic-shortbow style slots,
checks attack type, speed 4/3/4 and range 7/7/9, and observes read-only attack-roll
and maximum inputs against the worn cache bonuses. This is not complete style,
XP or every-weapon parity; the Strength-scaling ranged weapon profile/formula
work above remains open.


## Periodic stack clocks and OSRS burn pulses

The generic burn/status mechanism supports `independentStacks` as an optional
per-stack clock. It defaults to false and is **false in OSRS content**. The
[Burn reference](https://oldschool.runescape.wiki/w/Burn) specifies one shared
four-tick damage pulse: its amount is the number of active stacks. Each stack
retains its own ten-hit budget, and an application at the five-stack cap does
not refresh or replace an existing stack. The earlier OSRS opt-in to separate
pulse phases was incorrect and has been removed. Individual duration does not
establish independent pulse phases.

The optional generic mode remains available for games that need independently
scheduled periodic effects. Its per-stack cursors survive serialization; legacy
shared-clock states deserialize without them and preserve their known deadlines
when an independent application is added. No original application offsets are
fabricated for old checkpoints. It requires the matching native runtime.

The OSRS native fixture applies two prepared stacks three ticks apart to a real
Hill Giant and verifies shared pulses, complete hit budgets and checkpoint
recovery. Generic unit acceptance separately covers independent phases, cap
refusal, expiry/reapplication and old checkpoint conversion. Exact revision-237
application-phase and status hit/reduction aggregation traces remain under
DAT-10. Existing Burning Barrage, immunity-tier and damage-reduction regressions
remain acceptance gates.


## Eclipse set burn proc

The OSRS `ruleset.eclipseMoon` declaration supplies both atlatls, all twelve
cache-backed head/body/leg forms (including broken, degraded and LMS forms), the
20% chance and `strong` burn tier. The game-owned native effects adapter reads
only the detached equipment captured by the existing launch-data contract.
Every required armour slot must contain one matching item. Ordinary landed
ranged attacks with the matching weapon may burn a surviving target; incomplete
or carried gear, misses, unsupported weapons and targets immune to strong burns
refuse the proc. A later gear swap does not rewrite the projectile's eligibility.

References: [Eclipse armour](https://oldschool.runescape.wiki/w/Eclipse_armour)
and [Burn tiers](https://oldschool.runescape.wiki/w/Burn). Broken armour may
activate the set; Eclipse burns are stronger than normal burns, so normal-tier
NPC immunity alone does not stop them. The existing native status mechanism
handles stacking, periodic damage, death and snapshot persistence. The new
adapter and all item IDs/chances remain in the OSRS game; no Eclipse-specific
code or data was added to Runic.

Unit checks cover 128 declared gear/weapon combinations, missing/wrong-slot/
non-singleton pieces, wrong weapons and invalid probabilities. Full-pack native
acceptance compares the twelve declared armour forms with equipable cache
records and performs real attacks. It includes an unmodified 20% proc, prepared
100% boundary cases for broken/LMS gear and normal/strong immunity, a launch-time
gear swap through checkpoint restore, and exhaustion of the remaining burn
budget after attacks stop. Target HP and proc boundaries are explicitly prepared;
this is not earned armour acquisition or empirical rate parity.

The proc currently rolls at delivery for each eligible ordinary landed hit,
including landed zero damage, after strong-burn immunity is checked. A full cap
still consumes that eligible proc roll but discards a successful new stack.
Exact zero-damage eligibility, cap/immunity RNG consumption, cross-proc ordering,
PvP and revision-specific recordings remain DAT-10/PAR-62 work. An initial Eclipse special declaration is described below; its exact live
formula/consumption behavior, set degradation/repair and visual/timing gaps remain open.


## Eclipse special: declared behavior and verification limits

Eclipse now has an initial special declaration. Exact revision-237 attack/damage
formula, XP route, burn-consumption-on-miss, final cap/rounding and hit timing are
not yet established by live traces. The checks below verify the implemented
contract; they do not establish complete special-attack parity.

The [weapon reference](https://oldschool.runescape.wiki/w/Eclipse_atlatl) specifies
50% energy, the full armour set, melee distance, no dart requirement, a magic-based
attack with 50% accuracy bonus and remaining burn damage increasing the hit bounds.
The current declaration interprets that as Magic accuracy/defence/damage with a
ranged/Strength base maximum. It limits reach to one tile, requests zero travel
delay and suppresses ordinary dart visuals. The selected attack/graphics are
cache-backed 11060/2797/2798. This formula/XP interpretation and exact visual
alignment remain provisional pending revision-specific evidence.

The reusable mechanisms contain no equipment IDs or Eclipse coefficients:

- `requiredEquipment` lists accepted IDs per slot; every group requires a worn
  singleton before special energy is debited. Failure text is content-authored.
- `attackRangeTiles` overrides the ready special's reach; `travelDelayTicks`
  optionally declares delivery delay. Absent values preserve existing behavior.
- `physical_ranged` sources a physical ranged maximum independently of the roll
  category, composing with `physicalDamageStat` for the selected level/bonus.
- `burnConversion` previews the target's remaining periodic damage, caps the
  additional maximum and applies a declared fraction to the minimum. A successful
  launch clears only the primary target's burn after payment; a refused payment
  leaves it intact. This currently consumes on a paid miss as well.
- `specialWithoutAmmo` explicitly permits zero special-shot cost. Legacy zero
  counts still mean one shot, and the false flag is omitted during serialization.
  `ammoVisuals: false` separately prevents an ammo-free special firing a dart visual.

OSRS content supplies a 50-damage bonus cap and one-half minimum fraction. A
remaining budget of six adds six to the maximum and three to the minimum; an odd
budget floors that minimum addition. No remaining burn still permits the special.
The existing captured full-set forms include broken/degraded/LMS variants.

All combat-crate checks include successful/refused payment with an extra target,
proving primary-only status consumption. Native full-pack acceptance covers six
prepared resource/status cases: zero/one/six/fifty remaining damage, absent
armour, insufficient energy, no darts and retained darts. Unequal Strength 70,
Ranged 99 and Magic 50 inputs check the selected maximum source. Read-only range
observations verify bounds before damage RNG; accepted launches spend fifty
energy and remove the burn, while refusals retain both. Darts remain untouched,
no ordinary dart projectile is emitted, and all three visual assets must exist
in the pinned cache. The 18 ordinary ranged style/prayer scenarios remain a
regression gate. Typecheck, pack build, formatting and combat-disabled compilation
also pass. These fixtures prepare gear, levels, burn budgets and resources; earned
acquisition, full PvP/geometry/XP acceptance and exact live ordering remain open.


## Special resource costs after payment acceptance

`CombatHooks::on_attack_committed` runs once for an accepted primary attack after
spell/weapon payment succeeds and before its hits are queued. It receives the
captured launch attack and defaults to no action. Refused payments do not invoke
it; secondary targets and additional hits do not invoke it again. Existing
per-hit evaluation hooks retain their separate behavior.

The native special-resource adapter still checks available energy and equipment
when planning, but now debits the cost at this confirmed-launch boundary. The
previous debit happened before powered/spell payment and could lose energy on
refusal. In the reproducer, an otherwise valid one-charge powered cast's payment
plan failed its final validation: the charge remained, yet 50 energy disappeared.
It now preserves both. Successful commitment also publishes the updated resource
state, so the client receives the correct remaining energy.

Core acceptance combines a three-hit primary attack, a secondary opponent and
accepted/refused spell payment, requiring exactly one/zero commit callbacks and
preserving refused/secondary burn state. Native adapter acceptance uses real
powered-payment planning with a prepared three-hit special: refusal retains
100 energy and one charge with no queued hit; success spends 50 energy and one
charge for all three hits. The final client combat state matches those values.
Restoring the accepted queued hits and delivering them does not pay either cost
again. The existing ordinary/special energy test and full-pack Eclipse special
fixture remain regression gates, and combat-disabled compilation passes.

This fixes the confirmed-attack resource debit, without adding game IDs or new
persistent state to Runic. Instant activation specials and determining the exact
spell/charge bill for every Magic special remain separate audits. Broader legacy
callback-owned writes, compensation and failure/recovery work stay under ENG-90;
this is not proof that all external payment callbacks are transactional.

## Self-contained Nightmare staff specials

A special can declare `roll.replacesAutocast: true` and `roll.spellPayment:
"none"`. The native adapter replaces the selected spell and offensive stance for
that launch, uses the declared attack kind and reach for both initial routing and
combat, validates the target, and skips spell/charge payment. Special energy still
uses the confirmed-launch hook above. The saved autocast selection remains intact
and resumes with its ordinary rune bill afterward. Explicit manual spell input
keeps its own bill and leaves the special armed. These are generic declarations;
weapon identities and policy remain in the OSRS game.

Immolate and Invocate use this contract with 55 energy, ten-tile reach, animation
8532 and cast graphics 1760/1762. All five wearable Volatile/Eldritch forms in the
pinned cache have profiles, including the corrupted, LMS and Deadman variants.
The previous adapter inherited Ice Barrage's rune bill and refused Immolate when
no runes were carried; initial click routing also used the staff's melee reach.
The native regression covers selected, defensive and absent autocast for every
form, plus exact-rune-bill cases that verify free specials and paid resumed casts.
It checks preserved position/selection and spell-free special launch traits.
A separate native adapter regression covers explicit spell input and retains the
existing powered-special payment/refusal gate.

Sources: [Volatile Nightmare staff](https://oldschool.runescape.wiki/w/Volatile_Nightmare_staff),
[Eldritch nightmare staff](https://oldschool.runescape.wiki/w/Eldritch_nightmare_staff),
and RuneLite's [animation](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/AnimationID.java)
and [spot animation](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/SpotanimID.java)
names, checked against pinned-cache asset presence. The existing visible-Magic
maximum formula is unchanged. Exact target-impact graphics/delay, full XP and
modifier traces, encounter-specific restoration exclusions/multipliers, world restrictions for variant
items and earned acquisition remain open under PAR-62/DAT-10. This checkpoint
does not establish complete Nightmare staff parity.


## Invocate Prayer restoration boundaries

Special effects can declare an absolute `prayerMaximum` and a
`prayerDamageSource` of `pending` or `applied` (the default). These data fields are
parsed by Runic's generic special model; the restoration policy remains in the
OSRS effects adapter. Pending damage is after accuracy/protection and before
impact mitigation and HP clipping. Restoration requires positive damage from the
selected source; the pending source also explicitly requires a landed roll.
Absent a maximum, restoration retains the unboosted-level cap and minimum-restore
behavior used by existing healing specials. Restoration never lowers existing
excess points.

Invocate declares 50% of pending damage and a maximum of 120. Previously its
restoration was clipped to the unboosted level and used actual HP lost, denying
restoration on an immune target and truncating it on overkill. The full-pack
reproducer queued 46 damage with current Prayer 99 and base 45: it left Prayer at
99 instead of 120. Native acceptance now covers depleted Prayer, 99/119/120,
preexisting excess, one-HP overkill and prepared impact immunity, including saved
queued-hit recovery. Each boundary requires a positive natural roll, checks that
restoration waits for impact, and checks that delivery does not restore twice.
The existing healing-blade minimum-heal/minimum-Prayer regression remains a gate.

The absolute cap and restoration fraction are documented in
[Jagex's launch announcement](https://secure.runescape.com/m=news/the-nightmare-of-ashihama?oldschool=1).
The [Wiki's Invocate description](https://oldschool.runescape.wiki/w/Eldritch_nightmare_staff)
provides the overkill and immunity examples. The historical announcement's
special-energy cost is obsolete; this change retains the revision-237 declaration
of 55. The immunity fixture uses generic `damageTaken.magic = 0`; it does not prove
Kurask entry/weapon gating or all immunity types. Encounter-specific multipliers
(such as Nightmare totems), combat-dummy exclusions, PvP protection interaction,
exact above-cap live traces, XP, and impact timing remain open. Pending damage is
an explicit source choice, not a claim that every encounter restores from the
same stage.

## Nightmare special cast XP and fixed flight

`RollPlan.base_cast_xp` optionally overrides the base Magic XP of a paid primary
launch. Absent a valid override, the ordinary selected spell retains its base XP;
zero explicitly suppresses it. Negative/non-finite overrides fall back to the
ordinary default. The engine emits one cast-phase award after payment succeeds,
with the primary target and launch context, through the existing XP policy.
Additional hits, independently rolled sweep opponents, impact and restored queued
hits do not repeat it. No new persisted state or game identities are needed.
The native special parser exposes this as `roll.baseCastXp`.

Invocate declares 10 base cast XP, in addition to the existing two Magic XP per
applied damage. The previous spell-free special awarded no base XP. A full-pack
reproducer observed zero instead of 10 on the paid launch. Core acceptance covers
named and built-in casts, payment refusal/success, three-hit attacks with a swept
opponent, ordinary defaults, explicit zero and invalid overrides. Full-pack
acceptance checks Invocate launch/damage XP without inheriting Ice Barrage's base
XP or redirecting damage XP through saved defensive autocast. Immolate's own
base-XP rule remains unaudited and is not assigned an inferred value here.

Both Nightmare specials now declare `roll.travelDelayTicks: 2`, using the existing
generic fixed-flight mechanism. Previously their delay came from the ordinary
Magic distance formula: an adjacent launch hit after one tick and long-distance
launches could take four ticks. Native coverage checks five wearable forms with
saved normal/defensive/no autocast at distances 1, 4 and 10, requiring a two-tick
queued flight and no spell projectile. The nine-scenario Invocate restoration and
queued-hit recovery fixture also runs with the corrected flight, requiring the
cast award to survive recovery exactly once and damage XP to reflect HP actually
lost (zero under impact immunity).

Sources: [Jagex's beta changes](https://secure.runescape.com/m=news/game-improvements-and-nightmare-beta-changes?oldschool=1)
explicitly specify fixed two-tick hits without projectiles for both orbs; the
current Wiki histories retain that rule. [Invocate's XP notes](https://oldschool.runescape.wiki/w/Eldritch_nightmare_staff)
specify 10 cast XP and two Magic XP per damage. Exact target warning/impact
animation scheduling, full client presentation, Immolate cast XP and remaining
encounter/PvP modifiers still need evidence. General damage-XP award timing
remains unaudited; the current engine awards it on applied hits. This establishes
the declared server flight and scoped XP amounts, not complete Nightmare staff
parity.

## Nightmare staff component conversions

The ordinary Nightmare staff (24422) now handles real item-on-item attachment in
either direction, and each ordinary upgraded staff handles its cache Dismantle
operation:

| Orb | Upgraded staff |
| --- | --- |
| Harmonised 24511 | Harmonised 24423 |
| Volatile 24514 | Volatile 24424 |
| Eldritch 24517 | Eldritch 24425 |

Both inputs must be the selected physical unnoted single items, without instance
metadata. Attachment consumes that orb and replaces that staff; duplicate pairs
elsewhere in the inventory remain untouched. Dismantle replaces the selected
staff with 24422 and returns its matching orb to a free slot. It currently refuses
without a free destination rather than discarding an output. Assembly needs no
extra skill gate, awards no XP, and does not bypass the resulting weapon's normal
Wield requirements. The pinned cache exposes Dismantle as inventory op 4 on these
three staves and does not expose it on Volatile copies 25517/29602/29609; those
activity/corrupted/Deadman forms have no conversion route.

The handlers reuse Runic's `production.commit` with a complete expected inventory
snapshot. Writes are verified, silent refusals and lost acknowledgements restore
all attempted slots, and a changed planning snapshot aborts without writing.
Dismantle's success message follows the committed conversion. No new item IDs,
recipes or game-specific behavior were added to the framework.

Focused tests cover both use directions, full-inventory attachment, round trips,
duplicate physical pairs, stale clicks, malformed/stateful entries, full-inventory
Dismantle refusal, changed snapshots and either write failing before or after
mutation. Full-pack acceptance uses the real cache item-use/op routes for all
three recipes, checkpoint/reconnect, replay rejection, retained spare components,
no XP, and Wield of the assembled product. Low-level accounts assemble and
reverse the products but cannot equip them.

Sources: [Nightmare staff](https://oldschool.runescape.wiki/w/Nightmare_staff),
[Harmonised](https://oldschool.runescape.wiki/w/Harmonised_Nightmare_staff),
[Volatile](https://oldschool.runescape.wiki/w/Volatile_Nightmare_staff), and
[Eldritch](https://oldschool.runescape.wiki/w/Eldritch_nightmare_staff), with item
identities and operations checked against revision 237. Exact full-inventory
response/ground fallback, output slot allocation and input/message timing still
need live traces under DAT-10. Prepared components prove these conversion routes;
earning them through complete Nightmare/Phosani encounters, deaths, loot
allocation and progression remains PAR-62 work.

## Separate weapon and autocast cadence

A weapon profile may declare `autocastSpeed`, a positive integer cycle length.
The adapter resolves it from the current weapon every tick and passes it to the
combat fighter separately from ordinary weapon speed. Only the autocast branch
uses it; manual casts retain the rules' cast speed, and ordinary attacks retain
their weapon speed. Missing or invalid overrides retain the existing default.
The optional fighter field defaults when reading old snapshots and is omitted
when unset, preserving their serialization shape.

Harmonised nightmare staff 24423 now declares ordinary attack speed 5 and autocast
speed 4. Previously its profile declared ordinary speed 4, while core autocast
resolution overwrote that value with the global 5: autocasts were slow and melee
was fast. The existing OSRS book-compatibility policy permits Standard autocasts
and rejects Ancient/Arceuus autocast selection. Manual Ancient spells remain
allowed when their own book/quest/rune requirements are met. No staff identity,
spellbook restriction or OSRS tick value was added to Runic.

Core acceptance covers ordinary attacks, normal/defensive autocasts, manual casts
with and without a saved selection, valid/absent/invalid overrides, and snapshot
compatibility. Eight full-pack cases assemble the real staff from its components,
Wield it, select the spell through the real chooser, and measure three launches
per cadence. They cover normal/defensive Standard autocast, repeated manual input,
manual Ancient casts after rejected Ancient/Arceuus chooser requests, melee and
ordinary Nightmare staff controls. Exact rune bills, retained defensive selection
across a compatible weapon switch, the next ordinary-staff cast, and continuing
autocasts after checkpoint recovery are checked.

Sources: [Harmonised Nightmare staff](https://oldschool.runescape.wiki/w/Harmonised_Nightmare_staff)
documents four-tick Standard autocasts, five-tick manual casts and melee, and
spellbook restrictions. [Jagex's launch announcement](https://secure.runescape.com/m=news/the-nightmare-of-ashihama?oldschool=1)
also distinguishes its faster Standard spells. The pinned cache contains one
ordinary wearable Harmonised form. This checks intervals between accepted casts;
initial autocast delay, movement/retarget interruptions, client presentation and
PvP timing still need revision-specific traces. Its Wiki creation table also
lists a two-tick creation rate; the earlier assembly checkpoint has not yet
established the corresponding input cooldown/commit phase. That remains a
separate timing audit, not evidence that attachment should commit two ticks late.

## Autocast retention after outgoing PvP

Revision-237 policy now clears active and parked autocast selection when a weapon
ID changes in a PvP area less than 20 ticks after an accepted outgoing attack on
another player. Incoming-only combat does not trigger it; subsequent NPC attacks
do not erase the outgoing history. At age 20 the selection can be retained.
Unchanged weapon IDs, non-weapon equipment changes and changes outside PvP areas
retain their normal behavior. Spell compatibility still independently clears a
selection that the new staff cannot cast.

The previous content equip callback used `hasRecentPvpCombat`, which includes
incoming combat and a different shared timer. A full-pack reproducer cast from
one player to another, then switched both compatible staves: the incoming-only
recipient incorrectly lost its selection too. That broad check is removed.
Runic now offers a neutral, read-only `retain_autocast_on_weapon_change` decision
at its central weapon refresh, before preserving or parking the selected spell.
Its default retains the previous behavior. The 20-tick decision and area check
live in the OSRS game's ruleset crate (`pvp.rs`), covering removal and direct weapon-ID edits
as well as ordinary Wield. No OSRS weapon identities or timing rules enter Runic.

The shared runtime records `last_player_attack` only on accepted outgoing
player-to-player launches, including misses, and exposes it through
`CombatAttributes.LAST_PVP_ATTACK_CLOCK` (`-1` when unknown). Incoming combat,
unpaid casts and later NPC attacks cannot manufacture or overwrite that fact.
Snapshots preserve it. Older snapshots omit the field and load normally; a known
older `last_target` player recovers outgoing history, while incoming or self-target
history cannot. An older snapshot whose later NPC target has already hidden a
prior player attack cannot reconstruct that missing fact; new launches establish
precise history again.

Adapter acceptance covers normal/defensive selections at the 19/20-tick boundary,
incoming/PvM controls, later NPC attacks, removal/melee swaps, unchanged weapons,
armour changes, outside-PvP changes, neutral rules and legacy known history.
A separate test checks unpaid casts, an accepted guaranteed miss, later NPC
launches, the public attribute and checkpointed history. Full-pack acceptance
checks the actual paid PvP cast and both players' real Wield routes.

Source: [Jagex's March 25 announcement](https://store.steampowered.com/news/posts/?enddate=1774435966&feed=steam_community_announcements)
and [Autocast history](https://oldschool.runescape.wiki/w/Autocast). The same history
records removal of the NPC entry delay on May 29, 2024: adding the historical delay
would be a regression for this revision. Native Standard autocast controls now
also require the first adjacent, idle PvM launch on its input tick for both
Harmonised and ordinary Nightmare staves. Initial PvP delay, movement/retarget
phases, same-ID physical replacements, fresh-login/world-hop boundaries and live
client traces remain separate timing/retention audits.

## Ilfeen paid weapon-seed enchantment

OSRS content registers the placed Ilfeen roots 4003/8826/9147 and service
forms 8676/8769/8770 (the last is the Elven Scout). Talk-to, Enchant and
using a plain weapon seed offer bow/shield and diary-gated halberd choices with a second payment
confirmation. Roving Elves varp 402 >= 6 is required; Crafting/Smithing
levels, Song of the Elves and XP are absent from this paid route. Quest-only
Ilfeen forms do not acquire the service by display name.

The [published enchantment table](https://oldschool.runescape.wiki/w/Crystal_equipment#Enchantment_costs)
sets bows at 900,000/720,000/540,000/360,000/180,000 coins, and shields
at 750,000/600,000/450,000/300,000/150,000. Paid enchantments of either
type share the discount. Only a plain physical weapon seed (4207) is accepted;
partly charged weapons must first use Revert. The output is the current bow
23983, shield 23991 or halberd 23987 with 2,500 instance charges.

[RuneLite's generated IDs](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/VarbitID.java)
identify ROVING_ILFEEN_CHANTCOUNT as 8362. The pinned cache packs this into
varp 415 bits 0..2, alongside unrelated charter/pilot travel selections.
The existing generic production exchange verifies the seed, coins, output
and varbit as one compensating transaction; no OSRS identifier or policy was
added to Runic. The selected seed's slot becomes the weapon even in a full
inventory, leaving identical other seeds alone. Quotes retain their agreed
price and recheck quest, discount, seed, account session, mounted script,
NPC identity/form, scene and adjacency before payment. Close, cancellation,
replayed callbacks and stale confirmations cannot complete a second payment.

Content checks cover both tables, mixed progress, full bags, selected duplicates,
metadata/noted/malformed refusal, failed writes/rollback, stale/cancelled/unmounted
confirmations and the service forms. Native acceptance uses placed root 4003,
actual Talk-to/Enchant, dialogue resumes, returned seeds from actual Revert,
all price tiers and the price floor, no skill XP, insufficient coins, packed
parent-bit preservation and reconnect. Travel, quest flags and initial seed/coins
are prepared; these checks do not establish earned acquisition.

The halberd option and Western hard diary gate are implemented below.
Exact native dialogue, animation and timing, wandering clearings, quest-phase
location changes, exact Islwyn presentation/earned purchase journeys and earned quest journeys remain open.
Discount progress currently saturates at four; existing values five through
seven retain their raw value and minimum price. Verify exact raw counter
transitions/saturation against revision-237 traces before claiming that detail.

## Crystal halberd lifecycle and combat

The [published halberd rules](https://oldschool.runescape.wiki/w/Crystal_halberd)
and revision-237 object definitions identify active 23987, inactive 23989 and
new/full active 24125. Content now supplies all three with the shared Crystal
refill/Check/Revert surface: one seed (4207) on confirmed Revert, 100 charges
per shard up to 20,000, selected-slot conversion, preserved metadata and
Song of the Elves for shard recharge. Revert needs no quest or skill gate.
Current forms use the halberd styles, two-tile reach and seven-tick cycle
instead of the missing-profile fallback. Both active forms declare the 30%
Sweep special. The registry's accidental Saeldor 23995 assignment is removed;
24125 now receives the correct special. Historical forms remain separate.

Wielding requires base 70 Attack, 35 Strength, 50 Agility and Western hard
diary completion. The named completion varbit is 4473 (varp 1188 bit 24),
distinct from reward flag 4513 (varp 1190 bit 14). These identities are checked
against [RuneLite's generated IDs](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/VarbitID.java)
and the pinned cache. Boosts cannot meet missing base levels; drained current
levels do not revoke sufficient base levels. The declared service uses task
completion; whether a particular service also requires reward collection
still needs a native revision-specific trace.

Ilfeen offers the halberd only with the hard diary, at the same five prices as
the shield, sharing bow/shield progress and the same atomic seed/coin/output/
packed-varbit transaction. It creates 2,500 charges without skills or XP.
The singing bowl uses one seed plus 40 shards, boostable 78 Crafting/Smithing
and 2,000 XP each. Reese/Conwenna uses 60 shards without skills or XP. Both
shard creation routes require the diary and Song of the Elves. Optional recipe
requirements are checked when presenting choices, selecting/queuing them and
inside the verified production transaction, before and after auxiliary commits.
This reuses general requirements/production facilities; no halberd policy or
identifier is added to Runic.

The game's ammunition declarations use the existing generic instance resource
channel for melee attacks: one charge per accepted ordinary or Sweep launch,
including zero-damage rolls, independent of extra or secondary hits. Elven/
celestial signets declare 10% preservation, independent of stardust. These
charge eligibility and timing choices follow the existing Crystal-family model;
focused tests establish the implemented contract, not independent proof of
exact live-game zero-hit billing or RNG phase. Depletion replaces the item
with inactive 23989 and clears its exhausted state. Missing/zero-charge active
forms and inactive forms with stale positive state cannot attack or spend
special energy. Depletion does not cancel already-paid hits.

Content checks cover all current forms, selected duplicates, metadata, base
skills, diary/quest loss, every price tier, both shard creation routes, profiles,
Sweep ownership and resource declarations. Native acceptance checks 18 wield
combinations across the three forms, two-hit large-target Sweep paying one
charge followed by an ordinary paid attack, missing/zero/inactive refusal,
exact special-energy payment, final-charge paid-flight restoration and saved
depletion. The Ilfeen round trip now spends a real returned seed on a halberd,
uses the shared minimum price, refills it through item-use/count and reconnects.
Bowl/assistance acceptance covers the third weapon-seed choice, diary loss
while queued, exact skill awards, actual Revert seed reuse, level-one
assistance and reconnect. Quest/diary flags, skills, starting materials, travel
and durable target HP are prepared rather than earned.

Complete earned diaries/quests/resources, exact Islwyn purchase presentation, new-item default
initialization/obsolete-form migration, bank charge configuration, death
conversion, exact NPC dialogue/animation/locations and native raw price-counter
transitions remain open. Compare exact charge eligibility (ordinary, miss/zero,
large-target and area Sweep), preservation RNG order, Corporeal Beast style
exceptions, exact PvP target priority/impact timing and encounter behavior against
revision-237 traces before claiming complete halberd fidelity. The declared
three-player cap is implemented below.

## Shared line selection and halberd PvP caps

The generic special `roll.sweep` selector now supports live NPCs and players.
Its `width` defines an integer line perpendicular to the source-to-primary
heading through the primary root tile. Candidate footprints must intersect the
line; actor identity excludes the primary, allowing distinct NPCs stacked on
the same tile. Segment/rectangle intersection uses widened arithmetic without
allocating every tile in a potentially wide declaration. Invalid/non-positive
widths or invalid limits refuse secondary selection. `sameKind` defaults true;
content can explicitly allow mixed actor kinds.

`maxTargets` includes the primary. Optional `maxPlayerTargets` limits the player
share, also counting a player primary. Shared selection excludes the source,
primary, dead actors, other planes, invisible/private scenes and unattackable
NPCs. When requested, source, primary and each candidate must be in multi.
Each secondary player passes the same area, lock/connection, initiation, skull
prevention and content refusal checks used by spell area attacks. Refused
candidates do not consume target places. The selector now reads the borrowed
live combat fighters rather than NPC spawn/default health. Large-primary
extra-hit declarations continue to replace line selection. Square spell areas
retain their existing metadata and use the same eligibility/cap path.

OSRS's shared dragon/current-crystal halberd declaration supplies width three,
ten total targets, at most three players, same-kind selection and multi-only
secondary hits. These are the [published Sweep limits](https://oldschool.runescape.wiki/w/Crystal_halberd#Special_attack),
including the 2019 PvP hotfix. The former selector added NPCs only, excluded
stacked NPCs by coordinates and omitted scene/live-health/per-candidate multi
checks. No weapon ID or OSRS limit was added to Runic.

Neutral fixture acceptance covers ten unique NPC targets including stacked
actors, three players including the primary, invalid candidates ahead of the
cap (private view, locked, safe and out of combat-level range), optional player
limits, all multi boundaries, skull prevention, footprint/diagonal geometry,
missing/invalid metadata, large-target exclusion, lifetimes and paid-hit
restoration. Existing square spell, combined-modifier and combat acceptance
remains passing. Full-pack acceptance uses actual Wield, special activation and
Attack inputs for 23987 and 24125 against five stacked players in a prepared
arena, including an ineligible early candidate. Three distinct players receive
queued hits for one charge and 30 special energy; depletion and all pending
hits survive checkpoint restoration without another payment.

Secondary candidates use stable actor-ID order; this is deterministic behavior rather
than proof of native priority. Exact diagonal/root anchoring, obstacle and
boundary exceptions, per-target roll/impact order, natural PvP journeys and
encounter policies remain PAR-66/DAT-10 work. The dragon two-handed sword's
Powerstab uses the square policy described below, rather than the line shape.

## Source-centred areas and Powerstab

The public `CombatAreaTargets` contract now supplies square selection to spells
and special attacks. It adds optional `center: "attacker" | "target"` and the
existing player-share cap to radius, total cap, same-kind, footprint and multi
requirements. `SpellAreaTargets` extends that contract and keeps its old public
name; omitted centres still anchor on the primary. Unknown centre values and
invalid declarations cannot select secondary opponents. Special metadata uses
`roll.areaTargets`; spell metadata remains `areaTargets`. Geometry reads the
current borrowed source/primary fighter. Both origins reuse scene, liveness,
PvP/skull-prevention and per-candidate multi filtering before caps. No new
account or pending-hit serialization field is needed.

The [published Powerstab rules](https://oldschool.runescape.wiki/w/Dragon_2h_sword#Special_attack)
state 60% energy, radius one around the player (including the player's tile),
fourteen NPCs or three players and no multi-target advantage in single combat.
The [special-attack table](https://oldschool.runescape.wiki/w/Special_attacks)
specifies an unmodified slash roll. OSRS content now registers Powerstab for
7158 and cosmetic 28051 with that policy; the primary counts toward the cap
and remains included regardless of stable secondary-ID order. The base and
ornamented swords share four two-handed styles and their seven-tick cycle.
The pinned object definitions identify both forms and their level-60 Attack
requirement; the ornamented form previously lacked an explicit combat profile.

Content maps the special to sequence 7066 and graphic 1214, the named
DH_SWORD_UPDATE dragon player/spot-animation entries in RuneLite's generated
[animation IDs](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/AnimationID.java)
and [graphic IDs](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/SpotanimID.java).
This replaces the unused older 3157 table entry; exact visual playback, sound
and phase timing still require rendered revision-specific comparison.

Neutral fixtures distinguish source/primary/default centres, include actors
behind the source, reject invalid centres/radii, retain ordinary/underfunded
single attacks and keep the single-combat primary. NPC/player fixtures exercise
the inclusive fourteen/three caps with stacked actors and no kind mixing.
Full-pack acceptance uses actual Wield, special activation and Attack inputs
for both swords, queued NPC/player rolls, exact once-only 60-energy payment
and saved-hit restoration. On-source/behind-source NPCs participate, while a
candidate within the primary's radius but outside the source's does not.
Single combat queues only the primary. The shared native player test also
retains both crystal-halberd cases and their independent charge/energy costs.
Existing square-spell, line-sweep, combined-modifier, PvP and spell checks remain
passing.

These accounts, starting weapons/skills, arena flags, travel and durable NPC HP
are prepared. Earned weapon acquisition/ornament creation, exact footprint and
obstacle boundaries, target priority, diagonal/movement geometry, per-opponent
RNG/impact order and visual/cadence traces remain under PAR-66/DAT-10.

## Islwyn fixed-price crystal purchases

The [published merchant rules](https://oldschool.runescape.wiki/w/Islwyn) set a
900,000-coin bow and 750,000-coin shield/halberd price after Roving Elves.
The halberd additionally requires the hard Western Provinces Diary. This
purchase route requires no seed; it does not use or advance Ilfeen's discount.
Content now supplies Talk-to and cache Trade handlers using a product menu
and second payment confirmation. It declares canonical output IDs 23983,
23991 and 23987 with explicit version-one, 2,500-charge instance metadata.
Purchasing requires neither Crafting/Smithing levels nor wielding levels and
awards no XP. The exact raw brand-new output variant choice still needs a
revision-specific inventory trace; this route does not initialize arbitrary
legacy/default item instances supplied by other systems.

A generic production exchange commits coins and the single charged item
together. Full inventories refuse without payment unless the exact coin cost
frees the output slot. Each confirmation is one-use; mounted-script lifetime,
account session, NPC reference, visible cache form, world/plane, adjacency and
live quest/diary gates are checked again before and after writes. Failed
coin/output writes compensate the exchange. No seed, skill or discount state
is written; changing Ilfeen progress cannot change this service's quoted price.

The revision-237 cache gives root 890 Islwyn forms 7780/8675 and the Elven
Scout fallback 8768 via varbit 9051. Trade-capable forms 8675/8819/9146 and
quest roots 8817/8820 are registered. Their visible/hidden selections are read
from the cache definitions and live vars. Prifddinas form 9146 additionally
requires Song of the Elves. The merchant mounts after the existing Eluned
service and uses Runic's `event.next` composition for non-merchant forms, so
root 890's scout retains teleport-crystal recharge. Quest-only actors do not
receive the purchase service from their display name.

Content tests cover all fixed prices, explicit charges, unchanged seeds/
discount, skill-free access, capacity, insufficient coins, late gates, silent
and throw-after write refusal, cancellation/close/unmount, actor/form/scene/
session changes and fallback composition. Native acceptance uses the placed
Isafdar and Prifddinas actors, real Talk-to/Trade and dialogue resumes, all
three products, quest loss during confirmation, reconnect, actual Revert seed
returns and exact full-bag payment. It also switches the shared actor to the
scout and recharges a real teleport seed through the pre-existing handler,
checking both independent counters and unchanged packed travel fields.

These checks prepare quest/diary flags, coins and travel. Earned Roving Elves/
Song of the Elves journeys, roaming schedules/quest-phase locations, exact
native dialogue versus purchase-panel presentation, initial output variant
identity, visual/timing comparison and broader item bank/death/default-state
policies remain PAR-66/DAT-10 work. No OSRS merchant rule was added to Runic;
the route exercises its existing composition and atomic exchange facilities.

## Detached actor stats and hidden item stats

Combat actor observations include optional `combatLevels` and `offensiveBonuses`.
These are detached values from the current fighter, including temporary level
changes and worn bonuses, rather than NPC spawn defaults. Attacker facts are
captured at launch and persisted with pending hits; target facts describe the
current roll/impact. Older saved contexts may omit the fields. No item IDs or
scaling rules belong to this observation boundary.

Packed `items[id].wornBonusOverrides` can replace individual whole-point worn
bonuses when a game's cache omits a server-owned value. Keys are the framework's
14 bonus-column indices (0–13), rather than cache parameter IDs: attack
columns 0–4, defence columns 5–9, Strength 10, Ranged strength 11, Magic
damage percentage 12 and Prayer 13. Values must fit signed 32-bit integers. Invalid
columns, fractional values and malformed objects reject the pack. Missing
columns retain their source values. Applying a replacement clears that column's
fractional remainder and is idempotent across content reattachment. Non-wearable
items do not acquire equipment capabilities from an override. This changes the
server's worn stats, including the equipment-bonuses API, without changing the
cache or embedding game-specific corrections in the framework.

## Built-in spell profiles for one special

An authored special can set `roll.poweredSpellWeaponId` alongside
`replacesAutocast: true` and `attackType: "magic"`. That launch borrows an
existing powered-spell profile for its base maximum, PvP permission and
cast/projectile/impact presentation. Its reach is at least the existing
powered-spell reach unless `attackRangeTiles` overrides it. The actual worn
weapon keeps its identity, ordinary mode, attack cadence and charge payer;
borrowing a profile does not register the weapon as an ordinary powered staff.
Saved autocast remains saved while the special's launch uses no selected spell
or defensive-autocast stance. Explicit manual-spell inputs retain their existing
precedence.

Profile references must resolve before payment, including when a special also
declares no spell payment. Invalid references do not fall back to another
maximum or spend the bar, charges or runes. Absent references preserve ordinary
profile lookup. The queued attack already captures its physical weapon and
special classification; the impact observation now retains that classification
as well, so delayed presentation resolves the launch's profile after equipment
changes. An authored special animation can override the profile's normal cast.
No item identity, spell formula, stat-drain percentage or zone policy is encoded
in this mechanism. Games supply those rules and the physical payment plan.

The neutral regression covers special-only selection, unchanged ordinary lookup
and malformed/missing references without fallback. Host and combat regressions
and native game acceptance exercise payment, saved-autocast isolation and delayed
recovery. This selector does not itself implement game-specific debuffs or
calibrate retail audiovisual timing.

## Player periodic-status clock policy

`CombatRules::player_status_tick_policy` lets a game defer individual periodic
status channels and hold an active immunity deadline. The neutral default
advances every channel. Deferral preserves potency, decay progress and the due
clock; resuming delivers at most one overdue pulse and schedules the next from
that tick. A held immunity stores its last advanced tick, so repeated observations
and world checkpoints do not grant duplicate duration. Account save/restore clears
that activity cursor while rebasing the remaining immunity and damage deadlines.

OSRS selects poison deferral and immunity holding while a modal widget, chatbox
dialog or input prompt is open. Nonmodal HUD mounts keep normal ticking. This
follows the [Poison mechanics and curing rules](https://oldschool.runescape.wiki/w/Poison)
(checked 2026-11-02): interfaces prevent poison damage and decay, closing permits
one overdue hit, and antipoison immunity does not count down while open. Interface
selection stays in the OSRS ruleset. Venom and burn interface behavior remains
unverified; this policy does not change them.

## Applied player status responses

`CombatRules::player_status_hit_policy` receives a periodic hit after HP and the
hitsplat commit, using actual applied damage and remaining HP. Its neutral
response leaves work running. A game can terminate weak tasks and supply the
existing generic action-interruption matcher to cancel selected queued work.
Cancellation reconciles action locks and retains earned group cooldowns. It does
not manufacture player input, clear combat targets, stop movement or close
interfaces. This hook runs in the existing post-effects phase, after that tick's
actions; it does not roll back an action that already completed.

OSRS applies interruption to positive poison hits, preserving the world's existing
interruption exclusions and additionally exempting `skill.fish` and
`skill.woodcut`. Home and minigame teleport animations already use weak tasks,
so the same response cancels their pending arrival. The game decision follows
the [Poison notes](https://oldschool.runescape.wiki/w/Poison) checked 2026-11-05.
Venom/burn interruption, specialty gathering methods and exact retail same-tick
ordering remain uncalibrated; this change does not select new behavior for them.

## Periodic status reduction and conversion

The shared combat view exposes `downgradeVenom(poisonInterval?)` and
`reducePoison(amount)`. Conversion retains the active venom's damage and next
hit clock, starts poison decay at zero and grants no immunity. Reduction changes
only poison potency, retaining its partial decay progress and deadline; reaching
zero removes poison. Both report whether an active channel changed. Existing
antipoison handling reuses the conversion primitive and separately selects its
cure/immunity behavior. Games choose when to use these operations; the framework
contains no remedy item or dose policy. They remain forbidden in read-only
content policies.

OSRS Guthix Rest chooses conversion when envenomed and otherwise reduces poison
potency by one. Its energy, healing, dose chain and potion timing remain in game
content. This corrects the previous full-poison/disease cures and stamina buff.
The [Guthix Rest effects](https://oldschool.runescape.wiki/w/Guthix_rest%283%29),
[poison](https://oldschool.runescape.wiki/w/Poison) and
[venom](https://oldschool.runescape.wiki/w/Venom) references were checked on
2026-11-05. Exact retail timer phase after conversion still needs calibration;
the existing conversion clock is retained.

## Content-requested inventory options

`inventory.invokeOption(player, selectedEntry, option)` queues a cache-authored
item option using an exact entry returned by `inventory.items`. Its boolean
reports acceptance, not consumption. The request captures quantity, item metadata
and the player's actor lifetime/scene. Dispatch rechecks those facts, the actor's
connection/death state, the current cache option and the game's ordinary inventory
input interception. An interceptor cannot change the item, kill the player or
move them into another scene and still authorize the stale request.

Callers may use case-insensitive option names; policy and item handlers receive
the original cache label, as with normal input. Dispatch resolves the current
registered item handler, with the existing native equipment fallback. The handler
receives the ordinary source/target event shape and owns payment, cooldowns and
all gameplay effects. The request itself does not clear movement or combat. The
shared read-only policy allowlist does not permit this mutating call.

Requests use player-owned scheduler jobs, retire after processing and are removed
on logout or content reattachment. A same-epoch world checkpoint can preserve
pending requests; exact source matching prevents duplicate queued requests from
consuming a changed item twice. A new content epoch does not inherit a callback
from an obsolete registration.

Native acceptance exposed a separate ordinary-consumption bug: removing the last
unit passed its metadata to a zero-quantity slot, violating the single-item state
invariant. `inventory.consumeSlot` now retires metadata with that final item;
ordinary stack remainders retain their quantity and state rules.


## Periodic status inspection and Hitpoints orb

`player.combat.periodicEffects()` returns current poison potency, poison pulse
progress since the last potency decrease, venom damage and burn stack count.
Absent channels, absent fighters and combat-disabled worlds return zeroes. This
read neither creates a fighter nor advances status clocks and is allowed in
read-only content policies. Widget IDs, remedies and client counter encoding
remain outside Runic.

OSRS mounts Cure on cache components `160:9` and `895:7`. Game content selects
from the currently supported antipoison families and Guthix Rest, then requests
the ordinary guarded inventory Drink option. Strength precedes dose count and
inventory slot; the selection follows the [Poison remedy notes](https://oldschool.runescape.wiki/w/Poison).
The existing consumable handler still owns dose conversion, potion delay,
venom downgrade and cure/immunity. Healthy or dead players and inventories without
a supported remedy request nothing.

The game also projects active statuses to varp 102 on login, reattachment and
ticks, independently of sleeping gamemode timers. Cache script 446 observes that
varp to tint the heart and show or hide Cure. Positive poison counters preserve
pulse progress; venom uses its million-range stage encoding, consistent with
[RuneLite's documented counter](https://static.runelite.net/runelite-api/apidocs/net/runelite/api/VarPlayer.html#POISON).
Native post-effects changes appear by the following tick. Immunity countdowns,
disease, stronger remedies and non-tea fallback remedies remain unfinished.


## Timed prevention of venom applications

`player.combat.protectVenom(durationTicks)` extends a native-clock deadline for
preventing new venom applications. It reports whether that deadline extended;
nonpositive or weaker grants leave it unchanged. Granting prevention does not
cure active venom, clear poison/burn or grant poison immunity. Every application
through `StatusEffects::inflict_venom`, including a conversion-to-poison answer,
is refused strictly before the deadline and allowed again at expiry. Games own
the source of protection, durations and any accompanying cure.

World checkpoints preserve the absolute deadline; account saves convert it to
remaining time and restore it against the new session clock. Missing legacy
fields default to no protection, expired deadlines do not revive, and runtime
player ID reuse cannot transfer an account's protection. Arithmetic saturates.
This deadline advances with native time; interface-held venom immunity and the
OSRS potion counter phase still need game policy/calibration. No anti-venom
potion timing or item IDs were added to the framework.

OSRS Sanfew normal Drink now uses the existing antipoison operation instead of a
plain poison removal, supplying its six-minute poison immunity and ordinary
venom-to-poison conversion. Stat and Prayer restoration use `4 + 30%` of base
level, rounded down, preserving the base cap, existing boosts and Hitpoints.
The [Sanfew reference](https://oldschool.runescape.wiki/w/Sanfew_serum) and
[RuneLite PrayerPlugin](https://github.com/runelite/runelite/blob/master/runelite-client/src/main/java/net/runelite/client/plugins/prayer/PrayerPlugin.java)
were checked 2026-11-05. Disease immunity, wrench bonuses, orb-specific Sanfew
behavior and nail-beast use remain unfinished.


## Protection counter projection

`combat.periodicEffects()` now also returns `poisonImmunityTicks` and
`venomImmunityTicks`: nonnegative remaining native-clock durations. Reading these
facts does not decrement, extend or remove status state. Missing fighters and
combat-disabled worlds report zero. The framework still knows no client varp,
unit conversion or protection threshold.

OSRS projects those facts to the negative range of varp 102 while unafflicted.
Its cache buff script 5923 separates poison protection from venom protection at
`-38`; [RuneLite's POISON documentation](https://static.runelite.net/runelite-api/apidocs/net/runelite/api/VarPlayer.html#POISON)
describes the 30-tick units. Venom prevention uses the range below that boundary.
An active poison/venom status takes precedence, and protection alone never
requests a Cure. Poison-only grants exceeding the client's representable range
are capped at `-38` for display so they cannot falsely announce venom prevention;
the native deadline is unaffected. Canonical OSRS protection windows must be
selected by the game's remedy rules.

The cache test pins script 5923's bytes and the relevant varp/threshold/arithmetic
instructions. This is projection of the existing native deadlines, not calibration
of retail potion-counter phase or completion of the stronger remedy catalog.
Post-effects changes still appear by the following tick; rendered buff-bar and
layout-transition journeys remain open.


## Blocking new periodic applications without immunity

`combat.preventStatusApplications(kinds, durationTicks)` prevents new poison,
venom and/or burn applications until an exclusive native-clock deadline. It
validates the complete kind list before mutation, only extends existing blocks,
and grants no cure, immunity or damage reduction. Existing channels keep their
clocks and continue to pulse; callers choose cures separately. The prevention
map is checkpointed, and account saves rebase remaining durations while dropping
expired entries. Legacy states default to no application blocks. Combat-disabled
worlds return false, and read-only policies cannot invoke this mutation.

OSRS strange fruit now removes poison and venom, restores 30% run energy, heals
no HP and blocks new toxin applications for 30 ticks. Disease and ordinary
immunity are unchanged. Its existing food delay and pending-attack delay still
apply. Both Cure widgets request the guarded ordinary Eat handler when fruit is
the selected fallback; supported potions precede it. Exact mixed-family priority
and retail flag lifetime across logout still need calibration.

This distinction follows [Strange fruit](https://oldschool.runescape.wiki/w/Strange_fruit)
and its cited Mod Ash explanation: the short application-prevention flag does
not mitigate special attacks that deal custom poison-like damage. The shared
mechanism has no item IDs, cure selection or duration constants.


## Last-pulse conversion and prayer book recitation

Venom now retains its most recent delivered pulse separately from the next ramped
magnitude. `combat.downgradeVenom(poisonInterval?, useLastPulse?)` keeps its previous
next-magnitude behavior by default; the explicit option selects the last pulse.
Unpulsed and legacy states fall back to their known current magnitude. Conversion
still retains the deadline, resets poison decay progress and grants no immunity.
Pulse history survives world checkpoints and account-save rebasing; it is not a
clock and is never shifted with the deadlines.

OSRS prayer book Recite-prayer uses this option, with the physical book and a
worn holy/hallowed symbol. Positive Prayer is required. It pays a damage-dependent
poison cure cost, allowing partial reduction, or spends up to 50 Prayer to convert
venom. It grants no immunity and consumes no book. Both orb controls request its
ordinary guarded inventory option after supported consumables. The rules follow
[Prayer book](https://oldschool.runescape.wiki/w/Prayer_book). Acquisition, Read,
messages/animation and exact retail recitation timing remain unfinished.

## Conditional periodic-effect transactions

`combat.planPeriodicEffects({clear?, venomToPoison?})` previews a channel clear
or venom conversion without mutating combat state. No change returns undefined.
A plan captures the complete periodic status and is bound to the player session,
world identity and epoch, scene, and current tick. Keep the returned JSON opaque:
snapshots and 64-bit scope fields use strings to survive JavaScript transport
without rounding native deadlines or generations.

`combat.commitPeriodicEffects(plan)` applies only while that scope and the exact
captured status still match. Passing `true` as the second argument conditionally
restores the captured status, but only while the forward result still matches;
it will not replace unrelated effects added later. Repeat commits refuse. This
is a trusted content transaction primitive, not an authorization token for client
requests. Planning is available in read-only policies; commit is not. A world
without combat returns no plan and refuses commit.

OSRS Cure Me uses the plan as the final participant of its rune-payment
transaction, so the cure occurs before production commit observers run. A stale
status rejects payment and XP rather than clearing newer effects. Quest checks,
Lunar requirements, costs, XP, once-per-tick policy and orb selection remain in
the game. The cache test verifies the actual spell and Cast component bytes;
it does not establish retail cast presentation or cross-spell timing.

## Targeted Lunar cure payment

Cure Other now shares the game's `castLunarCure` payment/requirements path with
Cure Me. It clears the recipient's poison or converts venom, with no immunity,
while charging the caster's inventory/rune pouch and awarding 65 Magic XP once.
The target must be a living, unlocked player in the same scene and plane, with
Accept Aid enabled and a supported account type. The cache supplies the player
mask and ten-tile range. Blocked or distant casts use the existing scoped
`interaction.approachPlayer`; previews do not pay, and arrival rechecks consent,
range and projectile line of sight. The captured request is copied across ticks.

At payment, the game captures both actors' identity, combat/teleport generations
and positions, plus the caster's equipment and item metadata. These and the
requirements must still match through commit. The recipient's native status plan
is the last payment participant; stale plans compensate runes, XP and cast state.
Facing is postcommit presentation, so a presentation error cannot refund a cure.
No spell IDs, account policy or aid/range checks were added to Runic production
code; it supplies the existing scoped approach and conditional status mechanisms.

The gameplay basis is [Cure Other](https://oldschool.runescape.wiki/w/Cure_Other)
and [Accept Aid](https://oldschool.runescape.wiki/w/Accept_Aid). This checkpoint
supports ordinary recipients and rejects iron account types; Group Ironman
in-group eligibility still needs group identity support. Exact animation, sound,
refusal text, casting cadence/shared magic timing and healthy-target behavior
remain uncalibrated. The current cast stamp prevents repeated Cure Other in one
tick; it is not proof of retail cadence. Cure Group now uses the multi-recipient
path described below; caster eligibility still needs direct retail verification.

`interaction.approachPlayer(target, range, validate, onArrive, canArrive?)` now
separates eligibility from an additional arrival condition. Inside range, false
validation retires the request; a false `canArrive` keeps walking toward the
target. Cure Other supplies the game's projectile ray as this optional condition
so distance alone does not stop a blocked cast. The engine rechecks continuation
ownership and actor/scene lifetimes after both callbacks, preserves a replacement,
and rereads positions before planning further movement. The predicate handle is
retained across sweeps/checkpoints and retired on a content epoch when unavailable.
Old serialized approaches omit it and preserve their previous arrival behavior.
Callers that omit the predicate still stop before validation, preserving the
existing callback contract. Both callback stages recheck range as well as scope.

## Canonical spell catalog and earned training

The authored catalog now uses the cache's spell-object identities for all 82
entries. Shared Standard spell constants connect dispatch, recipes, staff/cape
policies, XP and autocast selection. The cache test pins every object hash and
checks catalog coverage, name, book, full widget UID, level and rune costs against
real cache enums/objects. The optional fourth cost pair is 606/607; display slots
can contain staff requirements. Orb conversion still includes its consumed input
in the bill, separately from decoded runes.

The audit corrected Vengeance Other to three astral, two death and ten earth
runes, Crumble Undead to one chaos rune and 24.5 base Magic XP, and the missing
elemental rune in all eight Smoke/Shadow spells. The jewellery chooser now
publishes its cache level of seven; individual recipes retain their own levels.
See [Vengeance Other](https://oldschool.runescape.wiki/w/Vengeance_Other) and
[Crumble Undead](https://oldschool.runescape.wiki/w/Crumble_Undead); the full
rune catalog is pinned in the OSRS game's tests (`fixtures/spell-identities-cache.json`).

Old god-spell IDs overlap different current spells. The OSRS ruleset now records
training in `godSpellTraining.v2`, keyed by canonical ID. If a current entry is
absent, it reads that spell's explicitly declared legacy ID from the original
`godSpellTraining` area. New casts extend that earned progress in the new area;
legacy keys are not rearranged or overwritten. A sparse new map retains the
other gods' legacy counts. This compatibility policy lives in the OSRS ruleset,
with its old-ID declarations in game data.

This proves the authored catalog's identities and costs, not complete spell
parity. Missing spells and individual effects/presentation/timing remain open.
Pre-migration world snapshots containing ambiguous old in-flight raw spell IDs
still need a versioned compatibility path. Normal spellbook widgets and stable
autocast indices resolve through the corrected canonical catalog.

## Spell target attributes and legacy component IDs

Crumble Undead declares `requiredTargetSpecies: ["undead"]` and its refusal text
in OSRS spell data. The input hook checks the live NPC attributes for early
feedback; the OSRS Rust ruleset repeats the check before payment, including
queued casts. Players, missing classifications and vampyre-only NPCs refuse.
Existing Demonbane vulnerability rules remain separate. See
[Crumble Undead](https://oldschool.runescape.wiki/w/Crumble_Undead).
Runic adds a neutral target-refusal variant carrying game-authored text while
preserving the invalid-target reason/code, plus read-only policy access to the
existing NPC species getter. No undead identities or eligibility rules live in
the framework.

The game's 26 previously declared legacy component/script spell IDs are now
exported as spell metadata. They are not alternate cache object IDs: many of
those numbers name unrelated items in the pinned cache. Runic resolves a raw
alias to its canonical spell only when exactly one loaded spell owns it; an
existing canonical ID wins, malformed entries are ignored, and conflicting
aliases refuse. Full widget UIDs retain group/child routing. Native casts use
the canonical spell's payment, restrictions and effects. This does not migrate
old ambiguous canonical IDs in saved in-flight worlds, nor prove compatibility
with every historical cache/client protocol.


## Group Lunar cure payment

Cure Group (`9116`, direct Cast button `218:120`) now uses the OSRS cure helper
with a captured cohort of connected, living, unlocked normal-account recipients
who have Accept Aid enabled, in the same view/plane and within Chebyshev distance
one. Healthy recipients are ignored; an empty cohort refuses without payment.
The cohort is sorted by player ID and remains fixed during this synchronous
cast. Costs are two astral, two cosmic and two law runes, charged once from the
caster's inventory/pouch, with one 74 Magic XP grant. The Lunar/quest/level
requirements remain game code. The spell's object and Cast widget bytes, rune
costs and routing are pinned in cache fixtures; the full catalogue now has 83
entries.

Each affected recipient has a separate native conditional periodic-effect plan.
Poison clears; venom becomes poison at its next damage amount, without new
immunity. The shared production transaction rechecks the caster and all selected
recipients' actor identities, positions, generations and eligibility through
payment. All recipient edits precede commit observers. If a later plan refuses,
previously applied plans compensate in reverse order, along with the shared
rune bill, XP and cast stamp. Conditional compensation preserves unrelated
newer statuses. No new Runic mechanism or OSRS production rule was required;
this composes its existing status plans and production participants.

The area and consent rule follow [Cure Group](https://oldschool.runescape.wiki/w/Cure_Group).
The caster is excluded: this is an inference from the
[Magic training guide](https://oldschool.runescape.wiki/w/Pay-to-play_Magic_training),
which requires a second account to be the one getting venomed when training
with Cure Group. Standing on the caster's tile is supported for other players;
that is distinct from the caster receiving the effect. Direct retail validation
of caster eligibility remains open. Venom downgrade and immunity policy follow
[Poison](https://oldschool.runescape.wiki/w/Poison).

Group Ironman in-group aid still needs an authoritative group identity model;
this implementation rejects iron recipients rather than granting outsider aid.
Animation, graphics, sounds, exact refusal text, healthy-target retail behavior,
wall interaction and casting cadence/shared magic timing still need calibration.
The current stamp permits at most one Cure Group per tick and stays separate
from the other cure stamps. This is a functional checkpoint with explicit
remaining gaps, not complete Lunar spell parity.


## Energy Transfer and conditional actor resources

Energy Transfer is registered as cache spell `9133`, player-target component
`218:142`, with cached range ten. Game code requires Lunar Diplomacy, Lunar book,
current Magic 91 (and its quest skill bases), a living unlocked caster with more
than ten HP and full special energy, and a living unlocked normal-account
recipient with Accept Aid in the same scene/plane. Self and autocast requests
refuse. Both actors must be outside single-combat PvP areas. On PvP worlds, a
recipient in the native recent-PvP window refuses even in multi-combat. These
rules are rechecked while approaching and through payment. See
[Energy Transfer](https://oldschool.runescape.wiki/w/Energy_Transfer) and the
[2016 restriction update](https://oldschool.runescape.wiki/w/Update:The_Wintertodt).

A successful cast pays three astral, two law and one nature rune from inventory
or pouch, ten caster HP and 100% caster special energy. It sets the recipient's
run energy and special energy to full and grants 100 Magic XP once. The source's
run energy and recipient's HP are preserved. An 11-HP source survives at one HP.
Distant/blocked casts use the existing scoped player approach, with a copied
request and arrival ray; nothing is paid while walking. Source/recipient actor
identities, positions, generations, equipment metadata and eligibility stay
bound through commit. Facing, the 10-HP donor cost hitsplat and both combat-state publications are postcommit.

The framework's neutral resource plans and `prepareResourceChanges` helper make
the two actors' edits conditional. A target balance change during quotation
rejects the target plan and compensates the caster's already-applied health and
energy debit, plus runes, XP and cast stamp. Full recipients still get no-op
validation plans, so a new debit during quotation cannot be silently missed.
HP edits do not use damage/death side effects. See
[the generic contract](WORLD-TRANSACTIONS.md#conditional-actor-resources).

Ordinary recipients are supported; Group Ironman in-group aid needs group
identity support. Soul Wars' additional prohibition remains part of the missing
minigame integration. Exact animation/graphics/sounds and hitsplat timing,
refusal/fully-restored-recipient retail behavior, shared spell timing and all
minigame-specific exceptions remain unverified. The current per-spell stamp
prevents a second cast within one tick; it does not establish retail cadence.
This is a functional support-spell checkpoint, not complete Lunar or PvP parity.


## Support spells after singles-to-multi combat transitions

The [April 2024 PvP update](https://oldschool.runescape.wiki/w/Update:Undead_Pirates,_Colosseum_Changes_%26_more!)
requires a player fighting in single-way combat to spend six seconds in multi
before receiving Heal Other, Energy Transfer or Vengeance Other. Energy Transfer
and Vengeance Other now share an OSRS-owned recipient residence policy: ten
complete game ticks in multi after an observed singles fight. The exact boundary
is allowed. Existing single-area, consent/account and spell-specific restrictions
remain in place; Energy Transfer's additional recent-combat prohibition on PvP
worlds is independent.

A world zone observes all intermediate movement tiles, so a two-step run through
singles and back to multi resets the clock even when the final tile is still
multi. The generic relocation event supplies exact intermediate teleport
endpoints. Repeated zone observations of a known relocation do not restart the
clock a tick late. The residence state lives in player host state, bound to the
session and combat lifetime. Native world checkpoints retain the original entry
tick; new account sessions/respawns cannot inherit eligibility from an old record.
A recently fighting actor with missing/invalid history starts a conservative
new ten-tick window when first observed in multi. Normal actors already resident
in multi do not acquire a delay merely from starting combat there.

Both spell paths check this gate before payment and at final eligibility checks.
A reset during Energy Transfer quotation refuses resources/runes. A reset during
Vengeance's timer commit compensates its rune/pouch bill, timers and XP. The rule
and constants are in OSRS game code; Runic only supplies existing ordered movement
traces and the new generic relocation observation.

Heal Other now uses the same residence gate and conditional actor-resource exchange;
its rounding/cap and retail cadence still need calibration. Heal Group now has
its own distribution and cooldown/attack-delay implementation described below. Their
audit exposed this shared PvP gap. Group Ironman,
POH/minigame exceptions and full PvP encounter/edge calibration remain open.

## Heal Group and shared health distribution

Heal Group is authored as pinned-cache spell `9137`, direct Cast component
`218:146`, Lunar level 95, with 4 Astral / 6 Law / 3 Blood runes and 124 Magic XP.
The caster must be alive, unlocked, on members, meet Lunar Diplomacy requirements,
and have at least 11% of base HP. It selects up to five injured ordinary-account
players within Chebyshev distance one on the same plane and world view, including
players on the caster's tile. The caster is excluded; Accept Aid and living,
unlocked recipients are required. Single-way PvP refuses the caster and excludes
recipients, while single-way PvM remains eligible.

The [Heal Group spell reference](https://oldschool.runescape.wiki/w/Heal_Group)
and [Jagex's May 2021 announcement on Steam](https://store.steampowered.com/news/posts/?enddate=1620210811&feed=steam_community_announcements)
describe a 75% donor cost, a shared pool of that cost plus five, up to five injured
recipients, a 90-second cooldown, and an attack delay like eating food. The
implementation truncates the 75% cost and equal shares to whole HP, caps each
share at missing base HP, and does not redistribute surplus. Selection uses
ascending player IDs and freezes the cohort for one cast. Rounding, capped-share
redistribution and retail selection among more than five players are inferred
choices requiring calibration, not claims proven by these references. Caster
exclusion, wall interaction, Group Ironman eligibility, minigame exceptions,
logout cooldown behavior and exact effects also need retail confirmation.

The 150-tick cooldown and pending attack-clock extension of three are reversible
participants alongside native conditional actor-resource plans and one shared
rune/pouch bill. An idle/expired attack clock remains unchanged, following the
existing food timing rule. A late recipient or cooldown conflict compensates
already-applied donor/recipient HP, attack clock, runes and XP while preserving
the conflicting newer state. Only a paid cast publishes the donor cost hitsplat.
No food-consumption timer is added. No OSRS rule is added to Runic.

The April 2024 six-second singles-to-multi residence rule names Heal Other,
Energy Transfer and Vengeance Other; it is not extended to Heal Group without
evidence. Exact PvP encounter/edge behavior for Heal Group remains unverified.

### Heal Group client cooldown signal and lifetime audit

[RuneLite's timer observer](https://github.com/runelite/runelite/blob/master/runelite-client/src/main/java/net/runelite/client/plugins/timersandbuffs/TimersAndBuffsPlugin.java)
reads `HEAL_GROUP_TIMELIMIT`: one starts the cooldown indicator and zero removes
it. Its [generated gamevals](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/VarbitID.java)
identify varbit 925; the pinned cache confirms varp 2972, bit 3. A paid cast now
sets/sends that bit. A world-scoped OSRS observer visits only cooling player IDs
and clears/sends it when the authoritative timer expires. Login and content
reattachment resynchronize the projection; the bit never controls casting. A
refused/compensated cast does not publish a cooldown-start signal. Duplicate sync
passes send no repeat packets. This establishes protocol state, not rendered
client icon/tooltip parity.

Native world snapshots retain the remaining timer and active observer state;
reattachment into a fresh sandbox must not restart it. Account saves omit content
timers (`ContentPlayer::save_json`), so a fresh login does not retain this timer.
Retail logout/offline cooldown semantics remain unverified. This checkpoint does
not invent persistence or offline progression to close that evidence gap. A saved
stale display bit is cleared on login when no authoritative timer exists.

The native continuity journey also exercises a real widget cast after restoration.
OSRS remounts its gameframe on `player:reattach`, because the engine intentionally
closes the old sandbox's interfaces. The shared mounting path restores tabs and
input flags without re-running account initialization, tutorial teleportation,
world-entry restore hooks or welcome chat. The character-design modal and tutorial
tab restrictions are derived from existing account state.

## Lunar support spell presentation

Energy Transfer, Heal Other and Heal Group now publish body and spot animations
only after the entire payment/resource transaction succeeds. Energy Transfer uses
body 4411, caster spot 735 and recipient spot 734; Heal Other uses body 4411,
caster spot 739 and recipient spot 738. Heal Group uses body 4409, caster spot
745 and healing spot 738 for each committed recipient. These profiles live in
OSRS content and use existing neutral animation APIs; they add no movement lock,
new attack delay or framework spell policy.

[RuneLite's generated animation gamevals](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/AnimationID.java)
name the pushing and group-cast bodies; its
[spot gamevals](https://github.com/runelite/runelite/blob/master/runelite-api/src/main/java/net/runelite/api/gameval/SpotanimID.java)
name the energy exchange, energy heal, pushing variants and group effect. Pinned
cache tests verify raw sequence/spot hashes, frame counts, lengths, linked model
and sequence IDs, and actual model decoding. Both body sequences have movement
precedence and standing priority 2, consistent with the
[2017 removal of animation stalls](https://oldschool.runescape.wiki/w/Energy_Transfer).

Actor placement, reuse of the energy-heal recipient effect for Heal Group, and
zero height/delay are inferred presentation choices pending retail footage and
rendered-client calibration. Asset identity and native postcommit publication do
not prove exact retail timing, layering or visual parity. Caster audio is now published once after payment: 2885 (Energy Transfer), 2895
(Heal Other) and 2894 (Heal Group), identified by the
[named sound index](https://oldschool.runescape.wiki/w/List_of_sound_IDs).
Pinned-cache checks validate encoded hashes, sample counts/rates and non-silent
sound decoding. The current cache does not retain named archive lookup, so names
are source metadata rather than a cache assertion. Existing `sound.area` routes
one repeat at the caster's tile, plane and world view, radius five, with no added
server delay. These spatial/onset choices follow existing spell defaults and
still need retail calibration. Recipient candidates 2906 and 2892 are decoded
and recorded but not layered without timing/placement evidence. Native delivery
and asset decoding do not establish client listening or perceptual parity.
