import { describe, expect, it } from "vitest";

import { loadLibraryMeshes } from "./library.ts";

describe("GET /api/library/meshes (loadLibraryMeshes)", () => {
    it("serves every library object with its mesh, lighting and a stable hash", async () => {
        const { lib, body } = await loadLibraryMeshes(true);
        // the framework's objects: no game has registered its own or its generated ones (objects/game.ts)
        expect(lib.objects.length).toBe(32);
        expect(lib.hash).toMatch(/^[0-9a-f]{16}$/);
        for (const o of lib.objects) {
            expect(o.mesh.faces.length).toBe(o.triangles);
            expect(o.triangles).toBeLessThanOrEqual(o.budget);
            for (const f of o.mesh.faces) for (const i of [f.a, f.b, f.c]) expect(i).toBeLessThan(o.mesh.vertices.length);
        }
        expect(lib.objects.find((o) => o.key === "drywall")?.cornerMesh).toBeTruthy();
        expect(JSON.parse(body).hash).toBe(lib.hash);
        expect((await loadLibraryMeshes(true)).lib.hash).toBe(lib.hash);
    });
});
