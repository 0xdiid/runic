import { useEffect, useRef } from "react";
import { commitStates, prepareState, prepareSnapshotChange } from "@runic/kit/stateTransactions";
import { composeProductionTransactions, productionGuard, type ProductionTransaction } from "@runic/kit/production";
import { deepEqual } from "@runic/kit/runtime";
import type { Host, Json, Player } from "@runic/kit";
import { useEvent, useServices, useTick } from "./scope";

/** What survives a save: ticks left and, for pulsing effects, ticks until the next pulse. */
export interface EffectClock {
  remaining: number;
  untilPulse?: number;
}

interface Stored extends EffectClock {
  combat: number;
  teleport: number;
}

export type EffectEnd = "expired" | "cleared";

export interface TimedEffectOptions {
  /** player.state key, which is also the save key. */
  key: string;
  duration: number;
  /** Client countdown: the varbit gets ceil(remaining / unit), sent only when it changes. */
  varbit?: { id: number; unit: number };
  /** Pulse every N ticks; the clock then tracks ticks until the next pulse. */
  interval?: number;
  /** Teleporting ends the effect as death does. */
  clearOnTeleport?: boolean;
  /** Runs when the effect ends for any reason other than being replaced. */
  onEnd?: (
    player: Player,
    services: Host,
    reason: EffectEnd,
  ) => void;
  /** Save format; defaults to the clock object. */
  encode?: (clock: EffectClock) => unknown;
  decode?: (saved: unknown) => EffectClock | undefined;
}

export interface TimedEffect {
  readonly options: TimedEffectOptions;
  /** The live clock, or undefined once it has ended (death, teleport if configured, zero hitpoints). */
  read(player: Player): EffectClock | undefined;
  remaining(player: Player): number;
  clear(player: Player, services: Host): void;
  serialize(player: Player): Record<string, unknown>;
  restore(player: Player, data: Record<string, unknown>): void;
  sync(
    player: Player,
    services: Host,
    remaining: number,
    force?: boolean,
  ): void;
}

/** A reversible clock/countdown replacement shared by startup, pulses and clearing. */
function prepareClock(effect: TimedEffect, p: Player, next: Stored | undefined, expected = p.state.get(effect.options.key)) {
  const { key, varbit } = effect.options;
  const value = Math.ceil((next?.remaining ?? 0) / (varbit?.unit ?? 1));
  return composeProductionTransactions(
    prepareState(p.state, { [key]: next as unknown as Json | undefined }, { [key]: expected }),
    varbit ? prepareSnapshotChange(() => p.vars.getVarbit(varbit.id), n => p.vars.setVarbit(varbit.id, n), value) : undefined,
    productionGuard(() => true, () => deepEqual(p.state.get(key), next) && (!varbit || p.vars.getVarbit(varbit.id) === value)),
  );
}

/**
 * A per-player countdown kept in `player.state`, so it serializes with the player and
 * is readable from anywhere. Death (combat.generation), zero hitpoints and optionally a teleport
 * end it. `useTimedEffect` advances it in a component; the definition's functions work outside one.
 */
export function defineTimedEffect(options: TimedEffectOptions): TimedEffect {
  const { key, duration, interval } = options;
  if (!key || !Number.isSafeInteger(duration) || duration < 1 || interval !== undefined && (!Number.isSafeInteger(interval) || interval < 1) ||
      options.varbit && (!Number.isSafeInteger(options.varbit.id) || options.varbit.id < 0 || !Number.isSafeInteger(options.varbit.unit) || options.varbit.unit < 1))
    throw Error('Invalid timed effect definition');
  const valid = (
    clock: Partial<EffectClock> | undefined,
  ): clock is EffectClock =>
    !!clock &&
    Number.isInteger(clock.remaining) &&
    clock.remaining! >= 1 &&
    clock.remaining! <= duration &&
    (interval === undefined ||
      (Number.isInteger(clock.untilPulse) &&
        clock.untilPulse! >= 1 &&
        clock.untilPulse! <= interval));
  const decode =
    options.decode ??
    ((saved: unknown) => {
      const clock = saved as EffectClock | undefined;
      return valid(clock)
        ? {
            remaining: clock.remaining,
            ...(interval ? { untilPulse: clock.untilPulse } : {}),
          }
        : undefined;
    });
  const encode = options.encode ?? ((clock: EffectClock) => clock);

  const effect: TimedEffect = {
    options,
    read(player) {
      const stored = player.state.get(key) as unknown as Stored | undefined;
      if (!valid(stored) || stored.combat !== player.combat.generation)
        return undefined;
      if (
        options.clearOnTeleport &&
        stored.teleport !== player.movement.teleportGeneration
      )
        return undefined;
      if (player.skills.hitpoints() <= 0) return undefined;
      return stored;
    },
    remaining(player) {
      return effect.read(player)?.remaining ?? 0;
    },
    clear(player, services) {
      const active = player.state.has(key);
      const before = options.varbit ? player.vars.getVarbit(options.varbit.id) : undefined;
      if (!commitStates([prepareClock(effect, player, undefined)])) throw Error('Timed effect clear rejected');
      if (options.varbit && before !== 0) services.vars.queueVarbit(player.id, options.varbit.id, 0);
      if (active) options.onEnd?.(player, services, "cleared");
    },
    serialize(player) {
      const clock = effect.read(player);
      if (!clock) return {};
      const saved: EffectClock = { remaining: clock.remaining };
      if (interval) saved.untilPulse = clock.untilPulse;
      return { [key]: encode(saved) };
    },
    restore(player, data) {
      const clock = decode(data[key]);
      if (clock && valid(clock)) install(player, clock);
      else player.state.delete(key);
    },
    sync(player, services, remaining, force = false) {
      if (!options.varbit) return;
      const value = Math.ceil(remaining / options.varbit.unit);
      if (force || player.vars.getVarbit(options.varbit.id) !== value) {
        player.vars.setVarbit(options.varbit.id, value);
        services.vars.queueVarbit(player.id, options.varbit.id, value);
      }
    },
  };

  const install = (player: Player, clock: EffectClock) =>
    player.state.set(key, {
      ...clock,
      combat: player.combat.generation,
      teleport: player.movement.teleportGeneration,
    } satisfies Stored as unknown as Json);
  return effect;
}

export interface TimedEffectHandlers {
  /** Prepare reversible pulse effects; commit them with the clock and countdown.
   * A rejection leaves the previous cursor available for retry. */
  preparePulse?: (player: Player, tick: number, pulses: number, clock: EffectClock) => ProductionTransaction;
  /** Pulses due this advance: more than one when the clock jumped several intervals. */
  onPulse?: (
    player: Player,
    tick: number,
    pulses: number,
    clock: EffectClock,
  ) => void;
}

export interface TimedEffectControls {
  /** (Re)start at full duration, or at the given clock, from `tick`. */
  start(player: Player, tick: number, clock?: Partial<EffectClock>): void;
  /** Compose startup with inventory, costs or other prepared state. Invoke
   * afterCommit only after the enclosing transaction succeeds. */
  prepareStart(player: Player, tick: number, clock?: Partial<EffectClock>): ProductionTransaction;
  /** Whether this component is advancing the player's clock. */
  tracking(player: Player): boolean;
  /** Bring the player's clock up to `tick` now, as the tick handler would (a no-op if already there). */
  advance(player: Player, tick: number): void;
}

/**
 * Advance an effect for every player who has it: elapsed ticks since the last advance (a
 * repeated tick is a no-op, a jump catches up), the client countdown, pulses and the end.
 * Offline time does not count: a login resumes the clock from the current tick.
 */
export function useTimedEffect(
  effect: TimedEffect,
  handlers: TimedEffectHandlers = {},
): TimedEffectControls {
  const services = useServices();
  const tracked = useRef(
    new Map<number, { player: Player; session: string; last: number }>(),
  ).current;
  const latest = useRef(handlers);
  latest.current = handlers;
  const { key, duration, interval } = effect.options;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; tracked.clear(); };
  }, []);
  const identity = (p: Player) => [p.sessionIdentity, p.combat.generation, p.movement.teleportGeneration];
  const guard = (p: Player) => {
    const observed = identity(p);
    return productionGuard(() => mounted.current && services.world.player(p.id) === p && p.skills.hitpoints() > 0 &&
      identity(p).every((value, i) => value === observed[i]));
  };
  const publish = (p: Player, remaining: number, before: number | undefined) => {
    const bit = effect.options.varbit;
    if (bit && before !== p.vars.getVarbit(bit.id)) services.vars.queueVarbit(p.id, bit.id, Math.ceil(remaining / bit.unit));
  };
  const prepareStart = (player: Player, tick: number, clock: Partial<EffectClock> = {}): ProductionTransaction => {
    const next: Stored = { remaining: clock.remaining ?? duration, combat: player.combat.generation, teleport: player.movement.teleportGeneration };
    if (interval) next.untilPulse = clock.untilPulse ?? interval;
    if (!Number.isSafeInteger(tick) || tick < 0 || !Number.isSafeInteger(next.remaining) || next.remaining < 1 || next.remaining > duration ||
        interval && (!Number.isSafeInteger(next.untilPulse) || next.untilPulse! < 1 || next.untilPulse! > interval)) throw Error('Invalid effect startup');
    const before = effect.options.varbit ? player.vars.getVarbit(effect.options.varbit.id) : undefined;
    return composeProductionTransactions(guard(player), prepareClock(effect, player, next), guard(player), {
      commit() {}, rollback() {}, afterCommit() {
        tracked.set(player.id, { player, session: player.sessionIdentity, last: tick });
        publish(player, next.remaining, before);
      },
    });
  };

  const attach = ({ player }: { player: Player }) => {
    const clock = effect.read(player);
    effect.sync(player, services, clock?.remaining ?? 0, true);
    // A retained session keeps its clock across a reconnect.
    const prior = tracked.get(player.id);
    if (!clock) tracked.delete(player.id);
    else if (!prior || prior.player !== player || prior.session !== player.sessionIdentity)
      tracked.set(player.id, { player, session: player.sessionIdentity, last: services.world.tick() });
  };
  useEvent("player:login", attach);
  useEvent("player:reattach", attach);
  useEvent("player:logout", ({ playerId }) => {
    tracked.delete(playerId);
  });
  const advance = (id: number, tick: number) => {
    const entry = tracked.get(id);
    if (!entry) return;
    const { player } = entry;
    // Connection IDs may be reused; never mutate or notify through a retired actor.
    if (services.world.player(id) !== player) { tracked.delete(id); return; }
    const stored = effect.read(player);
    if (!stored) {
      effect.clear(player, services);
      tracked.delete(id);
      return;
    }
    if (!Number.isSafeInteger(tick) || tick < 0) throw Error('Invalid effect tick');
    const clock = { ...stored };
    const beforeGuard = guard(player), afterGuard = guard(player);
    const elapsed = Math.min(clock.remaining, tick - entry.last);
    if (elapsed <= 0) return;
    let pulses = 0;
    if (interval) {
      const until = clock.untilPulse!;
      if (elapsed >= until)
        pulses = 1 + Math.floor((elapsed - until) / interval);
      clock.untilPulse =
        ((((until - elapsed - 1) % interval) + interval) % interval) + 1;
    }
    clock.remaining -= elapsed;
    const before = effect.options.varbit ? player.vars.getVarbit(effect.options.varbit.id) : undefined;
    const pulse = pulses ? latest.current.preparePulse?.(player, tick, pulses, { ...clock }) : undefined;
    pulse?.validate?.();
    if (!commitStates([beforeGuard, ...(pulse ? [pulse] : []), prepareClock(effect, player, clock.remaining > 0 ? clock as Stored : undefined, stored as unknown as Json), afterGuard]))
      throw Error('Timed effect advance rejected');
    entry.last = tick;
    if (clock.remaining <= 0) tracked.delete(id);
    publish(player, clock.remaining, before);
    pulse?.afterCommit?.();
    if (pulses) latest.current.onPulse?.(player, tick, pulses, clock);
    if (clock.remaining <= 0) effect.options.onEnd?.(player, services, "expired");
  };
  useTick((tick) => {
    for (const id of tracked.keys()) {
      try { advance(id, tick); } catch (error) { services.log.error("[runic] Timed effect", key, id, String(error)); }
    }
  });

  return {
    start(player, tick, clock = {}) {
      const plan = prepareStart(player, tick, clock);
      if (!commitStates([plan])) throw Error('Timed effect startup rejected');
      plan.afterCommit?.();
    },
    prepareStart,
    tracking(player) {
      return tracked.get(player.id)?.player === player;
    },
    advance(player, tick) {
      if (tracked.get(player.id)?.player === player) advance(player.id, tick);
    },
  };
}
