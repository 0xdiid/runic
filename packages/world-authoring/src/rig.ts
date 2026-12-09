// Rigs and the frame base. A rig is a list of rigid segments, one vertex label each, with a rest pivot; its frame base
// (index 1) is a list of transform groups over labels. A frame's groups apply in ascending order.
//
// Frame-base file layout (runecopy rs/model/seq/SeqBase.ts Dat2SeqBase.load, oldschool): u8 group count, a u8
// transform type per group, a u8 label count per group, then every group's labels (u8). Nothing else.
//
// Units and axes are the object DSL's: 128 units a tile, x is the character's own LEFT, y UP (0 = the floor), z its
// BACK; the cache build flips y to the client's y-down space.

import { ByteReader, ByteWriter } from "./bytes.ts";

export type SegmentId = string;

export type RigSegment = {
    key: SegmentId;
    /** the vertex label (0..255) every vertex bound to this segment carries */
    label: number;
    parent: SegmentId | null;
    /** rest pivot, DSL space (y up); a frame writes it as the segment's ORIGIN (absolute, no labels) */
    pivot: [number, number, number];
    /** the segment it mirrors across x (L <-> R), if any */
    mirror?: SegmentId;
    note?: string;
};

export type RigGroup =
    | { type: "origin"; segment: SegmentId | "root"; labels: number[] }
    | { type: "rotate"; segment: SegmentId | "root"; labels: number[] }
    | { type: "translate" | "scale"; segment: "root"; labels: number[] }
    | { type: "alpha"; segment: "root"; faceLabels: number[] };

export type RigSpec = {
    schema: 1;
    key: string;
    name: string;
    note: string;
    /** the whole-body pivot (ROTATE / SCALE of the root), DSL space */
    rootPivot: [number, number, number];
    segments: RigSegment[];
    /** the frame base's groups, in order (frozen: every baked frame indexes them); leaf to root, then the root's */
    groups: RigGroup[];
    /** walk-merge masks: base group indices an "upper" / "lower" body action takes over (SeqType op 3) */
    masks: { upper: number[]; lower: number[] };
};

/**
 * Joint markers: each segment's ORIGIN group lists ONE label, MARKER_BASE + the segment's label, carried by a single
 * hidden vertex at the joint. The client then takes the pivot as that vertex's position (Model.transform0), so a pivot
 * never depends on the mesh's shape.
 */
export const MARKER_BASE = 20;

/** SeqTransformType (runecopy rs/model/seq/SeqTransformType.ts) */
export const T = { origin: 0, translate: 1, rotate: 2, scale: 3, alpha: 5 } as const;

export function groupType(g: RigGroup): number {
    return T[g.type];
}

export function groupLabels(g: RigGroup): number[] {
    return g.type === "alpha" ? g.faceLabels : g.labels;
}

/** The frame base file (index 1, file 0 of the base's archive). */
export function encodeFrameBase(rig: RigSpec): Uint8Array {
    const w = new ByteWriter(256);
    w.u8(rig.groups.length);
    for (const g of rig.groups) w.u8(groupType(g));
    for (const g of rig.groups) w.u8(groupLabels(g).length);
    for (const g of rig.groups) for (const l of groupLabels(g)) w.u8(l);
    return w.toBytes();
}

/** Inverse of encodeFrameBase (our own reader; the runecopy decoder is tested separately). */
export function decodeFrameBase(data: Uint8Array): { types: number[]; labels: number[][] } {
    const r = new ByteReader(data);
    const n = r.u8();
    const types = Array.from({ length: n }, () => r.u8());
    const counts = Array.from({ length: n }, () => r.u8());
    const labels = counts.map((c) => Array.from({ length: c }, () => r.u8()));
    if (r.offset !== data.length) throw new Error(`frame base: ${data.length - r.offset} bytes left over`);
    return { types, labels };
}
