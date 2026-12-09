import { ActorAnimationClip } from "../../../game/actor/ActorAnimation";
import type { WebGLOsrsRendererHost } from "../hostInterface";

export function _buildAnimClipMeta(host: WebGLOsrsRendererHost, seqId: number): ActorAnimationClip | undefined {

        return host.playerRenderer.buildAnimClipMeta(seqId);
    
}
