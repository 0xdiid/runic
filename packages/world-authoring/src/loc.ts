// Loc (object) definition encoder for an oldschool dat2 cache. Opcodes and operand sizes derived from
// runecopy apps/client/rs/config/loctype/LocType.ts `decodeOpcode` (line 188; oldschool path: opcode 1
// is u16 model id + u8 shape per entry since `isNewModelsFormat`/`isLargeModelId` are false) and the
// `Type.decode` loop (rs/config/Type.ts: opcode 0 terminates). `decodeLocDef` is a port of the subset we
// write, for the round-trip test.

import { ByteReader, ByteWriter } from "./bytes.ts";

/** LocModelType values from rs/config/loctype/LocModelType.ts */
export const Shape = {
    WALL: 0,
    WALL_TRI_CORNER: 1,
    WALL_CORNER: 2,
    WALL_RECT_CORNER: 3,
    WALL_DECORATION_INSIDE: 4,
    WALL_DECORATION_OUTSIDE: 5,
    WALL_DIAGONAL: 9,
    NORMAL: 10,
    NORMAL_DIAGONAL: 11,
    FLOOR_DECORATION: 22,
} as const;

export type LocDef = {
    id: number;
    name: string;
    /** model id per shape the loc can take (a wall loc lists WALL and often WALL_CORNER models) */
    models: Array<{ shape: number; model: number }>;
    sizeX?: number;
    sizeY?: number;
    /** false: opcode 17 (walkable, no projectile block). default true */
    solid?: boolean;
    /** opcode 18 */
    blocksProjectile?: boolean;
    /** opcode 19; -1 lets the client infer from models/actions */
    interactive?: number;
    /** opcode 21: the model's vertices follow the ground under them (a floor decoration on a slope) */
    contourGround?: boolean;
    /** opcode 22 */
    mergeNormals?: boolean;
    /** opcode 27: clipType 1 (a floor decoration that blocks) */
    clipType1?: boolean;
    /** opcode 28, default 16 */
    decorDisplacement?: number;
    /** opcode 29, added to the lighting ambient (64) */
    ambient?: number;
    /** opcode 39, byte * 25 added to the lighting contrast (768) */
    contrast?: number;
    /** opcodes 30..34 */
    actions?: Array<string | undefined>;
    /** opcode 40 */
    recolor?: Array<[number, number]>;
    /** opcode 62 */
    rotated?: boolean;
    /** opcode 64 (clipped = false) */
    unclipped?: boolean;
    /** opcodes 65/66/67, default 128 */
    modelSize?: [number, number, number];
    /** opcodes 70/71/72 */
    offset?: [number, number, number];
    /** opcode 73 */
    obstructsGround?: boolean;
    /** opcode 74 */
    hollow?: boolean;
    /** opcode 75 */
    supportItems?: number;
    /** opcode 249: [key, int | string] pairs (the renderer fx hints use the reserved keys of fx.ts) */
    params?: Array<[number, number | string]>;
};

export function encodeLocDef(d: LocDef): Uint8Array {
    const w = new ByteWriter(64);
    if (d.models.length > 0) {
        w.u8(1).u8(d.models.length);
        for (const m of d.models) w.u16(m.model).u8(m.shape);
    }
    if (d.name !== "null") w.u8(2).str(d.name);
    if (d.sizeX !== undefined && d.sizeX !== 1) w.u8(14).u8(d.sizeX);
    if (d.sizeY !== undefined && d.sizeY !== 1) w.u8(15).u8(d.sizeY);
    if (d.solid === false) w.u8(17);
    else if (d.blocksProjectile === false) w.u8(18);
    if (d.interactive !== undefined && d.interactive !== -1) w.u8(19).u8(d.interactive);
    if (d.contourGround) w.u8(21);
    if (d.mergeNormals) w.u8(22);
    if (d.clipType1) w.u8(27);
    if (d.decorDisplacement !== undefined && d.decorDisplacement !== 16) w.u8(28).u8(d.decorDisplacement);
    if (d.ambient) w.u8(29).i8(d.ambient);
    if (d.contrast) {
        if (d.contrast % 25 !== 0) throw new RangeError("contrast must be a multiple of 25");
        w.u8(39).i8(d.contrast / 25);
    }
    if (d.actions) {
        d.actions.forEach((a, i) => {
            if (a !== undefined) {
                if (i > 4) throw new RangeError("at most 5 actions");
                w.u8(30 + i).str(a);
            }
        });
    }
    if (d.recolor && d.recolor.length) {
        w.u8(40).u8(d.recolor.length);
        for (const [from, to] of d.recolor) w.u16(from).u16(to);
    }
    if (d.rotated) w.u8(62);
    if (d.unclipped) w.u8(64);
    if (d.modelSize) {
        const [x, h, y] = d.modelSize;
        if (x !== 128) w.u8(65).u16(x);
        if (h !== 128) w.u8(66).u16(h);
        if (y !== 128) w.u8(67).u16(y);
    }
    if (d.offset) {
        const [x, h, y] = d.offset;
        if (x) w.u8(70).i16(x);
        if (h) w.u8(71).i16(h);
        if (y) w.u8(72).i16(y);
    }
    if (d.obstructsGround) w.u8(73);
    if (d.hollow) w.u8(74);
    if (d.supportItems !== undefined) w.u8(75).u8(d.supportItems);
    if (d.params && d.params.length) {
        if (d.params.length > 255) throw new RangeError("at most 255 params");
        w.u8(249).u8(d.params.length);
        for (const [key, v] of d.params) {
            if (typeof v === "string") w.u8(1).u24(key).str(v);
            else w.u8(0).u24(key).i32(v);
        }
    }
    w.u8(0);
    return w.toBytes();
}

/** Port of LocType.decodeOpcode (oldschool) for the opcodes this tool writes. */
export function decodeLocDef(id: number, data: Uint8Array): LocDef {
    const r = new ByteReader(data);
    const d: LocDef = { id, name: "null", models: [] };
    for (;;) {
        if (r.remaining === 0) break;
        const op = r.u8();
        if (op === 0) break;
        switch (op) {
            case 1: {
                const n = r.u8();
                for (let i = 0; i < n; i++) {
                    const model = r.u16();
                    const shape = r.u8();
                    d.models.push({ shape, model });
                }
                break;
            }
            case 6: {
                // rev-237 stock locs: i32 model ids (not written by this tool, read so the stock cache decodes)
                const n = r.u8();
                for (let i = 0; i < n; i++) {
                    const model = r.i32();
                    const shape = r.u8();
                    d.models.push({ shape, model });
                }
                break;
            }
            case 7: {
                const n = r.u8();
                for (let i = 0; i < n; i++) d.models.push({ shape: Shape.NORMAL, model: r.i32() });
                break;
            }
            case 2: d.name = r.str(); break;
            case 14: d.sizeX = r.u8(); break;
            case 15: d.sizeY = r.u8(); break;
            case 17: d.solid = false; break;
            case 18: d.blocksProjectile = false; break;
            case 19: d.interactive = r.u8(); break;
            case 21: d.contourGround = true; break;
            case 22: d.mergeNormals = true; break;
            case 27: d.clipType1 = true; break;
            case 28: d.decorDisplacement = r.u8(); break;
            case 29: d.ambient = r.i8(); break;
            case 39: d.contrast = r.i8() * 25; break;
            case 30: case 31: case 32: case 33: case 34: {
                d.actions ??= [];
                d.actions[op - 30] = r.str();
                break;
            }
            case 40: {
                const n = r.u8();
                d.recolor = [];
                for (let i = 0; i < n; i++) d.recolor.push([r.u16(), r.u16()]);
                break;
            }
            case 62: d.rotated = true; break;
            case 64: d.unclipped = true; break;
            case 65: d.modelSize = [r.u16(), d.modelSize?.[1] ?? 128, d.modelSize?.[2] ?? 128]; break;
            case 66: d.modelSize = [d.modelSize?.[0] ?? 128, r.u16(), d.modelSize?.[2] ?? 128]; break;
            case 67: d.modelSize = [d.modelSize?.[0] ?? 128, d.modelSize?.[1] ?? 128, r.u16()]; break;
            case 70: d.offset = [r.i16(), d.offset?.[1] ?? 0, d.offset?.[2] ?? 0]; break;
            case 71: d.offset = [d.offset?.[0] ?? 0, r.i16(), d.offset?.[2] ?? 0]; break;
            case 72: d.offset = [d.offset?.[0] ?? 0, d.offset?.[1] ?? 0, r.i16()]; break;
            case 73: d.obstructsGround = true; break;
            case 74: d.hollow = true; break;
            case 75: d.supportItems = r.u8(); break;
            case 249: {
                const n = r.u8();
                d.params ??= [];
                for (let i = 0; i < n; i++) {
                    const isString = r.u8() === 1;
                    const key = r.u24();
                    d.params.push([key, isString ? r.str() : r.i32()]);
                }
                break;
            }
            default:
                throw new Error(`decodeLocDef port: opcode ${op} not handled`);
        }
    }
    return d;
}
