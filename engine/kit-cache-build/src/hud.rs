//! Health bars (config group 33, `healthbar.json`) and hitsplats (group 32, `hitsplat.json`),
//! the fields the client's `HealthBarDefinition` and `HitSplatType` decode. The engine sends
//! only ids, so nothing here reads them back.

use std::io;

use serde::Deserialize;

use crate::build::Buf;
use crate::invalid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HealthBarDef {
    pub id: u32,
    /// Sprite ids: the filled part over the empty part.
    pub front_sprite: Option<u32>,
    pub back_sprite: Option<u32>,
    /// Pixels the ratio maps onto, and the sprite's edge trimmed on each side.
    pub width: Option<u8>,
    pub width_padding: Option<u8>,
    /// Client cycles (20 ms) the bar stays after its last update, and when it starts to fade.
    pub duration: Option<u16>,
    pub fade_start: Option<u16>,
    /// Bars sort by `priority`, highest first; a fifth bar evicts the highest `evict_priority`.
    pub priority: Option<u8>,
    pub evict_priority: Option<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HitsplatDef {
    pub id: u32,
    /// Font id for the damage text, and its 24-bit RGB colour.
    pub font: Option<u32>,
    pub color: Option<u32>,
    /// Background sprite ids: left, middle (tiled), right, and the left's alternate.
    pub left_sprite: Option<u32>,
    pub left_sprite2: Option<u32>,
    pub middle_sprite: Option<u32>,
    pub right_sprite: Option<u32>,
    /// `%1` is the damage.
    pub text: Option<String>,
    /// Pixel drift over its life, and the text's offset in the box.
    pub x_offset: Option<i16>,
    pub y_offset: Option<i16>,
    pub text_offset_y: Option<i16>,
    /// Client cycles shown, and the cycle it starts to fade.
    pub duration: Option<u16>,
    pub fade_start: Option<u16>,
    /// With four splats up: 0 replaces the oldest, 1 the lowest damage; none drops the new one.
    pub compare: Option<u8>,
}

/// The client's `readBigSmart`: a short, or an int with the top bit set.
fn big_smart(b: &mut Buf, v: u32) -> io::Result<()> {
    match v {
        0..32767 => b.u16(v as u16),
        32767..0x8000_0000 => b.i32((v | 0x8000_0000) as i32),
        _ => return Err(invalid(format!("sprite or font id {v} out of range"))),
    };
    Ok(())
}

pub(crate) fn encode_health_bar(d: &HealthBarDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    for (op, v) in [(2, d.priority), (3, d.evict_priority)] {
        if let Some(v) = v {
            b.u8(op).u8(v);
        }
    }
    if let Some(v) = d.duration {
        b.u8(5).u16(v);
    }
    for (op, v) in [(7, d.front_sprite), (8, d.back_sprite)] {
        if let Some(v) = v {
            big_smart(b.u8(op), v)?;
        }
    }
    if let Some(v) = d.fade_start {
        b.u8(11).u16(v);
    }
    for (op, v) in [(14, d.width), (15, d.width_padding)] {
        if let Some(v) = v {
            b.u8(op).u8(v);
        }
    }
    Ok(b.u8(0).0.clone())
}

pub(crate) fn encode_hitsplat(d: &HitsplatDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    if let Some(v) = d.font {
        big_smart(b.u8(1), v)?;
    }
    if let Some(v) = d.color {
        if v > 0xff_ffff {
            return Err(invalid(format!("hitsplat {}: color is 24-bit RGB", d.id)));
        }
        b.u8(2).u24(v);
    }
    let sprites = [
        (3, d.left_sprite),
        (4, d.left_sprite2),
        (5, d.middle_sprite),
        (6, d.right_sprite),
    ];
    for (op, v) in sprites {
        if let Some(v) = v {
            big_smart(b.u8(op), v)?;
        }
    }
    if let Some(v) = d.x_offset {
        b.u8(7).u16(v as u16);
    }
    if let Some(s) = &d.text {
        b.u8(8).u8(0).string(s)?;
    }
    if let Some(v) = d.duration {
        b.u8(9).u16(v);
    }
    if let Some(v) = d.y_offset {
        b.u8(10).u16(v as u16);
    }
    if let Some(v) = d.compare {
        b.u8(12).u8(v);
    }
    if let Some(v) = d.text_offset_y {
        b.u8(13).u16(v as u16);
    }
    if let Some(v) = d.fade_start {
        b.u8(14).u16(v);
    }
    Ok(b.u8(0).0.clone())
}
