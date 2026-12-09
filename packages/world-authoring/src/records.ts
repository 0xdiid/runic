// Writers for the character cache records: frames (index 0), sequences
// (config archive 12) and identity kits (config archive 3). Layouts derived from runecopy's decoders (read only):
//   - frame: rs/model/seq/SeqFrame.ts Dat2SeqFrame.load (oldschool): u16 base id, u8 group count n, n flag bytes
//     (bit 0 x, bit 1 y, bit 2 z present), then the present values as smart2, group by group. An absent value is
//     0 (128 for SCALE). Every byte must be consumed; at most 500 transforms.
//   - sequence: rs/config/seqtype/SeqType.ts decodeOpcode (rev 237): op 1 u16 n, n u16 lengths (client cycles of
//     20 ms), n u16 low frame ids (file), n u16 high ids (group); op 2 u16 frameStep (frames to step BACK when the
//     last frame ends); op 3 u8 n + n u8 base group indices (walk-merge); op 5 u8 forced priority; op 6/7 u16
//     held items; op 8 u8 max loops; op 10 u8 priority; 0 ends.
//   - kit: rs/config/idktype/IdkType.ts: op 1 u8 body part; op 2 u8 n + n u16 model ids; op 40 u8 n + n (u16
//     from, u16 to) recolours; ops 60..64 u16 chathead models; 0 ends.

import { ByteReader, ByteWriter } from "./bytes.ts";
import { T } from "./rig.ts";

export type Transform = { group: number; v: [number, number, number] };
/** One baked frame: transforms in ascending group order. */
export type Frame = { transforms: Transform[] };

export function encodeFrame(baseId: number, types: number[], frame: Frame): Uint8Array {
    const ts = frame.transforms;
    for (let i = 1; i < ts.length; i++) if (ts[i].group <= ts[i - 1].group) throw new Error("frame transforms must be in ascending group order, one per group");
    if (ts.length > 500) throw new RangeError(`frame has ${ts.length} transforms (client maximum 500)`);
    const count = ts.length ? ts[ts.length - 1].group + 1 : 0;
    if (count > types.length) throw new RangeError(`frame uses group ${count - 1}; the base has ${types.length}`);
    const head = new ByteWriter(3 + count);
    head.u16(baseId).u8(count);
    const values = new ByteWriter(ts.length * 6);
    let k = 0;
    for (let g = 0; g < count; g++) {
        const t = ts[k]?.group === g ? ts[k++] : undefined;
        if (!t) {
            head.u8(0);
            continue;
        }
        const def = types[g] === T.scale ? 128 : 0;
        let flag = 0;
        t.v.forEach((x, axis) => {
            if (!Number.isInteger(x)) throw new RangeError(`frame value ${x} is not an integer`);
            if (x !== def) flag |= 1 << axis;
        });
        head.u8(flag);
        t.v.forEach((x) => {
            if (x !== def) values.smart2(x);
        });
    }
    const a = head.toBytes(), b = values.toBytes();
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
}

/** Our reader of a frame (the runecopy decoder is the acceptance test's; this one serves checks and previews). */
export function decodeFrame(data: Uint8Array, types: number[]): { baseId: number; frame: Frame } {
    const r = new ByteReader(data);
    const baseId = r.u16();
    const count = r.u8();
    const flags = Array.from({ length: count }, () => r.u8());
    const transforms: Transform[] = [];
    flags.forEach((f, g) => {
        if (!f) return;
        const def = types[g] === T.scale ? 128 : 0;
        const v = [0, 1, 2].map((axis) => (f & (1 << axis) ? r.smart2() : def)) as [number, number, number];
        transforms.push({ group: g, v });
    });
    if (r.offset !== data.length) throw new Error(`frame: ${data.length - r.offset} bytes left over`);
    return { baseId, frame: { transforms } };
}

export type SeqDef = {
    /** frame ids `group << 16 | file` */
    frameIds: number[];
    /** client cycles (20 ms) each */
    frameLengths: number[];
    /** frames to step back at the end (SeqType.frameStep); omitted: a movement loop restarts at frame 0 */
    frameStep?: number;
    masks?: number[];
    forcedPriority?: number;
    priority?: number;
    leftHandItem?: number;
    rightHandItem?: number;
    maxLoops?: number;
    /** op 9 (weapon animations, anim/): precedence over the movement animation while both play */
    precedenceAnimating?: number;
    /** op 11 (weapon animations): what a new request does while this one plays */
    replyMode?: number;
};

export function encodeSeqType(s: SeqDef): Uint8Array {
    const n = s.frameIds.length;
    if (n === 0 || n !== s.frameLengths.length || n > 65535) throw new RangeError("a sequence needs as many lengths as frames");
    const w = new ByteWriter(16 + n * 6);
    w.u8(1).u16(n);
    for (const l of s.frameLengths) {
        if (!Number.isInteger(l) || l < 1 || l > 65535) throw new RangeError(`frame length ${l}`);
        w.u16(l);
    }
    for (const id of s.frameIds) w.u16(id & 0xffff);
    for (const id of s.frameIds) w.u16(id >>> 16);
    if (s.frameStep !== undefined) w.u8(2).u16(s.frameStep);
    if (s.masks?.length) {
        w.u8(3).u8(s.masks.length);
        for (const m of s.masks) w.u8(m);
    }
    if (s.forcedPriority !== undefined) w.u8(5).u8(s.forcedPriority);
    if (s.leftHandItem !== undefined) w.u8(6).u16(s.leftHandItem);
    if (s.rightHandItem !== undefined) w.u8(7).u16(s.rightHandItem);
    if (s.maxLoops !== undefined) w.u8(8).u8(s.maxLoops);
    if (s.precedenceAnimating !== undefined) w.u8(9).u8(s.precedenceAnimating);
    if (s.priority !== undefined) w.u8(10).u8(s.priority);
    if (s.replyMode !== undefined) w.u8(11).u8(s.replyMode);
    w.u8(0);
    return w.toBytes();
}
