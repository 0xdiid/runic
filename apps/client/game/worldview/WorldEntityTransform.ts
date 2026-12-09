import { mat4, vec3 } from "gl-matrix";
import type { Position } from "./WorldEntity";

/** Compose absolute entity pose with the existing view-space animation transform.
 * Scenery/actors are stored around the rebuild anchor, in world tile units.
 * Shader contract: result * view * point = animation * view * pose * point.
 */
export function composeWorldEntityTransform(
    anchorX: number, anchorZ: number, position: Position,
    view: mat4, animation: mat4,
): Float32Array {
    const inverseView = mat4.invert(mat4.create(), view);
    if (!inverseView) return Float32Array.from(animation);
    const pose = createWorldEntityPose(anchorX, anchorZ, position);
    const result = mat4.multiply(mat4.create(), view, pose);
    mat4.multiply(result, result, inverseView);
    mat4.multiply(result, animation, result);
    return result as Float32Array;
}

/** World-space pose shared by rendering and passenger camera follow. */
export function createWorldEntityPose(anchorX: number, anchorZ: number, position: Position): mat4 {
    const pose = mat4.create();
    mat4.translate(pose, pose, [position.x / 128, position.y / 128, position.z / 128]);
    mat4.rotateY(pose, pose, (position.orientation & 2047) * Math.PI / 1024);
    mat4.translate(pose, pose, [-anchorX, 0, -anchorZ]);
    return pose;
}

/** Conservative world-space bounds for a rotating overlay's tile footprint. */
export function transformWorldEntityBounds(
    minX: number, minZ: number, maxX: number, maxZ: number, pose: mat4,
): { minX: number; minZ: number; maxX: number; maxZ: number } {
    const bounds = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
    for (const x of [minX, maxX]) for (const z of [minZ, maxZ]) {
        const point = vec3.transformMat4(vec3.create(), [x, 0, z], pose);
        bounds.minX = Math.min(bounds.minX, point[0]);
        bounds.minZ = Math.min(bounds.minZ, point[2]);
        bounds.maxX = Math.max(bounds.maxX, point[0]);
        bounds.maxZ = Math.max(bounds.maxZ, point[2]);
    }
    return bounds;
}
