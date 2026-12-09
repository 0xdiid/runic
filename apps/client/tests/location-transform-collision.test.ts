// @test-environment: unit
import assert from 'node:assert/strict';
import { LocType } from '../rs/config/loctype/LocType';
import { VarManager } from '../rs/config/vartype/VarManager';
import { Scene } from '../rs/scene/Scene';
import { SceneBuilder, LocLoadType } from '../rs/scene/SceneBuilder';

const root: LocType = Object.assign(Object.create(LocType.prototype), {
    id: 100, sizeX: 3, sizeY: 1, clipType: 2, blocksProjectile: true,
    seqId: -1, seqRandomStart: false, isInteractive: 1, contourGroundType: 0,
    transformVarbit: -1, transformVarp: 47, transforms: [101, -1],
});
const child: LocType = Object.assign(Object.create(LocType.prototype), {
    id: 101, sizeX: 7, sizeY: 8, clipType: 0, blocksProjectile: false,
    seqId: -1, seqRandomStart: false, isInteractive: 1, contourGroundType: 0,
});
const builder: SceneBuilder = Object.assign(Object.create(SceneBuilder.prototype), {
    locOverrides: new Map(),
    locTypeLoader: { load: (id: number) => {
        assert(id === 100 || id === 101);
        return id === 100 ? root : child;
    } },
});
const OBJECT = 0x100;
const PROJECTILE = 0x20000;
for (const value of [0, 1]) {
    const vars = new VarManager({
        load: () => { throw new Error('This fixture uses a varp, not a varbit'); },
        getCount: () => 0,
        clearCache() {},
    });
    vars.setVarp(47, value);
    assert.equal(root.transform(vars, builder.locTypeLoader), value === 0 ? child : undefined);
    // The worker's actual scene builder uses declared geometry, including when
    // the renderer resolves a differently sized or hidden appearance.
    const scene = new Scene(4, 32, 32);
    builder.addLoc(scene, 0, 4, 5, 100, 10, 1, scene.collisionMaps[0], LocLoadType.NO_MODELS);
    for (let x = 2; x <= 12; x++) {
        for (let y = 2; y <= 12; y++) {
            const blocked = x === 4 && y >= 5 && y <= 7;
            assert.equal(scene.collisionMaps[0].getFlag(x, y) & (OBJECT | PROJECTILE),
                blocked ? OBJECT | PROJECTILE : 0, `var=${value}, tile=${x},${y}`);
        }
    }
}
// Replacing the declared geometry is distinct from resolving its appearance.
const replaced = new Scene(4, 32, 32);
builder.addLoc(replaced, 0, 4, 5, 101, 10, 1, replaced.collisionMaps[0], LocLoadType.NO_MODELS);
assert.equal(replaced.collisionMaps[0].getFlag(4, 6) & (OBJECT | PROJECTILE), 0);
console.log('Location appearance transforms preserve declared collision; explicit geometry selects its own collider');
