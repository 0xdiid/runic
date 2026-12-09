/**
 * LDR bloom (RGBA8 targets only, so it works without HDR): soft-knee bright pass at half (low: quarter)
 * resolution, a 13-tap downsample chain, tent upsample chain accumulated additively, then an in-place additive
 * composite onto the frame texture. In place means the later ToFrameTexture overlays (overhead text, click cross) are
 * drawn on the same texture afterwards and stay crisp, and the present is unchanged.
 */
import type { App, DrawCall, Framebuffer, Program, Texture, VertexArray } from "picogl";

import type { FxConfig } from "../config";
import { BLOOM_KNEE, baseScale, bloomMipSizes, bloomNorm, upsampleWeight } from "./bloomMath";
import { COMPOSITE_FRAG, DOWN_FRAG, EXTRACT_FRAG, POST_VERT, UP_FRAG } from "./bloomShaders";
import type { PostContext, PostPass } from "./PostChain";

/** What the renderer hands the chain each frame. */
export type PostExtra = {
    /** The frame texture's framebuffer: bloom is composited into it. */
    target: Framebuffer;
    /** PSX scene grid in GL window coordinates, when the scene is drawn at low resolution. */
    psx?: { x0: number; y0: number; k: number };
    /** The frame texture is RGBA16F: the bloom chain is float too and its threshold is lifted by HDR_THRESHOLD_LIFT. */
    hdr?: boolean;
};

const GL_RGBA16F = 0x881a;

/** HDR scene colour holds true highlights above 1, so the same look thresholds that sit low in LDR (0.5 for lush) are lifted by this much (0.25 keeps the glow close to the LDR look; the extra range comes from emissive and additive particles). */
export const HDR_THRESHOLD_LIFT = 0.25;

type Level = { w: number; h: number; tex: Texture; fb: Framebuffer };

type Programs = { extract: DrawCall; down: DrawCall; up: DrawCall; composite: DrawCall };

export class BloomPass implements PostPass<Texture, PostExtra> {
    readonly name = "bloom";
    private levels: Level[] = [];
    private levelKey = "";
    private programs: Programs | undefined;
    private owned: Program[] = [];
    private quad: VertexArray | undefined;
    private failed = false;
    private readonly texel = new Float32Array(2);
    private readonly params = new Float32Array(3);
    private readonly grid = new Float32Array(4);
    private readonly size = new Float32Array(2);

    constructor(private readonly app: App) {}

    enabled(cfg: Readonly<FxConfig>): boolean {
        return !this.failed && cfg.quality !== "off" && cfg.bloom.enabled && cfg.bloom.intensity > 0;
    }

    /** Number of live GL targets (for tests and the debug overlay). */
    get targetCount(): number {
        return this.levels.length;
    }

    private build(): Programs {
        const app = this.app;
        const gl = app.gl;
        const mk = (frag: string) => {
            const p = app.createProgram(POST_VERT, frag);
            this.owned.push(p);
            return app.createDrawCall(p, this.quad!);
        };
        this.quad = app
            .createVertexArray()
            .vertexAttributeBuffer(0, app.createVertexBuffer(gl.FLOAT, 2, new Float32Array([-1, 1, -1, -1, 1, -1, -1, 1, 1, -1, 1, 1])));
        return { extract: mk(EXTRACT_FRAG), down: mk(DOWN_FRAG), up: mk(UP_FRAG), composite: mk(COMPOSITE_FRAG) };
    }

    private allocate(quality: FxConfig["quality"], w: number, h: number, hdr: boolean): void {
        const key = `${quality}:${w}x${h}${hdr ? ":f16" : ""}`;
        if (key === this.levelKey && this.levels.length) return;
        this.freeLevels();
        const app = this.app;
        const gl = app.gl;
        for (const s of bloomMipSizes(quality, w, h)) {
            const tex = app.createTexture2D(s.w, s.h, {
                ...(hdr ? { internalFormat: GL_RGBA16F } : {}),
                minFilter: gl.LINEAR,
                magFilter: gl.LINEAR,
                wrapS: gl.CLAMP_TO_EDGE,
                wrapT: gl.CLAMP_TO_EDGE,
            });
            this.levels.push({ w: s.w, h: s.h, tex, fb: app.createFramebuffer().colorTarget(0, tex) });
        }
        this.levelKey = key;
    }

    private freeLevels(): void {
        for (const l of this.levels) {
            l.fb.delete();
            l.tex.delete();
        }
        this.levels = [];
        this.levelKey = "";
    }

    release(): void {
        this.freeLevels();
    }

    /** Frees everything, including the programs. */
    dispose(): void {
        this.freeLevels();
        for (const p of this.owned) p.delete();
        this.owned = [];
        this.programs = undefined;
        this.quad?.delete();
        this.quad = undefined;
    }

    run(input: Texture, ctx: PostContext<Texture, PostExtra>): Texture {
        if (!this.programs) {
            try {
                this.programs = this.build();
            } catch (e) {
                console.warn("[fx] bloom shaders failed to compile; bloom disabled", e);
                this.failed = true;
                this.dispose();
                return input;
            }
        }
        const { cfg, width, height, extra } = ctx;
        const q = cfg.quality;
        const hdr = !!extra.hdr;
        this.allocate(q, width, height, hdr);
        const lv = this.levels;
        if (!lv.length) return input;
        const gl = this.app.gl;
        const p = this.programs;

        // State the scene leaves behind (render/init/core.ts: cull, depth test and SRC_ALPHA blending on, depth writes on).
        // Assumed rather than queried: gl.getParameter stalls the pipeline and cost about 1 ms of CPU per frame.
        const app = this.app;
        app.disable(gl.DEPTH_TEST).disable(gl.CULL_FACE).disable(gl.BLEND);
        gl.depthMask(false);

        const pass = (dc: DrawCall, fb: Framebuffer, vw: number, vh: number, src: Texture, sw: number, sh: number): DrawCall => {
            app.drawFramebuffer(fb).viewport(0, 0, vw, vh);
            this.texel[0] = 1 / sw;
            this.texel[1] = 1 / sh;
            dc.texture("u_src", src).uniform("u_texel", this.texel);
            return dc;
        };

        // 1. bright pass: frame -> mip 0
        const ratio = Math.max(1, Math.round(1 / baseScale(q)));
        this.params[0] = cfg.bloom.threshold + (hdr ? HDR_THRESHOLD_LIFT : 0);
        this.params[1] = BLOOM_KNEE;
        this.params[2] = ratio / 2;
        pass(p.extract, lv[0].fb, lv[0].w, lv[0].h, input, width, height).uniform("u_params", this.params).draw();

        // 2. downsample chain
        for (let i = 1; i < lv.length; i++) pass(p.down, lv[i].fb, lv[i].w, lv[i].h, lv[i - 1].tex, lv[i - 1].w, lv[i - 1].h).draw();

        // 3. upsample chain, accumulated additively with a constant weight (radius)
        const weight = upsampleWeight(cfg.bloom.radius);
        if (lv.length > 1) {
            app.enable(gl.BLEND);
            gl.blendFunc(gl.CONSTANT_COLOR, gl.ONE);
            gl.blendColor(weight, weight, weight, weight);
            for (let i = lv.length - 2; i >= 0; i--) pass(p.up, lv[i].fb, lv[i].w, lv[i].h, lv[i + 1].tex, lv[i + 1].w, lv[i + 1].h).draw();
        }

        // 4. composite onto the frame texture, in place
        app.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        const psx = extra.psx;
        this.grid[0] = psx ? psx.x0 : 0;
        this.grid[1] = psx ? psx.y0 : 0;
        this.grid[2] = psx ? psx.k : 0;
        this.grid[3] = cfg.bloom.intensity * bloomNorm(weight, lv.length);
        this.size[0] = width;
        this.size[1] = height;
        pass(p.composite, extra.target, width, height, lv[0].tex, lv[0].w, lv[0].h).uniform("u_grid", this.grid).uniform("u_size", this.size).draw();

        app.drawFramebuffer(extra.target).viewport(0, 0, width, height);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(true);
        app.enable(gl.BLEND).enable(gl.DEPTH_TEST).enable(gl.CULL_FACE);
        return input;
    }
}
