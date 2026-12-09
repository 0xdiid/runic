/**
 * Auto quality tier (docs/RENDERER-VFX-AUDIT.md section 6, Phase 7): picks the live VFX tier from measured frame
 * time. Pure and clock-free (the caller passes timestamps), so the whole state machine is unit-tested in Node.
 *
 * Policy, all of it in AUTO_PRESET below (data, not scattered literals):
 *  - start at a tier chosen from cheap capability signals only (`startTierFor`), never above the ceiling and never
 *    keyed on any GPU brand or renderer string;
 *  - step DOWN one tier when the p95 of the last `downWindowMs` exceeds the budget and the median is above
 *    `downMedianFactor` x budget (sustained, not a hitch);
 *  - step UP one tier when the p95 of the last `upWindowMs` is under `upMargin` x budget, with full window coverage;
 *  - never above `ceiling`, never below `floor` (auto never turns fx off: an explicit Off does that);
 *  - at most one change per `minDwellMs`; the window is emptied on every change, so the next decision is measured at
 *    the new tier only;
 *  - regret backoff: a step down soon after a step up doubles the up window (capped), so a tier the GPU cannot
 *    sustain stops being retried every cycle; a long quiet spell resets it.
 *
 * The budget is a fraction of the display refresh interval (clamped), because the useful question is whether the GPU
 * leaves headroom inside a refresh, not an absolute number. When no GPU timer exists the caller feeds CPU frame
 * deltas instead (`source: "cpu"`): a delta is capped by the refresh rate, so it can only show a missed refresh, and
 * the thresholds are then multiples of the refresh interval (`cpu`), with a longer up window.
 */
import type { FxQuality } from "./config";

export type AutoTierName = Exclude<FxQuality, "off">;
export const AUTO_TIERS: readonly AutoTierName[] = ["low", "medium", "high"];

export type AutoSource = "gpu" | "cpu";

export const AUTO_PRESET = {
    /** Where a page with no better signal starts. */
    startTier: "medium" as AutoTierName,
    /** Lowest tier auto will pick. */
    floor: "low" as AutoTierName,
    /** GPU budget = refresh interval x budgetFraction, clamped to [minBudgetMs, maxBudgetMs] (12 ms at 60 Hz). */
    budgetFraction: 0.72,
    minBudgetMs: 8,
    maxBudgetMs: 14,
    refreshHz: 60,
    /** p95 over this window above the budget steps down. */
    downWindowMs: 3000,
    /** p95 over this window below budget x upMargin steps up. */
    upWindowMs: 12000,
    upMargin: 0.65,
    /** A step down also needs the MEDIAN over the down window above budget x this, so a one-second hitch (a map load) cannot trip it, only sustained load. */
    downMedianFactor: 0.8,
    /** Minimum time between two tier changes. */
    minDwellMs: 10000,
    /** Samples a window needs before it may decide. Down needs few: under heavy load frames (and so timer results) are rare, exactly when a step down is due; up needs many. */
    minSamplesDown: 8,
    minSamplesUp: 40,
    /** A step down within this long of a step up doubles the up window, to at most `maxUpWindowFactor` x. */
    regretMs: 60000,
    maxUpWindowFactor: 8,
    /** No change for this long forgets the backoff. */
    calmResetMs: 180000,
    /** CPU fallback: thresholds are multiples of the refresh interval. */
    cpu: { downFactor: 1.3, upFactor: 1.08, upWindowMs: 30000 },
    /** Capability signals for the start tier (no vendor strings). */
    start: { lowMaxTextureSize: 8192, lowPixels: 8_300_000 },
    /** Decisions are evaluated at most this often. */
    evalEveryMs: 250,
} as const;

export type AutoOptions = {
    ceiling?: AutoTierName;
    floor?: AutoTierName;
    start?: AutoTierName;
    preset?: typeof AUTO_PRESET;
};

const rank = (t: AutoTierName) => AUTO_TIERS.indexOf(t);

/** Cheap capability signals for the first tier. Never `high`: that has to be earned by measured headroom. */
export function startTierFor(
    signals: { maxTextureSize?: number; canvasPixels?: number },
    ceiling: AutoTierName = "high",
    preset: typeof AUTO_PRESET = AUTO_PRESET,
): AutoTierName {
    let t: AutoTierName = preset.startTier;
    if ((signals.maxTextureSize ?? Infinity) < preset.start.lowMaxTextureSize) t = "low";
    if ((signals.canvasPixels ?? 0) > preset.start.lowPixels) t = "low";
    return rank(t) > rank(ceiling) ? ceiling : t;
}

/** The GPU budget in ms for a display refresh rate. */
export function budgetMs(refreshHz: number | undefined, preset: typeof AUTO_PRESET = AUTO_PRESET): number {
    const hz = refreshHz && refreshHz > 20 && refreshHz < 400 ? refreshHz : preset.refreshHz;
    return Math.min(preset.maxBudgetMs, Math.max(preset.minBudgetMs, (1000 / hz) * preset.budgetFraction));
}

/** Nearest-rank percentile (0..1) of a list; 0 when empty. */
export function percentile(values: readonly number[], p: number): number {
    if (values.length === 0) return 0;
    const s = [...values].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.max(0, Math.floor(p * (s.length - 1))))];
}

type Sample = { t: number; ms: number };

export class AutoTier {
    private samples: Sample[] = [];
    private tierNow: AutoTierName;
    private ceilingNow: AutoTierName;
    private readonly floor: AutoTierName;
    private readonly preset: typeof AUTO_PRESET;
    private lastChange: number | undefined;
    private lastUp = -Infinity;
    private upFactor = 1;
    private nextEval = -Infinity;
    private windowStart: number | undefined;
    /** Every change so far: [time, from, to, reason], for the debug handle and the evidence log. */
    readonly history: { t: number; from: AutoTierName; to: AutoTierName; reason: string }[] = [];

    constructor(opts: AutoOptions = {}) {
        this.preset = opts.preset ?? AUTO_PRESET;
        this.floor = opts.floor ?? this.preset.floor;
        this.ceilingNow = opts.ceiling ?? "high";
        const start = opts.start ?? this.preset.startTier;
        this.tierNow = this.clampTier(start);
    }

    get tier(): AutoTierName {
        return this.tierNow;
    }

    get ceiling(): AutoTierName {
        return this.ceilingNow;
    }

    /** The up-window multiplier from the regret backoff (1 = none). */
    get backoff(): number {
        return this.upFactor;
    }

    private clampTier(t: AutoTierName): AutoTierName {
        if (rank(t) > rank(this.ceilingNow)) t = this.ceilingNow;
        if (rank(t) < rank(this.floor)) t = this.floor;
        return t;
    }

    /** Changes the ceiling; a tier above it drops straight to it (an explicit limit is not subject to the dwell). */
    setCeiling(c: AutoTierName, now: number): AutoTierName {
        this.ceilingNow = c;
        const clamped = this.clampTier(this.tierNow);
        if (clamped !== this.tierNow) this.change(clamped, now, "ceiling");
        return this.tierNow;
    }

    /** Forces a tier (clamped), as when auto is re-entered with a fresh start tier. */
    reset(start: AutoTierName, now: number): void {
        this.tierNow = this.clampTier(start);
        this.samples.length = 0;
        this.lastChange = now;
        this.windowStart = now;
        this.lastUp = -Infinity;
        this.upFactor = 1;
        this.nextEval = -Infinity;
    }

    private change(to: AutoTierName, now: number, reason: string): void {
        const from = this.tierNow;
        if (to === from) return;
        this.history.push({ t: now, from, to, reason });
        if (this.history.length > 64) this.history.shift();
        if (rank(to) > rank(from)) this.lastUp = now;
        else if (now - this.lastUp < this.preset.regretMs) this.upFactor = Math.min(this.preset.maxUpWindowFactor, this.upFactor * 2);
        this.tierNow = to;
        this.lastChange = now;
        this.windowStart = now;
        this.samples.length = 0;
    }

    /**
     * Feeds one frame-time sample (ms) at time `now` (ms, any monotone clock) and returns the tier to use. `value` is
     * a GPU time for `source: "gpu"`, or a frame delta for `"cpu"`.
     */
    feed(now: number, value: number, source: AutoSource = "gpu", refreshHz?: number): AutoTierName {
        const p = this.preset;
        if (!Number.isFinite(value) || value < 0) return this.tierNow;
        if (this.windowStart === undefined) this.windowStart = now;
        this.samples.push({ t: now, ms: value });
        const keep = Math.max(p.downWindowMs, (source === "cpu" ? p.cpu.upWindowMs : p.upWindowMs) * this.upFactor);
        while (this.samples.length && this.samples[0].t < now - keep) this.samples.shift();
        if (now < this.nextEval) return this.tierNow;
        this.nextEval = now + p.evalEveryMs;
        if (this.lastChange !== undefined && now - this.lastChange < p.minDwellMs) return this.tierNow;
        if (this.lastChange === undefined && now - this.windowStart < p.downWindowMs) return this.tierNow;

        const hz = refreshHz && refreshHz > 20 && refreshHz < 400 ? refreshHz : p.refreshHz;
        const interval = 1000 / hz;
        const downAt = source === "gpu" ? budgetMs(hz, p) : interval * p.cpu.downFactor;
        const upAt = source === "gpu" ? budgetMs(hz, p) * p.upMargin : interval * p.cpu.upFactor;
        const upWindow = source === "gpu" ? p.upWindowMs * this.upFactor : p.cpu.upWindowMs * this.upFactor;

        const since = (ms: number) => this.samples.filter((s) => s.t >= now - ms);
        const sinceChange = now - (this.windowStart ?? now);

        if (rank(this.tierNow) > rank(this.floor) && sinceChange >= p.downWindowMs) {
            const w = since(p.downWindowMs);
            const ms = w.map((s) => s.ms);
            if (w.length >= p.minSamplesDown && percentile(ms, 0.95) > downAt && percentile(ms, 0.5) > downAt * p.downMedianFactor) {
                this.change(AUTO_TIERS[rank(this.tierNow) - 1], now, `p95 ${percentile(w.map((s) => s.ms), 0.95).toFixed(1)} ms over ${downAt.toFixed(1)} ms`);
                return this.tierNow;
            }
        }
        if (rank(this.tierNow) < rank(this.ceilingNow) && sinceChange >= upWindow) {
            const w = since(upWindow);
            if (w.length >= p.minSamplesUp && percentile(w.map((s) => s.ms), 0.95) < upAt) {
                this.change(AUTO_TIERS[rank(this.tierNow) + 1], now, `p95 ${percentile(w.map((s) => s.ms), 0.95).toFixed(1)} ms under ${upAt.toFixed(1)} ms`);
            }
        }
        if (this.lastChange !== undefined && now - this.lastChange > p.calmResetMs) this.upFactor = 1;
        return this.tierNow;
    }
}
