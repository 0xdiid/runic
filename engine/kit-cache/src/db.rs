//! Typed database configs in the dat2 format. Values are stored tuple by tuple;
//! column numbers are sparse and must not be renumbered during transport.

use crate::invalid;
use serde::Serialize;
use std::{collections::BTreeMap, io};

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(untagged)]
pub enum DbValue {
    Int(i32),
    String(String),
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbColumn {
    pub column_id: u8,
    pub types: Vec<u16>,
    pub values: Vec<DbValue>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DbRow {
    pub table: Option<u32>,
    pub columns: BTreeMap<u8, DbColumn>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnDefinition {
    pub column_id: u8,
    pub types: Vec<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_values: Option<Vec<DbValue>>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DbTable {
    pub columns: Vec<Option<DbColumnDefinition>>,
}

impl DbRow {
    pub fn decode(bytes: &[u8]) -> io::Result<Self> {
        let mut r = Reader(bytes);
        let mut row = Self {
            table: None,
            columns: BTreeMap::new(),
        };
        loop {
            match r.byte()? {
                0 => return Ok(row),
                3 => {
                    let count = r.byte()?;
                    loop {
                        let column_id = r.byte()?;
                        if column_id == 255 {
                            break;
                        }
                        if column_id >= count {
                            return Err(invalid("database column outside row"));
                        }
                        let types = r.types()?;
                        let values = r.values(&types)?;
                        row.columns.insert(
                            column_id,
                            DbColumn {
                                column_id,
                                types,
                                values,
                            },
                        );
                    }
                }
                4 => row.table = Some(r.varint()?),
                op => return Err(invalid(format!("unknown database row opcode {op}"))),
            }
        }
    }
}

impl DbTable {
    pub fn decode(bytes: &[u8]) -> io::Result<Self> {
        let mut r = Reader(bytes);
        let mut table = Self {
            columns: Vec::new(),
        };
        loop {
            match r.byte()? {
                0 => return Ok(table),
                1 => {
                    table.columns = vec![None; usize::from(r.byte()?)];
                    loop {
                        let setting = r.byte()?;
                        if setting == 255 {
                            break;
                        }
                        let column_id = setting & 127;
                        let types = r.types()?;
                        let default_values = if setting & 128 != 0 {
                            Some(r.values(&types)?)
                        } else {
                            None
                        };
                        let slot = table
                            .columns
                            .get_mut(usize::from(column_id))
                            .ok_or_else(|| invalid("database column outside table"))?;
                        *slot = Some(DbColumnDefinition {
                            column_id,
                            types,
                            default_values,
                        });
                    }
                }
                op => return Err(invalid(format!("unknown database table opcode {op}"))),
            }
        }
    }
}

struct Reader<'a>(&'a [u8]);
impl Reader<'_> {
    fn byte(&mut self) -> io::Result<u8> {
        let (&b, rest) = self
            .0
            .split_first()
            .ok_or_else(|| invalid("truncated database config"))?;
        self.0 = rest;
        Ok(b)
    }
    fn smart(&mut self) -> io::Result<u16> {
        let b = self.byte()?;
        Ok(if b < 128 {
            u16::from(b)
        } else {
            (u16::from(b) << 8 | u16::from(self.byte()?)) - 32768
        })
    }
    fn varint(&mut self) -> io::Result<u32> {
        let mut value = 0;
        for shift in (0..=28).step_by(7) {
            let b = self.byte()?;
            if shift == 28 && b > 15 {
                return Err(invalid("database table id overflow"));
            }
            value |= u32::from(b & 127) << shift;
            if b & 128 == 0 {
                return Ok(value);
            }
        }
        Err(invalid("database table id overflow"))
    }
    fn types(&mut self) -> io::Result<Vec<u16>> {
        (0..self.byte()?).map(|_| self.smart()).collect()
    }
    fn values(&mut self, types: &[u16]) -> io::Result<Vec<DbValue>> {
        let count = usize::from(self.smart()?) * types.len();
        let mut values = Vec::new();
        // No allocation based on the declared count: malformed configs must not
        // reserve arbitrary space before their payload is checked.
        for i in 0..count {
            values.push(if types[i % types.len()] == 36 {
                let mut s = String::new();
                loop {
                    let b = self.byte()?;
                    if b == 0 {
                        break;
                    }
                    // Cache strings use CP-1252; unassigned codes decode as '?'.
                    const HIGH: &str = "€?‚ƒ„…†‡ˆ‰Š‹Œ?Ž??‘’“”•–—˜™š›œ?žŸ";
                    s.push(if (128..160).contains(&b) {
                        HIGH.chars().nth(usize::from(b - 128)).unwrap()
                    } else {
                        char::from(b)
                    });
                }
                DbValue::String(s)
            } else {
                DbValue::Int(i32::from_be_bytes([
                    self.byte()?,
                    self.byte()?,
                    self.byte()?,
                    self.byte()?,
                ]))
            });
        }
        Ok(values)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_mixed_tuples_and_multibyte_table_id() {
        let bytes = b"\x03\x04\x03\x03\x00\x24\x80\xd1\x02\xff\xff\xff\xf9A\x80\x00\x00\x00\x00\x09\x00\x00\x00\x02B\x00\xff\xff\xff\xff\xff\x04\xac\x02\x00";
        let row = DbRow::decode(bytes).unwrap();
        assert_eq!(row.table, Some(300));
        assert_eq!(row.columns.len(), 1);
        assert_eq!(row.columns[&3].types, [0, 36, 209]);
        assert_eq!(
            row.columns[&3].values,
            [
                DbValue::Int(-7),
                DbValue::String("A€".into()),
                DbValue::Int(9),
                DbValue::Int(2),
                DbValue::String("B".into()),
                DbValue::Int(-1)
            ]
        );
        for end in 0..bytes.len() {
            assert!(DbRow::decode(&bytes[..end]).is_err(), "truncation at {end}");
        }
    }
    #[test]
    fn table_defaults_preserve_sparse_column_numbers_and_empty_tuples() {
        let table =
            DbTable::decode(b"\x01\x05\x82\x01\x24\x01default\x00\x04\x01\x2a\xff\x00").unwrap();
        assert_eq!(table.columns.len(), 5);
        assert!(table.columns[0].is_none());
        assert_eq!(
            table.columns[2].as_ref().unwrap().default_values,
            Some(vec![DbValue::String("default".into())])
        );
        assert_eq!(table.columns[4].as_ref().unwrap().types, [42]);
        assert!(table.columns[4].as_ref().unwrap().default_values.is_none());
        assert!(
            DbRow::decode(b"\x03\x01\x00\x01\x00\x00\xff\x00")
                .unwrap()
                .columns[&0]
                .values
                .is_empty()
        );
    }
    #[test]
    fn malformed_configs_fail_without_partial_results() {
        for bytes in [
            &b"\x09\x00"[..],
            &b"\x03\x01\x01"[..],
            &b"\x04\xff\xff\xff\xff\x10\x00"[..],
        ] {
            assert!(DbRow::decode(bytes).is_err());
        }
        assert!(DbTable::decode(b"\x01\x01\x02\x00\xff\x00").is_err());
        assert!(DbTable::decode(b"\x02\x00").is_err());
    }
}
