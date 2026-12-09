import type { SkillsServerPayload } from "../types";
import type { SkillsUpdateEvent } from "../types/sync";
import { notify, state } from "../state";
import { SKILLS_MIN_ZERO } from "../../../common/gamemode/ClientIds";
import type { SkillEntryMessage } from "../types";

export function emitSkills(payload: SkillsServerPayload): void {
    if (!state.lastSkillsState || payload.kind === "snapshot") {
        state.lastSkillsState = {
            totalLevel: Number(payload.totalLevel) || 0,
            combatLevel: Number(payload.combatLevel) || 0,
            byId: new Map(),
        };
    } else {
        state.lastSkillsState.totalLevel = Number(payload.totalLevel) || 0;
        state.lastSkillsState.combatLevel = Number(payload.combatLevel) || 0;
    }

    const changed: import("../types").SkillEntryMessage[] = [];
    for (const raw of payload.skills || []) {
        const entry = floorLevels(raw);
        state.lastSkillsState.byId.set(entry.id, entry);
        changed.push({ ...entry });
    }

    const event: SkillsUpdateEvent = {
        kind: payload.kind,
        totalLevel: state.lastSkillsState.totalLevel,
        combatLevel: state.lastSkillsState.combatLevel,
        skills:
            payload.kind === "snapshot"
                ? Array.from(state.lastSkillsState.byId.values()).map((entry) => ({ ...entry }))
                : changed,
    };

    notify(state.skillsListeners, "skills", event);
}

export function emitPlayerSync(frame: import("../../../game/sync/PlayerSyncTypes").PlayerSyncFrame): void {
    notify(state.playerSyncListeners, "player sync", frame);
}

/** The skill with the level floors the stats interface shows (1, or 0 for the skills that floor at 0). */
function floorLevels(raw: SkillEntryMessage): SkillEntryMessage {
    const id = Number(raw?.id) | 0;
    const xp = Math.max(0, Number(raw?.xp) || 0);
    const baseLevel = Math.max(1, Number(raw?.baseLevel) || 1);
    const virtualLevel = Math.max(baseLevel, Number(raw?.virtualLevel) || baseLevel);
    const boost = Number.isFinite(raw?.boost) ? Number(raw.boost) : 0;
    const minCurrent = SKILLS_MIN_ZERO.has(id) ? 0 : 1;
    const fallbackCurrent = baseLevel + boost;
    const rawCurrent = Number(raw?.currentLevel);
    const currentLevel = Math.max(
        minCurrent,
        Number.isFinite(rawCurrent) ? (rawCurrent as number) : fallbackCurrent,
    );
    return {
        id,
        xp,
        baseLevel,
        virtualLevel,
        boost,
        currentLevel,
    };
}
