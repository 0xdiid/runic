import type { HitsplatServerPayload } from "../../network/ServerConnection";
import type { HealthBarEvent, Presenter } from "../presenter/Presenter";

export type HitsplatFlushControllerDeps = {
    getPresenter: () => Presenter;
};

type HealthBarEntry = HealthBarEvent;

/**
 * Buffers hitsplat and health-bar updates until the presenter is ready, then flushes them.
 */
export class HitsplatFlushController {
    private pendingHitsplats: HitsplatServerPayload[] = [];
    private pendingPlayerHealthBars: HealthBarEntry[] = [];
    private pendingNpcHealthBars: HealthBarEntry[] = [];

    constructor(private readonly deps: HitsplatFlushControllerDeps) {}

    queueHitsplat(payload: HitsplatServerPayload): void {
        this.pendingHitsplats.push(payload);
    }

    queuePlayerHealthBar(payload: HealthBarEntry): void {
        this.pendingPlayerHealthBars.push(payload);
    }

    queueNpcHealthBar(entry: HealthBarEntry): void {
        this.pendingNpcHealthBars.push(entry);
    }

    flushPendingHitsplats(): void {
        const presenter = this.deps.getPresenter();
        if (!presenter.ready || this.pendingHitsplats.length === 0) return;
        const pending = this.pendingHitsplats.splice(0, this.pendingHitsplats.length);
        for (const event of pending) {
            try {
                presenter.hitsplat(event);
            } catch (err) {
                console.warn("[OsrsClient] registerHitsplat failed", err);
            }
        }
    }

    flushPendingPlayerHealthBars(): void {
        const presenter = this.deps.getPresenter();
        if (!presenter.ready || this.pendingPlayerHealthBars.length === 0) return;
        const pending = this.pendingPlayerHealthBars.splice(0, this.pendingPlayerHealthBars.length);
        for (const entry of pending) {
            try {
                presenter.playerHealthBar(entry);
            } catch (err) {
                console.warn("[OsrsClient] registerPlayerHealthBarUpdate failed", err);
            }
        }
    }

    flushPendingNpcHealthBars(): void {
        const presenter = this.deps.getPresenter();
        if (!presenter.ready || this.pendingNpcHealthBars.length === 0) return;
        const pending = this.pendingNpcHealthBars.splice(0, this.pendingNpcHealthBars.length);
        for (const entry of pending) {
            try {
                presenter.npcHealthBar(entry);
            } catch (err) {
                console.warn("[OsrsClient] registerNpcHealthBarUpdate failed", err);
            }
        }
    }

    flushAll(): void {
        this.flushPendingHitsplats();
        this.flushPendingPlayerHealthBars();
        this.flushPendingNpcHealthBars();
    }
}
