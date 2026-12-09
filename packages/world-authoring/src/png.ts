// A PNG writer: 8-bit RGB or RGBA, no filters.

import { crc32, deflateSync } from "node:zlib";

export type Rgba = { w: number; h: number; rgba: Uint8ClampedArray };

/** Pixels (3 or 4 channels per pixel, row-major) to a PNG file. */
export function encodePng(pixels: Uint8Array | Uint8ClampedArray, w: number, h: number, opts: { alpha?: boolean; level?: number } = {}): Buffer {
    const row = w * (opts.alpha ? 4 : 3);
    const raw = Buffer.alloc((row + 1) * h);
    for (let y = 0; y < h; y++) Buffer.from(pixels.buffer, pixels.byteOffset + y * row, row).copy(raw, y * (row + 1) + 1);
    const chunk = (type: string, data: Buffer) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(td) >>> 0);
        return Buffer.concat([len, td, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8;
    ihdr[9] = opts.alpha ? 6 : 2;
    const idat = deflateSync(raw, opts.level === undefined ? {} : { level: opts.level });
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}
