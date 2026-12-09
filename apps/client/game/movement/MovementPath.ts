import { MovementDirection } from "@runic/kit/Direction";

export interface TileCoord {
    x: number;
    y: number;
}

export interface MovementStep {
    tile: TileCoord;
    direction: MovementDirection;
    run: boolean;
    /**
     * Per-step traversal flag mirroring OSRS `class231` ordinals:
     * 0 = slow (half-speed), 1 = walk, 2 = run (double-speed).
     */
    traversal?: number;
    // Optional synthetic turn-only step used to mirror vanilla per-turn pacing
    turn?: boolean;
}

export class MovementPath {
    readonly from: TileCoord;
    readonly to: TileCoord;
    readonly steps: MovementStep[] = [];
    readonly isTeleport: boolean;

    constructor(from: TileCoord, to: TileCoord, steps: MovementStep[], isTeleport: boolean) {
        this.from = { x: from.x | 0, y: from.y | 0 };
        this.to = { x: to.x | 0, y: to.y | 0 };
        this.steps = steps;
        this.isTeleport = isTeleport;
    }

    get stepCount(): number {
        return this.steps.length;
    }

    get run(): boolean {
        return this.steps.some((step) => step.run);
    }
}

