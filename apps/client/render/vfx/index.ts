/**
 * Renderer VFX hooks (docs/RENDERER-VFX-AUDIT.md section 5). With fx unavailable (the default) or off they are cheap
 * no-ops and no GL resource is created.
 *
 * Imports nothing from network/ (client-boundary rule).
 */
import type { App as PicoApp, DrawCall, Framebuffer, Texture, UniformBuffer } from "picogl";

import { profiler } from "../PerformanceProfiler";
import { psxAvailable, psxBlitRect, psxNearest } from "../psx/psx";

import { AutoTier, type AutoSource } from "./autoTier";
import { actorGlowCount, clearActorGlows, muteActorGlows } from "./actorFx";
import { autoStartTier, fxAvailable, getFx, getFxSettings, setAutoTier } from "./config";
import { GpuSegmentTimer, gpuTimerSupported, type GpuFrame } from "./gpuTimer";
import { BloomPass, type PostExtra } from "./post/BloomPass";
import { HdrResolve } from "./post/hdrResolve";
import { PostChain } from "./post/PostChain";
import { ActorGatherer, type NpcSource, type PlayerSource } from "./actors";
import { FootstepHistory, InfluencerTracker, interactiveOn, puffsOn } from "./interactive";
import { ParticlePlanner, eyeFromView, emitterTotal, emitterVersion, forEachEmitter } from "./particles/emitters";
import { presetIndex } from "./particles/presets";
import { ParticlePass } from "./particles/ParticlePass";
import { TIME_WRAP } from "./particles/particleMath";
import { FX_BLOCK_NAME, FX_INFLUENCER_COUNT, FX_RIPPLE_COUNT, FxUniformBlock, type FxFrameValues, fxPicoLayout } from "./uniforms";

export { fxAvailable, getFx, setFx, onFxChange, setFxRegion, fxCommand } from "./config";

/**
 * Effect bits of u_fxFlags.y. `sway` (vertex wind bend) is set at quality medium and up with wind strength above 0; `anim`
 * (shimmer, flow, pulse breathing) whenever fx is on unless `anim` is switched off (`?fxanim=0`). Emissive follows `emissive`.
 */
export const FX_BIT = { bloom: 1, emissive: 2, water: 4, particles: 8, interactive: 16, sway: 32, anim: 64, hdr: 128 } as const;

/** Default light direction (y down): the 117HD overworld sun the water shader uses today. */
const DEFAULT_LIGHT = [-0.5044, -0.788, -0.3531] as const;

const CYCLE_WRAP = 1 << 20;
const TIER = { off: 0, low: 1, medium: 2, high: 3 } as const;

let block: FxUniformBlock | undefined;
let picoApp: PicoApp | undefined;
let chain: PostChain<Texture, PostExtra> | undefined;
let bloomPass: BloomPass | undefined;
let resolvePass: HdrResolve | undefined;
let particlePass: ParticlePass | undefined;
const planner = new ParticlePlanner();
const tracker = new InfluencerTracker();
const gatherer = new ActorGatherer(tracker);
let steps: FootstepHistory | undefined;
const eye: [number, number, number] = [0, 0, 0];
let sizes = { appW: 0, appH: 0, sceneW: 0, sceneH: 0 };
const values: FxFrameValues = {
    time: 0, cycle: 0, tickPhase: 0, delta: 0,
    windX: 0, windY: 0, windStrength: 0, gust: 0,
    tier: 0, effectBits: 0, emissive: 0, water: 0,
    lightX: DEFAULT_LIGHT[0], lightY: DEFAULT_LIGHT[1], lightZ: DEFAULT_LIGHT[2], lightIntensity: 1,
};

/** Whether fx is both loaded on this page and switched on right now. Cheap; call once per frame. */
export function vfxActive(): boolean {
    if (block !== undefined && getFx().quality !== "off") {
        syncAuto();
        return true;
    }
    chain?.resize(); // switched off: free the post targets (idempotent, cheap)
    resolvePass?.release();
    return false;
}

// ---- auto quality tier (autoTier.ts) ----

let auto: AutoTier | undefined;
let autoGpuOk: boolean | undefined;
const autoInfo = { source: "gpu" as AutoSource, samples: 0, lastValue: 0 };

/** Drawing-buffer pixels as far as known at this point: the app size once set, else the viewport in device pixels. */
function pagePixels(): number | undefined {
    const app = picoApp ? picoApp.width * picoApp.height : 0;
    const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
    const page = typeof window !== "undefined" ? window.innerWidth * dpr * (window.innerHeight * dpr) : 0;
    return Math.max(app, page) || undefined;
}

/** Creates, retargets or drops the auto controller to match the setting. Cheap: one settings read per frame. */
function syncAuto(): void {
    const st = getFxSettings();
    if (st.quality !== "auto") {
        auto = undefined;
        return;
    }
    const now = typeof performance !== "undefined" ? performance.now() : 0;
    if (!auto) {
        const gl = picoApp?.gl;
        const start = autoStartTier({
            maxTextureSize: gl ? (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) : undefined,
            canvasPixels: pagePixels(),
        });
        auto = new AutoTier({ ceiling: st.autoCeiling, start });
        auto.reset(start, now);
        setAutoTier(auto.tier);
    } else if (auto.ceiling !== st.autoCeiling) {
        setAutoTier(auto.setCeiling(st.autoCeiling, now));
    }
}

let timerFrame = 0;

/**
 * Which timer the renderer should run this frame: per-pass `segments` (profiler on), the whole-frame `auto-gpu` or `auto-cpu`
 * (auto tier), or `none` (the stock timer logic decides). With the profiler on the two alternate frame by frame: odd frames
 * run the per-pass segments, even frames the whole-frame query the profiler has always recorded as `gpu`, so `gpuMs` stays
 * comparable with earlier benches and the auto tier is fed whole-frame times only.
 */
export function vfxTimerMode(profilerOn: boolean): "segments" | "auto-gpu" | "auto-cpu" | "none" {
    if (!block || !picoApp || getFx().quality === "off") return "none";
    autoGpuOk ??= gpuTimerSupported(picoApp.gl as never);
    if (profilerOn && autoGpuOk && (++timerFrame & 1) === 1) return "segments";
    if (getFxSettings().quality !== "auto") return "none";
    return autoGpuOk ? "auto-gpu" : "auto-cpu";
}

/** Feeds the auto controller one sample: a GPU frame time, or (no GPU timer) the frame delta. */
export function vfxAutoSample(ms: number, source: AutoSource, refreshHz?: number): void {
    if (!auto) return;
    if (source === "cpu" && ms > 250) return; // a backgrounded tab or a load hitch says nothing about the tier
    autoInfo.source = source;
    autoInfo.samples++;
    autoInfo.lastValue = ms;
    const before = auto.tier;
    const next = auto.feed(typeof performance !== "undefined" ? performance.now() : 0, ms, source, refreshHz);
    if (next !== before) {
        const h = auto.history[auto.history.length - 1];
        console.info(`[fx] auto tier ${before} -> ${next} (${h?.reason ?? ""})`);
        setAutoTier(next);
    }
}

// ---- per-pass GPU timer (gpuTimer.ts): profiler on and fx on only ----

let gpuTimer: GpuSegmentTimer | undefined;

/** Starts the frame's first GPU segment. Call only when `vfxTimerMode` said `segments`. */
export function vfxGpuFrameBegin(): void {
    if (!picoApp) return;
    gpuTimer ??= new GpuSegmentTimer(picoApp.gl as never);
    gpuTimer.beginFrame("scene");
}

/** Switches the GPU segment (a no-op when the per-pass timer is not running). */
function gpuSegment(name: string): void {
    gpuTimer?.segment(name);
}

/** Ends the frame's last GPU segment. */
export function vfxGpuFrameEnd(): void {
    gpuTimer?.endFrame();
}

/** Reads back finished frames (never blocks). `onFrame` gets each frame's total and per-segment milliseconds. */
export function vfxGpuPoll(onFrame: (f: GpuFrame) => void): void {
    gpuTimer?.poll(onFrame);
}

/** The per-pass timer is only alive while the profiler asks for it; frees its queries otherwise. */
export function vfxGpuTimerIdle(): void {
    if (gpuTimer) {
        gpuTimer.dispose();
        gpuTimer = undefined;
    }
}

// ---- HDR scene colour ----

let hdrScene = false;
let hdrFrame = false;
let floatTargets: boolean | undefined;

/**
 * Whether the scene should render into RGBA16F right now: fx loaded and on, `hdr` is `on` (or `auto` with the quality
 * setting at high or auto), and the float render targets exist (EXT_color_buffer_float; otherwise this is false and the
 * frame stays 8-bit, silently). Takes the context because the framebuffers are built before vfxInit has an app.
 */
export function vfxHdrWanted(gl: WebGL2RenderingContext): boolean {
    if (!block) return false;
    const st = getFxSettings();
    if (st.hdr === "off" || getFx().quality === "off") return false;
    floatTargets ??= !!gl.getExtension("EXT_color_buffer_float");
    if (!floatTargets) return false;
    return st.hdr === "on" || st.quality === "high" || st.quality === "auto";
}

/** The framebuffer builders report what they allocated: the scene renderbuffer or the frame texture. */
export function vfxHdrCommit(which: "scene" | "frame", on: boolean): void {
    if (which === "scene") hdrScene = on;
    else hdrFrame = on;
}

/** True while both the scene colour and the frame texture are float (what the shaders and the bloom see). */
export function vfxHdrActive(): boolean {
    return hdrScene && hdrFrame;
}

/** True when the wanted format differs from what is allocated, so the renderer must rebuild the framebuffers. */
export function vfxHdrChanged(gl: WebGL2RenderingContext): boolean {
    if (!block && !hdrScene && !hdrFrame) return false;
    const want = vfxHdrWanted(gl);
    return want !== hdrScene || want !== hdrFrame;
}

/** Creates the fx GL resources. A no-op unless fx is available on this page. */
export function vfxInit(app: PicoApp): void {
    if (!fxAvailable() || block) return;
    picoApp = app;
    block = new FxUniformBlock(app.createUniformBuffer(fxPicoLayout()));
    syncAuto(); // auto tier: the start tier is known before the first frame
    if (typeof window !== "undefined") {
        window.__fxAuto = () => ({ on: !!auto, tier: auto?.tier ?? null, ceiling: auto?.ceiling ?? null, backoff: auto?.backoff ?? null, history: auto?.history ?? [], ...autoInfo, hdr: vfxHdrActive(), gpuTimer: autoGpuOk ?? null });
        window.__fxActors = { mute: muteActorGlows, clear: clearActorGlows, count: actorGlowCount };
        window.__fxInject = (v: [number, number, number, number] | null) => void (injected = v);
        window.__fxParticles = () => ({ ...planner.stats, emitters: emitterTotal(), passOk: particlePass?.ok ?? null, ripples: block ? block.getRipples() : [], interactive: vfxInteractiveStats() });
    }
}

export type VfxFrame = {
    /** Page time in seconds (the renderer clock behind u_currentTime). */
    timeSec: number;
    /** Frame delta in milliseconds. */
    deltaMs: number;
    /** Client cycle (20 ms). */
    clientCycle: number;
    /** 0..1 within the current client tick. */
    tickPhase: number;
};

/** Ground height (render y, tiles) at a world tile position and level, for the footstep puffs. Set by the renderer. */
let groundSampler: (x: number, z: number, level: number) => number = () => 0;
export function vfxSetGroundSampler(fn: (x: number, z: number, level: number) => number): void {
    groundSampler = fn;
}

/**
 * Phase 5: gathers the influencers (moving players and NPCs near the controlled player) for this frame. Call before
 * vfxBeginFrame, which uploads them. `controlled` is the controlled player's ECS index (undefined: none yet). Reports
 * the `vfx:influencers` profiler phase; does nothing (and frees its state) when interactive is off.
 */
export function vfxGatherInfluencers(players: PlayerSource, npcs: NpcSource, controlled: number | undefined, timeSec: number, deltaMs: number): void {
    if (!block) return;
    const c = getFx();
    if (!interactiveOn(c) || controlled === undefined || players.size() <= controlled) {
        if (tracker.count > 0 || tracker.tracked() > 0) tracker.clear();
        steps?.clear();
        return;
    }
    profiler.startPhase("vfx:influencers");
    try {
        const wrapped = ((timeSec % TIME_WRAP) + TIME_WRAP) % TIME_WRAP;
        let hist: FootstepHistory | undefined;
        if (puffsOn(c)) {
            if (!steps) {
                steps = new FootstepHistory(presetIndex("dust"));
            }
            steps.ground = groundSampler;
            hist = steps;
        } else steps?.clear();
        tracker.begin(timeSec, deltaMs / 1000, players.getX(controlled) / 128, players.getY(controlled) / 128, c.interactive.strength, hist, wrapped);
        gatherer.gather(players, npcs, controlled);
        tracker.finish();
        if (injected && injected[3] > 0) injectInfluencer();
    } finally {
        profiler.endPhase();
    }
}

// Dev/evidence handle: window.__fxInject([x, z, radius, strength]) pins one extra influencer (null clears it), so the ripple and
// bend shaders can be judged without an actor in motion. Never set by the game.
let injected: [number, number, number, number] | null = null;
function injectInfluencer(): void {
    const o = tracker.out;
    const n = Math.min(tracker.count, FX_INFLUENCER_COUNT - 1);
    o.copyWithin(4, 0, n * 4);
    o.set(injected!, 0);
    tracker.count = n + 1;
}

/** What the interactive pass holds right now (debug handle, tests): influencer slots and live footsteps. */
export function vfxInteractiveStats(): { influencers: number[][]; footsteps: number; tracked: number } {
    const influencers: number[][] = [];
    for (let i = 0; i < tracker.count; i++) influencers.push(Array.from(tracker.out.subarray(i * 4, i * 4 + 4)));
    return { influencers, footsteps: steps?.live ?? 0, tracked: tracker.tracked() };
}

let rippleVersion = -1;
let ripplePreset = -2;

/**
 * The water ripple sources: where a waterfall's mist emitters sit (its foot), so the pool beneath it rings. Rebuilt only
 * when the emitter registry changes. Water that has no falls above it gets no ripples.
 */
function updateRipples(b: FxUniformBlock): void {
    const v = emitterVersion();
    if (v === rippleVersion) return;
    rippleVersion = v;
    if (ripplePreset === -2) ripplePreset = presetIndex("mist");
    const list: [number, number, number, number][] = [];
    if (ripplePreset >= 0) {
        forEachEmitter((e) => {
            if (e.preset !== ripplePreset || list.length >= FX_RIPPLE_COUNT) return;
            list.push([e.x, e.z, Math.max(0.5, e.sizeX / 2), Math.max(0.5, e.sizeY / 2)]);
        });
    }
    b.setRipples(list);
}

/** Writes the FxUniforms block for this frame. Call next to the SceneUniforms writes. */
export function vfxBeginFrame(f: VfxFrame): void {
    if (!block) return;
    const c = getFx();
    if (c.quality === "off") return;
    const v = values;
    v.time = ((f.timeSec % TIME_WRAP) + TIME_WRAP) % TIME_WRAP;
    v.cycle = f.clientCycle % CYCLE_WRAP;
    v.tickPhase = f.tickPhase;
    v.delta = f.deltaMs / 1000;
    const rad = (c.wind.dir * Math.PI) / 180; // compass heading: 0 = north (-y), clockwise
    v.windX = Math.sin(rad);
    v.windY = -Math.cos(rad);
    v.windStrength = c.wind.strength;
    v.gust = 0.5 + 0.5 * Math.sin(v.time * 0.7) * Math.sin(v.time * 0.31 + 1.3);
    v.tier = TIER[c.quality];
    v.effectBits =
        (c.bloom.enabled ? FX_BIT.bloom : 0) |
        (c.emissive.enabled ? FX_BIT.emissive : 0) |
        (c.water.enabled ? FX_BIT.water : 0) |
        (c.particles.enabled ? FX_BIT.particles : 0) |
        (interactiveOn(c) ? FX_BIT.interactive : 0) |
        (vfxHdrActive() ? FX_BIT.hdr : 0) |
        (v.tier >= TIER.medium && c.wind.strength > 0 ? FX_BIT.sway : 0) |
        (c.anim.enabled ? FX_BIT.anim : 0);
    v.emissive = c.emissive.enabled ? c.emissive.strength : 0;
    v.water = c.water.enabled ? c.water.strength : 0;
    updateRipples(block);
    block.setInfluencers(tracker.out, interactiveOn(c) ? tracker.count : 0);
    block.write(v);
}

/** What the renderer hands the particle pass: the frame's matrices and uniform buffer. */
export type VfxAfterAlpha = {
    /** The SceneUniforms buffer, already written for this frame. */
    sceneUbo: UniformBuffer;
    /** Column-major camera matrices (world in tiles). */
    viewProj: ArrayLike<number>;
    view: ArrayLike<number>;
    /** Scene framebuffer size in pixels. */
    sceneW: number;
    sceneH: number;
};

/**
 * After the alpha passes, before the scene tile overlays: the particle pass (Phase 4, E5). Plans the visible
 * emitters (distance, frustum, tier budget, back-to-front) and draws one instanced batch per preset into the scene
 * framebuffer, depth-tested and without depth writes. Reports the `vfx:particles` profiler phase, and only when it
 * has something to draw, so a page without emitters (or with `?fxparticles=0`) pays one cheap check.
 */
export function vfxAfterAlpha(ctx?: VfxAfterAlpha): void {
    if (!block || !picoApp || !ctx) return;
    gpuSegment("vfx:particles"); // the per-pass GPU timer (a no-op unless the profiler runs it)
    try {
        particlesPass(ctx);
    } finally {
        gpuSegment("blit");
    }
}

function particlesPass(ctx: VfxAfterAlpha): void {
    if (!block || !picoApp) return;
    const c = getFx();
    if (c.quality === "off" || !c.particles.enabled || c.particles.strength <= 0) return;
    const puffs = steps !== undefined && puffsOn(c) && steps.update(values.time) > 0 ? steps.entries : undefined;
    if (emitterTotal() === 0 && !puffs) return;
    profiler.startPhase("vfx:particles");
    try {
        const batches = planner.plan(
            { viewProj: ctx.viewProj, eye: eyeFromView(ctx.view, eye) },
            { tier: c.quality, strength: c.particles.strength, oneShotScale: c.interactive.strength },
            puffs,
        );
        if (batches.length > 0) {
            particlePass ??= new ParticlePass(picoApp);
            particlePass.draw(batches, ctx.sceneUbo, block.buffer, ctx.sceneW, ctx.sceneH);
        }
    } finally {
        profiler.endPhase();
    }
}

/**
 * Between the scene blit and the present: the post chain (Phase 1). Returns the texture to present. Bloom composites in
 * place into `target` (the frame texture's framebuffer), so the result is `input` itself and with every pass disabled
 * (or fx off) nothing is drawn and nothing is allocated. Each pass reports its own `vfx:post:<name>` profiler phase.
 *
 * With PSX on, the composite samples the bloom once per low-resolution scene pixel (see bloomShaders.ts), so the glow
 * pixelates with the world instead of smoothing the nearest-filter look.
 */
export function vfxPost(input: Texture, target?: Framebuffer): Texture {
    const c = getFx();
    if (!picoApp || !target || c.quality === "off") {
        chain?.resize();
        return input;
    }
    if (!chain) {
        bloomPass = new BloomPass(picoApp);
        chain = new PostChain<Texture, PostExtra>([bloomPass], {
            start: (n) => profiler.startPhase(n),
            end: () => profiler.endPhase(),
        });
    }
    const w = input.width | 0;
    const h = input.height | 0;
    const extra: PostExtra = { target, hdr: vfxHdrActive() };
    if (psxAvailable() && psxNearest() && sizes.sceneW > 0) {
        const r = psxBlitRect(h, sizes.sceneW, sizes.sceneH);
        extra.psx = r ? { x0: r.x0, y0: r.y0, k: (r.x1 - r.x0) / sizes.sceneW } : { x0: 0, y0: 0, k: w / sizes.sceneW };
    }
    gpuSegment("post:bloom");
    const out = chain.run(input, c, w, h, extra);
    gpuSegment("rest");
    return out;
}

/**
 * Before the present: with HDR scene colour, resolves the float frame to the 8-bit texture the present draws (a soft
 * shoulder above the knee, identity below it) and returns it. Anything else returns `input` untouched and allocates
 * nothing. Reports the `vfx:post:tonemap` profiler phase.
 */
export function vfxResolve(input: Texture, restoreCull: boolean): Texture {
    if (!picoApp || !vfxHdrActive() || getFx().quality === "off") {
        resolvePass?.release();
        return input;
    }
    resolvePass ??= new HdrResolve(picoApp);
    profiler.startPhase("vfx:post:tonemap");
    gpuSegment("post:tonemap");
    try {
        return resolvePass.run(input, input.width | 0, input.height | 0, restoreCull);
    } finally {
        gpuSegment("rest");
        profiler.endPhase();
    }
}

/** The app (canvas) and scene framebuffer sizes changed. */
export function vfxResize(appW: number, appH: number, sceneW: number, sceneH: number): void {
    sizes = { appW, appH, sceneW, sceneH };
    chain?.resize();
}

/** Frees the fx GL resources (session teardown). */
export function vfxDispose(): void {
    chain?.dispose();
    resolvePass?.dispose();
    resolvePass = undefined;
    vfxGpuTimerIdle();
    auto = undefined;
    hdrScene = false;
    hdrFrame = false;
    bloomPass?.dispose();
    particlePass?.dispose();
    chain = undefined;
    bloomPass = undefined;
    particlePass = undefined;
    picoApp = undefined;
    block?.buffer.delete();
    block = undefined;
    rippleVersion = -1;
    tracker.clear();
    steps = undefined;
}

/**
 * Binds FxUniforms to a draw call when the program declares it (that is, was built with `#define VFX` and uses the
 * block: PicoGL only lists active blocks). Does nothing otherwise.
 */
export function bindFxUniforms(drawCall: DrawCall): void {
    if (!block) return;
    const program = (drawCall as unknown as { currentProgram?: { uniformBlocks?: Record<string, number> } }).currentProgram;
    if (program?.uniformBlocks?.[FX_BLOCK_NAME] === undefined) return;
    drawCall.uniformBlock(FX_BLOCK_NAME, block.buffer);
}

