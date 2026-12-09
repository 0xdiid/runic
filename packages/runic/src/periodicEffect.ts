import { periodicCountdown } from '@runic/kit/periodicCountdown';
import { lostReply } from '@runic/kit/transaction';
import { deepEqual, type Player } from "@runic/kit";
import { useRef } from "react";
import { useEvent, useServices, useTick } from "./scope";

export interface PeriodicEffectOptions {
  /** Exclusive player.state key; change it when the stored clock's meaning changes. */
  key: string;
  interval: number;
  eligible(player: Player): boolean;
  /** Clock commits before delivery. Exceptions do not replay this callback;
   * effects requiring durable delivery need their own idempotent receipt. */
  onPulse(player: Player, tick: number, pulses: number): void;
}

type Clock = { interval: number; remaining: number; updatedAt: number; session: string };
export interface PeriodicEffectControls {
  advance(player: Player, tick: number): void;
  remaining(player: Player): number | undefined;
  clear(player: Player): void;
}

/** Indefinite simulation-tick pulses while eligible. Leaving clears the phase;
 * full logout pauses offline time, while a content reattachment preserves saved tick
 * history. No combat, teleport, region or equipment policy is built in. */
export function usePeriodicEffect(options: PeriodicEffectOptions): PeriodicEffectControls {
  if (!options.key || options.key.length > 256 || !Number.isSafeInteger(options.interval) || options.interval < 1)
    throw Error("Invalid periodic effect options");
  const host = useServices(), latest = useRef(options);
  // Session strings are world-scoped, so persisted equality alone cannot prove
  // that a returning avatar was retained by this runtime/world.
  const attached = useRef(new Map<number, string>()).current;
  latest.current = options;
  const read = (player: Player): Clock | undefined => {
    const value = player.state.get(options.key) as Partial<Clock> | undefined;
    return value && value.interval === options.interval && Number.isSafeInteger(value.remaining) &&
      Number(value.remaining) >= 1 && Number(value.remaining) <= options.interval &&
      Number.isSafeInteger(value.updatedAt) && Number(value.updatedAt) >= 0 &&
      typeof value.session === "string" && value.session.length > 0 ? value as Clock : undefined;
  };
  const write = (player: Player, clock: Clock) => {
    lostReply(() => player.state.set(options.key, clock));
    if (!deepEqual(player.state.get(options.key), clock)) throw Error("Periodic effect clock not confirmed");
  };
  const clear = (player: Player) => {
    lostReply(() => player.state.delete(options.key));
    if (player.state.has(options.key)) throw Error("Periodic effect removal not confirmed");
  };
  const advance = (player: Player, tick: number) => {
    if (!Number.isSafeInteger(tick) || tick < 0) throw Error("Invalid periodic effect tick");
    if (!latest.current.eligible(player)) {
      attached.delete(player.id);
      if (player.state.has(options.key)) clear(player);
      return;
    }
    attached.set(player.id, player.sessionIdentity);
    const clock = read(player);
    if (!clock || tick < clock.updatedAt || clock.session !== player.sessionIdentity) {
      write(player, { interval: options.interval, remaining: clock?.remaining ?? options.interval, updatedAt: tick, session: player.sessionIdentity });
      return;
    }
    const elapsed = tick - clock.updatedAt;
    if (elapsed === 0) return;
    const {pulses, remaining} = periodicCountdown(clock.remaining, elapsed, options.interval);
    write(player, { interval: options.interval, remaining, updatedAt: tick, session: player.sessionIdentity });
    if (pulses) latest.current.onPulse(player, tick, pulses);
  };
  useEvent("player:login", ({player}) => {
    if (!latest.current.eligible(player)) { attached.delete(player.id); if (player.state.has(options.key)) clear(player); return; }
    const clock = read(player);
    // A transport reconnect can reuse a still-simulating avatar/session. Only
    // a new world session pauses the saved phase across actual offline time.
    if (clock && (clock.session !== player.sessionIdentity || attached.get(player.id) !== player.sessionIdentity))
      write(player, {...clock, updatedAt: host.world.tick(), session: player.sessionIdentity});
    attached.set(player.id, player.sessionIdentity);
  });
  useEvent("player:reattach", ({player}) => { attached.set(player.id, player.sessionIdentity); });
  useEvent("player:logout", ({playerId}) => { attached.delete(playerId); });
  // Reattachment needs no reset: the persisted tick belongs to this world epoch.
  useTick(tick => {
    for (const player of host.world.players({includeDisconnected:true})) {
      try { advance(player, tick); }
      catch (error) { host.log.error("[runic] periodic effect", options.key, player.id, String(error)); }
    }
  });
  return {advance, remaining: player => read(player)?.remaining, clear};
}
