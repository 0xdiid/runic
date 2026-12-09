/**
 * Per-pass GPU timing for the bench (docs/RENDERER-VFX-AUDIT.md section 7) with EXT_disjoint_timer_query_webgl2.
 *
 * Only one TIME_ELAPSED query can be active at a time and they cannot nest, so a frame is split into SEQUENTIAL
 * segments (scene, vfx:particles, blit, post:bloom, ..., rest): `segment(name)` ends the active query and starts the
 * next, so the segments tile the frame and their sum is the frame's GPU time. Results are polled later and never
 * waited for: a frame is reported when every one of its queries has a result and a later frame has begun. A disjoint
 * event drops the frame. Queries are pooled; at most MAX_PENDING_QUERIES are in flight (older ones are dropped).
 *
 * Off unless the profiler is enabled and fx is on (the caller decides; with the timer unused, nothing here runs).
 * No picogl value imports, raw GL enums, so the file loads in Node tests.
 */

const TIME_ELAPSED_EXT = 0x88bf;
const GPU_DISJOINT_EXT = 0x8fbb;
const QUERY_RESULT = 0x8866;
const QUERY_RESULT_AVAILABLE = 0x8867;
export const MAX_PENDING_QUERIES = 96;

/** The slice of the WebGL2 context the timer touches (lets tests pass a fake). */
export type TimerGl = {
    createQuery(): unknown;
    deleteQuery(q: unknown): void;
    beginQuery(target: number, q: unknown): void;
    endQuery(target: number): void;
    getQueryParameter(q: unknown, pname: number): unknown;
    getParameter(pname: number): unknown;
    getExtension(name: string): unknown;
};

export type GpuFrame = { total: number; segments: Record<string, number> };

type Pending = { frame: number; name: string; query: unknown };

export function gpuTimerSupported(gl: TimerGl): boolean {
    try {
        return !!gl.getExtension("EXT_disjoint_timer_query_webgl2");
    } catch {
        return false;
    }
}

export class GpuSegmentTimer {
    private pending: Pending[] = [];
    private pool: unknown[] = [];
    private active: Pending | undefined;
    private frame = 0;
    private open = false;

    constructor(private readonly gl: TimerGl) {}

    /** Marks a frame boundary and starts the first segment. */
    beginFrame(name: string): void {
        this.endActive();
        this.frame++;
        this.open = true;
        this.start(name);
    }

    /** Ends the active segment and starts `name` (no-op outside a frame). */
    segment(name: string): void {
        if (!this.open) return;
        if (this.active?.name === name) return;
        this.endActive();
        this.start(name);
    }

    /** Ends the frame's last segment. */
    endFrame(): void {
        this.endActive();
        this.open = false;
    }

    private start(name: string): void {
        const gl = this.gl;
        if (this.pending.length >= MAX_PENDING_QUERIES) this.dropOldest();
        const query = this.pool.pop() ?? gl.createQuery();
        gl.beginQuery(TIME_ELAPSED_EXT, query);
        this.active = { frame: this.frame, name, query };
    }

    private endActive(): void {
        if (!this.active) return;
        this.gl.endQuery(TIME_ELAPSED_EXT);
        this.pending.push(this.active);
        this.active = undefined;
    }

    private dropOldest(): void {
        const f = this.pending[0]?.frame;
        while (this.pending.length && this.pending[0].frame === f) this.pool.push(this.pending.shift()!.query);
    }

    /** Reports every frame whose queries are all available (never blocks). Returns how many frames were reported. */
    poll(onFrame: (f: GpuFrame) => void): number {
        const gl = this.gl;
        let reported = 0;
        while (this.pending.length) {
            const frame = this.pending[0].frame;
            if (frame >= this.frame && (this.open || this.active)) break; // still being recorded
            let n = 0;
            while (n < this.pending.length && this.pending[n].frame === frame) n++;
            let ready = true;
            for (let i = 0; i < n; i++) if (!gl.getQueryParameter(this.pending[i].query, QUERY_RESULT_AVAILABLE)) { ready = false; break; }
            if (!ready) break;
            const disjoint = !!gl.getParameter(GPU_DISJOINT_EXT);
            const out: GpuFrame = { total: 0, segments: {} };
            for (const p of this.pending.splice(0, n)) {
                const ms = Number(gl.getQueryParameter(p.query, QUERY_RESULT)) / 1e6;
                out.segments[p.name] = (out.segments[p.name] ?? 0) + ms;
                out.total += ms;
                this.pool.push(p.query);
            }
            if (!disjoint) {
                onFrame(out);
                reported++;
            }
        }
        return reported;
    }

    /** Queries currently in flight (tests, the debug handle). */
    get inFlight(): number {
        return this.pending.length + (this.active ? 1 : 0);
    }

    dispose(): void {
        if (this.active) {
            try {
                this.gl.endQuery(TIME_ELAPSED_EXT);
            } catch {}
            this.pool.push(this.active.query);
            this.active = undefined;
        }
        for (const p of this.pending) this.pool.push(p.query);
        this.pending = [];
        for (const q of this.pool) this.gl.deleteQuery(q);
        this.pool = [];
        this.open = false;
    }
}
