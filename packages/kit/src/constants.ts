// Constants and enums content passes to the host. String or number values only, so they
// cross the wire unchanged.

/** Wildcard ids for registrations: match any item, loc or NPC. */
export const ANY_ITEM_ID = -1;
export const ANY_LOC_ID = -1;
export const ANY_NPC_ID = -1;
/** `registerRegionHandler` for every region: it sees each region a player leaves and enters. */
export const ANY_REGION_ID = -1;

export const LockState = {
  NONE: "none",
  DELAY_ACTIONS: "delay_actions",
  FULL_WITH_ITEM_INTERACTION: "full_with_item_interaction",
  FULL_WITH_DAMAGE_IMMUNITY: "full_with_damage_immunity",
  FULL_WITH_LOGOUT: "full_with_logout",
  FULL: "full",
} as const;
export type LockState = (typeof LockState)[keyof typeof LockState];

/** Pure checks over a LockState, the same rules the engine applies. */
export const LockStateChecks = {
  canTeleport: (state: LockState): boolean => state === LockState.NONE,
  canMove: (state: LockState): boolean => state === LockState.NONE,
  canLogout: (state: LockState): boolean =>
    state === LockState.NONE || state === LockState.FULL_WITH_LOGOUT,
} as const;

/** Queue priority: weak scripts stop on input, strong scripts cancel weak ones (RSMod semantics). */
export const TaskPriority = { WEAK: 0, STANDARD: 1, STRONG: 2 } as const;
export type TaskPriority = (typeof TaskPriority)[keyof typeof TaskPriority];

export const NpcPreDeathDecision = {
  Allow: "allow",
  Prevent: "prevent",
  PreventAllDamage: "prevent_all_damage",
} as const;
export type NpcPreDeathDecision =
  (typeof NpcPreDeathDecision)[keyof typeof NpcPreDeathDecision];

export const NpcAttackDecision = {
  Allow: "allow",
  Prevent: "prevent",
} as const;
export type NpcAttackDecision =
  (typeof NpcAttackDecision)[keyof typeof NpcAttackDecision];

export const AttackType = {
  Melee: "melee",
  Ranged: "ranged",
  Magic: "magic",
} as const;
export type AttackType = (typeof AttackType)[keyof typeof AttackType];

export const DeathType = {
  DANGEROUS: "dangerous",
  SAFE: "safe",
  INSTANCED: "instanced",
  PVP: "pvp",
} as const;
export type DeathType = (typeof DeathType)[keyof typeof DeathType];

/** A timer by name; the engine and content agree on the strings (a game kit lists its own). */
export type TimerName = string;

export const PromptKind = {
  Count: "count",
  Name: "name",
  String: "string",
} as const;
export type PromptKind = (typeof PromptKind)[keyof typeof PromptKind];

/** The largest item stack the engine holds (i32). Container sizes are the game's: rules.constants.containers. */
export const MAX_ITEM_STACK_QUANTITY = 2_147_483_647;

/** Combat attribute names for `combat.attribute(name)`. */
export const CombatAttributes = {
  COMBAT_TARGET: "combat.target",
  ATTACK_DELAY: "combat.attack_delay",
  AUTO_RETALIATE_ENABLED: "combat.auto_retaliate_enabled",
  SPECIAL_ATTACK_ENERGY: "combat.special_attack_energy",
  SPECIAL_ATTACK_ACTIVE: "combat.special_attack_active",
  AUTOCAST_SPELL_ID: "combat.autocast_spell_id",
  LAST_ATTACK_CLOCK: "combat.last_attack_clock",
  LAST_COMBAT_CLOCK: "combat.last_combat_clock",
  /** Accepted outgoing player attack, unaffected by incoming combat or later NPC attacks. */
  LAST_PVP_ATTACK_CLOCK: "combat.last_pvp_attack_clock",
  LAST_PVP_COMBAT_CLOCK: "combat.last_pvp_combat_clock",
  LAST_HIT_SOURCE: "combat.last_hit_source",
  LAST_HIT_TARGET: "combat.last_hit_target",
  FREEZE_UNTIL_CLOCK: "combat.freeze_until_clock",
  STUN_UNTIL_CLOCK: "combat.stun_until_clock",
  IS_DEAD: "combat.is_dead",
} as const;
export type CombatAttributeName = (typeof CombatAttributes)[keyof typeof CombatAttributes];

/** Hitsplat style for ordinary damage. */
export const HITMARK_DAMAGE = 1;
