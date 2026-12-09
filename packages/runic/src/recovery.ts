import type { Host, Player } from '@runic/kit';
import { useEvent, useServices, useTick } from './scope';

/** Declare in world scope. Retry committed player work on login, content reattachment and simulation ticks.
 * The resolver must be idempotent; transaction/receipt ownership belongs to its
 * declaration. One player's failure does not prevent the remaining recoveries. */
export function usePlayerRecovery(recover: (player: Player, host: Host) => void, intervalTicks = 10): void {
  if (!Number.isSafeInteger(intervalTicks) || intervalTicks < 1) throw new Error('Invalid recovery interval');
  const host = useServices();
  const run = (player: Player) => {
    try { recover(player, host); }
    catch (error) { host.log.error(`Player recovery failed for ${player.id}: ${String(error)}`); }
  };
  useEvent('player:login', ({ player }) => run(player));
  useEvent('player:reattach', ({ player }) => run(player));
  useTick(tick => { if (tick % intervalTicks === 0) for (const player of host.world.players()) run(player); });
}
