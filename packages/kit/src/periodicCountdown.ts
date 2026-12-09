/** Advance an indefinite countdown without adding timestamps or multiplying large
 * pulse counts. Units and policy belong to the caller. Exact boundaries reset
 * to a full interval; zero elapsed time never emits a pulse. */
export function periodicCountdown(remaining: number, elapsed: number, interval: number) {
    if (![remaining, elapsed, interval].every(Number.isSafeInteger) || interval < 1 || elapsed < 0 || remaining < 1 || remaining > interval)
        throw Error('Invalid periodic countdown');
    if (elapsed < remaining) return { pulses: 0, remaining: remaining - elapsed };
    const afterFirst = elapsed - remaining;
    return { pulses: 1 + Math.floor(afterFirst / interval), remaining: interval - afterFirst % interval };
}
