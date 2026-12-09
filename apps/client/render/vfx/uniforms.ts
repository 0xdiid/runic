/**
 * The `FxUniforms` std140 block (render/shaders/includes/fx-uniforms.glsl): one TS table drives the PicoGL layout,
 * the CPU-side scratch array and the writes. tests/vfx-uniforms.test.ts parses the GLSL and checks it against this.
 */
import type { UniformBuffer } from "picogl";

export type FxMemberType = "float" | "vec2" | "vec4";
export type FxMember = {
    name: string;
    type: FxMemberType;
    /** Array length; 1 = not an array. Arrays are vec4 elements only (std140 stride 16). */
    count: number;
};

/** The block's members, in GLSL declaration order. */
export const FX_UNIFORM_MEMBERS: readonly FxMember[] = [
    { name: "u_fxTime", type: "vec4", count: 1 },
    { name: "u_fxWind", type: "vec4", count: 1 },
    { name: "u_fxFlags", type: "vec4", count: 1 },
    { name: "u_fxLight", type: "vec4", count: 1 },
    { name: "u_fxInfluencers", type: "vec4", count: 16 },
    { name: "u_fxRipples", type: "vec4", count: 4 },
];

export const FX_INFLUENCER_COUNT = 16;
export const FX_RIPPLE_COUNT = 4;
export const FX_BLOCK_NAME = "FxUniforms";

const SIZE: Record<FxMemberType, number> = { float: 4, vec2: 8, vec4: 16 };
const ALIGN: Record<FxMemberType, number> = { float: 4, vec2: 8, vec4: 16 };

export type FxLayoutEntry = FxMember & { offset: number; size: number };

/** std140 byte offsets of the members, and the block's total size (a multiple of 16). */
export function fxUniformLayout(members: readonly FxMember[] = FX_UNIFORM_MEMBERS): { entries: FxLayoutEntry[]; size: number } {
    let at = 0;
    const entries: FxLayoutEntry[] = [];
    for (const m of members) {
        if (m.count > 1 && m.type !== "vec4") throw new Error(`FxUniforms: array ${m.name} must be vec4`);
        const align = m.count > 1 ? 16 : ALIGN[m.type];
        at = Math.ceil(at / align) * align;
        const size = m.count > 1 ? m.count * 16 : SIZE[m.type];
        entries.push({ ...m, offset: at, size });
        at += size;
    }
    return { entries, size: Math.ceil(at / 16) * 16 };
}

// GL enums (PicoGL.FLOAT, FLOAT_VEC2, FLOAT_VEC4), spelled out so this module loads in Node tests, where picogl does not
const PICO: Record<FxMemberType, number> = { float: 0x1406, vec2: 0x8b50, vec4: 0x8b52 };

/** The PicoGL layout list: one item per member, an array being one vec4 item per element. */
export function fxPicoLayout(members: readonly FxMember[] = FX_UNIFORM_MEMBERS): number[] {
    return members.flatMap((m) => new Array<number>(m.count).fill(PICO[m.type]));
}

/** What a frame writes (the influencers and ripple sources are set separately, see setInfluencers / setRipples). */
export type FxFrameValues = {
    time: number;
    cycle: number;
    tickPhase: number;
    delta: number;
    windX: number;
    windY: number;
    windStrength: number;
    gust: number;
    tier: number;
    effectBits: number;
    emissive: number;
    water: number;
    lightX: number;
    lightY: number;
    lightZ: number;
    lightIntensity: number;
};

/** Where each named value lands, as [member, component]. */
const SLOTS: Record<keyof FxFrameValues, [string, number]> = {
    time: ["u_fxTime", 0],
    cycle: ["u_fxTime", 1],
    tickPhase: ["u_fxTime", 2],
    delta: ["u_fxTime", 3],
    windX: ["u_fxWind", 0],
    windY: ["u_fxWind", 1],
    windStrength: ["u_fxWind", 2],
    gust: ["u_fxWind", 3],
    tier: ["u_fxFlags", 0],
    effectBits: ["u_fxFlags", 1],
    emissive: ["u_fxFlags", 2],
    water: ["u_fxFlags", 3],
    lightX: ["u_fxLight", 0],
    lightY: ["u_fxLight", 1],
    lightZ: ["u_fxLight", 2],
    lightIntensity: ["u_fxLight", 3],
};

/** CPU mirror of the block, plus the PicoGL buffer it uploads to. */
export class FxUniformBlock {
    readonly layout = fxUniformLayout();
    readonly scratch = new Float32Array(this.layout.size / 4);
    private readonly items: { index: number; view: Float32Array }[] = [];
    private readonly slot = new Map<keyof FxFrameValues, number>();

    constructor(readonly buffer: UniformBuffer) {
        let index = 0;
        for (const e of this.layout.entries) {
            const comps = e.type === "float" ? 1 : e.type === "vec2" ? 2 : 4;
            for (let i = 0; i < e.count; i++) {
                const start = (e.offset + i * 16) / 4;
                this.items.push({ index: index++, view: this.scratch.subarray(start, start + comps) });
            }
        }
        for (const [key, [name, comp]] of Object.entries(SLOTS) as [keyof FxFrameValues, [string, number]][]) {
            const e = this.layout.entries.find((x) => x.name === name);
            if (!e) throw new Error(`FxUniforms: no member ${name}`);
            this.slot.set(key, e.offset / 4 + comp);
        }
    }

    /**
     * Sets the water ripple sources (centre x, centre z, half extent x, half extent z in world tiles; a source with a zero
     * half extent is unused). Held in the scratch array until the next write().
     */
    setRipples(list: readonly (readonly [number, number, number, number])[]): void {
        const e = this.layout.entries.find((x) => x.name === "u_fxRipples");
        if (!e) return;
        const at = e.offset / 4;
        this.scratch.fill(0, at, at + FX_RIPPLE_COUNT * 4);
        for (let i = 0; i < Math.min(list.length, FX_RIPPLE_COUNT); i++) {
            const s = list[i];
            this.scratch.set([s[0], s[1], s[2], s[3]], at + i * 4);
        }
    }

    /**
     * Sets the interactive influencers: `count` entries of [x tiles, z tiles, radius tiles, strength 0..1] from `src` (4 floats each,
     * strongest-first packing is the caller's business; the shaders stop at the first zero strength). Clears the rest. Held until the next write().
     */
    setInfluencers(src: Float32Array, count: number): void {
        const e = this.layout.entries.find((x) => x.name === "u_fxInfluencers");
        if (!e) return;
        const n = Math.min(count | 0, FX_INFLUENCER_COUNT);
        if (n <= 0 && this.influencersSet === 0) return; // already all zero
        const at = e.offset / 4;
        for (let i = 0; i < n * 4; i++) this.scratch[at + i] = src[i];
        this.scratch.fill(0, at + n * 4, at + FX_INFLUENCER_COUNT * 4);
        this.influencersSet = n;
    }

    private influencersSet = 0;

    /** The ripple sources last set (debug). */
    getRipples(): number[][] {
        const e = this.layout.entries.find((x) => x.name === "u_fxRipples");
        if (!e) return [];
        const at = e.offset / 4;
        const out: number[][] = [];
        for (let i = 0; i < FX_RIPPLE_COUNT; i++) {
            const r = Array.from(this.scratch.subarray(at + i * 4, at + i * 4 + 4));
            if (r[2] > 0) out.push(r);
        }
        return out;
    }

    /** Writes the frame's values into the scratch array and the PicoGL buffer, and uploads it. */
    write(v: FxFrameValues): void {
        for (const key in v) this.scratch[this.slot.get(key as keyof FxFrameValues)!] = v[key as keyof FxFrameValues];
        for (const it of this.items) this.buffer.set(it.index, it.view);
        this.buffer.update();
    }
}
