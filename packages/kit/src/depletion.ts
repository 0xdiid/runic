import { deepEqual } from './runtime';
import { boundedKey } from './jsonSnapshot';
import { undoAll } from './transaction';
import { isGatheringLocation } from './gathering';
import type { Host, Json, ResourceTracker, Tile, TrackedNode } from './index';

type LocIdOf<T> = number | ((data: T) => number | undefined);
export type Node<T> = Omit<TrackedNode, 'data'> & { data: T };
export interface DepletionOptions<T> {
    live?: LocIdOf<T>;
    depleted?: LocIdOf<T>;
    /** Hide through a native temporary lifetime; token-checked cleanup handles early unmount. */
    hide?: boolean;
    onRespawn?: (node: Node<T>, host: Host) => void;
}
export interface DepletionOwner {
    playerId: number;
    sessionIdentity: string;
}
export interface DepletionRequest<T> {
    tile: Tile; level: number; worldViewId: number; tick: number;
    ticks: number | { min: number; max: number }; data: T;
    /** Select one named source without depleting co-anchored siblings. */
    sourceKey?: string;
    /** Bind depletion to the current unnamed private source in owner scope. */
    targetPrivateIdentity?: string;
    /** Private depletion follows this world-session lifetime, not a recyclable ID. */
    owner?: DepletionOwner;
}
export interface PreparedDepletion {
    /** Writes the timer and its owned geometry within the reward transaction. */
    commit(validateSource?: () => void): void;
    /** Removes this transaction's owned geometry and timer before reward rollback. */
    rollback(): void;
    afterCommit(): void;
}
export interface Depletion<T> {
    tracker(host: Host): ResourceTracker | undefined;
    key(tile: Tile, level: number, worldViewId: number, sourceKey?: string, owner?: DepletionOwner): string;
    get(host: Host, tile: Tile, level: number, worldViewId: number, sourceKey?: string, owner?: DepletionOwner): Node<T> | undefined;
    isDepleted(host: Host, tile: Tile, level: number, worldViewId: number, sourceKey?: string, owner?: DepletionOwner): boolean;
    /** Undefined if already depleted. A prepared plan rejects stale or replaced tracker owners. */
    prepare(host: Host, node: DepletionRequest<T>): PreparedDepletion | undefined;
    /** False for an already-depleted node; its original deadline is retained. */
    deplete(host: Host, node: DepletionRequest<T>): boolean;
}

/** Stable content tracker keys, independent of the native tileKey formatting. */
export const tileKey = (tile: Tile, level: number, worldViewId = -1): string =>
    `${worldViewId === -1 ? '' : `${worldViewId}:`}${level}:${tile.x}:${tile.y}`;
/** Named keys use a tuple to avoid delimiter collisions and retain legacy tile keys. */
const depletionKey = (tile: Tile, level: number, worldViewId: number, sourceKey?: string, owner?: DepletionOwner): string => {
    if (owner && (!Number.isSafeInteger(owner.playerId) || owner.playerId < 0 || owner.playerId > 0xffffffff
        || typeof owner.sessionIdentity !== 'string' || !owner.sessionIdentity.length)) throw new Error('Invalid depletion owner');
    const base = sourceKey === undefined ? tileKey(tile, level, worldViewId) : namedKey(tile, level, worldViewId, sourceKey);
    return owner ? JSON.stringify([base, owner.playerId, owner.sessionIdentity]) : base;
};
const namedKey = (tile: Tile, level: number, worldViewId: number, sourceKey: string): string => {
    // A lone surrogate does not survive the trip to the engine's UTF-8 strings.
    if (!boundedKey(sourceKey) || /\p{Cs}/u.test(sourceKey)) throw new Error('Invalid depletion source key');
    return JSON.stringify([worldViewId, level, tile.x, tile.y, sourceKey]);
};
const locOf = <T>(id: LocIdOf<T> | undefined, data: T) => typeof id === 'function' ? id(data) : id;
// Native tracker wrappers are recreated on lookup; mounted ownership needs its own token.
interface Owner { restore: Map<string, () => void> }
const owners = new WeakMap<Host, Map<string, Owner>>();
const natural = (n: number) => Number.isSafeInteger(n) && n >= 0;

/** Shared depletion and respawn, usable by JSX lifecycle hooks or a plain pack.
 * Mount once per name. The engine owns tick expiry and deterministic random draws.
 */
export function createDepletion<T>(name: string, options: DepletionOptions<T> | (() => DepletionOptions<T>) = {}): Depletion<T> & { mount(host: Host): () => void } {
    const opts = () => typeof options === 'function' ? options() : options;
    const tracker = (host: Host) => host.gathering.tracker(name);
    const depletion: Depletion<T> & { mount(host: Host): () => void } = {
        mount(host) {
            if (owners.get(host)?.has(name)) throw new Error(`Depletion tracker already mounted: ${name}`);
            const owner: Owner = { restore: new Map() };
            host.gathering.registerTracker(name, tracked => {
                const node = tracked as Node<T>;
                const { onRespawn } = opts();
                const restore = owner.restore.get(node.key);
                owner.restore.delete(node.key);
                if (restore) restore();
                onRespawn?.(node, host);
            });
            const byName = owners.get(host) ?? new Map<string, Owner>();
            owners.set(host, byName);
            byName.set(name, owner);
            let mounted = true;
            return () => {
                if (mounted) {
                    mounted = false;
                    if (byName.get(name) === owner) {
                        byName.delete(name);
                        host.gathering.unregisterTracker(name);
                        for (const restore of owner.restore.values()) restore();
                        owner.restore.clear();
                    }
                }
            };
        },
        tracker,
        key: depletionKey,
        get: (host, tile, level, worldViewId, sourceKey, owner) => tracker(host)?.get(depletionKey(tile, level, worldViewId, sourceKey, owner)) as Node<T> | undefined,
        isDepleted: (host, tile, level, worldViewId, sourceKey, owner) => !!tracker(host)?.has(depletionKey(tile, level, worldViewId, sourceKey, owner)),
        prepare(host, request) {
            const { level, worldViewId, tick, data, sourceKey, targetPrivateIdentity } = request;
            const tile = { ...request.tile };
            const subject = request.owner && { ...request.owner };
            const scope = { worldViewId, ...(subject ? { ownerPlayerId: subject.playerId } : {}) };
            const subjectIsLive = () => !subject || host.world.player(subject.playerId)?.sessionIdentity === subject.sessionIdentity;
            const ticks = typeof request.ticks === "number" ? request.ticks : { ...request.ticks };
            const min = typeof ticks === 'number' ? ticks : ticks.min;
            const max = typeof ticks === 'number' ? ticks : ticks.max;
            if (!natural(tick) || !natural(min) || min < 1 || !natural(max) || max < min || !Number.isSafeInteger(tick + max)
                || !isGatheringLocation({ tile, level, worldViewId })) throw new Error('Invalid depletion timing or location');
            const resource = tracker(host);
            if (!resource) throw new Error(`Depletion tracker is not mounted: ${name}`);
            const owner = owners.get(host)?.get(name);
            if (!owner) throw new Error(`Depletion tracker is not owned: ${name}`);
            const isOwner = () => owners.get(host)?.get(name) === owner && !!tracker(host);
            const key = depletionKey(tile, level, worldViewId, sourceKey, subject);
            if (!subjectIsLive()) throw new Error('Stale depletion owner');
            if (resource.has(key)) return undefined;
            const payload = JSON.parse(JSON.stringify(data)) as Json;
            const { live, depleted, hide } = opts();
            if (hide && depleted !== undefined) throw new Error("Depletion cannot both hide and replace a loc");
            const from = locOf(live, data), to = locOf(depleted, data);
            let attempted = false, committed = false, presented = false, rolledBack = false;
            let written: TrackedNode | undefined;
            let restoreGeometry: (() => void) | undefined;
            return {
                commit(validateSource) {
                    if (attempted || rolledBack) throw new Error('Depletion transaction already consumed');
                    if (!isOwner() || !subjectIsLive() || resource.has(key)) throw new Error('Stale depletion plan');
                    attempted = true;
                    try {
                        if (typeof ticks === 'number') resource.add(key, tile, level, tick + ticks, payload, { worldViewId });
                        else resource.addWithRandomDuration(key, tile, level, tick, ticks, payload, { worldViewId });
                    } finally {
                        // Capture even a timer written by a host call which then throws.
                        written = resource.get(key);
                    }
                    if (!written || written.key !== key || !natural(written.expiryTick) || written.worldViewId !== worldViewId || written.expiryTick < tick + min || written.expiryTick > tick + max
                        || written.level !== level || !deepEqual(written.tile, tile) || !deepEqual(written.data, payload))
                        throw new Error('Depletion tracker write rejected');
                    if (!subjectIsLive()) throw new Error('Stale depletion owner');
                    validateSource?.();
                    if (from !== undefined && (hide || to !== undefined)) {
                        const lifetime = { lifetimeTicks: written.expiryTick - tick,
                            ...(sourceKey === undefined ? {} : { targetSourceKey: sourceKey }),
                            ...(targetPrivateIdentity === undefined ? {} : { targetPrivateIdentity }) };
                        const change = hide
                            ? host.locs.removeTemporary(scope, from, tile, level, lifetime)
                            : host.locs.replaceTemporary(scope, from, to!, tile, level, lifetime);
                        if (!change?.token) throw new Error('Depletion geometry write rejected');
                        restoreGeometry = () => {
                            if (!subjectIsLive()) return;
                            host.locs.clearTemporary(scope, from, tile, level, change.oldShape, change.token,
                                ...(change.sourceKey === undefined ? [] : [change.sourceKey]));
                        };
                    }
                    committed = true;
                },
                rollback() {
                    if (presented) throw new Error('Cannot roll back published depletion');
                    const failures = undoAll([
                        () => { restoreGeometry?.(); restoreGeometry = undefined; },
                        () => {
                            if (attempted && isOwner() && written && deepEqual(resource.get(key), written)) {
                                resource.remove(key);
                                if (resource.has(key)) throw new Error('Depletion rollback rejected');
                            }
                        },
                    ]);
                    rolledBack = true;
                    committed = false;
                    if (failures.length) throw new AggregateError(failures, 'Depletion rollback failed');
                },
                afterCommit() {
                    if (!committed || presented || rolledBack || !isOwner() || !subjectIsLive() || !deepEqual(resource.get(key), written)) return;
                    presented = true;
                    if (restoreGeometry) owner.restore.set(key, () => {
                        try { restoreGeometry?.(); }
                        catch (error) { host.log.error(`Depletion ${name} restoration failed: ${String(error)}`); }
                    });
                },
            };
        },
        deplete(host, request) {
            const plan = depletion.prepare(host, request);
            if (!plan) return false;
            try { plan.commit(); }
            catch (error) { plan.rollback(); throw error; }
            plan.afterCommit();
            return true;
        },
    };
    return depletion;
}
