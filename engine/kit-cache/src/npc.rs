//! The NPC config fields the engine routes clicks by: name, size, ops and transforms,
//! decoded like the client's `NpcType.decodeOpcode` (OSRS). Every other opcode is skipped.

use crate::loc::Reader;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NpcType {
    pub name: String,
    pub size: u8,
    /// Op labels; "hidden" reads as none.
    pub actions: [Option<String>; 5],
    /// Multinpc: the var that picks a transform (-1 for none) and the transforms, the last
    /// one being the default for out-of-range values (-1: nothing shown).
    pub transform_varbit: i32,
    pub transform_varp: i32,
    pub transforms: Vec<i32>,
}

impl Default for NpcType {
    fn default() -> Self {
        Self {
            name: "null".into(),
            size: 1,
            actions: Default::default(),
            transform_varbit: -1,
            transform_varp: -1,
            transforms: Vec::new(),
        }
    }
}

impl NpcType {
    /// Decode a config entry; a truncated entry or unknown opcode keeps what was read.
    pub fn decode(bytes: Option<&[u8]>) -> Self {
        let mut t = Self::default();
        if let Some(data) = bytes {
            let _ = t.decode_into(&mut Reader { data, pos: 0 });
        }
        t
    }

    fn decode_into(&mut self, r: &mut Reader) -> Option<()> {
        // BigSmart: 4 bytes when the top bit is set, else 2. Smart: 2, else 1.
        let peek_wide = |r: &Reader| r.data.get(r.pos).map(|&b| b >= 128);
        loop {
            if r.pos >= r.data.len() {
                return Some(());
            }
            let op = r.u8()?;
            match op {
                0 => return Some(()),
                1 | 60 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 2)?;
                }
                61 | 62 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 4)?;
                }
                2 => self.name = r.text()?,
                3 => r.string()?,
                12 => self.size = r.u8()?,
                30..=34 | 150..=154 => {
                    let a = r.text()?;
                    let i = (op % 10) as usize;
                    self.actions[i] = (!a.eq_ignore_ascii_case("hidden")).then_some(a);
                }
                13
                | 14
                | 15
                | 16
                | 18
                | 44
                | 45
                | 74..=79
                | 95
                | 97
                | 98
                | 103
                | 114
                | 116
                | 124
                | 126
                | 127
                | 137
                | 138
                | 139
                | 142
                | 144
                | 146
                | 170..=175 => r.skip(2)?,
                17 | 115 | 117 | 134 => r.skip(8)?,
                40 | 41 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 4)?;
                }
                93 | 99 | 107 | 109 | 111 | 112 | 122 | 123 | 130 | 141 | 143 | 145 | 147 | 158
                | 159 | 161 | 162 => {}
                100 | 101 | 119 | 125 | 128 | 140 | 163 | 165 | 168 => r.skip(1)?,
                102 => {
                    let mut mask = r.u8()?;
                    while mask != 0 {
                        if mask & 1 != 0 {
                            let big = peek_wide(r)?;
                            r.skip(if big { 4 } else { 2 })?;
                            let wide = peek_wide(r)?;
                            r.skip(if wide { 2 } else { 1 })?;
                        }
                        mask >>= 1;
                    }
                }
                106 | 118 => {
                    let var = |v: u16| if v == 0xffff { -1 } else { i32::from(v) };
                    self.transform_varbit = var(r.u16()?);
                    self.transform_varp = var(r.u16()?);
                    let default = if op == 118 { var(r.u16()?) } else { -1 };
                    let n = r.u8()? as usize;
                    self.transforms = (0..=n).map(|_| r.u16().map(var)).collect::<Option<_>>()?;
                    self.transforms.push(default);
                }
                113 | 135 | 136 => r.skip(if op == 113 { 4 } else { 3 })?,
                121 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 4)?;
                }
                155 | 164 => r.skip(4)?,
                160 => {
                    let n = r.u8()? as usize;
                    r.skip(n * 2)?;
                }
                251 => {
                    r.skip(2)?;
                    r.string()?;
                }
                252 | 253 => {
                    r.skip(if op == 252 { 13 } else { 15 })?;
                    r.string()?;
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

    /// The transform shown for var value `value`: out-of-range picks the last entry.
    pub fn transform(&self, value: i64) -> Option<i32> {
        let n = self.transforms.len();
        let i = usize::try_from(value)
            .ok()
            .filter(|&i| i + 1 < n)
            .unwrap_or(n.checked_sub(1)?);
        Some(self.transforms[i]).filter(|&t| t >= 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_ops_and_transforms() {
        let mut b = vec![2];
        b.extend(b"Bob\0");
        b.extend([12, 2, 30]);
        b.extend(b"Talk-to\0");
        b.push(32);
        b.extend(b"Hidden\0");
        // Opcode 102: one head icon, a 2-byte bigsmart and a 1-byte smart.
        b.extend([102, 1, 0, 5, 3]);
        // Opcode 118: varbit 7, no varp, default 9, transforms [3, none].
        b.extend([118, 0, 7, 0xff, 0xff, 0, 9, 1, 0, 3, 0xff, 0xff, 0]);
        let t = NpcType::decode(Some(&b));
        assert_eq!(t.name, "Bob");
        assert_eq!(t.size, 2);
        assert_eq!(t.actions[0].as_deref(), Some("Talk-to"));
        assert_eq!(t.actions[2], None);
        assert_eq!((t.transform_varbit, t.transform_varp), (7, -1));
        assert_eq!(t.transforms, vec![3, -1, 9]);
        assert_eq!(t.transform(0), Some(3));
        assert_eq!(t.transform(1), None);
        assert_eq!(t.transform(5), Some(9));
    }
}
