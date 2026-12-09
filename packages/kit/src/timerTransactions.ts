import type { Player } from './player';
import type { TimerName } from './constants';
import { prepareSnapshotChange } from './stateTransactions';
import { undoAll } from './transaction';

/** Prepare a timer write or removal in the same synchronous unit as its reward.
 * Tick advancement must not occur between preparation and commit/rollback. */
export function preparePlayerTimer(player: Player, timer: TimerName, ticks: number | null) {
    if (ticks !== null && (!Number.isSafeInteger(ticks) || ticks < 0)) throw new Error('Invalid timer duration');
    return prepareSnapshotChange(() => player.timers.remaining(timer) ?? null, value => {
        if (value === null) player.timers.remove(timer);
        else player.timers.set(timer, value);
    }, ticks);
}

/** A simulation timer write. Omit ticks to remove; zero remains an existing timer. */
export interface TimerWrite {
    player?: Player;
    timer: TimerName;
    ticks?: number;
}

/** Compose declared timers using the same verified participant as individual timer adapters. */
export function prepareTimerChanges(player: Player, writes: readonly TimerWrite[]) {
    const seen = new Map<number, Set<string>>();
    const participants = writes.map(edit => {
        const target = edit.player ?? player;
        const keys = seen.get(target.id) ?? new Set<string>();
        if (!edit.timer) throw new Error('Invalid timer declaration');
        if (keys.has(edit.timer)) throw new Error('Duplicate timer declaration');
        keys.add(edit.timer); seen.set(target.id, keys);
        return preparePlayerTimer(target, edit.timer, edit.ticks ?? null);
    });
    let attempted = 0;
    return {
        commit() {
            if (attempted) throw new Error('Timer transaction already attempted');
            for (const participant of participants) { attempted++; participant.commit(); }
        },
        rollback() {
            const failures = undoAll(participants.slice(0, attempted).reverse().map(participant => () => participant.rollback()));
            if (failures.length) throw new Error(`Timer rollback failed: ${failures.map(String).join('; ')}`);
            attempted = 0;
        },
    };
}
