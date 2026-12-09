// The engine's content contract: data and rules the engine asks the pack for by name, at load
// and inside combat rolls. A pack sets them once with `kit.hooks.setEngineProviders`; the names
// here are the ones kit-sim reads (engine/kit-sim/src/providers.rs). build-pack checks what a
// pack registers against ENGINE_PROVIDERS, and engine-providers.json (scripts/engine-providers.ts)
// is the same table for the engine's test.
//
// Every section is optional: the engine runs without it and the feature it feeds is off (no
// spells, no weapon profiles, ...). Inside a section a `required` member must be a function.
// `hot` members run inside a combat roll: keep them pure reads.
//
// Rows cross as JSON in the shape each engine reader parses; the reader is named per member.
import type { Npc } from "./npc";
import type { Player } from "./player";
import type { CombatHitActor } from "./content";
import type { Json } from "./wire";

/** Bumped when a section or member is renamed or changes meaning. */
export const ENGINE_PROVIDERS_VERSION = 4;

export interface SpellProvider {
  /** Every spell row (kit-sim magic::install): id, spellbook, runes, projectile, max hit, rules. */
  all(): Json;
  /** Runs once before `all` (a widget-to-spell mapping that reads the cache). */
  init?(): void;
  /** Base XP of a spell row without `experienceGained`. */
  baseXp?(spellId: number): number;
  /** Weapons with a built-in spell (powered staves): projectile, sounds, max hit formula. */
  poweredStaves?(): Json;
  /** Area-scoped weapon bonuses for spells. */
  areaBonuses?(): Json;
  /** Read-only curse strength from detached launch facts; return a finite percent in [0,100]. */
  debuffPercent?(source: CombatHitActor, spellId: number, base: number): number;
}

export interface ProjectileProvider {
  /** Flight parameters of a projectile id (kit-sim magic, ammo visuals). */
  params(projectileId: number): Json;
}

/** Detached native payment state. Planning callbacks cannot call host services. */
export interface PaymentItem {
  itemId: number;
  quantity: number;
  state: { charges: number; compostType: number | null; consumedCharges?: number; instanceId?: string } | null;
}
export interface PaymentSnapshot {
  playerId: number;
  inventory: PaymentItem[];
  equipment: PaymentItem[];
  charges: Array<{ itemId: number; quantity: number }>;
  state: Record<string, Json>;
}
export type PaymentValue = { kind: "missing" } | { kind: "value"; value: Json };
export interface PaymentPlan {
  /** Exact held-loss replacement; null denotes absence. Commits with inventory, costs and state. */
  heldLosses?: {expected:import("./player").HeldLosses|null; next:import("./player").HeldLosses|null};
  /** Exact bank-stack debits; placeholders/fillers cannot pay. Emptying a stack
   * clears it without changing tab assignments or compacting server slots. */
  bank?: Array<{slot:number; expected:import('./types').BankEntry; quantity:number}>;
  /** Exact bank-slot replacements or read-only guards. Cannot overlap bank debits. */
  bankSlots?: Array<{slot:number; expected:import('./types').BankEntry; next?:import('./types').BankEntry}>;
  /** Optional storage-size guard when a plan depends on the entire bank. */
  bankLength?: number;
  /** Derived UI projections, published with costs; never an additional payment callback. */
  varbits?: Array<{ id: number; value: number }>;
  inventory?: Array<{ slot: number; expected: PaymentItem; next: PaymentItem }>;
  equipment?: Array<{ slot: number; expected: PaymentItem; next: PaymentItem }>;
  charges?: Array<{ itemId: number; expected: number; next: number }>;
  state?: Array<{ key: string; expected: PaymentValue; next?: PaymentValue }>;
}

export interface SpellCostRequest {
  readonly spellId: number;
  readonly costs: readonly { runeId: number; quantity: number }[];
  readonly supplies: readonly { itemId: number; quantity: number }[];
  readonly negated: readonly number[];
}

export interface RuneProvider {
  /** Read-only raw cost selection before allocation, for native and content casts.
   * Null retains costs; false/invalid/effectful results refuse the cast. */
  costs?(request: SpellCostRequest): Array<{runeId: number; quantity: number}> | null | false;
  /** Read-only quote optimization: a positive safe integer of consecutive identical bills.
   * Missing means reselect after each cast. This never waives real payment. */
  costBatchSize?(request: SpellCostRequest, bill: readonly {runeId: number; quantity: number}[]): number;
  /** Required for built-in weapon attacks. A missing planner or false result refuses. */
  planPoweredPayment?(snapshot: PaymentSnapshot, request: {weaponId: number}): PaymentPlan | false;
  /** Required when a rune provider is registered. Atomically pays runes and equipment costs.
   * Return false to refuse. Declare every dependency; no host calls are permitted. */
  planPayment?(snapshot: PaymentSnapshot, request: {spellId: number; againstPlayer: boolean; bill: Array<{runeId: number; quantity: number}>; selectedCosts?: Array<{runeId: number; quantity: number}>; launchContext?: Json}): PaymentPlan | false;
  /** Items that stand in for a rune (elemental staves): `[{ itemIds, runeId }]`. */
  substitutions?(): Json;
  /** Runes that count as several (combination runes). */
  combinations?(): Json;
  /** Extra item sources that stand in for a rune like a staff (charged tomes): `[{ itemId, runeId }]`. */
  extraSources?(): Json;
  /** Runes the player carries outside the inventory (a pouch): `[{ itemId, quantity }]`. */
  supplies?(player: Player): Json;
  /** Rune ids the worn items make free. */
  negated?(worn: number[]): number[];
  /** Narrows the worn items `negated` sees. */
  filterWorn?(player: Player, worn: number[]): number[];
  /** Chance in [0, 1] that a cast costs no runes. */
  saveChance?(player: Player, spellId: number): number;
  /** Charges left on a weapon's built-in spell. */
  poweredCharges?(player: Player, weaponId: number): number;
}

export interface WeaponProvider {
  /** Combat profile per weapon item (kit-sim equip::Weapon): speed, range, styles, sounds. */
  profiles(): Json;
}

export interface AmmoProvider {
  /** Ammo and the launchers that fire it, with projectile visuals (kit-sim kit/wield.rs load_ammo). */
  table(): Json;
}

export interface PrayerProvider {
  /** Every prayer by name (kit-sim combat::Prayer): multipliers, protection, icon, drain, conflicts. */
  all(): Json;
  /** Equipment sets that add a prayer bonus: `[{ pieces: [{ slot, items }], bonus }]`. */
  bonusSets?(): Json;
}

export interface SpecialProvider {
  /** Every special attack (kit-sim special::Special or ClickSpecial), keyed by `weaponIds`. */
  all(): Json;
}

export interface CombatProvider {
  /** True when the NPC is the player's current task target (a task-bound weapon bonus). */
  isTaskTarget?(player: Player, npc: Npc): boolean;
  /** Flat spell base damage from the player's gear. */
  spellBaseDamageBonus?(player: Player, spellId: number): number;
}

export interface EngineProviders {
  spells?: SpellProvider;
  projectiles?: ProjectileProvider;
  runes?: RuneProvider;
  weapons?: WeaponProvider;
  ammo?: AmmoProvider;
  prayers?: PrayerProvider;
  specials?: SpecialProvider;
  combat?: CombatProvider;
}

export type EngineProviderSection = keyof EngineProviders;

export interface ProviderMemberSpec {
  readonly required: boolean;
  readonly hot?: true;
}

const req = { required: true } as const;
const opt = { required: false } as const;
const hot = { required: false, hot: true } as const;

/** Every section and member the engine reads; the source of engine-providers.json. */
export const ENGINE_PROVIDERS = {
  spells: { all: req, init: opt, baseXp: opt, poweredStaves: opt, areaBonuses: opt, debuffPercent: hot },
  projectiles: { params: req },
  runes: {
    costs: opt,
    costBatchSize: opt,
    substitutions: opt,
    combinations: opt,
    extraSources: opt,
    supplies: opt,
    negated: opt,
    filterWorn: opt,
    planPayment: opt,
    planPoweredPayment: opt,
    saveChance: opt,
    poweredCharges: hot,
  },
  weapons: { profiles: req },
  ammo: { table: req },
  prayers: { all: req, bonusSets: opt },
  specials: { all: req },
  combat: { isTaskTarget: hot, spellBaseDamageBonus: hot },
} as const satisfies {
  readonly [S in EngineProviderSection]-?: { readonly [M in keyof Required<EngineProviders>[S]]-?: ProviderMemberSpec };
};

/** Problems with what a pack passed to setEngineProviders: unknown sections or members,
 *  members that are not functions, missing required members, and missing `expected` sections. */
export function engineProviderErrors(providers: EngineProviders, expected: readonly string[] = []): string[] {
  const table = ENGINE_PROVIDERS as Record<string, Record<string, ProviderMemberSpec>>;
  const errors: string[] = [];
  const given = providers as { readonly [section: string]: { readonly [member: string]: unknown } | undefined };
  for (const section of expected)
    if (!given[section]) errors.push(`${section}: expected by the game but not registered`);
  for (const [section, members] of Object.entries(given)) {
    if (members === undefined) continue;
    const spec = table[section];
    if (!spec) {
      errors.push(`${section}: not an engine provider section (known: ${Object.keys(table).join(", ")})`);
      continue;
    }
    for (const [member, value] of Object.entries(members)) {
      if (value === undefined) continue;
      if (!spec[member]) errors.push(`${section}.${member}: the engine does not read it`);
      else if (typeof value !== "function") errors.push(`${section}.${member}: not a function`);
    }
    for (const [member, m] of Object.entries(spec))
      if (m.required && typeof members[member] !== "function") errors.push(`${section}.${member}: required`);
  }
  return errors;
}
