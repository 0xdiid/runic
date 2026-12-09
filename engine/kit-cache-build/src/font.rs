//! Fonts from TrueType or OpenType files: `fonts/<id>.json` names a font file and a pixel
//! size; each CP-1252 character is rasterized to one 1-bit glyph frame of sprite group `<id>`
//! (index 8), and fonts archive `<id>` (index 13) gets the 257-byte metrics the client's
//! `BitmapFont.readMetrics` reads: 256 advances, then the ascent (baseline below the top).

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde::Deserialize;

use crate::build::{CacheWriter, numbered, parse};
use crate::invalid;
use crate::sprite::{self, Image, Sheet};

pub(crate) const FONTS_INDEX: u8 = 13;

/// `fonts/<id>.json`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FontSource {
    /// A `.ttf` or `.otf`, relative to `fonts/`.
    file: String,
    /// Pixels per em.
    size: f32,
    /// Thicken each glyph by a pixel to the right (and widen its advance by one).
    #[serde(default)]
    bold: bool,
}

pub struct Font {
    pub glyphs: Sheet,
    pub metrics: Vec<u8>,
}

/// Every `fonts/<id>.json`, rasterized.
pub fn read(dir: &Path) -> io::Result<Vec<(u32, Font)>> {
    numbered(dir, "fonts", "json")?
        .into_iter()
        .map(|(id, path)| {
            let s: FontSource = parse(&path)?;
            let at = |e: String| invalid(format!("{}: {e}", path.display()));
            let bytes = std::fs::read(path.with_file_name(&s.file))
                .map_err(|e| at(format!("{}: {e}", s.file)))?;
            Ok((id, rasterize(&bytes, s.size, s.bold).map_err(at)?))
        })
        .collect()
}

/// CP-1252 code to char; 0x80..0x9f are the Windows additions (unassigned slots map to none).
fn cp1252(c: u8) -> Option<char> {
    const HIGH: &str = "€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–\u{2014}˜™š›œ\0žŸ";
    match c {
        0..=31 | 127 => None,
        0x80..=0x9f => HIGH
            .chars()
            .nth(usize::from(c - 0x80))
            .filter(|&ch| ch != '\0'),
        _ => Some(char::from(c)),
    }
}

pub(crate) fn rasterize(bytes: &[u8], size: f32, bold: bool) -> Result<Font, String> {
    let font = fontdue::Font::from_bytes(bytes, fontdue::FontSettings::default())?;
    let line = font
        .horizontal_line_metrics(size)
        .ok_or("the font has no horizontal metrics")?;
    let ascent = line.ascent.ceil() as i32;
    let mut advances = [0u8; 256];
    let mut frames = Vec::with_capacity(256);
    for code in 0..=255u8 {
        let empty = Image {
            width: 1,
            height: 1,
            rgba: vec![[0; 4]],
        };
        let Some(ch) = cp1252(code).filter(|&c| font.lookup_glyph_index(c) != 0) else {
            frames.push(empty);
            continue;
        };
        let (m, coverage) = font.rasterize(ch, size);
        let advance = m.advance_width.round() as i32 + i32::from(bold);
        advances[usize::from(code)] =
            u8::try_from(advance.max(0)).map_err(|_| format!("{ch:?} advances over 255 pixels"))?;
        // Clamp into the cell: the sprite offsets cannot be negative.
        let left = m.xmin.max(0) as usize;
        let top = (ascent - m.ymin - m.height as i32).max(0) as usize;
        let width = left + m.width + usize::from(bold);
        let height = top + m.height;
        if m.width == 0 || height > 255 || width > 255 {
            frames.push(empty);
            continue;
        }
        let mut rgba = vec![[0; 4]; width * height];
        for (i, &c) in coverage.iter().enumerate() {
            if c >= 128 {
                let at = (top + i / m.width) * width + left + i % m.width;
                rgba[at] = [255; 4];
                if bold {
                    rgba[at + 1] = [255; 4];
                }
            }
        }
        frames.push(Image {
            width: width as u16,
            height: height as u16,
            rgba,
        });
    }
    let mut metrics = advances.to_vec();
    metrics.push(u8::try_from(ascent).map_err(|_| "ascent over 255 pixels")?);
    Ok(Font {
        glyphs: Sheet { frames, trim: true },
        metrics,
    })
}

/// Glyphs into sprite group `id`, metrics into fonts archive `id`.
pub(crate) fn encode_into(fonts: &[(u32, Font)], w: &mut CacheWriter) -> io::Result<()> {
    for (id, f) in fonts {
        let glyphs = sprite::encode(&f.glyphs)?;
        w.put_archive(
            crate::build::SPRITES_INDEX,
            *id,
            BTreeMap::from([(0, glyphs)]),
        )?;
        w.put_archive(FONTS_INDEX, *id, BTreeMap::from([(0, f.metrics.clone())]))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cp1252_high_codes() {
        assert_eq!(cp1252(b'A'), Some('A'));
        assert_eq!(cp1252(0x80), Some('€'));
        assert_eq!(cp1252(0x81), None);
        assert_eq!(cp1252(0x97), Some('\u{2014}'));
        assert_eq!(cp1252(0x9f), Some('Ÿ'));
        assert_eq!(cp1252(0xe9), Some('é'));
        assert_eq!(cp1252(10), None);
    }
}
