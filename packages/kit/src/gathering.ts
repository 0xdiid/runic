import type { ActionContext, ActionEffect, ActionResult, Host, Json, Npc, Player, LocInteractionEvent, NpcInteractionEvent } from "./index";

/** Serializable location coordinates; native source resolution validates the scene and its signed planes. */
export function isGatheringLocation(data: unknown): data is { tile: { x: number; y: number }; level: number; worldViewId: number } {
    if (!data || typeof data !== "object" || Array.isArray(data)) return false;
    const value = data as { tile?: { x?: number; y?: number }; level?: number; worldViewId?: number };
    const integer = (n: unknown, min: number) => typeof n === "number" && Number.isSafeInteger(n) && n >= min && n <= 2147483647;
    return !!value.tile && typeof value.tile === "object" && !Array.isArray(value.tile)
        && integer(value.tile.x, -2147483648) && integer(value.tile.y, -2147483648)
        && integer(value.level, -2147483648) && integer(value.worldViewId, -1);
}

/** Captured NPC identity for a stationary gathering source, independent of game IDs. */
export interface GatheringNpcSource {
    npcId: number;
    typeId: number;
    size: number;
    generation: number;
    tile: { x: number; y: number };
    level: number;
    worldViewId: number;
}

export function captureGatheringNpc(npc: Npc): GatheringNpcSource {
    return { npcId: npc.id, typeId: npc.typeId, size: npc.size, generation: npc.interactionGeneration,
        tile: { x: npc.position.x, y: npc.position.y }, level: npc.position.level, worldViewId: npc.position.worldViewId };
}

export function isGatheringNpcSource(data: unknown): data is GatheringNpcSource {
    if (!isGatheringLocation(data)) return false;
    const value = data as GatheringNpcSource;
    return [value.npcId, value.typeId, value.size].every(n => Number.isSafeInteger(n) && n > 0)
        && Number.isSafeInteger(value.generation) && value.generation >= 0;
}

/** Reject replacement, movement, scope changes, invisibility and loss of reach.
 * Adjacency is the default; ranges 2–32 use native footprint/projectile LOS,
 * allowing authored gathering across barriers without granting through-wall reach. */
export function resolveGatheringNpc(source: unknown, player: Player, services: Host, range=1): Npc | undefined {
    if (!Number.isSafeInteger(range)||range<1||range>32||!isGatheringNpcSource(source)) return undefined;
    const npc = services.npcs.get(source.npcId);
    if (!npc || npc.id !== source.npcId || npc.typeId !== source.typeId || npc.size !== source.size
        || npc.interactionGeneration !== source.generation
        || npc.position.x !== source.tile.x || npc.position.y !== source.tile.y
        || npc.position.level !== source.level || npc.position.worldViewId !== source.worldViewId
        || player.position.level !== source.level || player.position.worldViewId !== source.worldViewId
        || !services.npcs.isVisibleTo(npc, player) || !(range===1?services.locs.isAdjacentToNpc(player,npc):services.locs.isWithinNpcRange(player,npc,range))) return undefined;
    return npc;
}

/** Ends an exec early with `result` (a failed gate, or a completed resource action). */
export interface Halt { halt: ActionResult }

export function isHalt(value: unknown): value is Halt {
    return typeof value === "object" && value !== null && "halt" in value;
}

export interface GatherOutcome {
    inventorySnapshot?: boolean;
    depleted?: boolean;
}

/**
 * One gathering skill's phases. Every exec runs them in this order:
 * prepare, interval, [start on the first exec, then reschedule], rollNow, attempt,
 * snapshots, canContinue, reschedule. The loop itself draws no random numbers.
 */
export interface GatheringSkill<S, E extends LocInteractionEvent | NpcInteractionEvent, O extends GatherOutcome = GatherOutcome> {
    kind: string;
    /** Validate authored request/continuation fields before any gameplay phase. */
    validateData?(data: unknown): boolean;
    /** Op handler: the first exec's data and delay, or undefined to ignore the op (after any message). */
    request(event: E, option: string, services: Host): { data: object; delay: number; cooldown?: number } | undefined;
    /** Every gate in the skill's own order; the state the later phases share. */
    prepare(ctx: ActionContext): S | Halt;
    /** Ticks to the next exec, called before the start branch. */
    interval(state: S): number;
    /** False: the reschedule reserves no cooldown, so the next exec picks its own interval. */
    reserveCooldown?: boolean;
    /** A no-roll first exec (the swing). */
    start?(state: S, effects: ActionEffect[]): void;
    /** Per-exec animation; false skips the attempt this exec. */
    rollNow(state: S, effects: ActionEffect[]): boolean;
    /** Roll, delivery, bonuses, XP and the depletion decision. */
    attempt(state: S, effects: ActionEffect[]): O | Halt;
    canContinue(state: S, outcome: Partial<O>, effects: ActionEffect[]): boolean;
    /** The next exec's data. */
    next(state: S): object;
    stopMessage: string;
    /** Also stop the interaction when the reschedule is refused. */
    stopOnRescheduleFail?: boolean;
}

export function runGathering<S, E extends LocInteractionEvent | NpcInteractionEvent, O extends GatherOutcome>(
    skill: GatheringSkill<S, E, O>,
    ctx: ActionContext,
    present?: (ctx: ActionContext, outcome: Partial<O>, effects: ActionEffect[]) => void,
): ActionResult {
    const { player, tick, services } = ctx;
    if (skill.validateData && !skill.validateData(ctx.data)) {
        services.gathering.stopInteraction(player);
        return { ok: false, reason: "invalid_gathering_data", effects: skill.stopMessage
            ? [{ type: "message", playerId: player.id, message: skill.stopMessage }] : [] };
    }
    const state = skill.prepare(ctx);
    if (isHalt(state)) return state.halt;
    const groups = [skill.kind];
    const ticks = skill.interval(state);
    if (!Number.isSafeInteger(ticks) || ticks < 1) return { ok: false, reason: "invalid_interval" };
    const cooldownTicks = skill.reserveCooldown === false ? 0 : ticks;
    const effects: ActionEffect[] = [];
    const reschedule = () => {
        let scheduled = false;
        try {
            const next = skill.next(state);
            if (skill.validateData && !skill.validateData(next)) throw new Error("Invalid gathering continuation");
            const result = services.actions.schedule(
                player.id,
                { kind: skill.kind, data: next as Json, delayTicks: ticks, cooldownTicks, groups },
                tick,
            );
            scheduled = !!result?.ok;
        } catch (error) {
            services.log.error(`Gathering ${skill.kind} reschedule failed: ${String(error)}`);
        }
        if (!scheduled) {
            if (skill.stopOnRescheduleFail) services.gathering.stopInteraction(player);
            if (skill.stopMessage) effects.push({ type: "message", playerId: player.id, message: skill.stopMessage });
        }
    };

    if (skill.start && !(ctx.data as { started?: boolean } | null)?.started) {
        skill.start(state, effects);
        reschedule();
        return { ok: true, cooldownTicks, groups, effects };
    }

    let outcome: Partial<O> = {};
    if (skill.rollNow(state, effects)) {
        const attempt = skill.attempt(state, effects);
        if (isHalt(attempt)) return attempt.halt;
        outcome = attempt;
    }
    if (outcome.inventorySnapshot) effects.push({ type: "inventorySnapshot", playerId: player.id });
    try { present?.(ctx, outcome, effects); }
    catch (error) { services.log.error(`Gathering ${skill.kind} presentation failed: ${String(error)}`); }
    if (skill.canContinue(state, outcome, effects)) reschedule();
    return { ok: true, cooldownTicks: ticks, groups, effects };
}

