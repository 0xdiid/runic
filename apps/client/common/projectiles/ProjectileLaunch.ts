export type ProjectileActorRef =
    | {
          kind: "player";
          serverId: number;
      }
    | {
          kind: "npc";
          serverId: number;
      };

export interface ProjectileEndpoint {
    tileX: number;
    tileY: number;
    plane: number;
    actor?: ProjectileActorRef;
}

export interface ProjectileLaunch {
    /** Captured server world for recipient selection; omitted launches are top-level. */
    worldViewId?: number;
    /** Private NPC ownership captured at launch; omitted launches are public. */
    ownerPlayerId?: number;
    projectileId: number;
    source: ProjectileEndpoint;
    target: ProjectileEndpoint;
    sourceHeight: number;
    endHeight: number;
    slope: number;
    startPos: number;
    startCycleOffset: number;
    endCycleOffset: number;
}
