//! A pack's ledger, kept as files. Content cannot write files; it logs each ledger entry as one
//! `info` line, `ledger {json}`, and the tick thread appends the JSON to
//! `ledger/ledger-<n>.jsonl` beside the world's database: one entry a line, a new file once the
//! open one passes [`ROTATE_BYTES`]. Files are only ever appended to and never rewritten, so
//! they can be copied or tailed while the world runs.
//!
//! The tick thread writes each entry to the database's `ledger` table as well
//! (`SqliteStore::put_ledger`), in the same order, so the whole history is in the database's
//! backup; the files are the copy to tail and to hand to other tools.
//!
//! Only the live tick's logs reach here. Boot replay and the validator clear theirs, so an
//! entry is written once; a world rebuilt from a checkpoint writes the ticks it replays again,
//! with the same ids, and a reader keeps the later telling (the pack's own ids only ever rise).

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

/// What a ledger line begins with in the content log.
pub const PREFIX: &str = "ledger ";
/// The size past which the open file is closed and the next one started.
pub const ROTATE_BYTES: u64 = 8 * 1024 * 1024;

/// The open ledger file. Nothing is created until the first entry arrives.
pub struct Ledger {
    dir: PathBuf,
    rotate: u64,
    open: Option<(File, u64)>,
    /// The number in the open (or next) file's name.
    n: u32,
    /// A failed write was reported; the next success clears it.
    failing: bool,
}

/// The JSON of a ledger line, when `line` at `level` is one.
pub fn entry<'a>(level: &str, line: &'a str) -> Option<&'a str> {
    let json = (level == "info")
        .then(|| line.strip_prefix(PREFIX))
        .flatten()?;
    (json.starts_with('{') && !json.contains('\n')).then_some(json)
}

fn name(n: u32) -> String {
    format!("ledger-{n:06}.jsonl")
}

impl Ledger {
    /// The ledger in `dir`, rotating at [`ROTATE_BYTES`].
    pub fn new(dir: PathBuf) -> Self {
        Self::rotating(dir, ROTATE_BYTES)
    }

    pub fn rotating(dir: PathBuf, rotate: u64) -> Self {
        Self {
            dir,
            rotate,
            open: None,
            n: 0,
            failing: false,
        }
    }

    /// The highest numbered file already in `dir`, to carry on from: 1 when there is none.
    fn latest(dir: &Path) -> u32 {
        let Ok(read) = std::fs::read_dir(dir) else {
            return 1;
        };
        read.flatten()
            .filter_map(|f| {
                let name = f.file_name().into_string().ok()?;
                name.strip_prefix("ledger-")?
                    .strip_suffix(".jsonl")?
                    .parse()
                    .ok()
            })
            .max()
            .unwrap_or(1)
    }

    fn append(&mut self, json: &str) -> std::io::Result<()> {
        if self.open.is_none() {
            std::fs::create_dir_all(&self.dir)?;
            if self.n == 0 {
                self.n = Self::latest(&self.dir);
            }
            let file = OpenOptions::new()
                .create(true)
                .append(true)
                .open(self.dir.join(name(self.n)))?;
            let len = file.metadata()?.len();
            self.open = Some((file, len));
        }
        let (file, len) = self.open.as_mut().expect("opened above");
        // One write for the line and its end, so a reader never sees half of one from this side.
        file.write_all(format!("{json}\n").as_bytes())?;
        *len += json.len() as u64 + 1;
        if *len >= self.rotate {
            self.open = None;
            self.n += 1;
        }
        Ok(())
    }

    /// Appends one entry. A failure is reported once (and to the operators) until writes work
    /// again; the world keeps running, and the pack still holds its latest entries and totals.
    pub fn write(&mut self, json: &str) {
        match self.append(json) {
            Ok(()) => self.failing = false,
            Err(e) => {
                self.open = None;
                if !self.failing {
                    self.failing = true;
                    let text = format!(
                        "The ledger could not be written to {}: {e}. Entries are being lost from the files.",
                        self.dir.display()
                    );
                    eprintln!("kit-server: {text}");
                    crate::alert::post("ledger", 4, &text);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kit-ledger-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn only_info_lines_that_begin_with_the_prefix_and_hold_one_object_are_entries() {
        assert_eq!(entry("info", "ledger {\"id\":1}"), Some("{\"id\":1}"));
        assert_eq!(entry("warn", "ledger {\"id\":1}"), None);
        assert_eq!(entry("info", "ledger: berries moved"), None);
        assert_eq!(entry("info", "the ledger {\"id\":1}"), None);
        assert_eq!(entry("info", "ledger {\"id\":1}\n{\"id\":2}"), None);
    }

    #[test]
    fn entries_are_appended_a_line_each_and_a_restart_carries_on_in_the_same_file() {
        let dir = dir("append");
        let mut l = Ledger::new(dir.clone());
        assert!(
            !dir.exists(),
            "nothing is made until there is something to write"
        );
        l.write("{\"id\":1}");
        l.write("{\"id\":2}");
        drop(l);
        let mut l = Ledger::new(dir.clone());
        l.write("{\"id\":3}");
        let text = std::fs::read_to_string(dir.join("ledger-000001.jsonl")).unwrap();
        assert_eq!(text, "{\"id\":1}\n{\"id\":2}\n{\"id\":3}\n");
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_full_file_is_closed_and_the_next_one_started_across_restarts_too() {
        let dir = dir("rotate");
        let mut l = Ledger::rotating(dir.clone(), 20);
        for id in 1..=5 {
            l.write(&format!("{{\"id\":{id}}}")); // 9 bytes a line: three fill a file
        }
        drop(l);
        let mut l = Ledger::rotating(dir.clone(), 20);
        l.write("{\"id\":6}");
        l.write("{\"id\":7}");
        let read = |n: u32| std::fs::read_to_string(dir.join(name(n))).unwrap();
        assert_eq!(read(1), "{\"id\":1}\n{\"id\":2}\n{\"id\":3}\n");
        assert_eq!(read(2), "{\"id\":4}\n{\"id\":5}\n{\"id\":6}\n");
        assert_eq!(read(3), "{\"id\":7}\n");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
