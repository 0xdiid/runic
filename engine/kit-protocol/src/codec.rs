//! The binary encoding of the wire schema (see `wire.rs`); the per-type impls are generated.

use std::collections::BTreeMap;

use crate::wire::*;

#[derive(Debug, PartialEq, Eq)]
pub struct WireError(pub &'static str);

pub trait Wire: Sized {
    fn put(&self, w: &mut Vec<u8>);
    fn get(r: &mut Reader<'_>) -> Result<Self, WireError>;
}

pub fn encode<T: Wire>(v: &T) -> Vec<u8> {
    let mut w = Vec::new();
    v.put(&mut w);
    w
}

/// Decodes a whole message; trailing bytes are an error.
pub fn decode<T: Wire>(bytes: &[u8]) -> Result<T, WireError> {
    let mut r = Reader { buf: bytes, pos: 0 };
    let v = T::get(&mut r)?;
    if r.pos != bytes.len() {
        return Err(WireError("trailing bytes"));
    }
    Ok(v)
}

pub struct Reader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn byte(&mut self) -> Result<u8, WireError> {
        let b = *self.buf.get(self.pos).ok_or(WireError("truncated"))?;
        self.pos += 1;
        Ok(b)
    }

    fn uv(&mut self) -> Result<u64, WireError> {
        let mut v = 0u64;
        for shift in (0..64).step_by(7) {
            let b = self.byte()?;
            v |= u64::from(b & 0x7f) << shift;
            if b & 0x80 == 0 {
                return Ok(v);
            }
        }
        Err(WireError("varint too long"))
    }

    fn tag(&mut self) -> Result<u64, WireError> {
        self.uv()
    }

    /// A count, bounded by the bytes left so a hostile length cannot allocate.
    fn len(&mut self) -> Result<usize, WireError> {
        let n = self.uv()? as usize;
        if n > self.buf.len() - self.pos {
            return Err(WireError("length past end"));
        }
        Ok(n)
    }
}

fn put_uv(w: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        w.push(v as u8 | 0x80);
        v >>= 7;
    }
    w.push(v as u8);
}

fn put_tag(w: &mut Vec<u8>, i: u64) {
    put_uv(w, i);
}

impl Wire for bool {
    fn put(&self, w: &mut Vec<u8>) {
        w.push(u8::from(*self));
    }
    fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
        match r.byte()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(WireError("bad bool")),
        }
    }
}

impl Wire for u8 {
    fn put(&self, w: &mut Vec<u8>) {
        w.push(*self);
    }
    fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
        r.byte()
    }
}

macro_rules! uint {
    ($($t:ty),*) => {$(
        impl Wire for $t {
            fn put(&self, w: &mut Vec<u8>) {
                put_uv(w, u64::from(*self));
            }
            fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
                <$t>::try_from(r.uv()?).map_err(|_| WireError("integer out of range"))
            }
        }
    )*};
}
uint!(u16, u32, u64);

macro_rules! sint {
    ($($t:ty),*) => {$(
        impl Wire for $t {
            fn put(&self, w: &mut Vec<u8>) {
                let v = i64::from(*self);
                put_uv(w, ((v << 1) ^ (v >> 63)) as u64);
            }
            fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
                let u = r.uv()?;
                let v = (u >> 1) as i64 ^ -((u & 1) as i64);
                <$t>::try_from(v).map_err(|_| WireError("integer out of range"))
            }
        }
    )*};
}
sint!(i32, i64);

impl Wire for String {
    fn put(&self, w: &mut Vec<u8>) {
        put_uv(w, self.len() as u64);
        w.extend_from_slice(self.as_bytes());
    }
    fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
        let n = r.len()?;
        let s = std::str::from_utf8(&r.buf[r.pos..r.pos + n]).map_err(|_| WireError("utf-8"))?;
        r.pos += n;
        Ok(s.to_string())
    }
}

impl<T: Wire> Wire for Vec<T> {
    fn put(&self, w: &mut Vec<u8>) {
        put_uv(w, self.len() as u64);
        for x in self {
            x.put(w);
        }
    }
    fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
        let n = r.len()?;
        (0..n).map(|_| T::get(r)).collect()
    }
}

impl<T: Wire> Wire for Option<T> {
    fn put(&self, w: &mut Vec<u8>) {
        match self {
            None => w.push(0),
            Some(x) => {
                w.push(1);
                x.put(w);
            }
        }
    }
    fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
        match r.byte()? {
            0 => Ok(None),
            1 => T::get(r).map(Some),
            _ => Err(WireError("bad option")),
        }
    }
}

impl<T: Wire> Wire for Box<T> {
    fn put(&self, w: &mut Vec<u8>) {
        (**self).put(w);
    }
    fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
        T::get(r).map(Box::new)
    }
}

impl<K: Wire + Ord, V: Wire> Wire for BTreeMap<K, V> {
    fn put(&self, w: &mut Vec<u8>) {
        put_uv(w, self.len() as u64);
        for (k, v) in self {
            k.put(w);
            v.put(w);
        }
    }
    fn get(r: &mut Reader<'_>) -> Result<Self, WireError> {
        let n = r.len()?;
        (0..n).map(|_| Ok((K::get(r)?, V::get(r)?))).collect()
    }
}

include!(concat!(env!("OUT_DIR"), "/wire_codec.rs"));

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn varints_round_trip() {
        for v in [
            0i64,
            1,
            -1,
            63,
            -64,
            64,
            i64::from(i32::MAX),
            i64::MIN,
            i64::MAX,
        ] {
            assert_eq!(decode::<i64>(&encode(&v)), Ok(v));
        }
        assert_eq!(encode(&300u32), vec![0xac, 0x02]);
        assert_eq!(encode(&-2i64), vec![3]);
        assert!(decode::<u16>(&encode(&70000u32)).is_err());
        // A huge count with nothing behind it is rejected before allocating.
        assert!(decode::<Vec<i64>>(&[0xff, 0xff, 0xff, 0x7f]).is_err());
    }
}
