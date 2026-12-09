// Big-endian byte reader/writer mirroring runecopy apps/client/rs/io/ByteBuffer.ts (read side) so the
// writers here are exact inverses of what the client reads. Only the encodings the cache formats need.

export class ByteWriter {
    private buf: Uint8Array;
    length = 0;

    constructor(capacity = 256) {
        this.buf = new Uint8Array(capacity);
    }

    private ensure(n: number): void {
        if (this.length + n <= this.buf.length) return;
        let cap = this.buf.length * 2;
        while (cap < this.length + n) cap *= 2;
        const next = new Uint8Array(cap);
        next.set(this.buf.subarray(0, this.length));
        this.buf = next;
    }

    u8(v: number): this {
        this.ensure(1);
        this.buf[this.length++] = v & 0xff;
        return this;
    }

    i8(v: number): this {
        if (v < -128 || v > 127) throw new RangeError(`i8 out of range: ${v}`);
        return this.u8(v & 0xff);
    }

    u16(v: number): this {
        if (v < 0 || v > 0xffff) throw new RangeError(`u16 out of range: ${v}`);
        return this.u8(v >>> 8).u8(v);
    }

    i16(v: number): this {
        if (v < -32768 || v > 32767) throw new RangeError(`i16 out of range: ${v}`);
        return this.u16(v & 0xffff);
    }

    u24(v: number): this {
        if (v < 0 || v > 0xffffff) throw new RangeError(`u24 out of range: ${v}`);
        return this.u8(v >>> 16).u8(v >>> 8).u8(v);
    }

    i32(v: number): this {
        return this.u8(v >>> 24).u8(v >>> 16).u8(v >>> 8).u8(v);
    }

    /** ByteBuffer.readSmart2: 1 byte for -64..63 (value+64), else 2 bytes (value+49152). */
    smart2(v: number): this {
        if (v >= -64 && v <= 63) return this.u8(v + 64);
        if (v >= -16384 && v <= 16383) return this.u16(v + 49152);
        throw new RangeError(`smart2 out of range: ${v}`);
    }

    /** ByteBuffer.readUnsignedSmart: 1 byte for 0..127, else 2 bytes (value+0x8000), max 32767. */
    usmart(v: number): this {
        if (v >= 0 && v <= 127) return this.u8(v);
        if (v >= 0 && v <= 32767) return this.u16(v + 0x8000);
        throw new RangeError(`usmart out of range: ${v}`);
    }

    /** ByteBuffer.readSmart3: a sum of readUnsignedSmart values, 32767 meaning "more follows". */
    smart3(v: number): this {
        if (v < 0) throw new RangeError(`smart3 negative: ${v}`);
        while (v >= 32767) {
            this.usmart(32767);
            v -= 32767;
        }
        return this.usmart(v);
    }

    /** ByteBuffer.readBigSmart: u16 when < 32768 (32767 is reserved for -1), else i32 with the top bit set. */
    bigSmart(v: number): this {
        if (v === -1) return this.u16(32767);
        if (v >= 0 && v < 32767) return this.u16(v);
        if (v >= 32767 && v <= 0x7fffffff) return this.i32((v | 0x80000000) >>> 0);
        throw new RangeError(`bigSmart out of range: ${v}`);
    }

    /** NUL-terminated latin-1 string (Type.readString with stopValue 0 for dat2 caches). */
    str(s: string): this {
        for (let i = 0; i < s.length; i++) {
            const c = s.charCodeAt(i);
            if (c === 0 || c > 0xff) throw new RangeError(`string not latin-1: ${JSON.stringify(s)}`);
            this.u8(c);
        }
        return this.u8(0);
    }

    bytes(b: Uint8Array): this {
        this.ensure(b.length);
        this.buf.set(b, this.length);
        this.length += b.length;
        return this;
    }

    toBytes(): Uint8Array {
        return this.buf.slice(0, this.length);
    }
}

export class ByteReader {
    offset = 0;
    readonly data: Uint8Array;

    constructor(data: Uint8Array) {
        this.data = data;
    }

    get remaining(): number {
        return this.data.length - this.offset;
    }

    u8(): number {
        if (this.offset >= this.data.length) throw new Error("Buffer overflow");
        return this.data[this.offset++];
    }

    i8(): number {
        const v = this.u8();
        return v > 127 ? v - 256 : v;
    }

    u16(): number {
        return (this.u8() << 8) | this.u8();
    }

    i16(): number {
        const v = this.u16();
        return v > 32767 ? v - 65536 : v;
    }

    u24(): number {
        return (this.u8() << 16) | (this.u8() << 8) | this.u8();
    }

    i32(): number {
        return ((this.u8() << 24) | (this.u8() << 16) | (this.u8() << 8) | this.u8()) | 0;
    }

    peekU8(): number {
        if (this.offset >= this.data.length) throw new Error("Buffer overflow");
        return this.data[this.offset];
    }

    smart2(): number {
        return this.peekU8() < 128 ? this.u8() - 64 : this.u16() - 49152;
    }

    usmart(): number {
        return this.peekU8() < 128 ? this.u8() : this.u16() - 0x8000;
    }

    smart3(): number {
        let total = 0;
        let v = this.usmart();
        while (v === 32767) {
            total += 32767;
            v = this.usmart();
        }
        return total + v;
    }

    bigSmart(): number {
        if (this.peekU8() >= 128) return this.i32() & 0x7fffffff;
        const v = this.u16();
        return v === 32767 ? -1 : v;
    }

    str(): string {
        let s = "";
        while (this.peekU8() !== 0) s += String.fromCharCode(this.u8());
        this.u8();
        return s;
    }

    bytes(n: number): Uint8Array {
        if (this.offset + n > this.data.length) throw new Error("Buffer overflow");
        const out = this.data.slice(this.offset, this.offset + n);
        this.offset += n;
        return out;
    }
}

export function concat(parts: Uint8Array[]): Uint8Array {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) {
        out.set(p, o);
        o += p.length;
    }
    return out;
}
