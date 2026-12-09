import { describe, expect, it } from "vitest";

import { blendLight, litColours, normals, rsRotate, transform, LIGHT, type MeshJson } from "./light.ts";
import { hslToRgb, packHsl } from "./palette.ts";

// a unit-ish box's top (y = -10, facing up: y is down) and its south face (z = -10)
const quadMesh = (): MeshJson => ({
    vertices: [
        [-10, -10, -10],
        [10, -10, -10],
        [10, -10, 10],
        [-10, -10, 10],
        [-10, 0, -10],
        [10, 0, -10],
    ],
    faces: [
        { a: 0, b: 1, c: 2, color: packHsl(10, 3, 80) }, // top, normal -y
        { a: 0, b: 5, c: 1, color: packHsl(10, 3, 80), renderType: 1 }, // south, flat, normal -z
    ],
});

describe("palette (ColorUtil.HSL_RGB_MAP)", () => {
    it("matches known entries of the client's table", () => {
        expect(hslToRgb(0)).toBe(1); // black is stored as 1
        expect(hslToRgb(127)).toBe(0xfefdfd); // the table's white (saturation offset 1/16 even at s = 0)
    });
});

describe("lighting (ModelData.light)", () => {
    it("blendLight scales lightness and clamps to 2..126", () => {
        expect(blendLight(packHsl(1, 1, 100), 64)).toBe(packHsl(1, 1, 50));
        expect(blendLight(packHsl(1, 1, 100), 0)).toBe(packHsl(1, 1, 2));
        expect(blendLight(packHsl(1, 1, 100), 255)).toBe(packHsl(1, 1, 126));
    });
    it("lights faces turned to the light brighter, and the light stays fixed to the world", () => {
        const m = quadMesh();
        const n = normals(m);
        const c = litColours(m, n, 30, 500);
        expect(c.length).toBe(6);
        const lum = (rgb: number) => ((rgb >> 16) & 255) + ((rgb >> 8) & 255) + (rgb & 255);
        // the south face faces the light's -z: it is lit; turned to face north (rot 2) it gets darker
        const turned = transform(m, 2);
        const c2 = litColours(turned, normals(turned), 30, 500);
        expect(lum(c[3])).toBeGreaterThan(lum(c2[3]));
        // spinning the model by yaw is the same as lighting it with the light turned back
        const spun = litColours(m, n, 30, 500, rsRotate(LIGHT, -Math.PI));
        expect(spun[3]).toBe(c2[3]);
    });
    it("quarter turns follow ModelData.rotate90 (x' = z, z' = -x) and the mirror flips z and winding", () => {
        const m: MeshJson = { vertices: [[1, 2, 3]], faces: [{ a: 0, b: 0, c: 0, color: 0 }] };
        expect(transform(m, 1).vertices[0]).toEqual([3, 2, -1]);
        expect(transform(m, 2).vertices[0]).toEqual([-1, 2, -3]);
        expect(transform(m, 3).vertices[0]).toEqual([-3, 2, 1]);
        const mm = transform({ vertices: [[1, 2, 3], [0, 0, 0], [5, 5, 5]], faces: [{ a: 0, b: 1, c: 2, color: 0 }] }, 0, true);
        expect(mm.vertices[0]).toEqual([1, 2, -3]);
        expect(mm.faces[0]).toMatchObject({ a: 2, b: 1, c: 0 });
    });
});
