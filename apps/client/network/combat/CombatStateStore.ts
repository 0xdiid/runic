import type { CombatState } from "@runic/protocol/wire";

type CombatStateListener = (payload: CombatState) => void;

function cloneCombatPayload(payload: CombatState): CombatState {
    return { ...payload, quickPrayers: [...payload.quickPrayers] };
}

/**
 * Dedicated client combat state channel.
 * Subsystem ownership rather than embedding combat state handling inside
 * the global network transport file.
 */
export class CombatStateStore {
    private readonly listeners = new Set<CombatStateListener>();
    private latest: CombatState | undefined;

    ingest(payload: CombatState): void {
        this.latest = payload;
        for (const cb of this.listeners) {
            try {
                cb(cloneCombatPayload(payload));
            } catch (err) {
                console.warn("combat listener error", err);
            }
        }
    }

    subscribe(cb: CombatStateListener): () => void {
        this.listeners.add(cb);
        if (this.latest) {
            try {
                cb(cloneCombatPayload(this.latest));
            } catch (err) {
                console.warn("combat listener error", err);
            }
        }
        return () => this.listeners.delete(cb);
    }

    clearLatest(): void {
        this.latest = undefined;
    }

    getLatest(): CombatState | undefined {
        return this.latest ? cloneCombatPayload(this.latest) : undefined;
    }
}
