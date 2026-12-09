//! Identity kits (config group 3): `idk.json`, the body parts a player's appearance names
//! by kit id, with the fields the client's `IdkType` decodes. The engine sends only ids.

use std::io;

use serde::Deserialize;

use crate::build::{Buf, model_list, swaps};
use crate::invalid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IdkDef {
    pub id: u32,
    /// The client's body part: 0 head, 1 jaw, 2 torso, 3 arms, 4 hands, 5 legs, 6 feet (7 to 13 female).
    pub body_part: Option<u8>,
    #[serde(default)]
    pub models: Vec<u16>,
    /// Up to 5 chathead models, -1 for none.
    #[serde(default)]
    pub chathead_models: Vec<i32>,
    #[serde(default)]
    pub recolor: Vec<[u16; 2]>,
    #[serde(default)]
    pub retexture: Vec<[u16; 2]>,
    /// Left out of the character designer's choices.
    #[serde(default)]
    pub non_selectable: bool,
}

pub(crate) fn encode(d: &IdkDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    if let Some(part) = d.body_part {
        b.u8(1).u8(part);
    }
    model_list(&mut b, 2, &d.models)?;
    if d.non_selectable {
        b.u8(3);
    }
    swaps(&mut b, 40, &d.recolor)?;
    swaps(&mut b, 41, &d.retexture)?;
    if d.chathead_models.len() > 5 {
        return Err(invalid(format!("idk {}: at most 5 chathead models", d.id)));
    }
    for (i, &m) in d.chathead_models.iter().enumerate() {
        if m >= 0 {
            let m = u16::try_from(m)
                .map_err(|_| invalid(format!("idk {}: model {m} past 65535", d.id)))?;
            b.u8(60 + i as u8).u16(m);
        }
    }
    Ok(b.u8(0).0.clone())
}
