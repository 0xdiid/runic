/**
 * The particle pass (RENDERER-VFX-AUDIT.md E5): draws every planned emitter batch into the scene framebuffer after the
 * alpha passes, depth-tested against the scene, depth writes off. One instanced draw per preset batch.
 *
 * GL state: the scene leaves cull, depth test and SRC_ALPHA/ONE_MINUS_SRC_ALPHA blending on with depth writes on
 * (render/init/core.ts; assumed, not queried, as in BloomPass). The pass turns cull and depth writes off, picks its
 * blend per batch, and puts all of that back before returning. It binds no framebuffer and moves no viewport.
 *
 * No picogl value imports (raw GL enums), so this file stays loadable in Node.
 */
import type { App, Program, UniformBuffer, VertexArray, VertexBuffer, DrawCall } from "picogl";

import { psxAvailable } from "../../psx/psx";
import { FX_BLOCK_NAME } from "../uniforms";
import { type Batch, EMITTER_FLOATS, MAX_EMITTERS_PER_PRESET } from "./emitters";
import { particleFragment, particleVertex } from "./particleShaders";
import { PARTICLE_PRESETS, PARTICLE_PRESET_NAMES, packPreset } from "./presets";

// GL enums (WebGL2), spelled out
const GL_FLOAT_MAT3x4 = 0x8b68;
const GL_DYNAMIC_DRAW = 0x88e8;
const GL_SRC_ALPHA = 0x0302;
const GL_ONE = 1;
const GL_ZERO = 0;
const GL_ONE_MINUS_SRC_ALPHA = 0x0303;

type Slot = { buffer: VertexBuffer; vao: VertexArray; call: DrawCall };

export class ParticlePass {
    private program: Program | undefined;
    private slots: (Slot | undefined)[] = [];
    private failed = false;
    private readonly presetData: Float32Array[] = PARTICLE_PRESET_NAMES.map((n) => packPreset(PARTICLE_PRESETS[n]));
    private readonly res = new Float32Array(2);

    constructor(private readonly app: App) {}

    get ok(): boolean {
        return !this.failed;
    }

    private slot(preset: number): Slot {
        let s = this.slots[preset];
        if (s) return s;
        const app = this.app;
        const buffer = app.createMatrixBuffer(GL_FLOAT_MAT3x4 as never, new Float32Array(MAX_EMITTERS_PER_PRESET * EMITTER_FLOATS), GL_DYNAMIC_DRAW);
        const vao = app.createVertexArray().instanceAttributeBuffer(0, buffer);
        const call = app.createDrawCall(this.program!, vao);
        s = { buffer, vao, call };
        this.slots[preset] = s;
        return s;
    }

    /**
     * Draws the batches. `sceneUbo` and `fxUbo` are the frame's SceneUniforms and FxUniforms buffers; `width/height`
     * the scene framebuffer size in pixels.
     */
    draw(batches: readonly Batch[], sceneUbo: UniformBuffer, fxUbo: UniformBuffer, width: number, height: number): void {
        if (this.failed || batches.length === 0) return;
        if (!this.program) {
            try {
                this.program = this.app.createProgram(particleVertex(psxAvailable()), particleFragment(psxAvailable()));
            } catch (e) {
                console.warn("[fx] particle shaders failed to compile; particles disabled", e);
                this.failed = true;
                this.dispose();
                return;
            }
        }
        const app = this.app;
        const gl = app.gl;
        this.res[0] = width;
        this.res[1] = height;
        app.disable(gl.CULL_FACE);
        gl.depthMask(false);
        let blend = "";
        for (const b of batches) {
            const preset = PARTICLE_PRESETS[PARTICLE_PRESET_NAMES[b.preset]];
            if (blend !== preset.blend) {
                blend = preset.blend;
                // colour: additive or straight alpha; destination alpha is left alone
                if (blend === "add") gl.blendFuncSeparate(GL_SRC_ALPHA, GL_ONE, GL_ZERO, GL_ONE);
                else gl.blendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_ZERO, GL_ONE);
            }
            const s = this.slot(b.preset);
            s.buffer.data(b.data.subarray(0, b.emitters * EMITTER_FLOATS));
            s.call
                .uniformBlock("SceneUniforms", sceneUbo)
                .uniformBlock(FX_BLOCK_NAME, fxUbo)
                .uniform("u_p[0]", this.presetData[b.preset]) // PicoGL names an array uniform by its first element
                .uniform("u_res", this.res)
                .drawRanges([0, 6 * b.maxSlots, b.emitters])
                .draw();
        }
        // back to what the scene leaves behind
        gl.blendFuncSeparate(GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA, GL_SRC_ALPHA, GL_ONE_MINUS_SRC_ALPHA);
        gl.depthMask(true);
        app.enable(gl.CULL_FACE);
    }

    dispose(): void {
        for (const s of this.slots) {
            s?.vao.delete();
            s?.buffer.delete();
        }
        this.slots = [];
        this.program?.delete();
        this.program = undefined;
    }
}
