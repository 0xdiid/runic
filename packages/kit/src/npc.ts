// The Npc view, over the NPC's instance id. Host calls are "npc.<group>.<member>" with the id first.

import type { Player } from "./player";
import type { Shape } from "./shape";
import type { HitpointsResult, NpcFollowerInfo, NpcMovementPolicy, Tile, WorldTile } from "./types";
import type { Json } from "./wire";

export type NpcCombatStat = "attack" | "strength" | "defence" | "magic" | "ranged" | (string & {});

export interface Npc {
    /** Instance id; local. */
    readonly id: number;
    /** hot. NPC type (cache id). */
    readonly typeId: number;
    /** Named content slot, unique within its world view and owner. */
    readonly sourceKey: string | undefined;
    /** Tick this actor instance was created; replacements start a new clock.
     * Zero for initial/legacy actors without creation metadata. */
    readonly createdTick: number;
    /** Opaque world-local life/scope identity. Stable across live movement resets
     * and checkpoints; changes on respawn, replacement or companion scene changes.
     * Read freshly when checking a retained NPC reference. */
    readonly lifetimeToken: string;
    readonly name: string | undefined;
    readonly size: number;
    /** Bumps when the NPC's interaction is reset; compare to detect interruption. */
    readonly interactionGeneration: number;
    /** hot */ readonly ownerPlayerId: number | undefined;
    readonly position: NpcPosition;
    readonly spawn: NpcSpawnPoint;
    readonly hp: NpcHitpoints;
    readonly combat: NpcCombat;
    readonly movement: NpcMovement;
    readonly follower: NpcFollower;
}

export interface NpcPosition {
    /** hot */ readonly x: number;
    /** hot */ readonly y: number;
    /** hot */ readonly level: number;
    /** hot */ readonly worldViewId: number;
    tile(): WorldTile;
}

export interface NpcSpawnPoint {
    readonly x: number;
    readonly y: number;
    readonly level: number;
    readonly wanderRadius: number;
}

export interface NpcHitpoints {
    current(): number;
    max(): number;
    damage(amount: number): HitpointsResult;
    heal(amount: number): HitpointsResult;
}

export interface NpcCombat {
    readonly species: string[];
    readonly isDying: boolean;
    isDead(currentTick: number): boolean;
    isInCombat(currentTick: number): boolean;
    engage(player: Player | number, currentTick: number, playerTile?: { tileX: number; tileY: number }): void;
    targetPlayerId(): number | undefined;
    /** Live level and the type-authored base, independent of equipment or target. */
    stat(stat: NpcCombatStat): { current: number; base: number };
    drainStat(stat: NpcCombatStat, amount: number, minimumLevel?: number): number;
    attribute(name: string): Json | undefined;
}

export interface NpcMovement {
    readonly policy: NpcMovementPolicy;
    setPath(steps: Tile[], run: boolean): void;
    forceStep(x: number, y: number): boolean;
    /** Queue one authored walk step through clipping and movement holds. Both
     * footprints must have loaded scene geometry on acceptance and delivery.
     * Integer adjacent coordinates only; teleport cancels the pending step.
     * Preserves the recovery anchor; use relocation for permanent placement. */
    scriptedStep(x: number, y: number): boolean;
    teleport(x: number, y: number, level?: number): void;
    isBeyondRetreatInteractionRange(x: number, y: number): boolean;
}

export interface NpcFollower {
    state(): NpcFollowerInfo | undefined;
    isPlayerFollower(): boolean;
}

export const NpcShape = {
    id: "local",
    typeId: "hot-get",
    sourceKey: "hot-get",
    createdTick: "hot-get",
    lifetimeToken: "get",
    name: "get",
    size: "get",
    interactionGeneration: "get",
    ownerPlayerId: "hot-get",
    position: { x: "hot-get", y: "hot-get", level: "hot-get", worldViewId: "hot-get", tile: "hot" },
    spawn: { x: "get", y: "get", level: "get", wanderRadius: "hot-get" },
    hp: { current: "call", max: "call", damage: "call", heal: "call" },
    combat: {
        species: "get", isDying: "get", isDead: "call", isInCombat: "call", engage: "call", targetPlayerId: "call",
        stat: "call", drainStat: "call", attribute: "call",
    },
    movement: { policy: "hot-get", setPath: "call", forceStep: "call", scriptedStep: "call", teleport: "call", isBeyondRetreatInteractionRange: "call" },
    follower: { state: "call", isPlayerFollower: "call" },
} as const satisfies Shape<Npc>;
