/**
 * HDR resolve (Phase 7): when the scene colour is RGBA16F, this turns the finished frame back into the 8-bit image the
 * present expects. One full-screen pass from the float frame texture into an RGBA8 texture, 1:1 (a texelFetch, so the
 * PSX pixel grid is untouched). The curve is the identity up to HDR_KNEE, so everything an LDR frame could hold comes
 * through unchanged, and above it a soft shoulder (applied to the brightest channel, which keeps the hue) rolls the
 * extra range into the last 1 - knee of the output instead of clipping it.
 */
import type { App, DrawCall, Framebuffer, Program, Texture, VertexArray } from "picogl";

import { POST_VERT } from "./bloomShaders";

/** Where the shoulder starts: 0.8 keeps the whole LDR range of the stock scene (highlights top out near 0.8 there) untouched. */
export const HDR_KNEE = 0.8;

/** The tone curve, mirrored in the shader below and unit-tested: identity to the knee, then an exponential shoulder to 1. */
export function hdrShoulder(x: number, knee: number = HDR_KNEE): number {
    if (x <= knee) return x;
    const room = 1 - knee;
    return knee + room * (1 - Math.exp(-(x - knee) / room));
}

export const RESOLVE_FRAG = `#version 300 es
precision highp float;
uniform highp sampler2D u_frame;
uniform float u_knee;
out vec4 fragColor;
void main() {
    vec4 c = texelFetch(u_frame, ivec2(gl_FragCoord.xy), 0);
    float m = max(c.r, max(c.g, c.b));
    if (m > u_knee) {
        float room = 1.0 - u_knee;
        float mapped = u_knee + room * (1.0 - exp(-(m - u_knee) / room));
        c.rgb *= mapped / m;
    }
    fragColor = vec4(clamp(c.rgb, 0.0, 1.0), c.a);
}
`;

export class HdrResolve {
    private target: { w: number; h: number; tex: Texture; fb: Framebuffer } | undefined;
    private program: Program | undefined;
    private call: DrawCall | undefined;
    private quad: VertexArray | undefined;
    private failed = false;

    constructor(private readonly app: App) {}

    get ok(): boolean {
        return !this.failed;
    }

    /** Number of live GL targets (tests, the debug overlay). */
    get targetCount(): number {
        return this.target ? 1 : 0;
    }

    private build(): void {
        const app = this.app;
        const gl = app.gl;
        this.quad = app
            .createVertexArray()
            .vertexAttributeBuffer(0, app.createVertexBuffer(gl.FLOAT, 2, new Float32Array([-1, 1, -1, -1, 1, -1, -1, 1, 1, -1, 1, 1])));
        this.program = app.createProgram(POST_VERT, RESOLVE_FRAG);
        this.call = app.createDrawCall(this.program, this.quad);
    }

    /**
     * Resolves `input` (RGBA16F, `w` x `h`) into the 8-bit texture and returns it; on a build failure returns `input`
     * (the present then clamps it, which is what an 8-bit default framebuffer does anyway). `restoreCull` puts face
     * culling back the way the scene leaves it.
     */
    run(input: Texture, w: number, h: number, restoreCull: boolean): Texture {
        if (this.failed) return input;
        const app = this.app;
        const gl = app.gl;
        try {
            if (!this.program) this.build();
        } catch (e) {
            console.warn("[fx] hdr resolve shader failed to compile; presenting the float frame clamped", e);
            this.failed = true;
            this.release();
            return input;
        }
        if (!this.target || this.target.w !== w || this.target.h !== h) {
            this.freeTarget();
            const tex = app.createTexture2D(w, h, { minFilter: gl.NEAREST, magFilter: gl.NEAREST, wrapS: gl.CLAMP_TO_EDGE, wrapT: gl.CLAMP_TO_EDGE });
            this.target = { w, h, tex, fb: app.createFramebuffer().colorTarget(0, tex) };
        }
        app.disable(gl.DEPTH_TEST).disable(gl.CULL_FACE).disable(gl.BLEND);
        gl.depthMask(false);
        app.drawFramebuffer(this.target.fb).viewport(0, 0, w, h);
        this.call!.texture("u_frame", input).uniform("u_knee", HDR_KNEE).draw();
        if (restoreCull) app.enable(gl.CULL_FACE);
        return this.target.tex;
    }

    private freeTarget(): void {
        this.target?.fb.delete();
        this.target?.tex.delete();
        this.target = undefined;
    }

    /** Frees the 8-bit target (hdr switched off or the frame resized); the programs stay. */
    release(): void {
        this.freeTarget();
    }

    dispose(): void {
        this.freeTarget();
        this.program?.delete();
        this.program = undefined;
        this.quad?.delete();
        this.quad = undefined;
        this.call = undefined;
    }
}
