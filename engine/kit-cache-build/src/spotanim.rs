//! Spot animations (config group 13): `spotanim.json`, the fields the client's
//! `SpotAnimType` decodes. The engine sends only ids, so nothing here reads them back.

use std::io;

use serde::Deserialize;

use crate::build::{Buf, swaps};
use crate::invalid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SpotAnimDef {
    pub id: u32,
    pub model: u16,
    pub seq: Option<u16>,
    /// Model scale, 128 = 1x: `scale_xz` across, `scale_y` up.
    pub scale_xz: Option<u16>,
    pub scale_y: Option<u16>,
    /// Yaw in degrees.
    pub rotation: Option<u16>,
    /// Added to the client's base lighting (64 ambient, 850 contrast).
    pub ambient: Option<u8>,
    pub contrast: Option<u8>,
    #[serde(default)]
    pub recolor: Vec<[u16; 2]>,
    #[serde(default)]
    pub retexture: Vec<[u16; 2]>,
}

pub(crate) fn encode(d: &SpotAnimDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    b.u8(1).u16(d.model);
    let shorts = [(2, d.seq), (4, d.scale_xz), (5, d.scale_y), (6, d.rotation)];
    for (op, v) in shorts {
        if let Some(v) = v {
            b.u8(op).u16(v);
        }
    }
    if d.rotation.is_some_and(|r| r >= 360) {
        return Err(invalid(format!("spotanim {}: rotation is 0 to 359", d.id)));
    }
    for (op, v) in [(7, d.ambient), (8, d.contrast)] {
        if let Some(v) = v {
            b.u8(op).u8(v);
        }
    }
    swaps(&mut b, 40, &d.recolor)?;
    swaps(&mut b, 41, &d.retexture)?;
    Ok(b.u8(0).0.clone())
}
