// Two seams between content modules and the engine that are not host services.
//
// ContentServices: services one gamemode module provides to another (banking, shops, the
// smithing UI, gathering hooks). They never cross the host boundary; the kit keeps them in the
// sandbox. Content declares their types by augmenting the interface:
//
//   declare module "@runic/kit" { interface ContentServices { banking: BankingServices } }
//
// Hooks: content the engine calls synchronously (engine providers, widget close handlers,
// gamemode hooks). They cross as FnHandles; `hot` provider members run inside combat rolls.

import type { AttackType, DeathType } from "./constants";
import type { EngineProviders } from "./engineProviders";
import type { Npc } from "./npc";
import type { Player } from "./player";
import type { GroundItem, ItemStack, InventoryEntry, ItemState, SpellCastRequest, SpellResultPayload, XpAwardContext } from "./types";
import type { Json } from "./wire";
import type {StoredStateEdit} from './host';

export interface ContentServices {}

/** A bounded location reach; surface rays may end on an opaque object. */
export type LocationApproachRange = number | { range: number; lineOfSight: "surface" };

/** Authoritative selected inventory contents for an option or item-use input.
 * World targets are validated by their own interaction routes. */
export interface InventoryInput {
  kind: "option" | "use";
  source: InventoryEntry;
  target?: InventoryEntry;
  option?: string;
}

/** A content provider's name. The engine reads only EngineProviders; these are the pack's own. */
export type ProviderKind = string;

/** A content provider: named functions and constant data. Its contract lives with the content pack. */
export interface ProviderObject {
  readonly [member: string]: ((...args: never[]) => unknown) | Json | undefined;
}

export type ProviderRegistry = { [kind: ProviderKind]: ProviderObject | undefined };

/** Where a death happened, as the engine hands it to content. */
export interface DeathContext {
  /** Native fatal-hit tick, when supplied by the engine. */
  readonly deathTick?: number;
  readonly deathType: DeathType;
  /** The PvP level of the zone the death was in (0 outside level-range zones). */
  readonly pvpLevel: number;
  readonly deathLocation: { x: number; y: number; level: number; worldViewId: number };
  /** The player who killed them, on a PvP death. */
  readonly killerId?: number;
}
/** Recoverable lost items, after destruction rules, with instance metadata intact. */
export interface DeathRecoveryItem { readonly itemId: number; readonly quantity: number; readonly state?: ItemState }
export interface DeathRecoveryPlan {
  /** Redirect suppresses normal grave/ground placement. Content stores or
   * otherwise disposes of these items through the same conditional state batch. */
  readonly disposition: 'default' | 'redirect';
  readonly state?: readonly StoredStateEdit[];
}

/** A client-owned setting the pack accepts from `pref` intents (`preferences()` in the pack entry,
 *  shipped as preferences.json): the transmit varp and, if only some bits are the client's, their mask. */
export interface Preference {
  varp: number;
  mask?: number;
}

/** A chat line's verdict: a string refuses with that reason; `text` rewrites the line. */
export type ChatVerdict = string | { refuse?: string; text?: string } | void;

/** Detached facts captured while a native hit is rolled, not live handles. */
export type CombatHitActor = {
  /** Detached current/maximum health captured with this actor's combat facts.
   * Attacker facts are frozen at launch and saved with pending hits. Absent
   * in older snapshots/callers. Current health may exceed the maximum. */
  readonly health?: { readonly current: number; readonly max: number };
  /** Detached visible levels and offensive bonuses at this observation. Attacker
   * facts belong to launch; defender facts belong to the current roll/impact.
   * Older saved contexts may omit these fields. */
  readonly combatLevels?: Readonly<{ attack: number; strength: number; defence: number; ranged: number; magic: number }>;
  readonly offensiveBonuses?: Readonly<{ stab: number; slash: number; crush: number; magic: number; ranged: number }>;
  /** Matching attack type currently protected against; absent when none. */
  readonly protection?: AttackType;
  /** Player movement energy in native units; attacker snapshot is from launch,
   * target observation is from the current roll/impact. Absent for NPCs. */
  readonly runEnergy?: { readonly current: number; readonly max: number };
} & (
  | { readonly kind: "npc"; readonly id: number; readonly typeId: number; readonly species?: readonly string[]; readonly context?: Json }
  | { readonly kind: "player"; readonly id: number; readonly inventory: readonly { itemId: number; quantity: number }[];
      /** Worn items captured before payment. Instance charges take precedence over
       * the legacy item-type ledger; optional state is detached item metadata. */
      readonly equipment?: readonly { slot: number; itemId: number; quantity: number; charges: number; readonly state?: Readonly<ItemState> }[];
      /** Game-owned facts captured once before the roll/payment and saved with launched hits. */
      readonly context?: Json });
/** Read-only attack-roll input before special accuracy stages and the random roll. */
export interface CombatAttackRollContext {
  /** Actual opponent of this roll. */
  readonly target?: CombatHitActor;
  /** Detached native combat observations at this roll, never live actor handles. */
  readonly targetStatus?: { readonly hitpoints: number; readonly freezeUntil: number; readonly stunUntil: number };
  readonly attacker: CombatHitActor;
  readonly targetKind: "player" | "npc";
  readonly attackType: AttackType;
  readonly spellId?: number;
  readonly weaponId?: number;
  readonly tick: number;
  readonly attackRoll: number;
  /** Non-magic formula roll before the environment stage. */
  readonly baseAttackRoll?: number;
  /** Non-magic environment percentage already included in attackRoll. */
  readonly environmentBonusPercent?: number;
}
/** Current defender level, before prayer/stance/formula constants. Actor facts
 * and roll-time coordinates are detached; changing the result never mutates
 * the fighter, visible skill, equipment gates or earned XP. */
export interface CombatDefenceLevelContext {
  readonly attacker: CombatHitActor;
  readonly target: CombatHitActor;
  readonly attackerPosition: { readonly x: number; readonly y: number; readonly level: number };
  readonly targetPosition: { readonly x: number; readonly y: number; readonly level: number };
  readonly attackType: AttackType;
  readonly spellId?: number;
  readonly weaponId?: number;
  readonly tick: number;
  readonly defenceLevel: number;
}
export interface CombatHitContext {
  readonly attacker: CombatHitActor;
  readonly target: CombatHitActor;
  /** Source attack type; a special plan may deliver a different damage type. */
  readonly attackType: AttackType;
  readonly spellId?: number;
  readonly weaponId?: number;
  readonly tick: number;
  readonly landed: boolean;
  readonly damage: number;
  readonly maxHit: number;
  /** Non-magic maximum-policy observations: formula maximum before the environment stage. */
  readonly baseMaxHit?: number;
  /** Non-magic environment percentage already included in the maximum-policy input. */
  readonly environmentBonusPercent?: number;
}

/** Applied ordinary hit after mitigation, hitpoint floors and overkill clipping.
 * Attacker facts belong to launch; target facts are observed at impact. */
export interface CombatAppliedHitContext extends CombatHitContext {
  readonly appliedTick: number;
  readonly damageType: AttackType;
  readonly rolledDamage: number;
}
export interface CombatSkillDrainContext extends CombatAppliedHitContext {
  /** Current native levels at impact, including earlier drains in this tick. */
  readonly targetSkills: readonly { readonly id: number; readonly current: number; readonly base: number }[];
}

/** One confirmed paid primary launch. Damage is rolled, before HP/overkill clipping. */
export interface CombatAttackDelayContext extends Omit<CombatHitContext, "landed" | "damage" | "maxHit"> {
  readonly special: boolean;
  readonly baseDelayTicks: number;
  readonly hits: readonly { readonly landed: boolean; readonly damage: number; readonly maxHit: number }[];
}

/** Inclusive RNG bounds, after the maximum policy and plan damage scaling/caps,
 * before damage RNG, rolled-damage transforms and protection. */
export type CombatDamageRangeContext = Omit<CombatHitContext, "landed" | "damage"> & {
  readonly minHit: number;
  /** Sourced native formula maximum before maximum policy or plan damage scaling. */
  readonly baseMaxHit: number;
};

/** A game-declared destination for part of a ground transfer. The native commit
 * interprets no item IDs, capacities or storage schema. Inventory entries are
 * read dependencies (for example the physical container), not writes. */
export interface GroundStoragePlan {
  quantity: number;
  inventory?: readonly InventoryEntry[];
  state: readonly StoredStateEdit[];
  message?: string;
}

/** A transfer limit, optional storage destination and explicit policy excess. */
export interface GroundPickupPlan {
  limit: number;
  /** Discard only policy excess, never quantity left behind by a full bag. */
  discardExcess?: boolean;
  discardMessage?: string;
  storage?: GroundStoragePlan;
}

/** One retained source stack. Omitted sources are suppressed. Native code
 * selects uniformly from itemIds, preserves the source beneficiary and never
 * increases its quantity. Sources must be unique and ascending. */
export interface NpcDropChoice {
  source: number;
  itemIds: readonly number[];
  quantity: number;
}

/**
 * The gamemode rules the engine consults, by these names. Every member is
 * optional and absent means the engine default.
 */
export interface GamemodeHooks {
  /** Read-only movement-energy drain on an applied hit against a living player,
   * including blocked hits/misses when content permits. Positive chance/amount
   * consumes one impact RNG draw. Chance must be finite in [0,1], amount an
   * integer in [0,2^31-1] native units. Success clips at zero, changes no XP/HP
   * and transfers no energy. Null/zero/invalid/effectful policies do not draw. */
  getCombatTargetRunEnergyDrain?(context: CombatAppliedHitContext): { chance: number; amount: number } | null;
  /** Read-only stat drain on an applied hit against a living player, including
   * misses/blocked zero hits. Content decides accuracy/damage eligibility.
   * Positive chance/amount consumes one native impact RNG draw. A successful
   * drain subtracts at most amount, respecting the configured skill minimum
   * without raising an already lower level,
   * without XP. Skill ID must exist and cannot be the hitpoints role; amount
   * must be an integer in [0,2^31-1], chance finite in [0,1]. Invalid/effectful
   * results do not draw or drain. Combat stat observations update immediately. */
  getCombatTargetSkillDrain?(context: CombatSkillDrainContext): { chance: number; skillId: number; amount: number } | null;
  /** Read-only healing chance for a positive applied ordinary hit from a living,
   * identity-bound attacker. Both values must be finite in [0,1]. A positive
   * chance consumes one native impact RNG draw, including chance one and full
   * health. On success floor(damage * damageFraction) heals up to native maximum
   * health, preserving existing excess. Null/zero/invalid/effectful results do
   * not draw or heal. No reflected/status damage or revival. */
  getCombatLifeLeech?(context: CombatAppliedHitContext): { chance: number; damageFraction: number } | null;
  /** Read-only, once per paid primary launch. For chance in (0,1], rolls in 1..32
   * and a nonzero signed i32 delta, draw every trial (even after success), then
   * apply deltaTicks once if any succeeds. Compose with plan timing; minimum cycle
   * one tick. Null/zero/invalid/effectful results consume no chance RNG. */
  getCombatAttackDelayProc?(context: CombatAttackDelayContext): { chance: number; rolls: number; deltaTicks: number } | null;
  /** Read-only pre-accuracy chance policy, once per rolled opponent/hitsplat.
   * A valid chance in (0,1] consumes one native RNG draw (including chance 1);
   * null, zero, invalid or effectful results consume none and grant no proc.
   * The optional cap clips both damage bounds before the damage-range policy.
   * Callbacks cannot consume RNG. Unspecified flags are false. */
  getCombatAccuracyProc?(context: Pick<CombatHitContext, "attacker" | "target" | "attackType" | "spellId" | "weaponId" | "tick">):
    { chance: number; guaranteedHit?: boolean; ignoreProtection?: boolean; maxHitCap?: number } | null;
  /** Additional magic damage percentage points, before equipment/prayer flooring.
   * Finite values in [-100, 2^31-1], rounded to the nearest thousandth of a
   * percentage point; missing/invalid/effectful results add zero. */
  getCombatDamageBonusPercent?(context: Omit<CombatHitContext, "landed" | "damage" | "maxHit"> & { readonly baseMaxHit: number }): number;
  /** Adjust the maximum before damage RNG; invalid/effectful results use zero. */
  getCombatMaxHitAdjustment?(context: Omit<CombatHitContext, "landed" | "damage">): number;
  /** Read-only inclusive damage RNG bounds. Integers must satisfy
   * 0 <= minHit <= maxHit <= 2^31-1; invalid/effectful results use [0,0].
   * Null or missing hooks retain native bounds, including special-plan bounds.
   * The callback cannot consume RNG. */
  getCombatDamageRange?(context: CombatDamageRangeContext): { minHit: number; maxHit: number } | null;
  /** Read-only, once before roll/payment. Return detached game-owned JSON (no
   * wire-reference keys); invalid/effectful results omit attacker.context. */
  getCombatLaunchContext?(context: Pick<CombatHitContext, "attacker" | "target" | "attackType" | "spellId" | "weaponId" | "tick">): Json;

  /** Return a safe integer in [0, Number.MAX_SAFE_INTEGER]. Invalid/effectful
   * results use zero accuracy roll; costs and special accuracy rules still apply. */
  getCombatAttackRollAdjustment?(context: CombatAttackRollContext): number;
  /** Read-only integer in [0, 2^31-1], before the defensive prayer/stance formula.
   * Missing/invalid/throwing/asynchronous/effectful policies retain the native
   * current level. The callback cannot consume RNG. */
  getCombatDefenceLevel?(context: CombatDefenceLevelContext): number;
  /** Read-only damage roll adjustment after RNG, before protection and special-hit
   * shaping. Same integer/miss constraints as getCombatHitAdjustment; invalid or
   * effectful results use zero damage and maximum at this stage. Cannot consume RNG. */
  getCombatDamageRollAdjustment?(context: CombatHitContext): { damage: number; maxHit: number };
  /** Read-only final rolled-hit adjustment, after special-hit shaping and before
   * projectile enqueueing. Returned integers must satisfy 0 <= damage <= maxHit
   * <= 2^31-1; misses must retain zero damage. Invalid/effectful results suppress
   * this hit's damage. The queued result survives flight/checkpoints without
   * rerunning the policy or rereading later inventory. */
  getCombatHitAdjustment?(context: CombatHitContext): { damage: number; maxHit: number };
  /** Read-only, once per rolled player-to-NPC target after hit adjustments and
   * before projectile enqueueing. True turns every hit into a miss, with zero
   * damage, maximum, successful rolls and burn. Paid attack costs remain spent.
   * Distance and weapon belong to launch (-1 denotes unarmed). Undefined is
   * false; invalid/effectful results evade. The result survives flight/save. */
  shouldNpcEvadeAttack?(player: Player, npc: Npc, type: AttackType, distance: number, weaponId: number): boolean | undefined;
  /** Read-only adjustment for native combat/location spells, immediate kit
   * awards and recoverable skill/quest rewards. Skill reads include committed
   * pending awards, excluding delivered receipts. Journals freeze each decision
   * when earned; delivery never recalculates it. Invalid/effectful results grant
   * no XP. Uses the same fact-read capability as the hitpoint-floor policy. */
  getSkillXpAward?(player: Player, skillId: number, baseXp: number, context?: XpAwardContext): number;
  /** Read-only floor for ordinary incoming combat hits. Policy reads may use
   * persisted player state, variables, position and base skills. Effects, random
   * draws, scheduling and invalid results block its damage without healing. */
  getMinimumCombatHitpoints?(player: Player): number;
  /** True consumes the input; false permits dispatch only if selected contents,
   * player lifetime, scene and teleport generation remain unchanged. Invoked on
   * acceptance and again before queued delivery/arrival. Errors or non-boolean
   * results refuse. Mutating interceptors must use verified transactions. */
  interceptInventoryInput?(player: Player, input: InventoryInput): boolean;
  /** Read-only mapping of each rolled NPC reward before the death receipt is
   * saved. The recipient is account-bound; undefined means unattributed.
   * Undefined preserves the item; zero suppresses it. Other results must be
   * positive signed-32-bit item IDs. Quantity/ownership remain native. Effects,
   * random draws, asynchronous results and invalid values refuse that reward. */
  transformDropItemId?(npcTypeId: number, itemId: number, player: Player | undefined): number | undefined;
  /** Read-only batch plan after per-item mapping and before native RNG and
   * persistence. Undefined preserves all mapped stacks. Effects, async answers
   * and invalid plans refuse the batch. Prior queued deaths are visible through
   * ownership counts; reserve this batch locally in source order. */
  planNpcDrops?(npcTypeId: number, drops: readonly ItemStack[], player: Player | undefined): readonly NpcDropChoice[] | undefined;
  /** Read-only feedback after native selection. Ownership reads include earlier
   * pending deaths, excluding this selected batch. A valid message is queued
   * once after persistence; failure only suppresses feedback, never the loot.
   * Undefined means no message; nonempty text is limited to 1000 UTF-16 units. */
  getNpcDropFeedback?(npcTypeId: number, drops: readonly ItemStack[], selected: readonly ItemStack[], player: Player | undefined): string | undefined;
  /** Refuse ordinary fallback pickup with a game message. The selected pile is
   * detached and revalidated after callbacks. Errors/invalid results refuse.
   * Scripted collectors must invoke this policy themselves. */
  getGroundItemPickupFailure?(player: Player, stack: GroundItem): string | undefined;
  /** Maximum quantity for an ordinary unbound ground pickup. Undefined leaves
   * the default limit; zero refuses. Invalid results/errors refuse. Native code
   * rechecks the pile, player lifetime, origin and teleport generation afterward.
   * Concrete ground handlers and scripted collection own their own policies. */
  getGroundItemPickupLimit?(player: Player, itemId: number): number | undefined;
  /** Read-only plan for the selected pile. `getGroundItemPickupLimit` still applies. The
   * engine revalidates actor/pile after the callback and commits collection
   * with any explicit excess discard atomically. */
  getGroundItemPickupPlan?(player: Player, stack: GroundItem): GroundPickupPlan | undefined;
  getNpcTypeForPlayer?(player: Player, npc: Npc): number;
  /** Optional ranged location operation: integer 1..32, with projectile line of
   * sight to the validated placement footprint. Undefined keeps ordinary object
   * adjacency; 1 also keeps that default. Invalid results refuse the input.
   * An explicit { range, lineOfSight: "surface" } ignores only the final tile's
   * object projectile mask, retaining walls and intervening blockers.
   * Content must enforce any more specific launch-position rules. */
  getLocInteractionApproachRange?(locId: number, option: string): LocationApproachRange | undefined;
  /** Item-on-location counterpart, with the same bounded range, validated scene
   * identity and projectile line-of-sight rules. Undefined retains adjacency. */
  getItemOnLocApproachRange?(locId: number, itemId: number): LocationApproachRange | undefined;
  getNpcInteractionApproachRange?(npcTypeId: number, option: string): number | undefined;
  getItemOnNpcApproachRange?(npcTypeId: number, itemId: number): number | undefined;
  /** A content spell's result; true when it is handled with no result yet (a queued cast). */
  tryCastSupportSpell?(player: Player, request: SpellCastRequest, tick: number): SpellResultPayload | true | undefined;
  /** Read-only NPC/player permission for acquisition, retaliation and continued
   * pursuit/new attack launches. Absent/undefined/true retains ordinary rules;
   * false, invalid results or effects/errors refuse. Committed hits remain valid. */
  canNpcTargetPlayer?(npc: Npc, player: Player, reason: "aggression" | "retaliation" | "attack"): boolean | undefined;
  /** Read-only permission for ordinary running at the movement boundary.
   * Refusal walks queued paths without changing the player's run preference.
   * Scripted forced movement/teleports use their own contracts. */
  canPlayerRun?(player: Player): boolean | undefined;
  /** Read-only energy delta for one completed movement tick, in native units.
   * Integer -10000..10000; absent/undefined or invalid/effectful results retain
   * the native ruleset. Clamped to native bounds; reaching zero disables running.
   * runningSteps counts actual run steps, not the requested run toggle. */
  getPlayerMovementEnergyDelta?(player: Player, facts: {energyUnits:number;runningSteps:number;weightGrams:number;drainEnabled:boolean;tick:number}): number | undefined;
  /** Read-only on ordinary attack/spell input and before each new player/NPC
   * launch, after attempt listeners and current trait resolution. Policies may
   * read equipment IDs, quantities and the current weapon category. A string
   * refuses (empty is silent); undefined retains native eligibility. Invalid,
   * asynchronous, throwing or effectful policies refuse. Paid hits remain valid. */
  getNpcAttackFailure?(player: Player, npc: Npc, type: AttackType, spellId?: number): string | undefined;
  /** Checked after the engine's PvP rules, on the click and on every attack: a string refuses
   *  with that game message, false refuses silently. */
  canAttackPlayer?(attacker: Player, target: Player): boolean | string;
  /** True lets a weapon's built-in spell (a powered staff without `canTargetPlayers`) hit `target`. */
  allowsBuiltInSpellPvp?(attacker: Player, target: Player): boolean;
  /** Asks how many of a loc conversion (charge orb) to cast, answering through
   *  `magic.beginLocSpell`; true when it asked. Absent casts one per input held. */
  promptSpellQuantity?(player: Player, request: { spellId: number; itemId: number; max: number }): boolean;
  getEquipmentUnlockFailure?(player: Player, itemId: number): string | undefined;
  onPlayerRespawn?(player: Player, context: DeathContext): void;
  /** Read-only, before item removal. Refusal/errors keep death pending for retry.
   * State edits and native loss removal commit together; undefined keeps defaults. */
  getPlayerDeathRecoveryPlan?(player: Player, context: DeathContext, losses: readonly DeathRecoveryItem[]): DeathRecoveryPlan | undefined;
  /** Per awake player, once per tick after effects. Returning false puts the player to sleep
   *  until `player.timers.wake()`; anything else keeps them awake. */
  onPlayerTick?(player: Player): boolean | void;
  /** The character design screen sent an appearance; true applies it. */
  onAppearanceSet?(player: Player, appearance: { gender: number; kits: number[]; colors: number[] }): boolean;
  /** A declared preference changed: the engine already wrote the (masked) value to the varp. */
  onPreference?(player: Player, varp: number, value: number, previous: number): void;
  /** A walk click before the engine routes it; true consumes it (no walk). */
  onWalk?(player: Player, x: number, y: number): boolean;
  /** A resume_pausebutton no open dialog consumed; true when handled. */
  onResumePauseButton?(player: Player, widgetId: number, childIndex: number): boolean;
  /** Chat badge ids for the player (the last one shows); `isAdmin` shows the moderator crown. */
  getPlayerTypes?(player: Player, isAdmin: boolean): number[];
  /** A public, friends chat or private line: refuse it (a mute) or rewrite it (a filter). */
  onPublicChat?(player: Player, text: string): ChatVerdict;
  /** The text of a phrase-chat line (a pack-defined phrase id and its args); undefined refuses it. */
  resolveChatPhrase?(player: Player, phraseId: number, args: number[]): string | undefined;
}

/** Every `GamemodeHooks` member by name; host-methods.json carries it for the engine's check. */
export const GAMEMODE_HOOKS = [
  "getCombatTargetRunEnergyDrain", "getCombatTargetSkillDrain", "getCombatLifeLeech", "getCombatAttackDelayProc",
  "getCombatAccuracyProc", "getCombatDamageBonusPercent", "getCombatMaxHitAdjustment", "getCombatDamageRange",
  "getCombatLaunchContext", "getCombatAttackRollAdjustment", "getCombatDefenceLevel", "getCombatDamageRollAdjustment",
  "getCombatHitAdjustment", "shouldNpcEvadeAttack", "getSkillXpAward", "getMinimumCombatHitpoints",
  "interceptInventoryInput", "transformDropItemId", "planNpcDrops", "getNpcDropFeedback", "getGroundItemPickupFailure",
  "getGroundItemPickupLimit", "getGroundItemPickupPlan", "getNpcTypeForPlayer", "getLocInteractionApproachRange",
  "getItemOnLocApproachRange", "getNpcInteractionApproachRange", "getItemOnNpcApproachRange", "tryCastSupportSpell",
  "canNpcTargetPlayer", "canPlayerRun", "getPlayerMovementEnergyDelta", "getNpcAttackFailure", "canAttackPlayer",
  "allowsBuiltInSpellPvp", "promptSpellQuantity", "getEquipmentUnlockFailure", "onPlayerRespawn",
  "getPlayerDeathRecoveryPlan", "onPlayerTick", "onAppearanceSet", "onPreference", "onWalk", "onResumePauseButton",
  "getPlayerTypes", "onPublicChat", "resolveChatPhrase",
] as const satisfies readonly (keyof GamemodeHooks)[];
const everyHookListed: Exclude<keyof GamemodeHooks, (typeof GAMEMODE_HOOKS)[number]> extends never ? true : never = true;
void everyHookListed;

export interface Hooks {
  /** Content providers, sandbox-local; reading returns what was assigned. */
  readonly providers: ProviderRegistry;
  setProvider(kind: ProviderKind, provider: ProviderObject | undefined): void;
  resetProviders(): void;
  /** Registers the engine's provider sections (replacing any set before); absent members are dropped. */
  setEngineProviders(providers: EngineProviders): void;
  /** What setEngineProviders last registered (sandbox-local). */
  readonly engineProviders: EngineProviders;
  onWidgetClose(groupId: number, handler: (player: Player) => void): void;
  setGamemode(hooks: GamemodeHooks): void;
}
