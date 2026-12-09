import {
    Component,
    createContext,
    use,
    useContext,
    useLayoutEffect,
    useMemo,
    useRef,
    useSyncExternalStore,
    type ReactNode,
} from "react";
import type { GameEventAudience, GameEventMap, GameEventName, Host, Json, Player, PlayerStore as StateStore, Registry } from "@runic/kit";
import { describeError, type PlayerTree, type Probe, type RunicRoot } from "./reconciler";

const RootContext = createContext<RunicRoot | null>(null);
const PlayerContext = createContext<Player | null>(null);
const ProbeContext = createContext<boolean>(false);
/** The player tree a probe-scope hook belongs to (read only in the probe). */
const TreeContext = createContext<PlayerTree | null>(null);
/** A variant probe scope's probe. */
const VariantContext = createContext<Probe | null>(null);

/** In a probe scope: the probe of the tree this hook renders in. */
function useProbe(probe: boolean): Probe | null {
    if (!probe) return null;
    return use(VariantContext) ?? use(TreeContext)?.probes[0] ?? null;
}

/** In a probe scope: this render does more than bind, so a player in its state mounts the tree. */
function markEager(probe: boolean): void {
    const treeProbe = useProbe(probe);
    if (treeProbe) treeProbe.eager = true;
}

export function useRoot(): RunicRoot {
    const root = useContext(RootContext);
    if (!root) throw new Error("Runic hooks must run inside a Runic root");
    return root;
}

export function useServices(): Host {
    return useRoot().services;
}

export function useRegistry(): Registry {
    return useRoot().registry;
}

/** The player whose view of the world this subtree renders. */
export function usePlayer(): Player {
    const player = useContext(PlayerContext);
    if (!player) throw new Error("usePlayer() needs a <PlayerScope>");
    return player;
}

/** True while rendering the probe scope that discovers bindings before any player logs in. */
export function useIsProbe(): boolean {
    return useContext(ProbeContext);
}

export function PlayerScope({ player, probe = false, variant, children }: { player: Player; probe?: boolean; variant?: Probe; children?: ReactNode }) {
    return (
        <runic-scope player={player} probe={probe} variant={variant}>
            <ProbeContext.Provider value={probe}>
                <VariantContext.Provider value={variant ?? null}>
                    <PlayerContext.Provider value={player}>
                        <ScopeBoundary player={player} variant={variant}>{children}</ScopeBoundary>
                    </PlayerContext.Provider>
                </VariantContext.Provider>
            </ProbeContext.Provider>
        </runic-scope>
    );
}

/** Isolates one mounted tree: a render error releases that tree's bindings, not the whole root's. */
export class ScopeBoundary extends Component<{ player?: Player; variant?: Probe; children?: ReactNode }, { failed: boolean }> {
    static contextType = RootContext;
    declare context: RunicRoot | null;
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    componentDidCatch(error: unknown) {
        // A variant render that throws (render code reading the stand-in player) only means its players mount the tree.
        if (this.props.variant) {
            this.props.variant.eager = true;
            return;
        }
        const scope = this.props.player ? `player ${this.props.player.id} tree` : "world tree";
        this.context?.services.log.error(
            `[runic] ${scope} failed to render; its bindings are released`,
            describeError(error),
        );
    }
    render() {
        return this.state.failed ? null : this.props.children;
    }
}

/**
 * Re-render when a selected value of the player's state changes. The selector runs
 * against the player's view; in the probe scope it returns `fallback`
 * without touching services, because no real player exists yet.
 */
export function useSelect<T extends string | number | boolean | undefined>(
    select: (player: Player, services: Host) => T,
    fallback: T,
): T {
    const root = useRoot();
    const player = usePlayer();
    const probe = useIsProbe();
    const treeProbe = useProbe(probe);
    const [store, probed] = useMemo(() => {
        // A variant reads the player it was made for, once; the default probe reads the fallback.
        let value = fallback;
        if (treeProbe?.template) {
            try {
                value = select(treeProbe.template, root.services);
            } catch {
                // as below: a throwing selector reads as its fallback
            }
        }
        treeProbe?.selects.push([select as (player: Player, services: Host) => unknown, value, fallback]);
        return [root.store(player), value] as const;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [root, player]);
    return useSyncExternalStore(store.subscribe, () => {
        if (probe) return probed;
        try {
            return select(player, root.services);
        } catch (error) {
            // A selector that throws (a facade missing in a harness, a half-initialised player) must not
            // take the whole scope down; the handler that runs next re-checks the engine state anyway.
            warnOnce(root, select, error);
            return fallback;
        }
    });
}

const warned = new WeakSet<object>();
function warnOnce(root: RunicRoot, select: object, error: unknown): void {
    if (warned.has(select)) return;
    warned.add(select);
    root.services.log.warn("[runic] selector threw; using its fallback", error instanceof Error ? error.message : String(error));
}

export function useVarp(id: number): [number, (value: number) => void] {
    const root = useRoot();
    const player = usePlayer();
    const value = useSelect((p) => p.vars.getVarp(id), 0);
    const set = (next: number) => {
        player.vars.setVarp(id, next);
        root.services.vars.sendVarp(player, id, next);
        root.refresh(player);
    };
    return [value, set];
}

export function useVarbit(id: number): [number, (value: number) => void] {
    const root = useRoot();
    const player = usePlayer();
    const value = useSelect((p) => p.vars.getVarbit(id), 0);
    const set = (next: number) => {
        player.vars.setVarbit(id, next);
        root.services.vars.sendVarbit(player, id, next);
        root.refresh(player);
    };
    return [value, set];
}

/** A `.current` cell over host state; `undefined` deletes the key. */
export interface StateRef<T> {
    current: T;
}

/** A cell over `store[key]`, reading `initial` while the key is unset. Values must be Json-serializable. */
export function stateRef<T>(store: StateStore, key: string, initial: T): StateRef<T> {
    return {
        get current(): T {
            const value = store.get(key);
            return (value === undefined ? initial : value) as T;
        },
        set current(next: T) {
            if (next === undefined) store.delete(key);
            else store.set(key, next as Json);
        },
    };
}

const probeStore: StateStore = { get: () => undefined, set: () => {}, has: () => false, delete: () => false };

/**
 * A `useRef` kept in `world.state` under `key`: it survives a content epoch (a fresh sandbox
 * remounts the tree and reads it back). Values are Json; keep entity ids, not handles.
 */
export function useWorldRef<T>(key: string, initial: T): StateRef<T> {
    const world = useServices().world;
    const probe = useIsProbe();
    markEager(probe);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useMemo(() => stateRef(probe ? probeStore : world.state, key, initial), [world, key, probe]);
}

/** A `useRef` kept in the scope player's `player.state` under `key` (saved; see sessionKey for session keys). */
export function usePlayerRef<T>(key: string, initial: T): StateRef<T> {
    const player = usePlayer();
    const probe = useIsProbe();
    useProbe(probe)?.keys.add(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useMemo(() => stateRef(probe ? probeStore : player.state, key, initial), [player, key, probe]);
}

/** A `useState` kept in `world.state`: setting it re-renders every component reading the key. */
export function useWorldState<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
    const root = useRoot();
    const ref = useWorldRef(key, initial);
    const json = useSyncExternalStore(root.subscribeWorld, () => JSON.stringify(ref.current) ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const value = useMemo(() => ref.current, [json, ref]);
    const set = (next: T | ((prev: T) => T)) => {
        ref.current = typeof next === "function" ? (next as (prev: T) => T)(ref.current) : next;
        root.notifyWorld();
    };
    return [value, set];
}

/** A `useState` kept in the scope player's `player.state`: setting it re-renders their scope. */
export function usePlayerState<T>(key: string, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
    const root = useRoot();
    const player = usePlayer();
    const ref = usePlayerRef(key, initial);
    const store = useMemo(() => root.store(player), [root, player]);
    const json = useSyncExternalStore(store.subscribe, () => JSON.stringify(ref.current) ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const value = useMemo(() => ref.current, [json, ref]);
    const set = (next: T | ((prev: T) => T)) => {
        ref.current = typeof next === "function" ? (next as (prev: T) => T)(ref.current) : next;
        root.refresh(player);
    };
    return [value, set];
}

/**
 * Imperative engine setup for the component's life: providers, trackers, interface hooks,
 * content services. `register` returns the cleanup. Skipped in the probe scope.
 */
export function useEngine(register: () => void | (() => void), deps: readonly unknown[] = []): void {
    const probe = useIsProbe();
    markEager(probe);
    const latest = useRef(register);
    latest.current = register;
    useLayoutEffect(() => {
        if (probe) return;
        const cleanup = latest.current();
        return typeof cleanup === "function" ? cleanup : undefined;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [probe, ...deps]);
}

/** Run on every game tick for the life of the component (world scope; the engine tick has no player). */
export function useTick(handler: (tick: number) => void): void {
  const root = useRoot();
  const probe = useIsProbe();
  markEager(probe);
  const latest = useRef(handler);
  latest.current = handler;
  useLayoutEffect(() => (probe ? undefined : root.onTick(latest)), [root, probe]);
}

/**
 * Subscribe to the game event bus for the life of the component. In a player scope, an event
 * with an explicit `players` audience reaches those scopes once (empty means none).
 * Otherwise singular `player`, `playerId` or legacy `killerPlayerId` fields select a scope.
 */
export function useEvent<E extends GameEventName>(
    event: E,
    handler: (payload: GameEventMap[E] & GameEventAudience) => void,
    priority?: number,
): void {
    const root = useRoot();
    const events = root.services.events;
    const player = useContext(PlayerContext);
    const probe = useIsProbe();
    markEager(probe);
    // Subscribe once per (bus, event); a re-render only swaps the handler the subscription calls.
    const latest = useRef(handler);
    latest.current = handler;
    useLayoutEffect(() => {
        if (probe) return;
        if (player) return root.onPlayerEvent(event, priority, player, latest as { current: (payload: unknown) => void });
        const subscription = events.on(event, (payload) => latest.current(payload), priority);
        return () => subscription.unsubscribe();
    }, [root, events, event, priority, probe, player]);
}

/** A player tree under its `runic-tree` rune, one element shared by every scope. */
function wrap(root: RunicRoot, element: ReactNode): ReactNode {
    const tree = root.tree(element);
    return (tree.wrapped ??= (
        <runic-tree key={(element as { key?: string | null }).key ?? undefined} tree={tree}>
            <TreeContext.Provider value={tree}>{element}</TreeContext.Provider>
        </runic-tree>
    ));
}

/** Renders the probe scope with every player tree, then each player's scope with the trees it mounts. */
function Players({ root }: { root: RunicRoot }) {
    useSyncExternalStore(root.subscribePlayers, root.getPlayersVersion);
    const players = root.getPlayers();
    const trees = root.perPlayer;
    return (
        <>
            {trees.length > 0 && <PlayerScope key="probe" player={root.probePlayer} probe>{trees.map((e) => wrap(root, e))}</PlayerScope>}
            {root.variants.map((variant) => (variant.element ??= (
                <PlayerScope key={`probe${variant.player.id}`} player={variant.player} probe variant={variant}>{wrap(root, variant.tree.element)}</PlayerScope>
            )))}
            {players.map((player) =>
                root.scopeElement(player, (mounted) => (
                    <PlayerScope key={player.id} player={player}>{mounted.map((e) => wrap(root, e))}{root.transientFor(player)}</PlayerScope>
                )),
            )}
        </>
    );
}

export function renderRoot(root: RunicRoot): ReactNode {
    return (
        <RootContext.Provider value={root}>
            {root.world.map((tree) => (
                <ScopeBoundary key={(tree as { key?: string | null }).key ?? undefined}>{tree}</ScopeBoundary>
            ))}
            <Players root={root} />
        </RootContext.Provider>
    );
}
