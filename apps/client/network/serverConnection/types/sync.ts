import type { Payload } from "./messages";

/** The rebuild messages with the map squares their template chunks read. */
export type RebuildRegionPayload = Payload<"rebuild_region"> & { mapRegions: number[] };
export type RebuildNormalPayload = Payload<"rebuild_normal">;
export type RebuildWorldEntityPayload = Payload<"rebuild_worldentity"> & { mapRegions: number[] };
export type WorldEntityInfoPayload = Payload<"worldentity_info">;

export type SkillsUpdateEvent = {
    kind: "snapshot" | "delta";
    totalLevel: number;
    combatLevel: number;
    skills: import("./messages").SkillEntryMessage[];
};
