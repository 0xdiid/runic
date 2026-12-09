/**
 * The renderer VFX post chain (docs/RENDERER-VFX-AUDIT.md section 5): an ordered list of passes run between the
 * scene blit and the present. Independent of GL so the ordering and lifetime rules are unit-tested; `T` is the texture
 * type passes read and return (a PicoGL Texture in the renderer, a string in the tests).
 *
 * Rules:
 *  - passes run in list order, each seeing the previous pass's output (the first sees the chain's input);
 *  - a pass runs only while `enabled(cfg)`; with none enabled `run` returns the input untouched and does nothing else;
 *  - a pass that was running and is now disabled is released (its GL targets freed) before the frame is processed;
 *  - `resize` and `dispose` release every pass; targets are re-created lazily by the next `run`.
 */
import type { FxConfig } from "../config";

export type PostContext<T, E = unknown> = {
    cfg: Readonly<FxConfig>;
    /** Size of the frame being processed, in device pixels. */
    width: number;
    height: number;
    /** Renderer-specific extras (the framebuffer to composite into, PSX pixel grid, ...). */
    extra: E;
    /** The chain's original input (before any pass). */
    input: T;
};

export interface PostPass<T, E = unknown> {
    readonly name: string;
    enabled(cfg: Readonly<FxConfig>): boolean;
    /** Returns the texture to hand to the next pass (the input itself when the pass composites in place). */
    run(input: T, ctx: PostContext<T, E>): T;
    /** Frees GL targets. Idempotent; the next `run` allocates again. */
    release(): void;
}

export type PostProfiler = { start(name: string): void; end(): void };

export class PostChain<T, E = unknown> {
    private readonly live = new Set<PostPass<T, E>>();

    constructor(
        readonly passes: readonly PostPass<T, E>[],
        private readonly profiler?: PostProfiler,
    ) {}

    /** Whether any pass would run for this config. */
    active(cfg: Readonly<FxConfig>): boolean {
        return this.passes.some((p) => p.enabled(cfg));
    }

    run(input: T, cfg: Readonly<FxConfig>, width: number, height: number, extra: E): T {
        let out = input;
        const ctx: PostContext<T, E> = { cfg, width, height, extra, input };
        for (const pass of this.passes) {
            if (!pass.enabled(cfg)) {
                if (this.live.delete(pass)) pass.release();
                continue;
            }
            this.live.add(pass);
            this.profiler?.start(`vfx:post:${pass.name}`);
            try {
                out = pass.run(out, ctx);
            } finally {
                this.profiler?.end();
            }
        }
        return out;
    }

    /** The frame size changed (or targets must be rebuilt): free everything, `run` re-allocates lazily. */
    resize(): void {
        this.releaseAll();
    }

    dispose(): void {
        this.releaseAll();
    }

    private releaseAll(): void {
        for (const pass of this.passes) pass.release();
        this.live.clear();
    }
}
