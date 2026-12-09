import { vec3 } from "gl-matrix";

export class Ray {
    readonly origin: vec3;
    readonly direction: vec3;

    constructor(origin: vec3, direction: vec3) {
        this.origin = vec3.clone(origin);
        this.direction = vec3.clone(direction);
        const len = vec3.length(this.direction);
        if (len > 0 && Math.abs(len - 1) > 1e-6) {
            vec3.scale(this.direction, this.direction, 1 / len);
        }
    }

    at(t: number, out?: vec3): vec3 {
        const target = out ? out : vec3.create();
        target[0] = this.origin[0] + this.direction[0] * t;
        target[1] = this.origin[1] + this.direction[1] * t;
        target[2] = this.origin[2] + this.direction[2] * t;
        return target;
    }
}

export type RayBoxHit = {
    tMin: number;
    tMax: number;
};

export function rayIntersectsBox(
    ray: Ray,
    min: readonly [number, number, number],
    max: readonly [number, number, number],
): RayBoxHit | null {
    let tMin = -Infinity;
    let tMax = Infinity;

    for (let axis = 0; axis < 3; axis++) {
        const origin = ray.origin[axis];
        const dir = ray.direction[axis];
        const invDir = dir !== 0 ? 1 / dir : Number.POSITIVE_INFINITY;
        let t0 = (min[axis] - origin) * invDir;
        let t1 = (max[axis] - origin) * invDir;

        if (t0 > t1) {
            const tmp = t0;
            t0 = t1;
            t1 = tmp;
        }

        if (t0 > tMin) tMin = t0;
        if (t1 < tMax) tMax = t1;
        if (tMax < tMin) {
            return null;
        }
    }

    if (tMax < 0) {
        return null;
    }

    return { tMin, tMax };
}

