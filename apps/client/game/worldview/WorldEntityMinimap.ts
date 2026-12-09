import { mat4, vec3 } from "gl-matrix";
import type { WorldViewManager } from "./WorldViewManager";
import { createWorldEntityPose } from "./WorldEntityTransform";

/** Minimap actors use the same world pose as scenery and the passenger camera. */
export function projectMinimapPoint(
    manager: WorldViewManager | undefined, worldViewId: number,
    x: number, y: number, inverse = false,
): {x:number;y:number} {
    if (worldViewId < 0 || !manager) return {x,y};
    const view=manager.getWorldView(worldViewId),entity=manager.getWorldEntity(worldViewId);
    if (!view || !entity?.hasReceivedPosition) return {x,y};
    const pose=createWorldEntityPose(view.worldX,view.worldY,entity.position);
    if (inverse && !mat4.invert(pose,pose)) return {x,y};
    const result=vec3.transformMat4(vec3.create(),[x,0,y],pose);
    return {x:result[0],y:result[2]};
}
