import { random, randomInt } from "./runtime";

/** Select one row with exact integer weights using one host RNG draw. Invalid
 * distributions refuse before consuming RNG; zero-weight rows never win. */
export function weightedChoice<T>(entries: readonly T[], weight: (entry: T) => number,
    draw: (bound: number) => number = randomInt): T {
    const rows = entries.map(entry => ({ entry, weight: weight(entry) }));
    let total = 0;
    for (const row of rows) {
        if (!Number.isSafeInteger(row.weight) || row.weight < 0 || total + row.weight > 4294967296)
            throw Error("Invalid integer weight distribution");
        total += row.weight;
    }
    if (total < 1) throw Error("Empty integer weight distribution");
    let roll = draw(total);
    if (!Number.isSafeInteger(roll) || roll < 0 || roll >= total) throw Error("Invalid weighted draw");
    for (const row of rows) {
        if (roll < row.weight) return row.entry;
        roll -= row.weight;
    }
    throw Error("Invalid integer weight distribution");
}

/** Check ordered independent probabilities and return the first passing row.
 * Unlike weightedChoice, every row can fail. Validate before consuming RNG. */
export function cascadeChoice<T>(entries: readonly T[], chance: (entry: T) => number,
    draw: () => number = random): T | undefined {
    const rows = entries.map(entry => ({entry, chance: chance(entry)}));
    if (rows.some(row => !Number.isFinite(row.chance) || row.chance < 0 || row.chance > 1))
        throw Error("Invalid cascade probability");
    for (const row of rows) {
        const roll = draw();
        if (!Number.isFinite(roll) || roll < 0 || roll >= 1) throw Error("Invalid cascade draw");
        if (roll < row.chance) return row.entry;
    }
    return undefined;
}
