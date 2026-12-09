//! Reference tables (index 255 entries) and splitting a group into its files.

use std::collections::BTreeMap;
use std::io;

use crate::invalid;

pub struct ArchiveRef {
    pub file_ids: Vec<u32>,
}

pub struct ReferenceTable {
    pub archives: BTreeMap<u32, ArchiveRef>,
    /// djb2 name hash to archive id, for named indices such as maps.
    pub names: BTreeMap<i32, u32>,
}

impl ReferenceTable {
    pub fn decode(data: &[u8]) -> io::Result<Self> {
        let mut r = Reader { data, pos: 0 };
        let protocol = r.u8()?;
        if !(5..=7).contains(&protocol) {
            return Err(invalid(format!(
                "invalid reference table protocol {protocol}"
            )));
        }
        if protocol >= 6 {
            r.skip(4)?; // revision
        }
        let flags = r.u8()?;
        let named = flags & 0x1 != 0;
        let smart = protocol >= 7;
        let id = |r: &mut Reader| {
            if smart {
                r.big_smart()
            } else {
                r.u16().map(u32::from)
            }
        };

        let count = id(&mut r)? as usize;
        let mut ids = Vec::with_capacity(count);
        let mut last = 0u32;
        for _ in 0..count {
            last = last.wrapping_add(id(&mut r)?);
            ids.push(last);
        }
        let mut names = BTreeMap::new();
        if named {
            for &archive in &ids {
                names.insert(r.i32()?, archive);
            }
        }
        r.skip(count * 4)?; // crcs
        if flags & 0x8 != 0 {
            r.skip(count * 4)?; // uncompressed crcs
        }
        if flags & 0x2 != 0 {
            r.skip(count * 64)?; // whirlpool digests
        }
        if flags & 0x4 != 0 {
            r.skip(count * 8)?; // compressed and uncompressed sizes
        }
        r.skip(count * 4)?; // revisions

        let mut file_counts = Vec::with_capacity(count);
        for _ in 0..count {
            file_counts.push(id(&mut r)? as usize);
        }
        let mut archives = BTreeMap::new();
        for (&archive, &files) in ids.iter().zip(&file_counts) {
            let mut file_ids = Vec::with_capacity(files);
            let mut last = 0u32;
            for _ in 0..files {
                last = last.wrapping_add(id(&mut r)?);
                file_ids.push(last);
            }
            archives.insert(archive, ArchiveRef { file_ids });
        }
        Ok(Self { archives, names })
    }
}

/// Split a decoded group into its files, in `file_ids` order.
pub fn split_group(data: Vec<u8>, file_count: usize) -> io::Result<Vec<Vec<u8>>> {
    if file_count == 1 {
        return Ok(vec![data]);
    }
    let chunks = usize::from(*data.last().ok_or_else(|| invalid("empty group"))?);
    let table_start = (data.len() - 1)
        .checked_sub(chunks * file_count * 4)
        .ok_or_else(|| invalid("group chunk table truncated"))?;
    let mut r = Reader {
        data: &data,
        pos: table_start,
    };
    let mut sizes = Vec::with_capacity(chunks * file_count);
    for _ in 0..chunks {
        let mut size = 0i32;
        for _ in 0..file_count {
            size = size.wrapping_add(r.i32()?);
            sizes.push(usize::try_from(size).map_err(|_| invalid("negative chunk size"))?);
        }
    }
    let mut files = vec![Vec::new(); file_count];
    let mut pos = 0;
    for (i, &len) in sizes.iter().enumerate() {
        let bytes = data
            .get(pos..pos + len)
            .ok_or_else(|| invalid("group chunk overruns data"))?;
        files[i % file_count].extend_from_slice(bytes);
        pos += len;
    }
    Ok(files)
}

/// The cache's name hash (Java `String.hashCode`).
pub fn djb2(name: &str) -> i32 {
    name.bytes()
        .fold(0i32, |h, c| h.wrapping_mul(31).wrapping_add(i32::from(c)))
}

struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl Reader<'_> {
    fn take(&mut self, n: usize) -> io::Result<&[u8]> {
        let out = self
            .data
            .get(self.pos..self.pos + n)
            .ok_or_else(|| invalid("reference table truncated"))?;
        self.pos += n;
        Ok(out)
    }

    fn skip(&mut self, n: usize) -> io::Result<()> {
        self.take(n).map(|_| ())
    }

    fn u8(&mut self) -> io::Result<u8> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> io::Result<u16> {
        let b = self.take(2)?;
        Ok(u16::from_be_bytes([b[0], b[1]]))
    }

    fn i32(&mut self) -> io::Result<i32> {
        let b = self.take(4)?;
        Ok(i32::from_be_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn big_smart(&mut self) -> io::Result<u32> {
        let first = *self
            .data
            .get(self.pos)
            .ok_or_else(|| invalid("reference table truncated"))?;
        if first & 0x80 != 0 {
            Ok(self.i32()? as u32 & 0x7fff_ffff)
        } else {
            self.u16().map(u32::from)
        }
    }
}
