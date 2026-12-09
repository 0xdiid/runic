import { useMemo } from 'react';
import type { Json } from '@runic/kit';
import { actionSequence, type ActionSequenceDefinition } from '@runic/kit/actionSequence';
import { useEngine, useEvent, useServices, useTick } from './scope';

/** World-scope lifecycle for a stable sequence declaration. Changing declaration
 * identity cancels the old instance; hoist or memoize it to preserve active phases. */
export function useActionSequence<T extends Json>(definition: ActionSequenceDefinition<T>) {
  const host = useServices();
  const sequence = useMemo(() => actionSequence(definition), [definition]);
  const recover = () => { for (const player of host.world.players()) sequence.recover(player, host); };
  useTick(() => { recover(); sequence.sweep(); });
  useEvent('player:login', ({ player }) => sequence.recover(player, host));
  useEvent('player:reattach', ({ player }) => sequence.recover(player, host));
  useEvent('player:logout', ({ playerId }) => sequence.forget(playerId));
  useEngine(() => { recover(); return () => sequence.dispose(); }, [sequence, host]);
  return sequence;
}
