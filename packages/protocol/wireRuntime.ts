// The binary encoding the generated codecs in wire.ts use; mirrors engine/kit-protocol/src/codec.rs.
// Integers are LEB128 varints (signed ones zigzag); JavaScript numbers carry up to 2^53.

// Executable codecs run at the browser/Node transport boundary and require the
// standard UTF-8 encoding globals. Keep their narrow types local to this module:
// ES-only content authors import wire message types, not browser ambient APIs.
// This does not install encoding globals in the content sandbox.
declare const TextDecoder: { new(): { decode(input: Uint8Array): string } };
declare const TextEncoder: { new(): { encode(input: string): Uint8Array } };

const utf8Decoder = new TextDecoder();
const utf8Encoder = new TextEncoder();

export class WireReader {
  pos = 0;
  constructor(readonly buf: Uint8Array) {}

  u8(): number {
    if (this.pos >= this.buf.length) throw new RangeError("wire: truncated");
    return this.buf[this.pos++];
  }

  bool(): boolean {
    return this.u8() !== 0;
  }

  uv(): number {
    let v = 0;
    let scale = 1;
    for (;;) {
      const b = this.u8();
      v += (b & 0x7f) * scale;
      if (b < 0x80) return v;
      scale *= 128;
    }
  }

  sv(): number {
    const u = this.uv();
    return u % 2 === 0 ? u / 2 : -(u + 1) / 2;
  }

  private len(): number {
    const n = this.uv();
    if (n > this.buf.length - this.pos)
      throw new RangeError("wire: length past end");
    return n;
  }

  str(): string {
    const n = this.len();
    const s = utf8Decoder.decode(this.buf.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }

  bytes(): Uint8Array {
    const n = this.len();
    const b = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return b;
  }

  list<T>(item: () => T): T[] {
    const n = this.len();
    const out: T[] = new Array(n);
    for (let i = 0; i < n; i++) out[i] = item();
    return out;
  }

  opt<T>(item: () => T): T | undefined {
    return this.u8() === 0 ? undefined : item();
  }

  map<V>(key: () => number | string, value: () => V): Record<string, V> {
    const n = this.len();
    const out: Record<string, V> = {};
    for (let i = 0; i < n; i++) {
      const k = key();
      out[k] = value();
    }
    return out;
  }
}

export class WireWriter {
  private buf = new Uint8Array(256);
  private len = 0;

  private reserve(n: number): void {
    if (this.len + n <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.len + n));
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.len);
  }

  u8(v: number): void {
    this.reserve(1);
    this.buf[this.len++] = v & 0xff;
  }

  bool(v: boolean | undefined): void {
    this.u8(v ? 1 : 0);
  }

  uv(v: number | undefined): void {
    let n = Math.max(0, Math.floor(v ?? 0));
    while (n >= 0x80) {
      this.u8((n % 128) | 0x80);
      n = Math.floor(n / 128);
    }
    this.u8(n);
  }

  sv(v: number | undefined): void {
    const n = Math.trunc(v ?? 0);
    this.uv(n >= 0 ? n * 2 : -n * 2 - 1);
  }

  str(v: string | undefined): void {
    this.bytes(utf8Encoder.encode(v ?? ""));
  }

  bytes(v: Uint8Array | ArrayLike<number> | undefined): void {
    const b = v ?? [];
    this.uv(b.length);
    this.reserve(b.length);
    this.buf.set(b, this.len);
    this.len += b.length;
  }

  list<T>(v: readonly T[] | undefined, item: (x: T) => void): void {
    const a = v ?? [];
    this.uv(a.length);
    for (const x of a) item(x);
  }

  opt<T>(v: T | null | undefined, item: (x: T) => void): void {
    if (v === undefined || v === null) {
      this.u8(0);
      return;
    }
    this.u8(1);
    item(v);
  }

  map<V>(
    v: Record<string, V> | undefined,
    key: (k: string) => void,
    value: (x: V) => void,
  ): void {
    // Keys go out in ascending order, as a BTreeMap encodes them.
    const entries = Object.entries(v ?? {}).sort(([a], [b]) => {
      const na = Number(a);
      const nb = Number(b);
      return Number.isNaN(na) || Number.isNaN(nb)
        ? a < b
          ? -1
          : a > b
            ? 1
            : 0
        : na - nb;
    });
    this.uv(entries.length);
    for (const [k, x] of entries) {
      key(k);
      value(x);
    }
  }
}

export function encodeWith<T>(
  encode: (w: WireWriter, v: T) => void,
  v: T,
): Uint8Array {
  const w = new WireWriter();
  encode(w, v);
  return w.finish();
}

export function decodeWith<T>(
  decode: (r: WireReader) => T,
  bytes: Uint8Array,
): T {
  const r = new WireReader(bytes);
  const v = decode(r);
  if (r.pos !== bytes.length) throw new RangeError("wire: trailing bytes");
  return v;
}
