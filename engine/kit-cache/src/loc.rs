//! The loc config fields collision and content need, decoded like `LocType.decodeOpcode`
//! (OSRS revision 220 and later). Every other opcode is skipped by its length.

/// Collision fields, name, ops and transforms of a loc type, with the client's defaults.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocType {
    pub size_x: u8,
    pub size_y: u8,
    /// 0 none, 1 also blocks as floor decoration, 2 solid (default).
    pub clip_type: u8,
    pub blocks_projectile: bool,
    pub name: String,
    pub actions: [Option<String>; 5],
    /// Multiloc: the var that picks a transform (-1 for none) and the transforms, the last
    /// one being the default for out-of-range values.
    pub transform_varbit: i32,
    pub transform_varp: i32,
    pub transforms: Vec<i32>,
    /// Opcode 75: -1 unless set.
    pub support_items: i32,
    /// Model shapes (`LocModelType`) from opcode 1; empty means the default, 10 (normal).
    pub types: Vec<u8>,
    /// Opcode 69 (`clipMask`): N=1, E=2, S=4, W=8 sides that cannot reach the loc, unrotated.
    pub block_access: u8,
}

impl Default for LocType {
    fn default() -> Self {
        Self {
            size_x: 1,
            size_y: 1,
            clip_type: 2,
            blocks_projectile: true,
            name: "null".into(),
            actions: Default::default(),
            transform_varbit: -1,
            transform_varp: -1,
            transforms: Vec::new(),
            support_items: -1,
            types: Vec::new(),
            block_access: 0,
        }
    }
}

impl LocType {
    /// Decode a config entry. Like the server's type loader, a truncated entry or an
    /// unknown opcode keeps the fields read so far, and a missing entry is the default.
    pub fn decode(bytes: Option<&[u8]>) -> Self {
        let mut t = Self::default();
        if let Some(bytes) = bytes {
            let mut r = Reader {
                data: bytes,
                pos: 0,
            };
            let _ = t.decode_into(&mut r);
        }
        t
    }

    fn decode_into(&mut self, r: &mut Reader) -> Option<()> {
        loop {
            if r.pos >= r.data.len() {
                return Some(());
            }
            let op = r.u8()?;
            match op {
                0 => return Some(()),
                1 => {
                    let n = r.u8()? as usize;
                    self.types = (0..n)
                        .map(|_| r.skip(2).and_then(|_| r.u8()))
                        .collect::<Option<_>>()?;
                }
                2 => self.name = r.text()?,
                30..=34 => {
                    let a = r.text()?;
                    self.actions[op as usize - 30] =
                        (!a.eq_ignore_ascii_case("hidden")).then_some(a);
                }
                3 | 35..=38 | 150..=154 => r.string()?,
                5 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 2)?;
                }
                6 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 5)?;
                }
                7 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 4)?;
                }
                14 => self.size_x = r.u8()?,
                15 => self.size_y = r.u8()?,
                17 => {
                    self.clip_type = 0;
                    self.blocks_projectile = false;
                }
                18 => self.blocks_projectile = false,
                27 => self.clip_type = 1,
                21 | 22 | 23 | 25 | 62 | 64 | 73 | 74 | 88 | 89 | 90 | 94 | 97 | 98 | 103 | 105
                | 168 | 169 | 176 | 177 | 189 => {}
                75 => self.support_items = i32::from(r.u8()?),
                69 => self.block_access = r.u8()?,
                19 | 28 | 29 | 39 | 81 | 91 | 95 | 96 | 104 | 178 | 190 | 191 => r.skip(1)?,
                24 | 44 | 45 | 60 | 61 | 65 | 66 | 67 | 68 | 70 | 71 | 72 | 82 | 107 | 167 => {
                    r.skip(2)?
                }
                163 | 173 => r.skip(4)?,
                40 | 41 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 4)?;
                }
                77 | 92 => {
                    let var = |v: u16| if v == 0xffff { -1 } else { i32::from(v) };
                    self.transform_varbit = var(r.u16()?);
                    self.transform_varp = var(r.u16()?);
                    let default = if op == 92 { var(r.u16()?) } else { -1 };
                    let n = r.u8()? as usize;
                    self.transforms = (0..=n).map(|_| r.u16().map(var)).collect::<Option<_>>()?;
                    self.transforms.push(default);
                }
                78 => r.skip(4)?,
                79 => {
                    r.skip(6)?;
                    let n = r.u8()? as usize;
                    r.skip(n * 2)?;
                }
                80 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 4)?;
                }
                93 => r.skip(6)?,
                99 => r.skip(3)?,
                100 => {
                    r.skip(2)?;
                    r.string()?;
                }
                101 => {
                    r.skip(13)?;
                    r.string()?;
                }
                102 => {
                    r.skip(15)?;
                    r.string()?;
                }
                106 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 3)?;
                }
                160 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 2)?;
                }
                170 | 171 => {
                    let wide = *r.data.get(r.pos)? >= 128;
                    r.skip(if wide { 2 } else { 1 })?;
                }
                249 => {
                    for _ in 0..r.u8()? {
                        let is_string = r.u8()? == 1;
                        r.skip(3)?;
                        if is_string {
                            r.string()?;
                        } else {
                            r.skip(4)?;
                        }
                    }
                }
                _ => return None,
            }
        }
    }
}

pub(crate) struct Reader<'a> {
    pub(crate) data: &'a [u8],
    pub(crate) pos: usize,
}

impl Reader<'_> {
    pub(crate) fn u8(&mut self) -> Option<u8> {
        let b = *self.data.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    /// The server skips by moving its offset, so running past the end only fails on the next read.
    pub(crate) fn skip(&mut self, n: usize) -> Option<()> {
        self.pos += n;
        Some(())
    }

    pub(crate) fn string(&mut self) -> Option<()> {
        while self.u8()? != 0 {}
        Some(())
    }

    pub(crate) fn u16(&mut self) -> Option<u16> {
        Some(u16::from(self.u8()?) << 8 | u16::from(self.u8()?))
    }

    /// A CP1252 string; bytes past ASCII map through Latin-1, which covers loc names.
    pub(crate) fn text(&mut self) -> Option<String> {
        let mut s = String::new();
        loop {
            match self.u8()? {
                0 => return Some(s),
                b => s.push(char::from(b)),
            }
        }
    }
}
