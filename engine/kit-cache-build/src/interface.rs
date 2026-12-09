//! An IF3 interface group (index 3) from a JSON component tree, one file per component in
//! the layout the client's `WidgetLoader.decodeIf3` reads. Components are numbered
//! depth first from 0; a child's parent is its enclosing component.

use std::collections::BTreeMap;
use std::io;

use serde::Deserialize;

use crate::build::Buf;
use crate::invalid;
use kit_cache::Param;

/// Listener names in the order the client reads them.
const LISTENERS: [&str; 18] = [
    "on_load",
    "on_mouse_over",
    "on_mouse_leave",
    "on_target_leave",
    "on_target_enter",
    "on_var_transmit",
    "on_inv_transmit",
    "on_stat_transmit",
    "on_timer",
    "on_op",
    "on_mouse_repeat",
    "on_click",
    "on_click_repeat",
    "on_release",
    "on_hold",
    "on_drag",
    "on_drag_complete",
    "on_scroll",
];

#[derive(Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Layer,
    Rectangle,
    Text,
    Graphic,
    Model,
    Line,
}

fn minus_one() -> i32 {
    -1
}

fn hundred() -> u16 {
    100
}

/// One component. Fields of other kinds are ignored; see docs/CACHE-AUTHORING.md.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Component {
    #[serde(rename = "type")]
    pub kind: Kind,
    #[serde(default)]
    pub content_type: u16,
    #[serde(default)]
    pub x: i16,
    #[serde(default)]
    pub y: i16,
    #[serde(default)]
    pub width: u16,
    /// A line's height is signed.
    #[serde(default)]
    pub height: i32,
    #[serde(default)]
    pub width_mode: u8,
    #[serde(default)]
    pub height_mode: u8,
    #[serde(default)]
    pub x_mode: u8,
    #[serde(default)]
    pub y_mode: u8,
    #[serde(default)]
    pub hidden: bool,
    // layer
    #[serde(default)]
    pub scroll_width: u16,
    #[serde(default)]
    pub scroll_height: u16,
    #[serde(default)]
    pub no_click_through: bool,
    // graphic
    #[serde(default = "minus_one")]
    pub sprite: i32,
    #[serde(default)]
    pub angle: u16,
    #[serde(default)]
    pub tiling: bool,
    /// 0 opaque to 255 invisible (graphic, rectangle).
    #[serde(default)]
    pub opacity: u8,
    #[serde(default)]
    pub border: u8,
    #[serde(default)]
    pub shadow_color: i32,
    #[serde(default)]
    pub flip_v: bool,
    #[serde(default)]
    pub flip_h: bool,
    // model
    #[serde(default = "minus_one")]
    pub model: i32,
    #[serde(default)]
    pub offset_x: i16,
    #[serde(default)]
    pub offset_y: i16,
    #[serde(default)]
    pub rot_x: u16,
    #[serde(default)]
    pub rot_y: u16,
    #[serde(default)]
    pub rot_z: u16,
    #[serde(default = "hundred")]
    pub zoom: u16,
    #[serde(default = "minus_one")]
    pub anim: i32,
    #[serde(default)]
    pub orthographic: bool,
    // text
    #[serde(default = "minus_one")]
    pub font: i32,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub line_height: u8,
    #[serde(default)]
    pub x_align: u8,
    #[serde(default)]
    pub y_align: u8,
    #[serde(default)]
    pub shadow: bool,
    /// Text, rectangle and line colour (RGB).
    #[serde(default)]
    pub color: i32,
    // rectangle
    #[serde(default)]
    pub filled: bool,
    // line
    #[serde(default = "one")]
    pub line_width: u8,
    #[serde(default)]
    pub line_direction: bool,
    /// Click and transmit flags (24 bits).
    #[serde(default)]
    pub flags: u32,
    #[serde(default)]
    pub data_text: String,
    #[serde(default)]
    pub ops: Vec<String>,
    #[serde(default)]
    pub drag_zone_size: u8,
    #[serde(default)]
    pub drag_threshold: u8,
    #[serde(default)]
    pub scrollbar: bool,
    #[serde(default)]
    pub target_verb: String,
    /// Listener name to `[script id, args...]`.
    #[serde(default)]
    pub listeners: BTreeMap<String, Vec<Param>>,
    #[serde(default)]
    pub var_triggers: Vec<i32>,
    #[serde(default)]
    pub inv_triggers: Vec<i32>,
    #[serde(default)]
    pub stat_triggers: Vec<i32>,
    #[serde(default)]
    pub children: Vec<Component>,
}

fn one() -> u8 {
    1
}

/// Every component of a group, depth first: file id to encoded bytes.
pub(crate) fn encode(roots: &[Component]) -> io::Result<BTreeMap<u32, Vec<u8>>> {
    let mut files = BTreeMap::new();
    for c in roots {
        encode_tree(c, 0xffff, &mut files)?;
    }
    Ok(files)
}

fn encode_tree(c: &Component, parent: u16, files: &mut BTreeMap<u32, Vec<u8>>) -> io::Result<()> {
    let id = files.len() as u32;
    if id >= 0xffff {
        return Err(invalid("an interface holds at most 65535 components"));
    }
    files.insert(id, encode_one(c, parent)?);
    for child in &c.children {
        encode_tree(child, id as u16, files)?;
    }
    Ok(())
}

fn small(v: i32, what: &str) -> io::Result<u16> {
    match v {
        -1 => Ok(0xffff),
        0..0xffff => Ok(v as u16),
        _ => Err(invalid(format!("{what} {v} out of range"))),
    }
}

fn encode_one(c: &Component, parent: u16) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    let ty = match c.kind {
        Kind::Layer => 0,
        Kind::Rectangle => 3,
        Kind::Text => 4,
        Kind::Graphic => 5,
        Kind::Model => 6,
        Kind::Line => 9,
    };
    b.u8(0xff)
        .u8(ty)
        .u16(c.content_type)
        .u16(c.x as u16)
        .u16(c.y as u16)
        .u16(c.width);
    let height = if c.kind == Kind::Line {
        i16::try_from(c.height).map(|h| h as u16)
    } else {
        u16::try_from(c.height)
    };
    b.u16(height.map_err(|_| invalid(format!("height {} out of range", c.height)))?);
    b.u8(c.width_mode)
        .u8(c.height_mode)
        .u8(c.x_mode)
        .u8(c.y_mode);
    b.u16(parent).u8(u8::from(c.hidden));
    match c.kind {
        Kind::Layer => {
            b.u16(c.scroll_width)
                .u16(c.scroll_height)
                .u8(u8::from(c.no_click_through));
        }
        Kind::Graphic => {
            b.i32(c.sprite)
                .u16(c.angle)
                .u8(u8::from(c.tiling))
                .u8(c.opacity)
                .u8(c.border);
            b.i32(c.shadow_color)
                .u8(u8::from(c.flip_v))
                .u8(u8::from(c.flip_h));
        }
        Kind::Model => {
            b.i32(c.model).u16(c.offset_x as u16).u16(c.offset_y as u16);
            b.u16(c.rot_x).u16(c.rot_y).u16(c.rot_z).u16(c.zoom);
            b.u16(small(c.anim, "anim")?)
                .u8(u8::from(c.orthographic))
                .u16(0);
            if c.width_mode != 0 {
                b.u16(0);
            }
            if c.height_mode != 0 {
                b.u16(0);
            }
        }
        Kind::Text => {
            b.u16(small(c.font, "font")?).string(&c.text)?;
            b.u8(c.line_height)
                .u8(c.x_align)
                .u8(c.y_align)
                .u8(u8::from(c.shadow))
                .i32(c.color);
        }
        Kind::Rectangle => {
            b.i32(c.color).u8(u8::from(c.filled)).u8(c.opacity);
        }
        Kind::Line => {
            b.u8(c.line_width)
                .i32(c.color)
                .u8(u8::from(c.line_direction));
        }
    }
    if c.flags >= 1 << 24 {
        return Err(invalid(format!("flags {} exceed 24 bits", c.flags)));
    }
    b.u24(c.flags).string(&c.data_text)?;
    b.u8(count(c.ops.len(), "ops")?);
    for op in &c.ops {
        b.string(op)?;
    }
    b.u8(c.drag_zone_size)
        .u8(c.drag_threshold)
        .u8(u8::from(c.scrollbar));
    b.string(&c.target_verb)?;
    if let Some(name) = c
        .listeners
        .keys()
        .find(|k| !LISTENERS.contains(&k.as_str()))
    {
        return Err(invalid(format!("unknown listener {name:?}")));
    }
    for name in LISTENERS {
        let args = c.listeners.get(name).map_or(&[][..], Vec::as_slice);
        b.u8(count(args.len(), "listener args")?);
        for a in args {
            match a {
                Param::Int(v) => b.u8(0).i32(*v),
                Param::Str(s) => b.u8(1).string(s)?,
            };
        }
    }
    for triggers in [&c.var_triggers, &c.inv_triggers, &c.stat_triggers] {
        b.u8(count(triggers.len(), "triggers")?);
        for &t in triggers {
            b.i32(t);
        }
    }
    Ok(b.0)
}

fn count(n: usize, what: &str) -> io::Result<u8> {
    u8::try_from(n).map_err(|_| invalid(format!("more than 255 {what}")))
}
