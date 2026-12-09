// @test-environment: unit
import assert from "node:assert/strict";
import { Model2DRenderer } from "../ui/model/Model2DRenderer";

// Exercise the real triangle rasterizer and RGBA export without a DOM or cache.
const renderer: any = new Model2DRenderer({} as any, {} as any, {} as any);
renderer.getTexture = () => ({size: 1, pixels: new Int32Array([0xff80c040])});
function render(transparencies: number[], textured: boolean): Uint8ClampedArray {
    const n = transparencies.length;
    const model: any = {
        verticesCount: 3, verticesX: [-12,0,12], verticesY: [-12,12,-12], verticesZ: [0,0,0],
        faceCount: n, indices1: Array(n).fill(0), indices2: Array(n).fill(1), indices3: Array(n).fill(2),
        faceColors1: Array(n).fill(textured ? 128 : 960),
        faceColors2: Array(n).fill(textured ? 128 : 960),
        faceColors3: Array(n).fill(textured ? 128 : -1),
        faceAlphas: Int8Array.from(transparencies),
        faceTextures: textured ? new Int16Array(n) : undefined,
        uvs: textured ? new Float32Array(n * 6) : undefined,
    };
    return renderer.renderModelSoftwareToPixels(model,
        {id:0,xan2d:0,yan2d:0,zan2d:0,zoom2d:256,offsetX2d:0,offsetY2d:0},64,64,false);
}
const center = (rgba: Uint8ClampedArray) => Array.from(rgba.slice((32*64+32)*4,(32*64+32)*4+4));
for (const textured of [false, true]) {
    const opaque = center(render([0],textured));
    assert.equal(opaque[3],255,"fixture triangle covers the sample");
    assert.deepEqual(center(render([255],textured)),[0,0,0,0]);
    const half = center(render([127],textured));
    assert.equal(half[3],128,"face opacity must survive export to the overlay canvas");
    assert.deepEqual(half.slice(0,3),opaque.slice(0,3),"canvas expects straight RGB, not RGB darkened against black");
    assert.equal(center(render([127,127],textured))[3],192,"overlapping translucent faces accumulate source-over alpha");
    assert.deepEqual(center(render([0,255],textured)),opaque,"transparent faces preserve an existing pixel");
    assert.deepEqual(center(render([127,0],textured)),opaque,"opaque faces cover earlier translucent faces");
}
renderer.getTexture = () => ({size: 1, pixels: new Int32Array([0xff000000])});
assert.deepEqual(center(render([0], true)), [0,0,0,255], "opaque black is not a transparency sentinel");
assert.deepEqual(center(render([127], true)), [0,0,0,128], "fading black retains coverage without a blue sentinel pixel");
console.log("Flat and textured widget models preserve partial alpha, straight color and source-over coverage");
