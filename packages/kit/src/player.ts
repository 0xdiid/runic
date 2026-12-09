// The Player view: a thin object over a player id. Every member is one host call
// "player.<group>.<member>" with the player id first. Members tagged `hot` run per tick per
// player in the content measured today; the Rust side should serve them without allocation.

import type { CombatAttributeName, LockState, TimerName } from "./constants";
import type { Rank } from "./events";
import type { Npc } from "./npc";
import type { Script, ScriptFn, ScriptTask } from "./script";
import type {
  BankEntry,
  Coord,
  HitpointsResult,
  InventoryEntry,
  ItemState,
  ItemTransaction,
  PlayerSnapshotSlot,
  SkillLevel,
  Tile,
  TravelKind,
  TravelGenerations,
  WalkDestination,
  WidgetEntry,
  WidgetOpenOptions,
  WidgetScope,
  WorldTile,
} from "./types";
import type { Json } from "./wire";
import type { Shape } from "./shape";

/** The player view the engine serves. Game kits add groups to `Player`. */
export interface PlayerCore {
  /** Local; never a host call. */
  readonly id: number;
  readonly name: string;
  /** A guest account: playing without signing in, so with no identity behind it. */
  readonly guest: boolean;
  /** The account's permission rank. */
  readonly rank: Rank;
  /** The account's save key (`#<id>`, or the lowercase name for an older account without one). Stays with the
   * character through renames and when it is sold. */
  readonly accountKey: string;
  /** Opaque world-session ownership. Survives checkpoint recovery, death and scene
   * changes; retires on full logout, even when the same account or ID returns. */
  readonly sessionIdentity: string;
  /** The gamemode this player plays (the definition itself lives in the content pack). */
  readonly gamemodeId: string;
  readonly position: PlayerPosition;
  readonly movement: PlayerMovement;
  readonly runEnergy: PlayerRunEnergy;
  readonly vars: PlayerVars;
  readonly inventory: PlayerInventory;
  readonly bank: PlayerBankCore;
  readonly equipment: PlayerEquipmentCore;
  readonly appearance: PlayerAppearance;
  readonly skills: PlayerSkillsCore;
  readonly combat: PlayerCombatCore;
  /** Named statuses the combat tick reads (OSRS: prayers). */
  readonly statuses: PlayerStatuses;
  /** A spendable resource the combat tick reads (OSRS: special attack energy). */
  readonly resource: PlayerResource;
  readonly queue: PlayerQueue;
  readonly animation: PlayerAnimation;
  readonly interaction: PlayerInteraction;
  readonly locks: PlayerLocks;
  readonly timers: PlayerTimers;
  readonly widgets: PlayerWidgets;
  readonly account: PlayerAccount;
  /** Content-owned, persisted key/value state. Values are Json. */
  readonly state: PlayerStore;
  /** What a death held back for the player to reclaim while its timer runs (OSRS: the grave). */
  readonly heldLosses: PlayerHeldLosses;
  /** The NPC that follows the player (spawned with `follower`; OSRS: the pet). */
  readonly companion: PlayerCompanion;
  readonly instance: PlayerInstance;
}
export interface Player extends PlayerCore {
  readonly bank: PlayerBank;
  readonly skills: PlayerSkills;
  readonly combat: PlayerCombat;
  readonly equipment: PlayerEquipment;
}

export interface PlayerPosition {
  /** hot */ readonly x: number;
  /** hot */ readonly y: number;
  /** hot */ readonly level: number;
  /** hot. -1 is the top-level world. */
  worldViewId: number;
  readonly rotation: number;
  /** hot. One call for x, y, level and world view. */
  tile(): WorldTile;
}

export interface PlayerMovement {
  canMove(): boolean;
  canTeleport(): boolean;
  /** hot */ isMovementLocked(currentTick: number): boolean;
  hasPath(): boolean;
  setPath(steps: Tile[], run: boolean): void;
  setPathPreservingWalkDestination(steps: Tile[], run: boolean): void;
  clearPath(): void;
  getWalkDestination(): WalkDestination | undefined;
  setWalkDestination(tile: Tile, run: boolean): void;
  clearWalkDestination(): void;
  holdMovementUntil(tick: number): void;
  releaseMovementHold(): void;
  /** Direct relocation defaults to scripted; classify explicitly when known. */
  teleport(x: number, y: number, level?: number, travelKind?: TravelKind): void;
  wasTeleported(): boolean;
  readonly teleportGeneration: number;
  /** Persisted per-kind physical travel counters, as exact decimal strings. */
  readonly travelGenerations: TravelGenerations;
  faceTile(x: number, y: number): void;
  setForcedOrientation(rotation: number): void;
  /** Tile to face once the current walk ends. */
  pendingFaceTile: Tile | undefined;
}

export interface PlayerRunEnergy {
  /** Current run energy in native hundredths of a percent. */
  readonly units: number;
  adjustPercent(deltaPercent: number): number;
  setPercent(percent: number): void;
  setUnits(units: number): void;
  drainEnabled: boolean;
  resolveRequestedRun(run: boolean): boolean;
  wantsToRun(): boolean;
}

export interface PlayerVars {
  /** hot */ getVarp(id: number): number;
  /** hot */ getVarbit(id: number): number;
  setVarp(id: number, value: number): void;
  setVarbit(id: number, value: number): void;
  hasVarp(id: number): boolean;
  hasVarbit(id: number): boolean;
}

export interface PlayerInventory {
  /** hot. A snapshot; write back with setSlot. */
  entries(): InventoryEntry[];
  setSlot(
    slot: number,
    itemId: number,
    quantity: number,
    state?: ItemState,
  ): void;
  add(
    itemId: number,
    amount?: number,
    options?: { assureFullInsertion?: boolean; state?: ItemState },
  ): ItemTransaction;
  remove(
    itemId: number,
    amount?: number,
    options?: { assureFullRemoval?: boolean; beginSlot?: number },
  ): ItemTransaction;
  /** hot */ has(itemId: number, amount?: number): boolean;
  /** hot */ count(itemId: number): number;
  freeSlots(): number;
  isFull(): boolean;
  markDirty(): void;
  /** Flag the bank container for resync. */
  bankDirty: boolean;
  snapshot(): PlayerSnapshotSlot[];
}

export interface PlayerBank extends PlayerBankCore {}
/** Bank storage. Entries are snapshots: mutate a copy and write it back with setEntry/setEntries. */
export interface PlayerBankCore {
  entries(): BankEntry[];
  setEntry(index: number, entry: BankEntry): void;
  setEntries(entries: BankEntry[]): void;
  createTab(): number;
  snapshot(): BankEntry[];
  loadSnapshot(entries?: BankEntry[], capacityOverride?: number): void;
  getCapacity(): number;
  setCapacity(capacity: number): void;
  getCurrentTab(): number;
  setCurrentTab(tab: number): void;
  getTabDisplayMode(): number;
  setTabDisplayMode(mode: number): void;
  getCustomQuantity(): number;
  setCustomQuantity(amount: number): void;
  getQuantityMode(): number;
  setQuantityMode(mode: number): void;
  getInsertMode(): boolean;
  setInsertMode(insert: boolean): void;
  getPlaceholderMode(): boolean;
  setPlaceholderMode(enabled: boolean): void;
  getWithdrawNotes(): boolean;
  setWithdrawNotes(enabled: boolean): void;
  getServerSlotForClientSlot(clientSlot: number): number;
}

export interface PlayerEquipment extends PlayerEquipmentCore {}
export interface PlayerEquipmentCore {
  /** hot. Item id per slot, -1 when empty. Assigning replaces all slots. */
  ids: number[];
  quantities: number[] | undefined;
  setSlot(slot: number, itemId: number): void;
  hasEquipped(slot: number, itemId: number): boolean;
  getItemState(slot: number): ItemState | undefined;
  setItemState(slot: number, state?: ItemState): void;
  clearItemStates(): void;
  getCharges(itemId: number): number;
  setCharges(itemId: number, charges: number): void;
  loadCharges(data?: { itemId: number; charges: number }[]): void;
  markDirty(): void;
  /** The worn equipment's fourteen stat bonuses (stab attack through prayer); fractional percentage bonuses are retained. */
  bonuses(): number[];
  /** Weapon attack speed in ticks: the weapon's own and with the combat style applied. */
  attackSpeed(): { base: number; actual: number };
}

export interface PlayerAppearance {
  /** Cached NPC model override, or undefined for the player's normal body. */
  readonly npcTypeId: number | undefined;
  /** Presentation only: leaves equipment, account identity and combat unchanged.
   * Unknown/dynamic templates or IDs outside the wire range are refused. */
  setNpcType(npcTypeId: number | null): boolean;
  readonly gender: number;
  markDirty(): void;
}

export interface PlayerSkillsCore {
  /** hot */ get(skill: number): SkillLevel;
  setBoost(skill: number, boostedLevel: number): void;
  adjustBoost(skill: number, delta: number): void;
  syncState(skill: number): { currentLevel: number };
  readonly combatLevel: number;
  /** hot */
  hitpoints(): number;
  setHitpoints(value: number, killer?: Player, cause?: string): void;
  heal(amount: number): HitpointsResult;
  overheal(amount: number, maximumHitpoints: number): HitpointsResult;
}
export interface PlayerSkills extends PlayerSkillsCore {}

export type CombatTarget =
  { kind: "player"; player: Player } | { kind: "npc"; npc: Npc };


export interface PlayerCombatCore {
  /** Pure opaque same-tick resource plan. Health must remain positive and at most
   * its current native maximum; energy values use the existing host units.
   * No damage, death, recharge-clock or presentation side effects. No-op plans
   * validate an unchanged balance; undefined means this actor cannot be planned.
   * skillLevels edits protect each selected skill's XP/base/current level. The
   * configured health-capacity skill is rejected to prevent hidden HP clamping. */
  planResources(change: {hitpoints?: number; runEnergyUnits?: number; resourcePercent?: number; skillLevels?: readonly {skill:number;currentLevel:number}[]}): Json | undefined;
  /** Conditional commit/compensation bound to actor identity, scene and position.
   * Refuses changed balances or health maximum; never replaces unrelated edits. */
  commitResources(plan: Json, rollback?: boolean): boolean;
  /** Pure, opaque same-tick plan, bound to actor session/life/travel, scene and position.
   * Undefined if unavailable or unchanged, unless allowNoop requests a validation plan. */
  planPeriodicEffects(change: {clear?: readonly ("poison" | "venom" | "burn" | "damage")[];
    /** Replace a named finite clock. End is exclusive; late pulses never catch up.
     * Default first delay is interval. Movement cadence is measured from the last
     * delivered pulse (application tick before the first), without delaying an
     * already due ordinary pulse. Running falls back to movingInterval. */
    damageChannels?: Readonly<Record<string, {damage:number; interval:number; duration:number;
      initialDelay?:number; movingInterval?:number; runningInterval?:number}>>;
    /** Remove only these named clocks, leaving all other channels untouched. */
    clearChannels?: readonly string[];
    venomToPoison?: {interval?: number; useLastPulse?: boolean};
    protection?: {poisonTicks?: number; venomTicks?: number}; allowNoop?: boolean}): Json | undefined;
  /** Conditional commit or compensation. Never overwrites a different status state. */
  commitPeriodicEffects(plan: Json, rollback?: boolean): boolean;
  /** Active periodic channels: current poison/venom pulse magnitude and burn stack
   * count, before reductions. poisonProgress counts pulses since the last potency
   * decrease. Zero magnitude means inactive; reading never advances a clock. */
  periodicEffects(): {
    poison: number; poisonProgress: number; venom: number; burnStacks: number;
    /** Remaining native ticks, clamped at zero. Reading does not advance clocks. */
    poisonImmunityTicks: number; venomImmunityTicks: number;
    /** Omitted when inactive. Reading never advances clocks; nextPulseTicks is
     * the ordinary deadline, before movement-dependent cadence. */
    damageChannels?: Readonly<Record<string, {damage:number; interval:number;
      movingInterval:number|null; runningInterval:number|null; remainingTicks:number; nextPulseTicks:number}>>;
  };
  /** Extend prevention of new venom applications by durationTicks from now.
   * Does not cure existing effects or prevent poison; false if not extended. */
  protectVenom(durationTicks: number): boolean;
  /** Extend prevention of new applications without cure or ordinary immunity. */
  preventStatusApplications(kinds: readonly ("poison" | "venom" | "burn" | "damage")[], durationTicks: number): boolean;
  /** Convert venom to poison at its current damage and deadline, without immunity.
   * Uses the world's poison interval unless supplied; false if no venom is active.
   * useLastPulse selects the last delivered magnitude (initial magnitude before any pulse)
   * instead of the next ramped magnitude. */
  downgradeVenom(poisonInterval?: number, useLastPulse?: boolean): boolean;
  /** Lower poison potency while retaining decay progress and deadline. Retires it
   * at zero; false for no poison or a nonpositive reduction. Does not affect venom. */
  reducePoison(amount: number): boolean;
  /** Remaining ticks in the native recent-combat window, from attacks made/taken. */
  recentTicksRemaining(): number;
  canAttack(): boolean;
  isAttacking(): boolean;
  isBeingAttacked(): boolean;
  target(): CombatTarget | undefined;
  setTarget(target: Player | Npc | null): void;
  /** Bumps whenever combat is reset, including completed respawn; compare to detect interruption. */
  readonly generation: number;
  /** Exact per-player native respawn identity. Stable through target cancellation and account saves. */
  readonly lifeIdentity: string;
  /** Combat attribute by name (CombatAttributes keys). */
  attribute(name: CombatAttributeName): Json | undefined;
  readonly spellId: number;
  readonly weaponCategory: number;
  weaponItemId: number;
  autoRetaliate: boolean;
}
export interface PlayerCombat extends PlayerCombatCore {}

/** Status names cross as strings; sets cross as arrays. The quick set is a saved preset. */
export interface PlayerStatuses {
  /** World-scoped activation identity. Stable while retained and replaced by
   * off/on, including within one tick. Normally absent when inactive;
   * includeInactive retains the most recent activation after removal.
   * History survives world checkpoints, not account saves. */
  activationToken(name: string, includeInactive?: boolean): string | undefined;
  /** hot */ active(): string[];
  setActive(names: string[]): boolean;
  clearActive(): boolean;
  quick(): string[];
  setQuick(names: string[]): boolean;
  quickEnabled(): boolean;
  setQuickEnabled(enabled: boolean): void;
  resetDrainAccumulator(): void;
}

export interface PlayerResource {
  percent(): number;
  units(): number;
  setPercent(percent: number): void;
  consume(costPercent: number): boolean;
  isActivated(): boolean;
  setActivated(on: boolean): boolean;
}

/**
 * The player's task queue. Scripts stay in the sandbox; the engine holds a handle and
 * resumes it with each suspend condition's result.
 */
export interface PlayerQueue {
  weak(fn: ScriptFn): ScriptTask;
  standard(fn: ScriptFn): ScriptTask;
  strong(fn: ScriptFn): ScriptTask;
  /** Run an already-created script (Runic `runScript`). */
  run(script: Script, priority?: "weak" | "standard" | "strong"): ScriptTask;
  interruptWeak(): void;
}

export interface PlayerAnimation {
  queueOneShot(
    seqId: number | undefined,
    delay?: number,
    opts?: { interruptible?: boolean },
  ): void;
  clearPending(): void;
}

export interface PlayerInteraction {
  reset(): void;
  /** Clear every interaction the player has queued (PlayerManager.clearAllInteractions). */
  clearAll(): void;
  /** Walk to `target` within `range`, then run `onArrive` (PlayerManager.startPlayerSupport). */
  approachPlayer(
    target: Player,
    range: number,
    validate: (source: Player, target: Player) => boolean,
    onArrive: (source: Player, target: Player, tick: number) => void,
    /** Additional arrival condition checked in range. False keeps walking toward the target. */
    canArrive?: (source: Player, target: Player) => boolean,
  ): boolean;
  /** True when the client sent input recently (idle checks). */
  hasRecentInput(): boolean;
  approachTile(
    tile: { x: number; y: number; plane: number },
    range: number,
    validate: (source: Player, tick: number) => boolean,
    onArrive: (source: Player, tick: number) => void,
  ): boolean;
  /** Walk to a captured location's authored geometry. Scene/source replacement,
   * visibility and scope are rechecked before movement and after validation.
   * The callback does not itself grant permission for content effects. */
  approachLoc(
    target: import('./locTarget').LocTarget,
    validate: (source:Player,tick:number)=>boolean,
    onArrive: (source:Player,tick:number)=>void,
  ):boolean;
}

export interface PlayerLocks {
  /** Every assignment invalidates an existing ownership token, even for the same value. */
  /** hot */ state: LockState;
  /** Acquire only when unlocked. Returns a world-scoped token or undefined; "none" refuses. */
  acquire(state: LockState, owner?: string): number | undefined;
  /** Current token for a named declaration; checkpoint-only, not carried in account saves. */
  owned(owner: string): number | undefined;
  owns(token: number): boolean;
  /** Atomically release only this token's lock. Stale/foreign tokens return false. */
  release(token: number): boolean;
}

export interface PlayerTimers {
  /** Remaining simulation ticks, undefined when absent (the host bridge normalizes native null).
   * Zero is an existing timer. */
  remaining(timer: TimerName): number | undefined;
  has(timer: TimerName): boolean;
  set(timer: TimerName, ticks: number): void;
  remove(timer: TimerName): void;
  /** Runs the gamemode's `onPlayerTick` for this player again from the next tick; it sleeps once
   *  `onPlayerTick` returns false. Players start awake. */
  wake(): void;
}

export interface PlayerWidgets {
  /** hot */ isOpen(groupId: number): boolean;
  open(groupId: number, opts?: WidgetOpenOptions & { modal?: boolean }): void;
  close(groupId: number, opts?: { silent?: boolean }): WidgetEntry[];
  closeAll(opts?: { silent?: boolean }): WidgetEntry[];
  closeByTargetUid(
    targetUid: number,
    opts?: { silent?: boolean; groupId?: number },
  ): WidgetEntry[];
  getByScope(scope: WidgetScope): WidgetEntry | undefined;
  triggerDialogAbort(): void;
  hasMenuOpen(): boolean;
  displayMode: number;
}

export interface PlayerAccount {
  accountStage: number;
  preferredMode: string | undefined;
  /** Connected simulation time across sessions, in milliseconds. Offline time is excluded.
   * Accounts with no persisted measurement start at zero. */
  onlineTimeMs(): number;
  /** Whether the account now called `name` is on this player's ignore list. */
  ignores(name: string): boolean;
}

export interface PlayerStore {
  /** Missing keys return undefined; a stored JSON null remains null. */
  get(key: string): Json | undefined;
  set(key: string, value: Json): void;
  has(key: string): boolean;
  delete(key: string): boolean;
}

export interface HeldLosses {
  location: Coord;
  /** Ticks left before the engine's ruleset counts them lost; content runs the timer. */
  ticks: number;
  items: Json[];
}

export interface PlayerHeldLosses {
  get(): HeldLosses | undefined;
  /** Replaces the record; undefined clears it. */
  set(record: HeldLosses | undefined): void;
}

export interface PlayerCompanion {
  npcId(): number | undefined;
  /** It stops following for `ticks` (0 resumes) while content moves it. */
  pause(ticks: number): void;
}

export interface PlayerInstance {
  npcIds(): number[];
}

/** The host-call manifest for Player: leaf kinds per member. Checked against the interfaces. */
export const PlayerShape = {
  id: "local",
  name: "get",
  guest: "get",
  rank: "get",
  accountKey: "get",
  sessionIdentity: "get",
  gamemodeId: "get",
  position: {
    x: "hot-get",
    y: "hot-get",
    level: "hot-get",
    worldViewId: "hot-set",
    rotation: "get",
    tile: "hot",
  },
  movement: {
    canMove: "call",
    canTeleport: "call",
    isMovementLocked: "hot",
    hasPath: "call",
    setPath: "call",
    setPathPreservingWalkDestination: "call",
    clearPath: "call",
    getWalkDestination: "call",
    setWalkDestination: "call",
    clearWalkDestination: "call",
    holdMovementUntil: "call",
    releaseMovementHold: "call",
    teleport: "call",
    wasTeleported: "call",
    teleportGeneration: "get",
    travelGenerations: "get",
    faceTile: "call",
    setForcedOrientation: "call",
    pendingFaceTile: "set",
  },
  runEnergy: {
    units: "get",
    adjustPercent: "call",
    setPercent: "call",
    setUnits: "call",
    drainEnabled: "set",
    resolveRequestedRun: "call",
    wantsToRun: "call",
  },
  vars: {
    getVarp: "hot",
    getVarbit: "hot",
    setVarp: "call",
    setVarbit: "call",
    hasVarp: "call",
    hasVarbit: "call",
  },
  inventory: {
    entries: "hot",
    setSlot: "call",
    add: "call",
    remove: "call",
    has: "hot",
    count: "hot",
    freeSlots: "call",
    isFull: "call",
    markDirty: "call",
    bankDirty: "set",
    snapshot: "call",
  },
  bank: {
    entries: "call",
    setEntry: "call",
    setEntries: "call",
    createTab: "call",
    snapshot: "call",
    loadSnapshot: "call",
    getCapacity: "call",
    setCapacity: "call",
    getCurrentTab: "call",
    setCurrentTab: "call",
    getTabDisplayMode: "call",
    setTabDisplayMode: "call",
    getCustomQuantity: "call",
    setCustomQuantity: "call",
    getQuantityMode: "call",
    setQuantityMode: "call",
    getInsertMode: "call",
    setInsertMode: "call",
    getPlaceholderMode: "call",
    setPlaceholderMode: "call",
    getWithdrawNotes: "call",
    setWithdrawNotes: "call",
    getServerSlotForClientSlot: "call",
  },
  equipment: {
    ids: "hot-set",
    quantities: "set",
    setSlot: "call",
    hasEquipped: "call",
    getItemState: "call",
    setItemState: "call",
    clearItemStates: "call",
    getCharges: "call",
    setCharges: "call",
    loadCharges: "call",
    markDirty: "call",
    bonuses: "call",
    attackSpeed: "call",
  },
  appearance: { gender: "get", npcTypeId: "get", setNpcType: "call", markDirty: "call" },
  skills: {
    get: "hot",
    setBoost: "call",
    adjustBoost: "call",
    syncState: "call",
    combatLevel: "get",
    hitpoints: "hot",
    setHitpoints: "call",
    heal: "call",
    overheal: "call",
  },
  combat: {
    planPeriodicEffects: "call",
    planResources: "call", commitResources: "call",
    commitPeriodicEffects: "call",
    periodicEffects: "call",
    protectVenom: "call",
    preventStatusApplications: "call",
    downgradeVenom: "call",
    reducePoison: "call",
    recentTicksRemaining: "call",
    canAttack: "call",
    isAttacking: "call",
    isBeingAttacked: "call",
    target: "call",
    setTarget: "call",
    generation: "get",
    lifeIdentity: "get",
    attribute: "call",
    spellId: "get",
    weaponCategory: "get",
    weaponItemId: "set",
    autoRetaliate: "set",
  },
  statuses: {
    activationToken: "call",
    active: "hot",
    setActive: "call",
    clearActive: "call",
    quick: "call",
    setQuick: "call",
    quickEnabled: "call",
    setQuickEnabled: "call",
    resetDrainAccumulator: "call",
  },
  resource: {
    percent: "call",
    units: "call",
    setPercent: "call",
    consume: "call",
    isActivated: "call",
    setActivated: "call",
  },
  queue: {
    weak: "script",
    standard: "script",
    strong: "script",
    run: "script",
    interruptWeak: "call",
  },
  animation: { queueOneShot: "call", clearPending: "call" },
  interaction: {
    reset: "call",
    hasRecentInput: "call",
    clearAll: "call",
    approachPlayer: "call",
    approachTile: "call",
    approachLoc: "call",
  },
  locks: { state: "hot-set", acquire: "call", owned: "call", owns: "call", release: "call" },
  timers: { remaining: "call", has: "call", set: "call", remove: "call", wake: "call" },
  widgets: {
    isOpen: "hot",
    open: "call",
    close: "call",
    closeAll: "call",
    closeByTargetUid: "call",
    getByScope: "call",
    triggerDialogAbort: "call",
    hasMenuOpen: "call",
    displayMode: "set",
  },
  account: {
    accountStage: "set",
    preferredMode: "set",
    onlineTimeMs: "call",
    ignores: "call",
  },
  state: { get: "call", set: "call", has: "call", delete: "call" },
  heldLosses: { get: "call", set: "call" },
  companion: { npcId: "call", pause: "call" },
  instance: { npcIds: "call" },
} as const satisfies Shape<PlayerCore>;
