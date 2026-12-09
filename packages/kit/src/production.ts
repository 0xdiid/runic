import { isNpcTarget, resolveNpcTarget, resolveNpcAt, type NpcTarget } from "./npcTarget";
import { prepareTimerChanges, type TimerWrite } from "./timerTransactions";
import { prepareItemRewards, deliverItemRewards, type DeclaredItemReward } from "./itemRewards";
import type { ActionContext, ActionEffect, ActionResult, Host, InventoryEntry, ItemOnItemEvent, Player, Json, GroundItem } from './index';
import { deepEqual } from './runtime';
import { preparePlayerState } from './stateTransactions';
import { prepareXpIncrements, deliverXpGrants, type XpGrant } from './xpGrants';
import { planExchange, slotInventory, type RecipeExchange } from './exchange';
import { composeProductionTransactions, lostReply, undoAll, type ProductionTransaction } from './transaction';

export { composeProductionTransactions, type ProductionTransaction };

/** One slot after a unit: `[slot, itemId, quantity]`; `-1, 0` empties it. */
export type SlotWrite = readonly [slot: number, itemId: number, quantity: number, state?: InventoryEntry["state"]];

/** Where a loop reads and writes the inventory. Tests pin which one each module uses. */
export interface Facade {
    items(player: Player, services: Host): InventoryEntry[];
    write(player: Player, services: Host, slot: number, itemId: number, quantity: number, state?: InventoryEntry["state"]): void;
    restore(player: Player, services: Host, entry: InventoryEntry): void;
    /** Resync after a committed unit; returned effects go on the result. */
    synced(player: Player, services: Host): ActionEffect[];
    /** Resync after a rollback. */
    restored(player: Player, services: Host): ActionEffect[];
}

const snapshotEffect = (player: Player): ActionEffect[] => [{ type: "inventorySnapshot", playerId: player.id }];

/** `services.inventory`, resynced through an `inventorySnapshot` effect. */
export const servicesInventory: Facade = {
    items: (player, services) => services.inventory.items(player),
    write: (player, services, slot, itemId, quantity, state) => services.inventory.setSlot(player, slot, itemId, quantity, state),
    restore: (player, services, e) => services.inventory.setSlot(player, e.slot, e.itemId, e.quantity, e.state),
    synced: snapshotEffect,
    restored: snapshotEffect,
};

/** For direct callbacks that consume the result locally instead of forwarding
 * its effects to the action runner. Publish the committed/restored inventory
 * synchronously, without also returning an inventorySnapshot effect. */
export const immediateInventory: Facade = {
    ...servicesInventory,
    synced: (player, services) => { services.inventory.syncNow(player); return []; },
    restored: (player, services) => { services.inventory.syncNow(player); return []; },
};

/** `player.setInventorySlot`, resynced by calling the named snapshot directly. */
export const playerInventory = (snapshot: "sync" | "syncNow"): Facade => {
    const sync = (player: Player, services: Host) => {
        services.inventory[snapshot](player);
        return [];
    };
    return {
        items: player => player.inventory.entries().map((e, slot) => ({ ...e, slot })),
        write: (player, _services, slot, itemId, quantity, state) => player.inventory.setSlot(slot, itemId, quantity, state),
        restore: (player, _services, e) => player.inventory.setSlot(e.slot, e.itemId, e.quantity, e.state),
        synced: sync,
        restored: sync,
    };
};

const holds = (e: InventoryEntry | undefined, itemId: number, quantity: number, state?: InventoryEntry["state"]) =>
    itemId > 0 && quantity > 0
        ? e?.itemId === itemId && e.quantity === quantity && deepEqual(e.state, state)
        : (e?.itemId ?? -1) <= 0 && (e?.quantity ?? 0) === 0;

/** Incomplete compensation must never be treated as an ordinary rejected reward. */
export class ProductionRollbackError extends Error {
    constructor(readonly failures: unknown[]) { super(`Production rollback failed: ${failures.map(String).join('; ')}`); }
}

/** Apply writes in order, reading each back; on any rejection restore every slot written so far. */
export function commit(player: Player, services: Host, writes: readonly SlotWrite[], facade: Facade = servicesInventory, commitState?: () => boolean, expected?: readonly InventoryEntry[]): boolean {
    const snapshot = copyInventory(facade.items(player, services));
    if (expected && !deepEqual(snapshot, expected)) return false;
    const before = new Map(snapshot.map(e => [e.slot, e]));
    const attempted: number[] = [];
    try {
        for (const [slot, itemId, quantity, state] of writes) {
            if (!before.has(slot) || !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 2147483647
                || !Number.isSafeInteger(itemId) || (itemId > 0 ? quantity < 1 : quantity !== 0)) throw new Error("Invalid production write");
            attempted.push(slot);
            facade.write(player, services, slot, itemId, quantity, state);
            if (!holds(facade.items(player, services).find(e => e.slot === slot), itemId, quantity, state))
                throw new Error("Production write rejected");
        }
        if (commitState && !commitState()) throw new Error("Production state rejected");
        return true;
    } catch (error) {
        const failures = error instanceof ProductionRollbackError ? [...error.failures] : [];
        failures.push(...undoAll([...attempted].reverse().map(slot => () => {
            const original = before.get(slot)!;
            facade.restore(player, services, original);
            if (!holds(facade.items(player, services).find(e => e.slot === slot), original.itemId, original.quantity, original.state))
                throw new Error(`Inventory restoration rejected: ${slot}`);
        })));
        if (failures.length) throw new ProductionRollbackError(failures);
        return false;
    }
}

/** Recheck read-only prerequisites before and after auxiliary state commits.
 * Inventory has been written at both checks. A separate final predicate can
 * expect the unit's own state transition; refusal compensates the whole unit. */
export function productionGuard(validate: () => boolean, after: () => boolean = validate): ProductionTransaction {
    return {
        validate() { if (validate() !== true) throw new Error("Production prerequisite changed"); },
        commit() { if (after() !== true) throw new Error("Production prerequisite changed"); },
        rollback() {},
    };
}

/** What one unit does once its inputs are found. */
export interface Unit {
    /** Declare an exchange, or supply custom slot writes, but not both. */
    exchange?: RecipeExchange<number, InventoryEntry["state"]>;
    writes?: readonly SlotWrite[];
    /** Exact slot edits applied to a private draft before exchange planning.
     * Use with exchange only; the combined final inventory commits once. */
    beforeExchange?: readonly SlotWrite[];
    /** Fixed-slot outputs placed after all exchange costs/rewards are planned.
     * Each destination must be empty; outputs cannot pay this unit's costs.
     * Use with exchange only. The combined inventory commits once. */
    afterExchange?: readonly SlotWrite[];
    /** Auxiliary game state and native vars committed with inventory and XP. */
    state?: Readonly<Record<string, Json>>;
    vars?: readonly { kind: "varp" | "varbit"; id: number; value: number }[];
    timers?: readonly TimerWrite[];
    transaction?: ProductionTransaction;
    /** Durable item delivery, with native inventory-or-ground policy and retry receipts. */
    rewards?: readonly DeclaredItemReward[];
    /** Consume an exact visible ground snapshot only after reversible participants
     * commit. Native collection/discard is the final irreversible step. Mutually
     * exclusive with NPC retirement. Game eligibility/reach remain caller policy. */
    consumeGround?: { target: GroundItem; quantity: number };
    /** Retire this exact reachable NPC life only after every reversible participant
     * commits. A delay preserves its spawn and schedules a new life; omission
     * removes it. Native lifecycle calls are synchronous and return true only
     * after retirement. No callback or game-owned capture rules run here. */
    retireNpc?: { target: NpcTarget; respawnTicks?: number; range?: number;
        /** Scheduled world-controller outcome at this exact tile, using the target's
         * captured world/plane/life. Mutually exclusive with player reach range. */
        at?: {x:number;y:number};
        /** Atomic replacement of the captured life, retaining its named slot/home.
         * Mutually exclusive with respawnTicks. */
        replaceType?: number;
        /** Replace an owned companion's carried identity along with its type. */
        companionItemId?: number };
    /** A primary-skill amount, or explicit awards to multiple game-owned skills. */
    xp?: number | readonly { skill: number; amount: number }[];
    animation?: number;
    /** `item:craft` payload; omitted, nothing is emitted. */
    crafted?: { itemId: number; count: number };
    message?: string;
    /** Appended to the success result after the facade's own effects. */
    effects?: ActionEffect[];
}

export interface ProductionDef<R, D extends { count: number }> {
    /** Commit intent now and flush after a larger action's ordered bonus attempts.
     * Login/tick recovery still delivers if the caller is interrupted. */
    deferRewardDelivery?: boolean;
    kind: string;
    /** Scheduler group; defaults to `kind`. */
    group?: string;
    skill: number;
    /** Classify rewards independently of the action's skill (e.g. a quest XP consumable). */
    xpSource?: XpGrant['source'];
    facade?: Facade;
    /** Pin the registration-time services instead of the action context's. */
    services?: Host;
    maxCount?: number;
    recipe(data: D): R | undefined;
    /** Gates before the inventory is read (level, tools, reach); false stops with `{ok:false}`. */
    ready?(player: Player, services: Host, recipe: R, data: D): boolean;
    /** Plan one unit from a copy of the inventory; undefined or a result stops the loop. Rolls belong here. */
    unit(player: Player, services: Host, recipe: R, items: InventoryEntry[], data: D): Unit | ActionResult | undefined;
    /** Whether another unit can follow, read from the inventory after this one. */
    more(items: InventoryEntry[], recipe: R, data: D): boolean;
    /** Presentation after a repeat request; never part of the committed unit. */
    onRepeat?(player: Player, services: Host, recipe: R, data: D, scheduled: boolean, reason?: string): readonly ActionEffect[] | void;
    /** Ticks between units. */
    delay: number | ((recipe: R) => number);
    /** Cooldown reserved by each repeat; defaults to its delay. */
    repeatCooldown?: number | ((recipe: R) => number);
    /** Result cooldown; defaults to `delay`. */
    cooldown?: number | ((recipe: R) => number);
    /** Payload for the next unit; defaults to `{...data, count: count - 1}`. */
    next?(data: D): D;
}

export interface Production<D> {
    kind: string;
    run(ctx: ActionContext): ActionResult;
    /** Queue the first unit, replacing any pending one in the group. */
    request(player: Player, services: Host, data: D, delay: number, cooldown?: number): void;
}

const copyInventory = (items: readonly InventoryEntry[]): InventoryEntry[] => JSON.parse(JSON.stringify(items));
const validTicks = (value: number) => Number.isSafeInteger(value) && value >= 0;

/** One declared production unit per authoritative action. The native action
 * scheduler owns cancellation and replacement; no OSRS menu or skill IDs live here.
 */
export function production<R, D extends { count: number }>(def: ProductionDef<R, D>): Production<D> {
    const group = def.group ?? def.kind;
    const facade = def.facade ?? servicesInventory;
    const ticks = (value: number | ((recipe: R) => number), recipe: R) => typeof value === "function" ? value(recipe) : value;
    return {
        kind: def.kind,
        run: ctx => {
            const { player, tick } = ctx;
            const sessionIdentity = player.sessionIdentity;
            const services = def.services ?? ctx.services;
            const data = ctx.data as unknown as D;
            if (!data || !Number.isSafeInteger(data.count) || data.count < 1 || data.count > (def.maxCount ?? Infinity)) return { ok: false };
            const recipe = def.recipe(data);
            if (recipe === undefined) return { ok: false };
            const delay = ticks(def.delay, recipe), cooldownTicks = ticks(def.cooldown ?? def.delay, recipe);
            const repeatCooldown = ticks(def.repeatCooldown ?? def.delay, recipe);
            if (!validTicks(delay) || !validTicks(cooldownTicks) || !validTicks(repeatCooldown)) return { ok: false };
            if (def.ready && !def.ready(player, services, recipe, data)) return { ok: false };
            const primarySkill = services.skills.get(player, def.skill);
            const skillBefore = primarySkill && { baseLevel: primarySkill.baseLevel, boost: primarySkill.boost };
            const before = copyInventory(facade.items(player, services));
            const unit = def.unit(player, services, recipe, copyInventory(before), data);
            if (!unit) return { ok: false };
            if ("ok" in unit) return unit;
            if (!!unit.writes === !!unit.exchange || ((unit.beforeExchange || unit.afterExchange) && !unit.exchange)) return { ok: false };
            const rawGround=unit.consumeGround;
            let ground:Unit["consumeGround"];
            if(rawGround!==undefined){
                const t=rawGround?.target;
                if(!rawGround||Array.isArray(rawGround)||Object.keys(rawGround).some(k=>k!=="target"&&k!=="quantity")||unit.retireNpc!==undefined||
                    !Number.isSafeInteger(rawGround.quantity)||rawGround.quantity<1||!t||!t.tile||
                    !Number.isSafeInteger(t.stackId)||t.stackId<1||!Number.isSafeInteger(t.itemId)||t.itemId<1||
                    !Number.isSafeInteger(t.quantity)||t.quantity<1||rawGround.quantity>t.quantity||
                    ![t.tile.x,t.tile.y,t.tile.level,t.worldViewId].every(Number.isSafeInteger)||
                    ![t.tile.x,t.tile.y].every(n=>n>=-2147483648&&n<=2147483647)||t.tile.level<0||t.tile.level>2147483647||t.worldViewId<-1||t.worldViewId>2147483647)return {ok:false};
                ground=JSON.parse(JSON.stringify(rawGround)) as Unit["consumeGround"];
                const snapshot=ground!.target;
                if(snapshot.worldViewId!==player.position.worldViewId||snapshot.tile.level!==player.position.level||
                    !services.groundItems.query(snapshot.tile,{observer:player,radius:0,worldViewId:snapshot.worldViewId}).some(pile=>deepEqual(pile,snapshot)))return {ok:false};
            }
            const rawRetirement = unit.retireNpc;
            let retirement: Unit["retireNpc"];
            if (rawRetirement !== undefined) {
                if (!rawRetirement || typeof rawRetirement !== "object" || Array.isArray(rawRetirement) ||
                    Object.keys(rawRetirement).some(key => !["target", "respawnTicks", "range", "replaceType", "at", "companionItemId"].includes(key))) return { ok: false };
                const rawTarget = rawRetirement.target;
                const target = rawTarget && { npcId: rawTarget.npcId, npcTypeId: rawTarget.npcTypeId,
                    npcGeneration: rawTarget.npcGeneration, level: rawTarget.level, worldViewId: rawTarget.worldViewId };
                const companionItemId = rawRetirement.companionItemId;
                const respawnTicks = rawRetirement.respawnTicks, replaceType = rawRetirement.replaceType, rawRange = rawRetirement.range;
                const range = rawRange === undefined ? 1 : rawRange;
                const rawAt=rawRetirement.at,at=rawAt===undefined?undefined:{x:rawAt?.x,y:rawAt?.y};
                if(rawAt!==undefined&&(!rawAt||Array.isArray(rawAt)||Object.keys(rawAt).some(k=>k!=="x"&&k!=="y")||rawRange!==undefined||![at?.x,at?.y].every(n=>Number.isSafeInteger(n)&&n!>=-2147483648&&n!<=2147483647)))return {ok:false};
                if (!isNpcTarget(target) || !Number.isSafeInteger(range) || range < 1 || range > 32 ||
                    (respawnTicks !== undefined && (!Number.isSafeInteger(respawnTicks) || respawnTicks < 1 || respawnTicks > 2147483647))) return { ok: false };
                if (replaceType !== undefined && (!Number.isSafeInteger(replaceType) || replaceType < 0 || replaceType > 2147483647 || respawnTicks !== undefined)) return { ok: false };
                if(companionItemId!==undefined&&(!Number.isSafeInteger(companionItemId)||companionItemId<1||companionItemId>2147483647||replaceType===undefined||at!==undefined))return {ok:false};
                retirement = { target, ...(companionItemId===undefined?{}:{companionItemId}), ...(at?{at}:{range}), ...(respawnTicks === undefined ? {} : { respawnTicks }), ...(replaceType === undefined ? {} : { replaceType }) };
                if (!(at?resolveNpcAt(target,services,at):resolveNpcTarget(target, player, services, range))) return { ok: false };
            }
            let writes = unit.writes;
            if (unit.exchange) {
                const draft = copyInventory(before), changed = new Set<number>();
                for (const [slot, itemId, quantity, state] of unit.beforeExchange ?? []) {
                    const entry = draft.find(value => value.slot === slot);
                    if (!entry || changed.has(slot) || !Number.isSafeInteger(slot) || !Number.isSafeInteger(itemId) ||
                        !Number.isSafeInteger(quantity) || quantity < 0 || quantity > 2147483647 ||
                        (itemId > 0 ? quantity < 1 : itemId !== -1 || quantity !== 0 || state !== undefined)) return { ok: false };
                    changed.add(slot);
                    // Native metadata includes a zero balance when charges are
                    // omitted. Match grant/afterExchange readback normalization.
                    Object.assign(entry, { itemId, quantity,
                        state: state === undefined ? undefined : { ...state, charges: state.charges ?? 0 } });
                }
                const policy = slotInventory<number, InventoryEntry["state"]>(id => Number(services.data.obj(id)?.stackability ?? 0) === 1,
                    2147483647, value => value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
                const grants = (unit.exchange.give ?? []).map(grant => ({ ...grant,
                    metadata: grant.metadata === undefined ? undefined : { ...grant.metadata, charges: grant.metadata.charges ?? 0 },
                }));
                if ([...(unit.exchange.take ?? []), ...grants].some(item => !Number.isSafeInteger(item.item) || item.item <= 0)) return { ok: false };
                const plan = planExchange(policy, draft.map(entry => ({ item: entry.itemId > 0 ? entry.itemId : null, quantity: entry.quantity, metadata: entry.state })), unit.exchange.take ?? [], grants);
                if (!plan.ok) return { ok: false, reason: plan.reason };
                const destinations = new Set<number>();
                for (const [slot, itemId, quantity, state] of unit.afterExchange ?? []) {
                    const index = before.findIndex(entry => entry.slot === slot);
                    if (index < 0 || destinations.has(slot) || !Number.isSafeInteger(slot) ||
                        !Number.isSafeInteger(itemId) || itemId <= 0 || itemId > 2147483647 || !Number.isSafeInteger(quantity) ||
                        quantity < 1 || quantity > 2147483647 || plan.value[index].item !== null ||
                        (quantity > 1 && (state !== undefined || Number(services.data.obj(itemId)?.stackability ?? 0) !== 1))) return { ok: false };
                    destinations.add(slot);
                    plan.value[index] = { item: itemId, quantity,
                        metadata: state === undefined ? undefined : { ...state, charges: state.charges ?? 0 } };
                }
                writes = plan.value.flatMap((slot, i): SlotWrite[] => {
                    const previous = before[i], item = slot.item ?? -1;
                    return previous.itemId === item && previous.quantity === slot.quantity && deepEqual(previous.state, slot.metadata)
                        ? [] : [[previous.slot, item, slot.quantity, slot.metadata]];
                });
            }
            if (Object.keys(unit.state ?? {}).some(key => key.startsWith("runic."))) return { ok: false };
            const vars = unit.vars ?? [];
            if (vars.some(v => !["varp", "varbit"].includes(v.kind) || !Number.isSafeInteger(v.id) || v.id < 0 || !Number.isSafeInteger(v.value))
                || new Set(vars.map(v => `${v.kind}:${v.id}`)).size !== vars.length) return { ok: false };
            const readVar = (v: typeof vars[number]) => v.kind === "varp" ? player.vars.getVarp(v.id) : player.vars.getVarbit(v.id);
            const writeVar = (v: typeof vars[number], value: number) => v.kind === "varp" ? player.vars.setVarp(v.id, value) : player.vars.setVarbit(v.id, value);
            const previousVars = vars.map(v => readVar(v));
            const state = preparePlayerState(player, unit.state ?? {});
            const awards = unit.xp === undefined ? [] : typeof unit.xp === "number" ? [{ skill: def.skill, amount: unit.xp }] : unit.xp;
            if (!Array.isArray(awards) || awards.some(award => !award || !Number.isSafeInteger(award.skill) || award.skill < 0 ||
                !Number.isFinite(award.amount) || award.amount < 0 || !Number.isSafeInteger(Math.round(award.amount * 10)))) return { ok: false };
            const increments = awards.filter(award => award.amount > 0).map(award => ({ ...award, source: def.xpSource ?? "skill" }));
            for (const award of increments) if (award.skill !== def.skill) services.skills.get(player, award.skill);
            const xp = increments.length ? prepareXpIncrements(player, `production:${def.kind}`, increments) : { commit() {}, rollback() {} };
            const rewards = unit.rewards?.length ? prepareItemRewards(player, unit.rewards) : undefined;
            const transaction = composeProductionTransactions(prepareTimerChanges(player, unit.timers ?? []), unit.transaction);
            const commitState = () => {
                let attempted = 0;
                try {
                    transaction.validate?.();
                    if (vars.some((v, i) => readVar(v) !== previousVars[i])) throw new Error("Production var prerequisite changed");
                    xp.commit(); state.commit();
                    for (const v of vars) { attempted++; writeVar(v, v.value); }
                    if (vars.some(v => readVar(v) !== v.value)) throw new Error("Production var write rejected");
                    rewards?.commit();
                    transaction.commit();
                    // Last conditional commit: native retirement has no callbacks
                    // and refuses before mutation. Nothing fallible follows it
                    // inside the rollback boundary. Presentation/delivery is below.
                    if (retirement) {
                        const npc = retirement.at ? resolveNpcAt(retirement.target,services,retirement.at) : resolveNpcTarget(retirement.target, player, services, retirement.range);
                        let retired=false;
                        if(npc&&retirement.companionItemId!==undefined){
                            if(player.companion.npcId()!==npc.id||npc.follower.state()?.ownerPlayerId!==player.id)throw new Error("Companion ownership changed during production");
                            lostReply(()=>services.npcs.replace(npc,retirement.replaceType!,undefined,retirement.companionItemId));
                            const id=player.companion.npcId(),next=id===undefined?undefined:services.npcs.get(id),follower=next?.follower.state();
                            retired=!services.npcs.get(npc.id)&&next?.typeId===retirement.replaceType&&follower?.ownerPlayerId===player.id&&follower.itemId===retirement.companionItemId;
                        }else if(npc)retired=retirement.replaceType!==undefined?!!services.npcs.replace(npc,retirement.replaceType):retirement.respawnTicks===undefined?services.npcs.remove(npc.id):services.npcs.despawnForRespawn(npc,retirement.respawnTicks);
                        if(!retired)throw new Error("Production NPC retirement refused");
                    }
                    if(ground){
                        const result=services.groundItems.collect(player,ground.target,0,{discard:ground.quantity});
                        if(!result||result.removed!==ground.quantity||result.discarded!==ground.quantity)throw new Error("Ground input consumption refused");
                    }
                    return true;
                } catch (error) {
                    const failures = undoAll([
                        () => transaction.rollback(),
                        () => rewards?.rollback(),
                        ...vars.slice(0, attempted).map((v, i) => () => {
                            writeVar(v, previousVars[i]);
                            if (readVar(v) !== previousVars[i]) throw new Error(`Var restoration rejected: ${v.id}`);
                        }).reverse(),
                        () => state.rollback(),
                        () => xp.rollback(),
                    ]);
                    services.log.error(`Production ${def.kind} refused: ${String(error)}`);
                    if (failures.length) throw new ProductionRollbackError(failures);
                    return false;
                }
            };
            const afterCommit = (work: () => void) => {
                try { work(); } catch (error) { services.log.error(`Production ${def.kind} postcommit failure: ${String(error)}`); }
            };
            if (!commit(player, services, writes!, facade, commitState, before)) {
                let effects: ActionEffect[] = [];
                afterCommit(() => { effects = facade.restored(player, services); });
                return effects.length ? { ok: false, effects } : { ok: false };
            }
            // Capture the committed facade before any callback can start another
            // operation, consume output or deliver deferred rewards. A listener
            // receives detached inventory values rather than live container entries.
            afterCommit(() => services.events.emit("production:commit", {
                player, sessionIdentity, kind: def.kind, skillId: def.skill, skillBefore, actionTick: tick,
                before, after: copyInventory(facade.items(player, services)),
            }));
            afterCommit(() => transaction.afterCommit?.());
            deliverXpGrants(player, services);
            if (rewards && !def.deferRewardDelivery) deliverItemRewards(player, services);
            for (const v of vars) afterCommit(() => {
                if (v.kind === "varbit") services.vars.queueVarbit(player.id, v.id, v.value);
                else services.vars.sendVarp(player, v.id, v.value);
            });
            if (unit.animation !== undefined) afterCommit(() => services.animation.playerSeq(player, unit.animation!));
            if (unit.crafted) afterCommit(() => services.events.emit("item:craft", { playerId: player.id, ...unit.crafted! }));
            if (unit.message) afterCommit(() => services.messages.game(player, unit.message!));
            const effects = [...(unit.effects ?? [])];
            afterCommit(() => { effects.unshift(...facade.synced(player, services)); });
            afterCommit(() => {
                if (data.count > 1 && def.more(facade.items(player, services), recipe, data)) {
                    const next = def.next ? def.next(data) : { ...data, count: data.count - 1 };
                    if (!Number.isSafeInteger(next.count) || next.count < 1 || next.count >= data.count) throw new Error("Production repeat count must decrease");
                    const scheduled = services.actions.schedule(player.id, { kind: def.kind, data: next,
                        delayTicks: delay, cooldownTicks: repeatCooldown, groups: [group] }, tick);
                    const feedback = def.onRepeat?.(player, services, recipe, data, !!scheduled?.ok, scheduled?.reason);
                    if (feedback) effects.push(...feedback);
                }
            });
            return effects.length ? { ok: true, cooldownTicks, effects } : { ok: true, cooldownTicks };
        },
        request: (player, services, data, delay, cooldown = delay) => {
            if (!data || !Number.isSafeInteger(data.count) || data.count < 1 || data.count > (def.maxCount ?? Infinity)
                || !validTicks(delay) || !validTicks(cooldown)) return;
            services.actions.request(player, {
                kind: def.kind, data, delayTicks: delay, cooldownTicks: cooldown, groups: [group], replacePendingInGroups: true,
            }, services.world.tick());
        },
    };
}

/** A recipe with declared inputs/outputs needs no slot planner or repeat predicate. */
export interface ProductionRecipe extends Omit<Unit, "writes" | "exchange"> {
    exchange: NonNullable<Unit["exchange"]>;
}

export function recipeProduction<R extends ProductionRecipe, D extends { count: number }>(
    def: Omit<ProductionDef<R, D>, "unit" | "more">,
): Production<D> {
    return production({ ...def, unit: (_player, _host, recipe) => recipe,
        more: (items, recipe) => {
            const needed = new Map<number, number>();
            for (const input of recipe.exchange.take ?? []) needed.set(input.item, (needed.get(input.item) ?? 0) + input.quantity);
            return [...needed].every(([item, quantity]) => items.reduce((n, entry) => n + (entry.itemId === item ? entry.quantity : 0), 0) >= quantity);
        },
    });
}

/** Single items (quantity 1) of `itemId`. */
export const singles = (items: readonly InventoryEntry[], itemId: number) =>
    items.filter(e => e.itemId === itemId && e.quantity === 1).length;

/** The first single `a` becomes `output` and the first single `b` is used up; undefined if either is missing. */
export function combineSingles(items: readonly InventoryEntry[], a: number, b: number, output: number): SlotWrite[] | undefined {
    const first = items.find(e => e.itemId === a && e.quantity === 1), second = items.find(e => e.slot !== first?.slot && e.itemId === b && e.quantity === 1);
    return first && second ? [[first.slot, output, 1], [second.slot, -1, 0]] : undefined;
}

/** Slot `from` becomes `quantity` of `output`, or empties into an existing `output` stack; undefined when that stack would overflow. */
export function intoStack(items: readonly InventoryEntry[], from: number, output: number, quantity: number): SlotWrite[] | undefined {
    const stack = items.find(e => e.slot !== from && e.itemId === output && e.quantity > 0 && !e.state);
    if (stack && stack.quantity > 2147483647 - quantity) return;
    return stack ? [[from, -1, 0], [stack.slot, output, stack.quantity + quantity]] : [[from, output, quantity]];
}

/**
 * A re-checkable guard for an item-on-item: both used items still sit in their own slots, as
 * single items, or as any positive stack for ids listed in `stacked`.
 */
export function heldPair(
    player: Player,
    services: Host,
    event: ItemOnItemEvent,
    a: number,
    b: number,
    stacked: readonly number[] = [],
): () => boolean {
    const use = (id: number) => event.source.itemId === id ? event.source : event.target;
    const ua = use(a), ub = use(b);
    return () => {
        const items = services.inventory.items(player);
        return ua.slot !== ub.slot && ([[ua, a], [ub, b]] as const).every(([u, id]) => u.itemId === id
            && items.some(e => e.slot === u.slot && e.itemId === id && (stacked.includes(id) ? e.quantity > 0 : e.quantity === 1)));
    };
}

