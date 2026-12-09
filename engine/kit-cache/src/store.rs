//! The dat2 sector store: `main_file_cache.dat2` plus one `.idx` file per index.

use std::io;

use crate::invalid;

const INDEX_ENTRY_SIZE: usize = 6;
const SECTOR_SIZE: usize = 520;

pub(crate) struct Store {
    data: Vec<u8>,
    indices: Vec<Option<Vec<u8>>>,
}

impl Store {
    pub(crate) fn new(data: Vec<u8>, indices: Vec<Option<Vec<u8>>>) -> Self {
        Self { data, indices }
    }

    /// The raw (still containerised) bytes of one archive, following its sector chain.
    pub(crate) fn read(&self, index: u8, archive: u32) -> io::Result<Vec<u8>> {
        let idx = self.indices[index as usize]
            .as_deref()
            .ok_or_else(|| invalid(format!("index {index} not loaded")))?;
        let ptr = archive as usize * INDEX_ENTRY_SIZE;
        let entry = idx
            .get(ptr..ptr + INDEX_ENTRY_SIZE)
            .ok_or_else(|| invalid(format!("archive {archive} outside index {index}")))?;
        let size = u24(&entry[0..3]);
        let mut sector = u24(&entry[3..6]);

        let extended = archive > 0xffff;
        let header = if extended { 10 } else { 8 };
        let mut out = Vec::with_capacity(size);
        let mut chunk = 0;
        while out.len() < size {
            let take = (size - out.len()).min(SECTOR_SIZE - header);
            let start = sector * SECTOR_SIZE;
            let buf = self
                .data
                .get(start..start + header + take)
                .ok_or_else(|| invalid(format!("sector {sector} outside data file")))?;
            let (id, rest) = if extended {
                (
                    u32::from_be_bytes([buf[0], buf[1], buf[2], buf[3]]),
                    &buf[4..],
                )
            } else {
                (u32::from(u16::from_be_bytes([buf[0], buf[1]])), &buf[2..])
            };
            let sector_chunk = usize::from(u16::from_be_bytes([rest[0], rest[1]]));
            let next = u24(&rest[2..5]);
            let sector_index = rest[5];
            if id != archive || sector_chunk != chunk || sector_index != index {
                return Err(invalid(format!(
                    "sector header mismatch for {index}/{archive} chunk {chunk}"
                )));
            }
            out.extend_from_slice(&buf[header..]);
            chunk += 1;
            sector = next;
        }
        Ok(out)
    }
}

fn u24(b: &[u8]) -> usize {
    (usize::from(b[0]) << 16) | (usize::from(b[1]) << 8) | usize::from(b[2])
}
