/**
 * Feeds the InfluencerTracker (vfx/interactive.ts) from the client's player and NPC ECS stores. Structural types only,
 * so this loads in Node tests and imports nothing from picogl, the DOM or network/. One instance is reused every frame;
 * the NPC callback is created once, so a frame allocates nothing.
 */
import type { InfluencerTracker } from "./interactive";

export type PlayerSource = {
    size(): number;
    getX(i: number): number;
    getY(i: number): number;
    getLevel(i: number): number;
    getWorldViewId?(i: number): number;
};
export type NpcSource = {
    forEachActive(fn: (id: number) => void): void;
    getX(id: number): number;
    getY(id: number): number;
    getMapX(id: number): number;
    getMapY(id: number): number;
    getLevel(id: number): number;
    getWorldViewId?(id: number): number;
};

/** NPC keys sit above any player index. */
export const NPC_KEY_BASE = 1 << 20;

export class ActorGatherer {
    private level = 0;
    private npcs: NpcSource | undefined;

    constructor(private readonly tracker: InfluencerTracker) {}

    private readonly onNpc = (id: number): void => {
        const n = this.npcs!;
        if (n.getWorldViewId && (n.getWorldViewId(id) | 0) !== -1) return;
        if ((n.getLevel(id) | 0) !== this.level) return;
        this.tracker.observe(NPC_KEY_BASE + id, n.getMapX(id) * 64 + n.getX(id) / 128, n.getMapY(id) * 64 + n.getY(id) / 128, this.level);
    };

    /**
     * Observes the controlled player first (so it always has a tracking slot), then every other player and NPC on the same
     * level in the overworld. `controlled` is the controlled player's ECS index.
     */
    gather(players: PlayerSource, npcs: NpcSource, controlled: number): void {
        this.level = players.getLevel(controlled) | 0;
        this.tracker.observe(controlled, players.getX(controlled) / 128, players.getY(controlled) / 128, this.level);
        const count = players.size();
        for (let i = 0; i < count; i++) {
            if (i === controlled) continue;
            if (players.getWorldViewId && (players.getWorldViewId(i) | 0) !== -1) continue;
            if ((players.getLevel(i) | 0) !== this.level) continue;
            this.tracker.observe(i, players.getX(i) / 128, players.getY(i) / 128, this.level);
        }
        this.npcs = npcs;
        npcs.forEachActive(this.onNpc);
        this.npcs = undefined;
    }
}
