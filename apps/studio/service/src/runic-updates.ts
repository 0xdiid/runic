// Coalesce edits without allowing a slow export to apply an obsolete revision.
export type PreviewUpdate = { kind: 'live'; hash: string; pack: string; changes: number }
    | { kind: 'rebuild'; reasons: string[] } | { kind: 'superseded' };
export type PreviewStatus = { slug: string; version: number; state: 'updating' | 'live' | 'rebuild' | 'error'; message?: string };
type Options = {
    update: (slug: string, current: () => boolean) => Promise<PreviewUpdate>;
    publish: (status: PreviewStatus) => void;
    delayMs?: number;
};

export class RunicUpdates {
    private active: { slug: string; version: number; generation: number } | null = null;
    private generation = 0;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private busy = false;
    private dirty = false;
    private readonly options: Options;
    constructor(options: Options) { this.options = options; }
    open(slug: string, version: number) {
        this.close();
        this.active = { slug, version, generation: ++this.generation };
    }
    close(slug?: string) {
        if (slug && this.active?.slug !== slug) return;
        this.active = null;
        this.generation++;
        this.dirty = false;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
    }
    changed(slug: string, version: number) {
        if (!this.active || this.active.slug !== slug || version <= this.active.version) return;
        this.active.version = version;
        this.dirty = true;
        this.schedule();
    }
    private schedule() {
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => { this.timer = null; void this.flush(); }, this.options.delayMs ?? 300);
    }
    /** Public for deterministic tests and explicit flushes; never runs two exports together. */
    async flush() {
        if (this.busy || !this.dirty || !this.active) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = null;
        this.busy = true;
        this.dirty = false;
        const request = { ...this.active };
        const current = () => this.active?.generation === request.generation && this.active.version === request.version;
        this.options.publish({ slug: request.slug, version: request.version, state: 'updating' });
        try {
            const result = await this.options.update(request.slug, current);
            if (!current() || result.kind === 'superseded') return;
            this.options.publish({ slug: request.slug, version: request.version,
                state: result.kind === 'live' ? 'live' : 'rebuild',
                ...(result.kind === 'rebuild' ? { message: `Rebuild preview for changes to ${result.reasons.join(', ')}.` } : {}) });
        } catch (error) {
            if (current()) this.options.publish({ slug: request.slug, version: request.version, state: 'error', message: String(error instanceof Error ? error.message : error) });
        } finally {
            this.busy = false;
            if (this.dirty && this.active) this.schedule();
        }
    }
}
