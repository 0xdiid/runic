/** Presentation motion for a player using a cached NPC body. Missing directions
 * reuse that body's walk/idle, never a humanoid skeleton's movement sequence. */
export function npcPlayerMotion(seq: Partial<Record<string, number>>) {
    const valid = (n: number | undefined) => Number.isSafeInteger(n) && n! >= 0 ? n! : -1;
    const idle = valid(seq.idle), walk = valid(seq.walk);
    const fallback = (n: number | undefined, other: number) => valid(n) >= 0 ? valid(n) : other;
    const run = fallback(seq.run, walk), crawl = fallback(seq.crawl, walk);
    return { idle, walk, run, crawl,
        walkBack: fallback(seq.walkBack, walk), walkLeft: fallback(seq.walkLeft, walk), walkRight: fallback(seq.walkRight, walk),
        runBack: fallback(seq.runBack, run), runLeft: fallback(seq.runLeft, run), runRight: fallback(seq.runRight, run),
        crawlBack: fallback(seq.crawlBack, crawl), crawlLeft: fallback(seq.crawlLeft, crawl), crawlRight: fallback(seq.crawlRight, crawl),
        turnLeft: fallback(seq.turnLeft, idle), turnRight: fallback(seq.turnRight, idle),
    };
}
