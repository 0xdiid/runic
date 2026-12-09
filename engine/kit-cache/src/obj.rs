//! Obj (item) and varbit config types, decoded like the client's `ObjType` and `VarBitType`.
//! Only the fields the engine's item rules need are kept; every other opcode is skipped.

use std::collections::BTreeMap;
use std::io;

use crate::{AssetSource, config_group};

/// A param value; JSON sources write it as a number or a string.
#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(untagged)]
pub enum Param {
    Int(i32),
    Str(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ObjType {
    pub name: String,
    /// Opcode 11 (`ObjStackability.ALWAYS`); certs are always stackable.
    pub stackable: bool,
    pub cost: i32,
    pub members: bool,
    pub tradable: bool,
    /// Per inventory operation, up to twenty cache-authored submenu labels.
    pub subops: [Vec<Option<String>>; 5],
    pub weight: i16,
    /// `wearpos`, `wearpos2`, `wearpos3`.
    pub wear_pos: [Option<u8>; 3],
    /// Opcode 97: the other half of a noted pair.
    pub cert_link: Option<u16>,
    /// Opcode 98: set only on the noted half.
    pub cert_template: Option<u16>,
    pub bought_link: Option<u16>,
    pub bought_template: Option<u16>,
    pub placeholder_link: Option<u16>,
    pub placeholder_template: Option<u16>,
    pub params: BTreeMap<u32, Param>,
    /// Opcodes 35..=39: the inventory ops (`iop`), op 1 first; "Hidden" is `None`.
    pub iops: [Option<String>; 5],
    /// Opcodes 30..=34: the ground ops (`op`); op 3 defaults to "Take".
    pub ops: [Option<String>; 5],
}

impl Default for ObjType {
    fn default() -> Self {
        Self {
            name: "null".into(),
            stackable: false,
            cost: 1,
            members: false,
            tradable: false,
            subops: std::array::from_fn(|_| Vec::new()),
            weight: 0,
            wear_pos: [None; 3],
            cert_link: None,
            cert_template: None,
            bought_link: None,
            bought_template: None,
            placeholder_link: None,
            placeholder_template: None,
            params: BTreeMap::new(),
            iops: [None, None, None, None, Some("Drop".into())],
            ops: [None, None, Some("Take".into()), None, None],
        }
    }
}

impl ObjType {
    /// Decode one entry. A truncated entry or an unknown opcode keeps the fields read so far,
    /// and a missing entry is the default, like the server's type loader.
    pub fn decode(bytes: Option<&[u8]>) -> Self {
        let mut t = Self::default();
        if let Some(data) = bytes {
            let _ = t.decode_into(&mut Reader { data, pos: 0 });
        }
        t
    }

    /// Load `id` with the loader's post-processing: certs, bought variants and placeholders
    /// take their name, cost and stackability from their linked objs.
    pub fn load(src: &(impl AssetSource + ?Sized), id: u32) -> io::Result<Self> {
        Loader {
            src,
            done: BTreeMap::new(),
            busy: Vec::new(),
        }
        .load_id(Some(id))
    }

    fn decode_into(&mut self, r: &mut Reader) -> Option<()> {
        loop {
            if r.pos >= r.data.len() {
                return Some(());
            }
            let op = r.u8()?;
            match op {
                0 => return Some(()),
                2 => self.name = r.string()?,
                35..=39 => {
                    let s = r.string()?;
                    self.iops[usize::from(op - 35)] =
                        (!s.eq_ignore_ascii_case("hidden")).then_some(s);
                }
                30..=34 => {
                    let s = r.string()?;
                    self.ops[usize::from(op - 30)] =
                        (!s.eq_ignore_ascii_case("hidden")).then_some(s);
                }
                3 | 9 => {
                    r.string()?;
                }
                1
                | 4..=8
                | 10
                | 24
                | 26
                | 66..=68
                | 70..=72
                | 76..=87
                | 90..=95
                | 116..=119
                | 121
                | 122
                | 142..=146
                | 150..=154 => r.skip(2)?,
                11 => self.stackable = true,
                12 => self.cost = r.i32()?,
                13 => self.wear_pos[0] = Some(r.u8()?),
                14 => self.wear_pos[1] = Some(r.u8()?),
                15 => self.tradable = false,
                16 => self.members = true,
                23 | 25 => r.skip(3)?,
                27 => self.wear_pos[2] = Some(r.u8()?),
                40 | 41 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 4)?;
                }
                42 | 69 | 74 | 88 | 96 | 99 | 113..=115 => r.skip(1)?,
                43 => {
                    let op = usize::from(r.u8()?);
                    loop {
                        let sub = r.u8()?;
                        if sub == 0 {
                            break;
                        }
                        let label = r.string()?;
                        if op < 5 && sub <= 20 {
                            self.subops[op].resize(20, None);
                            self.subops[op][usize::from(sub - 1)] = Some(label);
                        }
                    }
                }
                44 | 46 | 47 | 49..=54 => r.skip(4)?,
                45 | 48 => r.skip(5)?,
                65 => self.tradable = true,
                75 => self.weight = r.u16()? as i16,
                97 => self.cert_link = Some(r.u16()?),
                98 => self.cert_template = Some(r.u16()?),
                100..=109 | 127..=130 => r.skip(if op >= 127 { 3 } else { 4 })?,
                110..=112 => r.skip(2)?,
                125 | 126 => r.skip(3)?,
                132 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 2)?;
                }
                139 => self.bought_link = Some(r.u16()?),
                140 => self.bought_template = Some(r.u16()?),
                148 => self.placeholder_link = Some(r.u16()?),
                149 => self.placeholder_template = Some(r.u16()?),
                160 => self.stackable = false,
                200 => {
                    r.skip(2)?;
                    r.string()?;
                }
                201 => {
                    r.skip(13)?;
                    r.string()?;
                }
                202 => {
                    r.skip(15)?;
                    r.string()?;
                }
                249 => read_params(r, &mut self.params)?,
                _ => return None,
            }
        }
    }
}

fn read_params(r: &mut Reader, params: &mut BTreeMap<u32, Param>) -> Option<()> {
    for _ in 0..r.u8()? {
        let is_string = r.u8()? == 1;
        let key = r.u24()?;
        let value = if is_string {
            Param::Str(r.string()?)
        } else {
            Param::Int(r.i32()?)
        };
        params.insert(key, value);
    }
    Some(())
}

/// An enum config: keys to int or string values, as `EnumType.decode`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EnumType {
    pub default_int: i32,
    pub default_str: String,
    pub keys: Vec<i32>,
    pub int_values: Vec<i32>,
    pub str_values: Vec<String>,
}

impl EnumType {
    pub fn decode(bytes: Option<&[u8]>) -> Option<Self> {
        let data = bytes?;
        let mut t = Self {
            default_str: "null".into(),
            ..Self::default()
        };
        let r = &mut Reader { data, pos: 0 };
        while r.pos < data.len() {
            match r.u8()? {
                0 => break,
                1 | 2 => r.skip(1)?,
                3 => t.default_str = r.string()?,
                4 => t.default_int = r.i32()?,
                op @ (5 | 6) => {
                    for _ in 0..r.u16()? {
                        t.keys.push(r.i32()?);
                        if op == 5 {
                            t.str_values.push(r.string()?);
                        } else {
                            t.int_values.push(r.i32()?);
                        }
                    }
                }
                _ => break,
            }
        }
        Some(t)
    }

    pub fn load(src: &(impl AssetSource + ?Sized), id: u32) -> io::Result<Option<Self>> {
        Ok(Self::decode(src.config(config_group::ENUM, id)?.as_deref()))
    }
}

/// A struct config: params only.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct StructType {
    pub params: BTreeMap<u32, Param>,
}

impl StructType {
    pub fn decode(bytes: Option<&[u8]>) -> Option<Self> {
        let data = bytes?;
        let mut t = Self::default();
        let r = &mut Reader { data, pos: 0 };
        while r.pos < data.len() {
            match r.u8()? {
                249 => read_params(r, &mut t.params)?,
                _ => break,
            }
        }
        Some(t)
    }

    pub fn load(src: &(impl AssetSource + ?Sized), id: u32) -> io::Result<Option<Self>> {
        Ok(Self::decode(
            src.config(config_group::STRUCT, id)?.as_deref(),
        ))
    }
}

/// Mirrors `PostProcessedObjTypeLoader`: each obj is processed once; an obj met again while it
/// is being processed (a link cycle) is used as decoded.
struct Loader<'a, S: ?Sized> {
    src: &'a S,
    done: BTreeMap<u32, ObjType>,
    busy: Vec<u32>,
}

impl<S: AssetSource + ?Sized> Loader<'_, S> {
    fn load(&mut self, id: Option<u16>) -> io::Result<ObjType> {
        self.load_id(id.map(u32::from))
    }

    fn load_id(&mut self, id: Option<u32>) -> io::Result<ObjType> {
        let Some(id) = id else {
            return Ok(ObjType::default());
        };
        if let Some(t) = self.done.get(&id) {
            return Ok(t.clone());
        }
        let mut t = ObjType::decode(self.src.config(config_group::OBJ, id)?.as_deref());
        if self.busy.contains(&id) {
            return Ok(t);
        }
        self.busy.push(id);
        if t.cert_template.is_some() {
            self.load(t.cert_template)?;
            let original = self.load(t.cert_link)?;
            t.name = original.name;
            t.members = original.members;
            t.cost = original.cost;
            t.stackable = true;
        }
        if t.bought_template.is_some() {
            self.load(t.bought_template)?;
            let original = self.load(t.bought_link)?;
            t.name = original.name;
            t.members = original.members;
            t.stackable = original.stackable;
            t.weight = original.weight;
            t.cost = 0;
        }
        if t.placeholder_template.is_some() {
            let template = self.load(t.placeholder_template)?;
            let original = self.load(t.placeholder_link)?;
            t.stackable = template.stackable;
            t.name = original.name;
            t.cost = 0;
            t.members = false;
            t.tradable = false;
        }
        self.busy.pop();
        self.done.insert(id, t.clone());
        Ok(t)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct VarbitType {
    pub base_var: u16,
    pub start_bit: u8,
    pub end_bit: u8,
}

impl VarbitType {
    /// `None` for a missing entry or one without opcode 1.
    pub fn decode(bytes: Option<&[u8]>) -> Option<Self> {
        let mut r = Reader {
            data: bytes?,
            pos: 0,
        };
        let mut t = None;
        while r.pos < r.data.len() {
            match r.u8()? {
                0 => break,
                1 => {
                    t = Some(Self {
                        base_var: r.u16()?,
                        start_bit: r.u8()?,
                        end_bit: r.u8()?,
                    })
                }
                _ => break,
            }
        }
        t
    }

    pub fn load(src: &(impl AssetSource + ?Sized), id: u32) -> io::Result<Option<Self>> {
        Ok(Self::decode(
            src.config(config_group::VARBIT, id)?.as_deref(),
        ))
    }
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn u8(&mut self) -> Option<u8> {
        let b = *self.data.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    fn u16(&mut self) -> Option<u16> {
        Some(u16::from(self.u8()?) << 8 | u16::from(self.u8()?))
    }

    fn u24(&mut self) -> Option<u32> {
        Some(u32::from(self.u8()?) << 16 | u32::from(self.u16()?))
    }

    fn i32(&mut self) -> Option<i32> {
        Some((u32::from(self.u16()?) << 16 | u32::from(self.u16()?)) as i32)
    }

    /// The server skips by moving its offset, so running past the end only fails on the next read.
    fn skip(&mut self, n: usize) -> Option<()> {
        self.pos += n;
        Some(())
    }

    /// Latin-1, zero-terminated.
    fn string(&mut self) -> Option<String> {
        let mut s = String::new();
        loop {
            match self.u8()? {
                0 => return Some(s),
                b => s.push(char::from(b)),
            }
        }
    }
}
