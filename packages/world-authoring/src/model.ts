// RS model format, version 1 (trailer 0xFF 0xFF). Writer derived from the layout that
// runecopy apps/client/rs/model/ModelData.ts `decodeV1` (line 1179) reads; `decodeModelV1` below is a
// port of that decoder restricted to untextured models and is what the round-trip test checks against.
// Characters add the skins: a label per vertex (the rig
// segment that moves it, `hasVertexSkins`) and optionally per face (`hasFaceSkins`, for ALPHA/LIGHT); the
// client groups vertices by label in ModelData.computeAnimationTables. A mesh without labels encodes to
// exactly the bytes it did before.
//
// Conventions (observed in the stock cache, see docs/assets/STYLE.md): x east, y DOWN (negative is up,
// floor at 0), z north; a 1x1 tile spans -64..64 on x and z; one storey is 240 units. Face colours are
// 16-bit HSL: hue 6 bits << 10 | saturation 3 bits << 7 | lightness 7 bits.

import { ByteReader, ByteWriter, concat } from "./bytes.ts";

export type Face = {
    /** vertex indices; the client's lighting normal is cross(b-a, c-a) */
    a: number;
    b: number;
    c: number;
    /** packed HSL, 0..65535 */
    color: number;
    /** 0 = Gouraud (vertex normals shared across faces), 1 = flat (face normal), 2 = hidden (a joint marker's face) */
    renderType?: 0 | 1 | 2;
    /** 0..10; higher draws later within an object (default: the model priority) */
    priority?: number;
    /** 0 opaque .. 253 nearly transparent (254/255 are reserved by the client) */
    alpha?: number;
    /** a texture id (the textures index, archive 0): the face is drawn textured, lit by lightness only (PSX exploration) */
    texture?: number;
    /** index into `Mesh.texTriangles`: the planar frame its UVs come from; omitted = the face's own corners (0,0),(1,0),(0,1) */
    texCoord?: number;
};

export type Mesh = {
    vertices: Array<[number, number, number]>;
    faces: Face[];
    /** model-wide priority 0..10 when no face sets its own */
    priority?: number;
    /** per vertex: the vertex skin (animation label 0..255), written as the model's vertex skins */
    labels?: number[];
    /** per face: the face skin (label 0..255 for ALPHA / LIGHT transforms), written as the face skins */
    faceLabels?: number[];
    /**
     * texture triangles (all "simple", type 0): vertex indices P, M, N. The client's TextureMapper gives a vertex the
     * coordinates (u, v) of its position in the frame (P->M, P->N) projected along PM x PN, so P is uv (0,0), M (1,0),
     * N (0,1). At most 255 per model, and per merged player (the client's merge stores the index in an Int8Array, read & 0xff).
     */
    texTriangles?: Array<[number, number, number]>;
};

export function packHsl(hue: number, sat: number, light: number): number {
    if (hue < 0 || hue > 63 || sat < 0 || sat > 7 || light < 0 || light > 127) {
        throw new RangeError(`hsl out of range: ${hue},${sat},${light}`);
    }
    return (hue << 10) | (sat << 7) | light;
}

export function unpackHsl(c: number): [number, number, number] {
    return [(c >> 10) & 63, (c >> 7) & 7, c & 127];
}

export function encodeModelV1(mesh: Mesh): Uint8Array {
    const vc = mesh.vertices.length;
    const fc = mesh.faces.length;
    if (vc > 65535 || fc > 65535) throw new RangeError("model too large");

    const hasRenderTypes = mesh.faces.some((f) => f.renderType !== undefined && f.renderType !== 0);
    const perFacePriority = mesh.faces.some((f) => f.priority !== undefined);
    const hasAlpha = mesh.faces.some((f) => f.alpha !== undefined && f.alpha !== 0);
    const modelPriority = perFacePriority ? 255 : (mesh.priority ?? 0);
    const labelBytes = (ls: number[] | undefined, n: number, what: string): Uint8Array | undefined => {
        if (!ls) return undefined;
        if (ls.length !== n) throw new RangeError(`${what}: ${ls.length} labels for ${n}`);
        const w = new ByteWriter(n);
        for (const l of ls) {
            if (!Number.isInteger(l) || l < 0 || l > 255) throw new RangeError(`${what} label out of range: ${l}`);
            w.u8(l);
        }
        return w.toBytes();
    };
    const tex = mesh.texTriangles ?? [];
    const hasTextures = mesh.faces.some((f) => f.texture !== undefined);
    if (tex.length > 255) throw new RangeError(`${tex.length} texture triangles (max 255)`);
    const vertexSkins = labelBytes(mesh.labels, vc, "vertex");
    const faceSkins = labelBytes(mesh.faceLabels, fc, "face");

    const vertexFlags = new ByteWriter(vc);
    const xs = new ByteWriter(vc * 2);
    const ys = new ByteWriter(vc * 2);
    const zs = new ByteWriter(vc * 2);
    let lx = 0;
    let ly = 0;
    let lz = 0;
    for (const [x, y, z] of mesh.vertices) {
        const dx = x - lx;
        const dy = y - ly;
        const dz = z - lz;
        let flag = 0;
        if (dx !== 0) {
            flag |= 1;
            xs.smart2(dx);
        }
        if (dy !== 0) {
            flag |= 2;
            ys.smart2(dy);
        }
        if (dz !== 0) {
            flag |= 4;
            zs.smart2(dz);
        }
        vertexFlags.u8(flag);
        lx = x;
        ly = y;
        lz = z;
    }

    const renderTypes = new ByteWriter(fc);
    const compressTypes = new ByteWriter(fc);
    const priorities = new ByteWriter(fc);
    const alphas = new ByteWriter(fc);
    const indices = new ByteWriter(fc * 3);
    const colors = new ByteWriter(fc * 2);
    const materials = new ByteWriter(fc * 2);
    const texCoords = new ByteWriter(fc);
    let last = 0;
    for (const f of mesh.faces) {
        for (const i of [f.a, f.b, f.c]) {
            if (i < 0 || i >= vc) throw new RangeError(`face index ${i} out of range`);
        }
        // every face written as compress type 1 (three explicit indices, delta-coded)
        compressTypes.u8(1);
        indices.smart2(f.a - last);
        indices.smart2(f.b - f.a);
        indices.smart2(f.c - f.b);
        last = f.c;
        colors.u16(f.color);
        if (hasTextures) {
            materials.u16(f.texture === undefined ? 0 : f.texture + 1);
            if (f.texture !== undefined && tex.length) {
                if (f.texCoord !== undefined && (f.texCoord < 0 || f.texCoord >= tex.length)) throw new RangeError(`texCoord ${f.texCoord} out of range`);
                texCoords.u8(f.texCoord === undefined ? 0 : f.texCoord + 1);
            }
        }
        if (hasRenderTypes) renderTypes.u8(f.renderType ?? 0);
        if (perFacePriority) priorities.u8(f.priority ?? mesh.priority ?? 0);
        if (hasAlpha) {
            const a = f.alpha ?? 0;
            if (a < 0 || a > 253) throw new RangeError(`alpha out of range: ${a}`);
            alphas.u8(a);
        }
    }

    const footer = new ByteWriter(23);
    footer.u16(vc).u16(fc).u8(tex.length); // texture face count
    footer.u8(hasRenderTypes ? 1 : 0); // flags: bit0 face render types; no particles/billboards/version
    footer.u8(modelPriority);
    footer.u8(hasAlpha ? 1 : 0);
    footer.u8(faceSkins ? 1 : 0); // face skins
    footer.u8(hasTextures ? 1 : 0); // face textures
    footer.u8(vertexSkins ? 1 : 0); // vertex skins
    footer.u16(xs.length).u16(ys.length).u16(zs.length);
    footer.u16(indices.length);
    footer.u16(texCoords.length); // texture indices length
    footer.u8(0xff).u8(0xff);

    // section order from decodeV1's offset arithmetic
    const texTypes = new Uint8Array(tex.length); // all type 0 (simple)
    const simple = new ByteWriter(tex.length * 6);
    for (const [p, m, n] of tex) for (const i of [p, m, n]) {
        if (i < 0 || i >= vc) throw new RangeError(`texture triangle vertex ${i} out of range`);
        simple.u16(i);
    }
    return concat([
        texTypes,
        vertexFlags.toBytes(),
        hasRenderTypes ? renderTypes.toBytes() : new Uint8Array(0),
        compressTypes.toBytes(),
        perFacePriority ? priorities.toBytes() : new Uint8Array(0),
        faceSkins ?? new Uint8Array(0),
        vertexSkins ?? new Uint8Array(0),
        hasAlpha ? alphas.toBytes() : new Uint8Array(0),
        indices.toBytes(),
        hasTextures ? materials.toBytes() : new Uint8Array(0),
        texCoords.toBytes(),
        colors.toBytes(),
        xs.toBytes(),
        ys.toBytes(),
        zs.toBytes(),
        simple.toBytes(),
        footer.toBytes(),
    ]);
}

/** Port of ModelData.decodeV1 for untextured models (the subset we write), with vertex and face skins. */
export function decodeModelV1(data: Uint8Array): Mesh {
    if (data[data.length - 1] !== 0xff || data[data.length - 2] !== 0xff) {
        throw new Error("not a version-1 model");
    }
    const h = new ByteReader(data);
    h.offset = data.length - 23;
    const vc = h.u16();
    const fc = h.u16();
    const texFaceCount = h.u8();
    const flags = h.u8();
    const hasRenderTypes = (flags & 1) === 1;
    const modelPriority = h.u8();
    const hasAlpha = h.u8();
    const hasFaceSkins = h.u8();
    const hasFaceTextures = h.u8();
    const hasVertexSkins = h.u8();
    const xLen = h.u16();
    const yLen = h.u16();
    const zLen = h.u16();
    const idxLen = h.u16();
    h.u16(); // texture indices
    if (texFaceCount || hasFaceTextures) {
        throw new Error("decodeModelV1 port: textures unsupported");
    }

    let o = texFaceCount + vc;
    const vertexFlagsOff = texFaceCount;
    const renderTypesOff = o;
    if (hasRenderTypes) o += fc;
    const compressOff = o;
    o += fc;
    const prioOff = o;
    if (modelPriority === 255) o += fc;
    const faceSkinOff = o;
    if (hasFaceSkins === 1) o += fc;
    const vertexSkinOff = o;
    if (hasVertexSkins === 1) o += vc;
    const alphaOff = o;
    if (hasAlpha === 1) o += fc;
    const idxOff = o;
    o += idxLen;
    const colorOff = o;
    o += fc * 2;
    const xOff = o;
    o += xLen;
    const yOff = o;
    o += yLen;
    const zOff = o;
    o += zLen;

    const vf = new ByteReader(data);
    vf.offset = vertexFlagsOff;
    const bx = new ByteReader(data);
    bx.offset = xOff;
    const by = new ByteReader(data);
    by.offset = yOff;
    const bz = new ByteReader(data);
    bz.offset = zOff;
    const vertices: Array<[number, number, number]> = [];
    let lx = 0;
    let ly = 0;
    let lz = 0;
    for (let i = 0; i < vc; i++) {
        const flag = vf.u8();
        if (flag & 1) lx += bx.smart2();
        if (flag & 2) ly += by.smart2();
        if (flag & 4) lz += bz.smart2();
        vertices.push([lx, ly, lz]);
    }

    const colors = new ByteReader(data);
    colors.offset = colorOff;
    const rt = new ByteReader(data);
    rt.offset = renderTypesOff;
    const pr = new ByteReader(data);
    pr.offset = prioOff;
    const al = new ByteReader(data);
    al.offset = alphaOff;
    const idx = new ByteReader(data);
    idx.offset = idxOff;
    const ct = new ByteReader(data);
    ct.offset = compressOff;
    const faces: Face[] = [];
    let a = 0;
    let b = 0;
    let c = 0;
    let last = 0;
    for (let i = 0; i < fc; i++) {
        const face: Face = { a: 0, b: 0, c: 0, color: colors.u16() };
        if (hasRenderTypes) face.renderType = rt.i8() as 0 | 1 | 2;
        if (modelPriority === 255) face.priority = pr.i8();
        if (hasAlpha === 1) face.alpha = al.u8();
        faces.push(face);
    }
    for (let i = 0; i < fc; i++) {
        const type = ct.u8();
        if (type === 1) {
            a = idx.smart2() + last;
            b = idx.smart2() + a;
            c = idx.smart2() + b;
            last = c;
        } else if (type === 2) {
            b = c;
            c = idx.smart2() + last;
            last = c;
        } else if (type === 3) {
            a = c;
            c = idx.smart2() + last;
            last = c;
        } else if (type === 4) {
            const t = a;
            a = b;
            b = t;
            c = idx.smart2() + last;
            last = c;
        }
        faces[i].a = a;
        faces[i].b = b;
        faces[i].c = c;
    }
    const mesh: Mesh = { vertices, faces };
    if (modelPriority !== 255) mesh.priority = modelPriority;
    if (hasVertexSkins === 1) mesh.labels = Array.from(data.subarray(vertexSkinOff, vertexSkinOff + vc));
    if (hasFaceSkins === 1) mesh.faceLabels = Array.from(data.subarray(faceSkinOff, faceSkinOff + fc));
    return mesh;
}

// The client's packed-HSL palette (apps/client/rs/util/ColorUtil.ts buildPalette, HSL_RGB_MAP).

const HUE_OFFSET = 0.0078125;
const SATURATION_OFFSET = 0.0625;

function channel(t: number, p: number, q: number): number {
    if (6 * t < 1) return q + (p - q) * 6 * t;
    if (2 * t < 1) return p;
    if (3 * t < 2) return q + (p - q) * (2 / 3 - t) * 6;
    return q;
}

const tables = new Map<number, Int32Array>();
function table(brightness: number): Int32Array {
    let t = tables.get(brightness);
    if (t) return t;
    t = new Int32Array(65536);
    for (let hs = 0; hs < 512; hs++) {
        const hue = (hs >> 3) / 64 + HUE_OFFSET;
        const sat = (hs & 7) / 8 + SATURATION_OFFSET;
        for (let l = 0; l < 128; l++) {
            const lum = l / 128;
            let r = lum, g = lum, b = lum;
            const p = lum < 0.5 ? lum * (1 + sat) : lum + sat - lum * sat;
            const q = 2 * lum - p;
            let tr = hue + 1 / 3;
            if (tr > 1) tr--;
            let tb = hue - 1 / 3;
            if (tb < 0) tb++;
            r = channel(tr, p, q);
            g = channel(hue, p, q);
            b = channel(tb, p, q);
            const br = (v: number) => (Math.pow(((v * 256) | 0) / 256, brightness) * 256) | 0;
            const rgb = (br(r) << 16) | (br(g) << 8) | br(b);
            t[hs * 128 + l] = rgb === 0 ? 1 : rgb;
        }
    }
    tables.set(brightness, t);
    return t;
}

/** Packed HSL (h 6 bits, s 3, l 7) → 0xRRGGBB through the client's HSL_RGB_MAP (brightness 0.8 by default). */
export function hslToRgb(c: number, brightness = 0.8): number {
    return table(brightness)[c & 0xffff];
}

/**
 * The inverse: an on-screen 0xRRGGBB (as HSL_RGB_MAP draws it, brightness 0.8) back to the nearest packed HSL
 * (ColorUtil.rgbToHsl after undoing the brightness curve, with the client's half-step offsets removed). Used to
 * quantise a measured or picked colour into the 6/3/7-bit palette; palette entries survive the round trip.
 */
export function rgbToHsl(rgb: number, brightness = 0.8): number {
    const un = (v: number) => Math.pow((v + 0.5) / 256, 1 / brightness); // +0.5: the table truncates
    const r = un((rgb >> 16) & 255), g = un((rgb >> 8) & 255), b = un(rgb & 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0, s = 0;
    if (max !== min) {
        s = l < 0.5 ? (max - min) / (max + min) : (max - min) / (2 - max - min);
        h = max === r ? (g - b) / (max - min) : max === g ? 2 + (b - r) / (max - min) : 4 + (r - g) / (max - min);
        h /= 6;
        if (h < 0) h += 1;
    }
    const H = Math.min(63, Math.max(0, Math.round((h - HUE_OFFSET) * 64)));
    const S = Math.min(7, Math.max(0, Math.round((s - SATURATION_OFFSET) * 8)));
    const L = Math.min(127, Math.max(0, Math.round(l * 128)));
    return (H << 10) | (S << 7) | L;
}
