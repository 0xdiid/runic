import type { ActionContext, Host, LocInteractionEvent, Player } from './index';
import { production, type ProductionRecipe } from './production';
import { captureLocTarget, resolveLocTarget, isLocTarget, type LocTarget } from './locTarget';
import type { Depletion } from './depletion';
import { type GatheringSkill, type GatherOutcome } from './gathering';

export interface ResourceNodeDefinition {
    kind: string;
    locIds: readonly number[];
    skill: number;
    /** One attempt per interval, after an initial interval spent gathering. */
    interval: number;
    /** Single picks execute immediately and never repeat; interval is their cooldown. */
    mode?: 'repeat' | 'single';
    reward: Omit<ProductionRecipe, "transaction">;
    /** Omit for an inexhaustible node. */
    respawnTicks?: number | { min: number; max: number };
    depletedLocId?: number;
    hideWhenDepleted?: boolean;
    /** Shared by default. Player depletion lasts until expiry or full logout. */
    depletionScope?: 'world' | 'player';
    faceTarget?: boolean;
    successSound?: number;
    inventoryFullMessage?: string;
    busyMessage?: string;
    animation?: number | ((ctx: ActionContext) => number | undefined);
    /** Bind accepted work to an activity/session generation. Undefined refuses
     * new work; a changed key retires its queued attempts and repeats. */
    continuationKey?(player: Player, host: Host): string | undefined;
    /** Game-owned access/tool/level policy, evaluated on every execution. */
    requires?(ctx: ActionContext): boolean;
    /** Read-only gates that must also hold after reward/state writes. Keep
     * consumed prerequisites in requires/exchange; a one-use reward may change them. */
    commitRequires?(ctx: ActionContext): boolean;
    /** Game-owned success formula. Omit for guaranteed success. */
    roll?(ctx: ActionContext): boolean;
    startMessage?: string;
    stopMessage?: string;
}
export interface ResourceLocation extends LocTarget {
    started: boolean;
    continuationKey?: string;
}
interface Attempt { ctx: ActionContext; location: ResourceLocation }

/** Declarative loc gathering: live gates, tick scheduling, transactional reward and
 * depletion, and repeat policy. Mount the supplied depletion for the binding's lifetime.
 * OSRS formulas, tool selection and exceptions remain game policies.
 */
export function resourceNode(def: ResourceNodeDefinition, depletion: Depletion<{ locId: number }>): GatheringSkill<Attempt, LocInteractionEvent> {
    if (!def.kind || !Number.isSafeInteger(def.interval) || def.interval < 1
        || !def.locIds.length || def.locIds.some(id => !Number.isSafeInteger(id) || id <= 0 || id > 2147483647)) throw new Error('Invalid resource node');
    if (def.hideWhenDepleted && def.depletedLocId !== undefined) throw new Error('Resource cannot both hide and replace a loc');
    const respawn = def.respawnTicks;
    const min = typeof respawn === 'number' ? respawn : respawn?.min;
    const max = typeof respawn === 'number' ? respawn : respawn?.max;
    if (respawn !== undefined && (!Number.isSafeInteger(min) || min! < 1 || !Number.isSafeInteger(max) || max! < min!))
        throw new Error('Invalid resource respawn');
    if (def.depletionScope !== undefined && !['world', 'player'].includes(def.depletionScope)) throw new Error('Invalid depletion scope');
    const owner = (player: Player) => def.depletionScope === 'player'
        ? { playerId: player.id, sessionIdentity: player.sessionIdentity } : undefined;
    const ids = new Set(def.locIds);
    const validKey = (key: unknown): key is string => typeof key === 'string' && key.length > 0 && key.length <= 1024;
    const keyMatches = (location: ResourceLocation, player: Player, host: Host) => def.continuationKey
        ? validKey(location.continuationKey) && location.continuationKey === def.continuationKey(player, host)
        : location.continuationKey === undefined;
    const stop = (ctx: ActionContext) => {
        ctx.services.gathering.stopInteraction(ctx.player);
        return { halt: { ok: false, reason: 'resource_unavailable' } };
    };
    const reward = production({
        kind: def.kind, skill: def.skill, delay: 0, maxCount: 1,
        recipe: (data: { count: number; location: ResourceLocation; tick: number }) => data.location,
        ready: (player, host, location) => !!resolveLocTarget(location, player, host),
        unit: (player, host, location, _items, _data) => {
            const placed = resolveLocTarget(location, player, host);
            const ctx: ActionContext = { player, services: host, tick: _data.tick, data: location as unknown as import('./wire').Json };
            const eligible = () => keyMatches(location, player, host) && (!def.commitRequires || def.commitRequires(ctx));
            if (!placed || !eligible() || (def.requires && !def.requires(ctx))) return;
            const transaction = def.respawnTicks === undefined ? undefined : depletion.prepare(host, {
                ...location, targetPrivateIdentity: placed.privateOwnerPlayerId === undefined ? undefined : location.identity,
                owner: owner(player), tick: _data.tick, ticks: def.respawnTicks, data: { locId: location.locId },
            });
            if (def.respawnTicks !== undefined && !transaction) return;
            return { ...def.reward, transaction: {
                validate() { if (!eligible()) throw new Error('Resource prerequisite changed'); },
                commit() {
                    if (!eligible() || !resolveLocTarget(location, player, host)) throw new Error('Resource target changed');
                    transaction?.commit(() => {
                        if (!eligible() || !resolveLocTarget(location, player, host)) throw new Error('Resource target changed');
                    });
                    if (transaction && (def.hideWhenDepleted || def.depletedLocId !== undefined)) {
                        const lookup = (id: number) => location.sourceKey === undefined
                            ? host.locs.livePlacement(player, location.tile, location.level, id)
                            : host.locs.livePlacement(player, location.tile, location.level, id, location.sourceKey);
                        if (def.depletedLocId !== location.locId && lookup(location.locId))
                            throw new Error('Resource depletion did not replace the live source');
                        if (!def.hideWhenDepleted && def.depletedLocId! > 0 && !lookup(def.depletedLocId!))
                            throw new Error('Resource depleted source is missing');
                    } else if (!resolveLocTarget(location, player, host)) throw new Error('Resource target changed');
                    if (!eligible()) throw new Error('Resource prerequisite changed');
                },
                rollback() { transaction?.rollback(); },
                afterCommit() { transaction?.afterCommit?.(); },
            } };
        },
        more: () => false,
    });
    const animate = ({ ctx }: Attempt) => {
        const animation = typeof def.animation === 'function' ? def.animation(ctx) : def.animation;
        if (animation !== undefined) ctx.services.animation.playerSeq(ctx.player, animation);
    };
    return {
        kind: def.kind,
        request: (event: LocInteractionEvent, _option: string, host: Host) => {
            const target = captureLocTarget(event.player, host, event.locId, event.tile, event.level, event.sourceKey);
            if (!target || !ids.has(target.locId)
                || (event.locationIdentity !== undefined && event.locationIdentity !== target.identity)) return;
            const continuationKey = def.continuationKey?.(event.player, host);
            if (def.continuationKey && !validKey(continuationKey)) return;
            return { delay: 0, cooldown: def.mode === 'single' ? def.interval : 0,
                data: { ...target, started: def.mode === 'single', ...(continuationKey === undefined ? {} : { continuationKey }) } };
        },
        prepare(ctx) {
            const location = ctx.data as unknown as ResourceLocation | null;
            if (!isLocTarget(location) || !ids.has(location.locId) || typeof location.started !== 'boolean'
                || (ctx.player.position.worldViewId ?? -1) !== location.worldViewId
                || (ctx.player.position.level ?? 0) !== location.level
                || !keyMatches(location, ctx.player, ctx.services)
                || depletion.isDepleted(ctx.services, location.tile, location.level, location.worldViewId, location.sourceKey, owner(ctx.player))
                || !resolveLocTarget(location, ctx.player, ctx.services)
                || (def.requires && !def.requires(ctx))
                || !resolveLocTarget(location, ctx.player, ctx.services)) return stop(ctx);
            return { ctx, location };
        },
        interval: () => def.interval,
        start: def.mode === 'single' ? undefined : (state, effects) => {
            animate(state);
            if (def.startMessage) effects.push({ type: 'message', playerId: state.ctx.player.id, message: def.startMessage });
        },
        rollNow(state) {
            animate(state);
            if (!resolveLocTarget(state.location, state.ctx.player, state.ctx.services)) return false;
            return def.roll?.(state.ctx) ?? true;
        },
        attempt({ ctx, location }, effects) {
            const result = reward.run({ ...ctx, data: { count: 1, tick: ctx.tick, location: { ...location, tile: { ...location.tile } } } });
            if (!result.ok) {
                ctx.services.gathering.stopInteraction(ctx.player);
                if (result.reason === 'capacity' && def.inventoryFullMessage) result.effects = [...(result.effects ?? []),
                    { type: 'message', playerId: ctx.player.id, message: def.inventoryFullMessage }];
                return { halt: result };
            }
            const present = (work: () => void) => {
                try { work(); } catch (error) { ctx.services.log.error(`Resource ${def.kind} presentation failed: ${String(error)}`); }
            };
            if (def.faceTarget) present(() => ctx.services.movement.faceTile(ctx.player, location.tile));
            if (def.successSound !== undefined) present(() => ctx.services.sound.broadcast(def.successSound!,
                location.tile.x, location.tile.y, location.level, location.worldViewId));
            effects.push(...(result.effects ?? []));
            return { depleted: def.respawnTicks !== undefined };
        },
        canContinue: ({ ctx, location }, outcome: Partial<GatherOutcome>) => {
            if (!resolveLocTarget(location, ctx.player, ctx.services)) {
                ctx.services.gathering.stopInteraction(ctx.player);
                return false;
            }
            return def.mode !== 'single' && !outcome.depleted;
        },
        next: ({ ctx, location }) => {
            if (!resolveLocTarget(location, ctx.player, ctx.services)) throw new Error('Resource target changed');
            return { ...location, started: true };
        },
        stopMessage: def.stopMessage ?? '',
        stopOnRescheduleFail: true,
    };
}
