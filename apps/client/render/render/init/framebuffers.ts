import {
    PicoGL,
} from "picogl";

import { vfxHdrCommit, vfxHdrWanted, vfxResize } from "../../vfx";
import type { WebGLOsrsRendererHost } from "../hostInterface";

export function initFramebuffers(host: WebGLOsrsRendererHost, ): void {

        host.initFramebuffer();
        host.initTextureFramebuffer();
        vfxResize(host.app.width | 0, host.app.height | 0, host.sceneRenderWidth | 0, host.sceneRenderHeight | 0);
    
}

export function initFramebuffer(host: WebGLOsrsRendererHost, ): void {

        host.framebuffer?.delete();
        host.colorTarget?.delete();
        host.depthTarget?.delete();

        const sceneSize = host.getSceneRenderSize();
        host.sceneRenderWidth = sceneSize.width | 0;
        host.sceneRenderHeight = sceneSize.height | 0;

        let samples = 0;
        if (host.msaaEnabled) {
            samples = host.gl.getParameter(PicoGL.MAX_SAMPLES);
        }

        // Renderer VFX HDR scene colour (opt-in): RGBA16F where the float render targets exist; RGBA8 otherwise, as ever
        const hdr = vfxHdrWanted(host.gl);
        vfxHdrCommit("scene", hdr);
        host.colorTarget = host.app.createRenderbuffer(
            host.sceneRenderWidth,
            host.sceneRenderHeight,
            hdr ? PicoGL.RGBA16F : PicoGL.RGBA8,
            samples,
        );
        host.depthTarget = host.app.createRenderbuffer(
            host.sceneRenderWidth,
            host.sceneRenderHeight,
            PicoGL.DEPTH_COMPONENT24,
            samples,
        );
        host.framebuffer = host.app
            .createFramebuffer()
            .colorTarget(0, host.colorTarget)
            .depthTarget(host.depthTarget);

        host.needsFramebufferUpdate = false;
    
}

export function initTextureFramebuffer(host: WebGLOsrsRendererHost, 
        width: number = host.app.width,
        height: number = host.app.height,
    ): void {

        host.textureFramebuffer?.delete();
        host.textureColorTarget?.delete();
        host.textureDepthTarget?.delete();
        const hdr = vfxHdrWanted(host.gl);
        vfxHdrCommit("frame", hdr);
        host.textureColorTarget = host.app.createTexture2D(width, height, {
            ...(hdr ? { internalFormat: PicoGL.RGBA16F } : {}),
            minFilter: PicoGL.LINEAR,
            magFilter: PicoGL.LINEAR,
        });
        host.textureDepthTarget = host.app.createRenderbuffer(
            width,
            height,
            PicoGL.DEPTH_COMPONENT24,
            0,
        );
        host.textureFramebuffer = host.app
            .createFramebuffer()
            .colorTarget(0, host.textureColorTarget)
            .depthTarget(host.textureDepthTarget);
    
}
