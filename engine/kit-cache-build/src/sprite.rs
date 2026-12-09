//! PNG frames in, a sprite group (index 8) out, in the layout the client's
//! `SpriteLoader.load` reads: per frame, palette indices row by row (plus an alpha plane when
//! any pixel is translucent); then the shared palette and the footer with each frame's
//! offset and size. Palette slot 0 is transparent, so a group holds at most 255 colours.
//! A trimmed frame keeps only the box around its visible pixels, placed by its offset.

use std::collections::BTreeMap;
use std::io;

use crate::build::Buf;
use crate::invalid;

/// A decoded PNG: RGBA8, row-major.
pub struct Image {
    pub width: u16,
    pub height: u16,
    pub rgba: Vec<[u8; 4]>,
}

pub(crate) fn decode_png(bytes: &[u8]) -> io::Result<Image> {
    let err = |e: png::DecodingError| invalid(format!("png: {e}"));
    let mut decoder = png::Decoder::new(io::Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(err)?;
    let size = reader
        .output_buffer_size()
        .ok_or_else(|| invalid("png too large"))?;
    let mut buf = vec![0; size];
    let info = reader.next_frame(&mut buf).map_err(err)?;
    let px = |c: &[u8]| -> [u8; 4] {
        match info.color_type {
            png::ColorType::Grayscale => [c[0], c[0], c[0], 255],
            png::ColorType::GrayscaleAlpha => [c[0], c[0], c[0], c[1]],
            png::ColorType::Rgb => [c[0], c[1], c[2], 255],
            _ => [c[0], c[1], c[2], c[3]],
        }
    };
    let dim = |v: u32| u16::try_from(v).map_err(|_| invalid("png wider or taller than 65535"));
    Ok(Image {
        width: dim(info.width)?,
        height: dim(info.height)?,
        rgba: buf[..info.buffer_size()]
            .chunks(info.color_type.samples())
            .map(px)
            .collect(),
    })
}

/// A sprite group's frames: `sprites/<id>.png` (one frame) or `sprites/<id>.json`.
pub struct Sheet {
    pub frames: Vec<Image>,
    /// Crop each frame to its visible pixels.
    pub trim: bool,
}

/// `(x, y, width, height)` of the part of `img` to keep.
fn bounds(img: &Image, trim: bool) -> (u16, u16, u16, u16) {
    let (w, h) = (usize::from(img.width), usize::from(img.height));
    let seen = (0..w * h).filter(|&i| img.rgba[i][3] != 0);
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
    for i in seen {
        let (x, y) = (i % w, i / w);
        (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x + 1), y1.max(y + 1));
    }
    if !trim || x0 >= x1 {
        // Untrimmed, or nothing visible: the whole frame (a 1 by 1 transparent cell when empty).
        return if trim {
            (0, 0, 1, 1)
        } else {
            (0, 0, img.width, img.height)
        };
    }
    let n = |v: usize| v as u16;
    (n(x0), n(y0), n(x1 - x0), n(y1 - y0))
}

/// Encode the frames as one sprite group; the group's size is the largest frame's.
pub(crate) fn encode(sheet: &Sheet) -> io::Result<Vec<u8>> {
    let count = u16::try_from(sheet.frames.len())
        .ok()
        .filter(|&n| n > 0)
        .ok_or_else(|| invalid("a sprite needs 1 to 65535 frames"))?;
    let mut palette: BTreeMap<u32, u8> = BTreeMap::new();
    let mut b = Buf::default();
    let mut boxes = Vec::new();
    for img in &sheet.frames {
        let (x, y, w, h) = bounds(img, sheet.trim);
        let px: Vec<[u8; 4]> = (0..usize::from(h))
            .flat_map(|r| {
                let at = (usize::from(y) + r) * usize::from(img.width) + usize::from(x);
                img.rgba
                    .get(at..at + usize::from(w))
                    .unwrap_or(&[[0; 4]])
                    .to_vec()
            })
            .collect();
        let mut indices = Vec::with_capacity(px.len());
        for &[r, g, bl, a] in &px {
            if a == 0 {
                indices.push(0);
                continue;
            }
            // The loader reads palette colour 0 as 1, so black is written as 1.
            let rgb = (u32::from(r) << 16 | u32::from(g) << 8 | u32::from(bl)).max(1);
            let next = palette.len() + 1;
            let i = match palette.get(&rgb) {
                Some(&i) => i,
                None => {
                    let i = u8::try_from(next)
                        .map_err(|_| invalid("sprite has more than 255 colours"))?;
                    palette.insert(rgb, i);
                    i
                }
            };
            indices.push(i);
        }
        let translucent = px.iter().any(|p| p[3] != 0 && p[3] != 255);
        b.u8(if translucent { 2 } else { 0 });
        b.0.extend(&indices);
        if translucent {
            b.0.extend(px.iter().map(|p| p[3]));
        }
        boxes.push((x, y, w, h));
    }
    let mut by_index: Vec<(u8, u32)> = palette.iter().map(|(&c, &i)| (i, c)).collect();
    by_index.sort();
    for (_, c) in by_index {
        b.u24(c);
    }
    let width = sheet.frames.iter().map(|f| f.width).max().unwrap_or(0);
    let height = sheet.frames.iter().map(|f| f.height).max().unwrap_or(0);
    b.u16(width).u16(height).u8(palette.len() as u8);
    for part in [0, 1, 2, 3] {
        for &(x, y, w, h) in &boxes {
            b.u16([x, y, w, h][part]);
        }
    }
    b.u16(count);
    Ok(b.0)
}

/// Mean colour of the opaque pixels, as the client's 16-bit HSL (a texture's average).
/// `img` is a sprite's first frame.
pub(crate) fn average_hsl(img: &Image) -> u16 {
    let opaque: Vec<_> = img.rgba.iter().filter(|p| p[3] != 0).collect();
    let n = opaque.len().max(1) as f64;
    let mean = |c: usize| opaque.iter().map(|p| f64::from(p[c])).sum::<f64>() / n / 255.0;
    crate::model::rgb_to_hsl(mean(0), mean(1), mean(2))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn footer(b: &[u8], frames: usize) -> Vec<u16> {
        let start = b.len() - 7 - frames * 8;
        (0..(5 + frames * 8) / 2)
            .map(|i| start + if i < 2 { 2 * i } else { 2 * i + 1 })
            .map(|i| u16::from_be_bytes([b[i], b[i + 1]]))
            .collect()
    }

    #[test]
    fn frames_trim_to_their_visible_box() {
        let mut dot = Image {
            width: 4,
            height: 3,
            rgba: vec![[0; 4]; 12],
        };
        dot.rgba[2 * 4 + 1] = [9, 9, 9, 255];
        let full = Image {
            width: 2,
            height: 2,
            rgba: vec![[1, 2, 3, 255]; 4],
        };
        let sheet = Sheet {
            frames: vec![full, dot],
            trim: true,
        };
        let b = encode(&sheet).unwrap();
        assert_eq!(u16::from_be_bytes([b[b.len() - 2], b[b.len() - 1]]), 2);
        // Group 4x3; x offsets, y offsets, widths, heights per frame.
        assert_eq!(footer(&b, 2), [4, 3, 0, 1, 0, 2, 2, 1, 2, 1]);
        let empty = Sheet {
            frames: vec![],
            trim: false,
        };
        assert!(encode(&empty).is_err());
    }
}
