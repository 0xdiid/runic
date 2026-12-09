//! Cache authoring: a source directory of JSON definitions and map squares in, a dat2
//! cache out. Each encoder writes the opcodes the readers in kit-cache decode, so a
//! built cache reads back through [`kit_cache::Definitions`] unchanged. Over a base cache the
//! authored entries replace the base's and every other index is copied.
//! The source layout is documented in `docs/CACHE-AUTHORING.md`.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde::de::DeserializeOwned;

use crate::anim::{SeqDef, Skeleton};
use crate::audio::Audio;
use crate::cs2::Script;
use crate::interface::Component;
use crate::invalid;
use crate::sprite::Sheet;
use crate::{anim, cs2, font, gltf, interface, model, sprite};
use kit_cache::table::{self, ReferenceTable, djb2};
use kit_cache::{
    CONFIGS_INDEX, Dat2Cache, MAPS_INDEX, META_INDEX, Param, XteaKey, config_group, container,
};

/// `cache.json`: the cache's folder name and the client revision it claims.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CacheMeta {
    pub name: String,
    #[serde(default = "default_revision")]
    pub revision: u32,
}

fn default_revision() -> u32 {
    237
}

/// Op labels for slots 1 to 5; `null` hides a slot.
type Ops = [Option<String>; 5];

/// A multiloc or multinpc: `states[value]` is shown for a var value, `default` past the end.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Transform {
    #[serde(default = "minus_one")]
    pub varbit: i32,
    #[serde(default = "minus_one")]
    pub varp: i32,
    pub states: Vec<i32>,
    #[serde(default = "minus_one")]
    pub default: i32,
}

fn minus_one() -> i32 {
    -1
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ObjDef {
    pub id: u32,
    pub name: Option<String>,
    #[serde(default)]
    pub stackable: bool,
    pub cost: Option<i32>,
    #[serde(default)]
    pub members: bool,
    #[serde(default)]
    pub tradable: bool,
    pub weight: Option<i16>,
    #[serde(default)]
    pub wear_pos: [Option<u8>; 3],
    pub cert_link: Option<u16>,
    pub cert_template: Option<u16>,
    pub bought_link: Option<u16>,
    pub bought_template: Option<u16>,
    pub placeholder_link: Option<u16>,
    pub placeholder_template: Option<u16>,
    #[serde(default)]
    pub params: BTreeMap<u32, Param>,
    pub iops: Option<Ops>,
    pub ops: Option<Ops>,
    pub examine: Option<String>,
    /// Inventory and ground model.
    pub model: Option<u16>,
    pub zoom2d: Option<u16>,
    pub xan2d: Option<u16>,
    pub yan2d: Option<u16>,
    pub offset_x2d: Option<i16>,
    pub offset_y2d: Option<i16>,
    pub zan2d: Option<u16>,
    /// Model scale x, y, z (128 = 1x).
    pub resize: Option<[u16; 3]>,
    /// Lighting added to the client's base (contrast is multiplied by 5).
    pub ambient: Option<i8>,
    pub contrast: Option<i8>,
    /// Stack looks: `[obj, count]`, the obj shown from that count up (at most 10).
    #[serde(default)]
    pub count_objs: Vec<[u16; 2]>,
    /// Worn models (one or two each) and their y offset.
    #[serde(default)]
    pub male_models: Vec<u16>,
    #[serde(default)]
    pub female_models: Vec<u16>,
    #[serde(default)]
    pub worn_offset: u8,
    #[serde(default)]
    pub recolor: Vec<[u16; 2]>,
    #[serde(default)]
    pub retexture: Vec<[u16; 2]>,
    /// Extra encoded opcodes (hex), written before the terminator, for client fields
    /// with no encoder here.
    pub raw: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NpcDef {
    pub id: u32,
    pub name: Option<String>,
    pub size: Option<u8>,
    pub actions: Option<Ops>,
    pub transform: Option<Transform>,
    pub examine: Option<String>,
    #[serde(default)]
    pub models: Vec<u16>,
    #[serde(default)]
    pub chathead_models: Vec<u16>,
    pub idle_anim: Option<u16>,
    pub walk_anim: Option<u16>,
    #[serde(default)]
    pub recolor: Vec<[u16; 2]>,
    #[serde(default)]
    pub retexture: Vec<[u16; 2]>,
    pub raw: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocModel {
    pub model: u16,
    pub shape: u8,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocDef {
    pub id: u32,
    pub name: Option<String>,
    pub size_x: Option<u8>,
    pub size_y: Option<u8>,
    /// 0 none, 1 floor decoration, 2 solid (default).
    pub clip_type: Option<u8>,
    pub blocks_projectile: Option<bool>,
    pub actions: Option<Ops>,
    #[serde(default)]
    pub models: Vec<LocModel>,
    pub transform: Option<Transform>,
    pub support_items: Option<u8>,
    pub block_access: Option<u8>,
    pub examine: Option<String>,
    pub anim: Option<u16>,
    #[serde(default)]
    pub recolor: Vec<[u16; 2]>,
    #[serde(default)]
    pub retexture: Vec<[u16; 2]>,
    pub raw: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EnumDef {
    pub id: u32,
    /// Key and value type chars, as cs2 names them ('i' int, 's' string, ...).
    pub key_type: Option<char>,
    pub value_type: Option<char>,
    pub default_int: Option<i32>,
    pub default_str: Option<String>,
    /// Keys to values; all ints or all strings.
    #[serde(default)]
    pub values: BTreeMap<i32, Param>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StructDef {
    pub id: u32,
    #[serde(default)]
    pub params: BTreeMap<u32, Param>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VarbitDef {
    pub id: u32,
    pub base_var: u16,
    pub start_bit: u8,
    pub end_bit: u8,
}

/// An underlay floor config (config group 1).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UnderlayDef {
    pub id: u32,
    /// 0xRRGGBB.
    pub rgb: u32,
}

/// An overlay floor config (config group 4).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OverlayDef {
    pub id: u32,
    pub rgb: Option<u32>,
    pub texture: Option<u8>,
    /// Draw the underlay under the overlay's cut-away part.
    #[serde(default)]
    pub show_underlay: bool,
    /// The minimap colour, when it differs.
    pub secondary_rgb: Option<u32>,
}

/// A texture (index 9) drawn from a sprite; the simplified layout of revision 233 on.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TextureDef {
    pub id: u32,
    pub sprite: u16,
    #[serde(default = "yes")]
    pub opaque: bool,
    /// 0 still; 1 to 4 scroll down, left, up, right.
    #[serde(default)]
    pub anim_direction: u8,
    #[serde(default)]
    pub anim_speed: u8,
    /// The colour shown at low detail; defaults to the authored sprite's mean colour.
    pub average_hsl: Option<u16>,
}

fn yes() -> bool {
    true
}

/// One loc placed in a map square; `x`/`y` are 0..63 within the square.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlacedLoc {
    pub id: u32,
    pub x: u8,
    pub y: u8,
    #[serde(default)]
    pub level: u8,
    #[serde(default = "normal_shape")]
    pub shape: u8,
    #[serde(default)]
    pub rotation: u8,
}

fn normal_shape() -> u8 {
    10
}

/// What a `tiles` char paints on its tile.
#[derive(Deserialize, Default, Clone)]
#[serde(deny_unknown_fields)]
pub struct Tile {
    /// Floor config id + 1, as the terrain stores it; overrides the level's `underlay`.
    pub underlay: Option<u16>,
    /// Overlay floor config id + 1.
    pub overlay: Option<u16>,
    /// Overlay shape 0..11 and rotation 0..3.
    #[serde(default)]
    pub shape: u8,
    #[serde(default)]
    pub rotation: u8,
    #[serde(default)]
    pub blocked: bool,
    /// On a level 1 tile: the tiles below take this level's collision (a bridge).
    #[serde(default)]
    pub bridge: bool,
    /// Under a roof: roofs above hide while the player stands here.
    #[serde(default)]
    pub roof: bool,
    /// Any other render flag bits (8 shows on level 0, 16 hides above the player).
    #[serde(default)]
    pub flags: u8,
}

/// One level of a square's terrain. Rows are 64 of 64, north row (y = 63) first.
#[derive(Deserialize, Default, Clone)]
#[serde(deny_unknown_fields)]
pub struct Terrain {
    /// Flat height byte; on levels 1 to 3 it is the drop below the level beneath, and
    /// leaving it out (with `heights`) gives the client's default storey height.
    pub height: Option<u8>,
    /// Per-tile heights; overrides `height`.
    pub heights: Option<Vec<Vec<u8>>>,
    /// Underlay floor config id + 1 for every tile; 0 for none.
    #[serde(default)]
    pub underlay: u16,
    /// Walk mask: '#' is blocked, anything else open.
    pub walk: Option<Vec<String>>,
    /// The walk mask as a 64x64 PNG next to the square's JSON: dark opaque pixels are blocked.
    pub walk_png: Option<String>,
    /// Paint: each char is a `legend` key; '.' and ' ' paint nothing.
    pub tiles: Option<Vec<String>>,
    #[serde(default)]
    pub legend: BTreeMap<char, Tile>,
}

/// A 64x64 map square. The top-level terrain fields are level 0; `levels` holds 1 to 3.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MapSquare {
    pub x: u32,
    pub y: u32,
    #[serde(default)]
    pub height: u8,
    pub heights: Option<Vec<Vec<u8>>>,
    #[serde(default)]
    pub underlay: u16,
    pub walk: Option<Vec<String>>,
    pub walk_png: Option<String>,
    pub tiles: Option<Vec<String>>,
    #[serde(default)]
    pub legend: BTreeMap<char, Tile>,
    /// Levels 1 to 3; a level left out is empty.
    #[serde(default)]
    pub levels: BTreeMap<u8, Terrain>,
    #[serde(default)]
    pub locs: Vec<PlacedLoc>,
    /// Encrypts the loc file with this XTEA key, as OSRS does; recorded in `keys.json`.
    pub xtea: Option<XteaKey>,
}

impl MapSquare {
    /// Level `level`'s terrain, if authored.
    pub fn terrain(&self, level: u8) -> Option<Terrain> {
        if level > 0 {
            return self.levels.get(&level).cloned();
        }
        Some(Terrain {
            height: Some(self.height),
            heights: self.heights.clone(),
            underlay: self.underlay,
            walk: self.walk.clone(),
            walk_png: self.walk_png.clone(),
            tiles: self.tiles.clone(),
            legend: self.legend.clone(),
        })
    }

    /// Turn `walk_png` masks into `walk` rows; `dir` holds the square's JSON.
    fn read_walk_pngs(&mut self, dir: &Path) -> io::Result<()> {
        let read = |walk: &mut Option<Vec<String>>, png: &Option<String>| -> io::Result<()> {
            let Some(png) = png else { return Ok(()) };
            let path = dir.join(png);
            let at = |e: String| invalid(format!("{}: {e}", path.display()));
            if walk.is_some() {
                return Err(at("set walk or walk_png, not both".into()));
            }
            let img = sprite::decode_png(&std::fs::read(&path)?).map_err(|e| at(e.to_string()))?;
            if (img.width, img.height) != (64, 64) {
                return Err(at("a walk mask is 64x64".into()));
            }
            let dark = |p: &[u8; 4]| {
                p[3] >= 128 && u32::from(p[0]) + u32::from(p[1]) + u32::from(p[2]) < 384
            };
            let rows = img
                .rgba
                .chunks(64)
                .map(|r| r.iter().map(|p| if dark(p) { '#' } else { '.' }).collect());
            *walk = Some(rows.collect());
            Ok(())
        };
        read(&mut self.walk, &self.walk_png)?;
        for t in self.levels.values_mut() {
            read(&mut t.walk, &t.walk_png)?;
        }
        Ok(())
    }
}

/// An original encoded cache file: index, archive, file id, payload.
pub type EncodedRecord = (u8, u32, u32, Vec<u8>);

/// Every definition of a source directory.
#[derive(Default)]
pub struct Source {
    /// Authored encoded records from records/<index>/<archive>/<file>.bin.
    pub records: Vec<EncodedRecord>,
    pub objs: Vec<ObjDef>,
    pub npcs: Vec<NpcDef>,
    pub locs: Vec<LocDef>,
    pub enums: Vec<EnumDef>,
    pub structs: Vec<StructDef>,
    pub varbits: Vec<VarbitDef>,
    pub underlays: Vec<UnderlayDef>,
    pub overlays: Vec<OverlayDef>,
    pub maps: Vec<MapSquare>,
    /// Encoded models by id, from `models/<id>.obj`, `.glb` or `.gltf`.
    pub models: Vec<(u32, Vec<u8>)>,
    /// From `sprites/<id>.png` (one frame) or `sprites/<id>.json` (frames and trim).
    pub sprites: Vec<(u32, Sheet)>,
    /// Archive names by sprite id, from `sprites/<id>.json` `name`.
    pub sprite_names: BTreeMap<u32, String>,
    pub textures: Vec<TextureDef>,
    pub spotanims: Vec<crate::spotanim::SpotAnimDef>,
    pub idks: Vec<crate::idk::IdkDef>,
    pub health_bars: Vec<crate::hud::HealthBarDef>,
    pub hitsplats: Vec<crate::hud::HitsplatDef>,
    /// Component trees by group, from `interfaces/<group>.json`.
    pub interfaces: Vec<(u32, Vec<Component>)>,
    /// From `scripts/<id>.json`.
    pub scripts: Vec<(u32, Script)>,
    /// From `fonts/<id>.json`.
    pub fonts: Vec<(u32, font::Font)>,
    pub audio: Audio,
    /// From `seq.json`.
    pub seqs: Vec<SeqDef>,
    /// From `anims/<id>.glb` or `.gltf`.
    pub anims: Vec<(u32, Skeleton)>,
}

impl Source {
    /// Read `obj.json`, `npc.json`, `loc.json`, `enum.json`, `struct.json`, `varbit.json`,
    /// `texture.json`, `spotanim.json`, `idk.json`, `healthbar.json`, `hitsplat.json`, `seq.json` (each an array, each optional), every
    /// `maps/*.json` and the numbered files under `models/`, `sprites/`, `interfaces/`, `scripts/`,
    /// `fonts/` and `anims/`.
    pub fn read(dir: &Path) -> io::Result<Self> {
        let (sprites, sprite_names) = read_sprites(dir)?;
        let mut maps = Vec::new();
        let maps_dir = dir.join("maps");
        if maps_dir.is_dir() {
            let mut paths: Vec<_> = std::fs::read_dir(&maps_dir)?
                .map(|e| e.map(|e| e.path()))
                .collect::<io::Result<_>>()?;
            paths.sort();
            for p in paths
                .iter()
                .filter(|p| p.extension().is_some_and(|e| e == "json"))
            {
                let mut m: MapSquare = parse(p)?;
                m.read_walk_pngs(&maps_dir)?;
                maps.push(m);
            }
        }
        Ok(Self {
            objs: list(dir, "obj")?,
            npcs: list(dir, "npc")?,
            locs: list(dir, "loc")?,
            enums: list(dir, "enum")?,
            structs: list(dir, "struct")?,
            varbits: list(dir, "varbit")?,
            underlays: list(dir, "underlay")?,
            overlays: list(dir, "overlay")?,
            maps,
            models: read_models(dir)?,
            records: read_records(dir)?,
            sprites,
            sprite_names,
            textures: list(dir, "texture")?,
            spotanims: list(dir, "spotanim")?,
            idks: list(dir, "idk")?,
            health_bars: list(dir, "healthbar")?,
            hitsplats: list(dir, "hitsplat")?,
            interfaces: numbered(dir, "interfaces", "json")?
                .into_iter()
                .map(|(id, path)| Ok((id, parse(&path)?)))
                .collect::<io::Result<_>>()?,
            scripts: numbered(dir, "scripts", "json")?
                .into_iter()
                .map(|(id, path)| Ok((id, parse(&path)?)))
                .collect::<io::Result<_>>()?,
            fonts: font::read(dir)?,
            audio: Audio::read(dir)?,
            seqs: list(dir, "seq")?,
            anims: read_anims(dir)?,
        })
    }

    /// Encode every definition into `w`, over whatever it already holds.
    pub fn encode_into(&self, w: &mut CacheWriter) -> io::Result<()> {
        let mut put = |group: u32, id: u32, bytes: Vec<u8>| w.put(CONFIGS_INDEX, group, id, bytes);
        for d in &self.objs {
            put(config_group::OBJ, d.id, encode_obj(d)?)?;
        }
        for d in &self.npcs {
            put(config_group::NPC, d.id, encode_npc(d)?)?;
        }
        for d in &self.locs {
            put(config_group::LOC, d.id, encode_loc(d)?)?;
        }
        for d in &self.enums {
            put(config_group::ENUM, d.id, encode_enum(d)?)?;
        }
        for d in &self.structs {
            put(config_group::STRUCT, d.id, encode_struct(d)?)?;
        }
        for d in &self.spotanims {
            put(config_group::SPOTANIM, d.id, crate::spotanim::encode(d)?)?;
        }
        for d in &self.idks {
            put(config_group::IDK, d.id, crate::idk::encode(d)?)?;
        }
        for d in &self.health_bars {
            put(
                config_group::HEALTHBAR,
                d.id,
                crate::hud::encode_health_bar(d)?,
            )?;
        }
        for d in &self.hitsplats {
            put(
                config_group::HITSPLAT,
                d.id,
                crate::hud::encode_hitsplat(d)?,
            )?;
        }
        for d in &self.varbits {
            let mut b = Buf::default();
            b.u8(1).u16(d.base_var).u8(d.start_bit).u8(d.end_bit).u8(0);
            put(config_group::VARBIT, d.id, b.0)?;
        }
        let rgb = |b: &mut Buf, op: u8, v: Option<u32>| -> io::Result<()> {
            if let Some(v) = v {
                if v > 0xff_ffff {
                    return Err(invalid(format!("rgb {v:#x} exceeds 24 bits")));
                }
                b.u8(op).u24(v);
            }
            Ok(())
        };
        for d in &self.underlays {
            let mut b = Buf::default();
            rgb(&mut b, 1, Some(d.rgb))?;
            put(UNDERLAY_GROUP, d.id, b.u8(0).0.clone())?;
        }
        for d in &self.overlays {
            let mut b = Buf::default();
            rgb(&mut b, 1, d.rgb)?;
            if let Some(t) = d.texture {
                b.u8(2).u8(t);
            }
            if d.show_underlay {
                b.u8(5);
            }
            rgb(&mut b, 7, d.secondary_rgb)?;
            put(OVERLAY_GROUP, d.id, b.u8(0).0.clone())?;
        }
        for m in &self.maps {
            w.put_map(m.x, m.y, encode_terrain(m)?, encode_locs(m)?, m.xtea);
        }
        for (id, bytes) in &self.models {
            w.put_archive(MODELS_INDEX, *id, BTreeMap::from([(0, bytes.clone())]))?;
        }
        for (id, sheet) in &self.sprites {
            w.put_archive(
                SPRITES_INDEX,
                *id,
                BTreeMap::from([(0, sprite::encode(sheet)?)]),
            )?;
            if let Some(name) = self.sprite_names.get(id) {
                w.set_name(SPRITES_INDEX, *id, name)?;
            }
        }
        for t in &self.textures {
            let average = match t.average_hsl {
                Some(v) => v,
                None => self
                    .sprites
                    .iter()
                    .find(|(id, _)| *id == u32::from(t.sprite))
                    .map(|(_, sheet)| sprite::average_hsl(&sheet.frames[0]))
                    .ok_or_else(|| {
                        invalid(format!(
                            "texture {}: average_hsl needs an authored sprite",
                            t.id
                        ))
                    })?,
            };
            let mut b = Buf::default();
            b.u16(t.sprite).u16(average).u8(u8::from(t.opaque));
            b.u8(t.anim_direction).u8(t.anim_speed);
            w.put(TEXTURES_INDEX, 0, t.id, b.0)?;
        }
        for (id, roots) in &self.interfaces {
            w.put_archive(INTERFACES_INDEX, *id, interface::encode(roots)?)?;
        }
        for (id, script) in &self.scripts {
            w.put_archive(
                SCRIPTS_INDEX,
                *id,
                BTreeMap::from([(0, cs2::assemble(script)?)]),
            )?;
        }
        if let Some((id, _)) = self
            .fonts
            .iter()
            .find(|(id, _)| self.sprites.iter().any(|s| s.0 == *id))
        {
            return Err(invalid(format!("font {id} is also a sprite")));
        }
        font::encode_into(&self.fonts, w)?;
        self.audio.encode_into(w)?;
        if let Some(s) =
            (self.seqs.iter()).find(|s| !self.anims.iter().any(|a| a.0 == u32::from(s.anim)))
        {
            return Err(invalid(format!("seq {}: no anims/{}", s.id, s.anim)));
        }
        for (id, skeleton) in &self.anims {
            let id = u16::try_from(*id)
                .map_err(|_| invalid(format!("anim {id}: ids are 0 to 65535")))?;
            let seqs: Vec<_> = self.seqs.iter().filter(|s| s.anim == id).collect();
            let (framemap, frames, seqs) = skeleton.encode(id, &seqs)?;
            w.put_archive(SKELETONS_INDEX, id.into(), BTreeMap::from([(0, framemap)]))?;
            w.put_archive(FRAMES_INDEX, id.into(), frames)?;
            for (seq, bytes) in seqs {
                w.put(CONFIGS_INDEX, config_group::SEQ, seq, bytes)?;
            }
        }
        for (index, archive, file, bytes) in &self.records {
            w.put(*index, *archive, *file, bytes.clone())?;
        }
        Ok(())
    }
}

/// Native authoring tools can supply original encoded records without a base cache.
/// Only asset indices are accepted; maps, scripts and interfaces use their typed sources.
fn read_records(dir: &Path) -> io::Result<Vec<EncodedRecord>> {
    let root = dir.join("records");
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for index in std::fs::read_dir(&root)? {
        let index = index?;
        let id: u8 = index
            .file_name()
            .to_string_lossy()
            .parse()
            .map_err(|_| invalid("records: expected numeric index"))?;
        if ![0, 1, 2, 7, 8, 9].contains(&id) {
            return Err(invalid("records: unsupported asset index"));
        }
        for archive in std::fs::read_dir(index.path())? {
            let archive = archive?;
            let aid: u32 = archive
                .file_name()
                .to_string_lossy()
                .parse()
                .map_err(|_| invalid("records: expected numeric archive"))?;
            for (fid, path) in
                numbered(&index.path(), &archive.file_name().to_string_lossy(), "bin")?
            {
                out.push((id, aid, fid, std::fs::read(path)?));
            }
        }
    }
    out.sort_by_key(|r| (r.0, r.1, r.2));
    if out
        .windows(2)
        .any(|w| (w[0].0, w[0].1, w[0].2) == (w[1].0, w[1].1, w[1].2))
    {
        return Err(invalid("records: duplicate asset record"));
    }
    Ok(out)
}

fn list<T: DeserializeOwned>(dir: &Path, name: &str) -> io::Result<Vec<T>> {
    let path = dir.join(format!("{name}.json"));
    if path.exists() {
        parse(&path)
    } else {
        Ok(Vec::new())
    }
}

/// Sheets by id, and archive names by id.
type Sprites = (Vec<(u32, Sheet)>, BTreeMap<u32, String>);

/// Files `<dir>/<sub>/<id>.<ext>`, by id.
/// `sprites/<id>.png` as one untrimmed frame, and `sprites/<id>.json`:
/// `{ "frames": [png paths relative to sprites/], "trim": bool, "name": archive name }`.
fn read_sprites(dir: &Path) -> io::Result<Sprites> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Frames {
        frames: Vec<String>,
        #[serde(default)]
        trim: bool,
        name: Option<String>,
    }
    let png = |path: &Path| {
        let img = sprite::decode_png(&std::fs::read(path)?);
        img.map_err(|e| invalid(format!("{}: {e}", path.display())))
    };
    let mut out = Vec::new();
    let mut names = BTreeMap::new();
    for (id, path) in numbered(dir, "sprites", "png")? {
        out.push((
            id,
            Sheet {
                frames: vec![png(&path)?],
                trim: false,
            },
        ));
    }
    for (id, path) in numbered(dir, "sprites", "json")? {
        if out.iter().any(|(i, _)| *i == id) {
            return Err(invalid(format!(
                "{}: sprite {id} is also a png",
                path.display()
            )));
        }
        let f: Frames = parse(&path)?;
        if let Some(name) = f.name {
            names.insert(id, name);
        }
        let frames = f.frames.iter().map(|p| png(&path.with_file_name(p)));
        let frames = frames.collect::<io::Result<_>>()?;
        out.push((
            id,
            Sheet {
                frames,
                trim: f.trim,
            },
        ));
    }
    out.sort_by_key(|(id, _)| *id);
    Ok((out, names))
}

/// `anims/<id>.glb` and `<id>.gltf`, one file per id.
fn read_anims(dir: &Path) -> io::Result<Vec<(u32, Skeleton)>> {
    let mut out = Vec::new();
    for ext in ["glb", "gltf"] {
        for (id, path) in numbered(dir, "anims", ext)? {
            let file = |name: &str| std::fs::read(path.with_file_name(name));
            let skeleton = anim::read(&std::fs::read(&path)?, file);
            out.push((
                id,
                skeleton.map_err(|e| invalid(format!("{}: {e}", path.display())))?,
            ));
        }
    }
    out.sort_by_key(|a| a.0);
    if let Some(w) = out.windows(2).find(|w| w[0].0 == w[1].0) {
        return Err(invalid(format!("anims: two files for anim {}", w[0].0)));
    }
    Ok(out)
}

/// `models/<id>.obj`, `<id>.glb` and `<id>.gltf`, one file per id.
fn read_models(dir: &Path) -> io::Result<Vec<(u32, Vec<u8>)>> {
    let mut out = Vec::new();
    for ext in ["obj", "glb", "gltf"] {
        for (id, path) in numbered(dir, "models", ext)? {
            let at = |e: io::Error| invalid(format!("{}: {e}", path.display()));
            let model = if ext == "obj" {
                let text = std::fs::read_to_string(&path)?;
                let mtl = |name: &str| std::fs::read_to_string(path.with_file_name(name));
                model::encode(&text, mtl)
            } else {
                let file = |name: &str| std::fs::read(path.with_file_name(name));
                gltf::encode(&std::fs::read(&path)?, file)
            };
            out.push((id, model.map_err(at)?));
        }
    }
    out.sort_by_key(|m| m.0);
    if let Some(w) = out.windows(2).find(|w| w[0].0 == w[1].0) {
        return Err(invalid(format!("models: two files for model {}", w[0].0)));
    }
    Ok(out)
}

pub(crate) fn numbered(dir: &Path, sub: &str, ext: &str) -> io::Result<Vec<(u32, PathBuf)>> {
    let dir = dir.join(sub);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    for e in std::fs::read_dir(&dir)? {
        let path = e?.path();
        if path.extension().is_some_and(|e| e == ext) {
            let id = path
                .file_stem()
                .and_then(|s| s.to_str()?.parse().ok())
                .ok_or_else(|| invalid(format!("{}: name must be <id>.{ext}", path.display())))?;
            out.push((id, path));
        }
    }
    out.sort();
    Ok(out)
}

pub(crate) fn parse<T: DeserializeOwned>(path: &Path) -> io::Result<T> {
    serde_json::from_slice(&std::fs::read(path)?)
        .map_err(|e| invalid(format!("{}: {e}", path.display())))
}

/// Build `src` into `out`: `out/caches.json` plus `out/<name>/`, the layout
/// `Definitions::open_dat2` and kit-server's `--cache` expect. With `base` (a dat2 cache
/// folder), the authored entries are layered over a copy of that cache.
pub fn build_dir(src: &Path, out: &Path, base: Option<&Path>) -> io::Result<()> {
    let meta: CacheMeta = parse(&src.join("cache.json"))?;
    let mut w = match base {
        Some(base) => CacheWriter::over_base(base)?,
        None => CacheWriter::default(),
    };
    Source::read(src)?.encode_into(&mut w)?;
    let dir = out.join(&meta.name);
    std::fs::create_dir_all(&dir)?;
    let size = w.write(&dir)?;
    let caches = serde_json::json!([{
        "name": meta.name, "game": "oldschool", "environment": "live",
        "revision": meta.revision, "timestamp": "1970-01-01T00:00:00Z", "size": size,
    }]);
    std::fs::write(out.join("caches.json"), caches.to_string())
}

const FRAMES_INDEX: u8 = 0;
const SKELETONS_INDEX: u8 = 1;
const UNDERLAY_GROUP: u32 = 1;
const OVERLAY_GROUP: u32 = 4;
const INTERFACES_INDEX: u8 = 3;
const MODELS_INDEX: u8 = 7;
pub(crate) const SPRITES_INDEX: u8 = 8;
const TEXTURES_INDEX: u8 = 9;
const SCRIPTS_INDEX: u8 = 12;

#[derive(Default)]
pub(crate) struct Buf(pub(crate) Vec<u8>);

impl Buf {
    pub(crate) fn u8(&mut self, v: u8) -> &mut Self {
        self.0.push(v);
        self
    }
    pub(crate) fn u16(&mut self, v: u16) -> &mut Self {
        self.0.extend(v.to_be_bytes());
        self
    }
    pub(crate) fn u24(&mut self, v: u32) -> &mut Self {
        self.0.extend(&v.to_be_bytes()[1..]);
        self
    }
    pub(crate) fn i32(&mut self, v: i32) -> &mut Self {
        self.0.extend(v.to_be_bytes());
        self
    }
    /// Latin-1, zero-terminated.
    pub(crate) fn string(&mut self, s: &str) -> io::Result<&mut Self> {
        for c in s.chars() {
            match u8::try_from(u32::from(c)) {
                Ok(b) if b != 0 => self.0.push(b),
                _ => return Err(invalid(format!("{s:?}: only Latin-1 without NUL fits"))),
            }
        }
        self.0.push(0);
        Ok(self)
    }
    fn smart(&mut self, v: u32) -> io::Result<&mut Self> {
        match v {
            0..128 => Ok(self.u8(v as u8)),
            128..32768 => Ok(self.u16(v as u16 | 0x8000)),
            _ => Err(invalid(format!("smart {v} out of range"))),
        }
    }
    pub(crate) fn raw(&mut self, hex: Option<&str>) -> io::Result<&mut Self> {
        let Some(hex) = hex else { return Ok(self) };
        if hex.len() % 2 != 0 {
            return Err(invalid(format!("raw {hex:?}: odd length")));
        }
        for i in (0..hex.len()).step_by(2) {
            let b = hex
                .get(i..i + 2)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
                .ok_or_else(|| invalid(format!("raw {hex:?}: not hex")))?;
            self.0.push(b);
        }
        Ok(self)
    }
}

/// Op labels that differ from `defaults`; a `None` over a default label writes "Hidden".
fn ops(b: &mut Buf, first_op: u8, ops: Option<&Ops>, defaults: &Ops) -> io::Result<()> {
    let Some(ops) = ops else { return Ok(()) };
    for (i, (op, default)) in ops.iter().zip(defaults).enumerate() {
        if op != default {
            b.u8(first_op + i as u8)
                .string(op.as_deref().unwrap_or("Hidden"))?;
        }
    }
    Ok(())
}

fn params(b: &mut Buf, params: &BTreeMap<u32, Param>) -> io::Result<()> {
    if params.is_empty() {
        return Ok(());
    }
    let n = u8::try_from(params.len()).map_err(|_| invalid("more than 255 params"))?;
    b.u8(249).u8(n);
    for (&key, value) in params {
        if key >= 1 << 24 {
            return Err(invalid(format!("param key {key} exceeds 24 bits")));
        }
        match value {
            Param::Int(v) => b.u8(0).u24(key).i32(*v),
            Param::Str(s) => b.u8(1).u24(key).string(s)?,
        };
    }
    Ok(())
}

fn var(v: i32) -> io::Result<u16> {
    match v {
        -1 => Ok(0xffff),
        0..0xffff => Ok(v as u16),
        _ => Err(invalid(format!("transform id {v} out of range"))),
    }
}

/// Opcode `short` (no default) or `long` (with a default) of a multiloc or multinpc.
fn transform(b: &mut Buf, short: u8, long: u8, t: Option<&Transform>) -> io::Result<()> {
    let Some(t) = t else { return Ok(()) };
    let n = t
        .states
        .len()
        .checked_sub(1)
        .and_then(|n| u8::try_from(n).ok())
        .ok_or_else(|| invalid("a transform needs 1 to 256 states"))?;
    b.u8(if t.default == -1 { short } else { long });
    b.u16(var(t.varbit)?).u16(var(t.varp)?);
    if t.default != -1 {
        b.u16(var(t.default)?);
    }
    b.u8(n);
    for &s in &t.states {
        b.u16(var(s)?);
    }
    Ok(())
}

/// Opcode 40 (recolour) or 41 (retexture): `[from, to]` pairs.
pub(crate) fn swaps(b: &mut Buf, op: u8, pairs: &[[u16; 2]]) -> io::Result<()> {
    if pairs.is_empty() {
        return Ok(());
    }
    let n = u8::try_from(pairs.len()).map_err(|_| invalid("more than 255 recolours"))?;
    b.u8(op).u8(n);
    for &[from, to] in pairs {
        b.u16(from).u16(to);
    }
    Ok(())
}

/// A count byte then u16 model ids, under opcode `op`.
pub(crate) fn model_list(b: &mut Buf, op: u8, models: &[u16]) -> io::Result<()> {
    if models.is_empty() {
        return Ok(());
    }
    let n = u8::try_from(models.len()).map_err(|_| invalid("more than 255 models"))?;
    b.u8(op).u8(n);
    for &m in models {
        b.u16(m);
    }
    Ok(())
}

fn examine(b: &mut Buf, text: Option<&str>) -> io::Result<()> {
    if let Some(text) = text {
        b.u8(3).string(text)?;
    }
    Ok(())
}

fn link(b: &mut Buf, op: u8, v: Option<u16>) {
    if let Some(v) = v {
        b.u8(op).u16(v);
    }
}

fn encode_obj(d: &ObjDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    link(&mut b, 1, d.model);
    if let Some(name) = &d.name {
        b.u8(2).string(name)?;
    }
    examine(&mut b, d.examine.as_deref())?;
    link(&mut b, 4, d.zoom2d);
    link(&mut b, 5, d.xan2d);
    link(&mut b, 6, d.yan2d);
    link(&mut b, 7, d.offset_x2d.map(|v| v as u16));
    link(&mut b, 8, d.offset_y2d.map(|v| v as u16));
    obj_icon(&mut b, d)?;
    for (models, first) in [(&d.male_models, 23), (&d.female_models, 25)] {
        match models.as_slice() {
            [] => {}
            [a, rest @ ..] if rest.len() <= 1 => {
                b.u8(first).u16(*a).u8(d.worn_offset);
                link(&mut b, first + 1, rest.first().copied());
            }
            _ => return Err(invalid(format!("obj {}: at most 2 worn models", d.id))),
        }
    }
    if d.stackable {
        b.u8(11);
    }
    if let Some(cost) = d.cost {
        b.u8(12).i32(cost);
    }
    for (op, pos) in [13, 14, 27].into_iter().zip(d.wear_pos) {
        if let Some(pos) = pos {
            b.u8(op).u8(pos);
        }
    }
    if d.members {
        b.u8(16);
    }
    let defaults = kit_cache::ObjType::default();
    ops(&mut b, 30, d.ops.as_ref(), &defaults.ops)?;
    ops(&mut b, 35, d.iops.as_ref(), &defaults.iops)?;
    swaps(&mut b, 40, &d.recolor)?;
    swaps(&mut b, 41, &d.retexture)?;
    if d.tradable {
        b.u8(65);
    }
    if let Some(w) = d.weight {
        b.u8(75).u16(w as u16);
    }
    link(&mut b, 97, d.cert_link);
    link(&mut b, 98, d.cert_template);
    link(&mut b, 139, d.bought_link);
    link(&mut b, 140, d.bought_template);
    link(&mut b, 148, d.placeholder_link);
    link(&mut b, 149, d.placeholder_template);
    params(&mut b, &d.params)?;
    b.raw(d.raw.as_deref())?.u8(0);
    Ok(b.0)
}

/// The icon and model look: zan2d, stack variants, resize, ambient and contrast.
fn obj_icon(b: &mut Buf, d: &ObjDef) -> io::Result<()> {
    link(b, 95, d.zan2d);
    if d.count_objs.len() > 10 {
        return Err(invalid(format!("obj {}: at most 10 count_objs", d.id)));
    }
    for (i, &[obj, count]) in d.count_objs.iter().enumerate() {
        b.u8(100 + i as u8).u16(obj).u16(count);
    }
    if let Some(r) = d.resize {
        for (op, v) in (110..).zip(r) {
            b.u8(op).u16(v);
        }
    }
    for (op, v) in [(113, d.ambient), (114, d.contrast)] {
        if let Some(v) = v {
            b.u8(op).u8(v as u8);
        }
    }
    Ok(())
}

fn encode_npc(d: &NpcDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    model_list(&mut b, 1, &d.models)?;
    if let Some(name) = &d.name {
        b.u8(2).string(name)?;
    }
    examine(&mut b, d.examine.as_deref())?;
    if let Some(size) = d.size {
        b.u8(12).u8(size);
    }
    link(&mut b, 13, d.idle_anim);
    link(&mut b, 14, d.walk_anim);
    ops(&mut b, 30, d.actions.as_ref(), &Default::default())?;
    swaps(&mut b, 40, &d.recolor)?;
    swaps(&mut b, 41, &d.retexture)?;
    model_list(&mut b, 60, &d.chathead_models)?;
    transform(&mut b, 106, 118, d.transform.as_ref())?;
    b.raw(d.raw.as_deref())?.u8(0);
    Ok(b.0)
}

fn encode_loc(d: &LocDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    if !d.models.is_empty() {
        let n = u8::try_from(d.models.len()).map_err(|_| invalid("more than 255 models"))?;
        b.u8(1).u8(n);
        for m in &d.models {
            b.u16(m.model).u8(m.shape);
        }
    }
    if let Some(name) = &d.name {
        b.u8(2).string(name)?;
    }
    examine(&mut b, d.examine.as_deref())?;
    if let Some(v) = d.size_x {
        b.u8(14).u8(v);
    }
    if let Some(v) = d.size_y {
        b.u8(15).u8(v);
    }
    let blocks = d.blocks_projectile;
    match d.clip_type.unwrap_or(2) {
        0 if blocks != Some(true) => {
            b.u8(17);
        }
        1 | 2 => {
            if d.clip_type == Some(1) {
                b.u8(27);
            }
            if blocks == Some(false) {
                b.u8(18);
            }
        }
        _ => {
            return Err(invalid(format!(
                "loc {}: bad clip_type/blocks_projectile",
                d.id
            )));
        }
    }
    link(&mut b, 24, d.anim);
    ops(&mut b, 30, d.actions.as_ref(), &Default::default())?;
    swaps(&mut b, 40, &d.recolor)?;
    swaps(&mut b, 41, &d.retexture)?;
    if let Some(v) = d.block_access {
        b.u8(69).u8(v);
    }
    if let Some(v) = d.support_items {
        b.u8(75).u8(v);
    }
    transform(&mut b, 77, 92, d.transform.as_ref())?;
    b.raw(d.raw.as_deref())?.u8(0);
    Ok(b.0)
}

fn encode_enum(d: &EnumDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    let ty = |c: char| u8::try_from(c).map_err(|_| invalid(format!("enum type {c:?}")));
    if let Some(c) = d.key_type {
        b.u8(1).u8(ty(c)?);
    }
    if let Some(c) = d.value_type {
        b.u8(2).u8(ty(c)?);
    }
    if let Some(s) = &d.default_str {
        b.u8(3).string(s)?;
    }
    if let Some(v) = d.default_int {
        b.u8(4).i32(v);
    }
    if !d.values.is_empty() {
        let n = u16::try_from(d.values.len()).map_err(|_| invalid("enum too large"))?;
        let strings = matches!(d.values.values().next(), Some(Param::Str(_)));
        b.u8(if strings { 5 } else { 6 }).u16(n);
        for (&key, value) in &d.values {
            b.i32(key);
            match value {
                Param::Str(s) if strings => b.string(s)?,
                Param::Int(v) if !strings => b.i32(*v),
                _ => return Err(invalid(format!("enum {}: mixed value types", d.id))),
            };
        }
    }
    b.u8(0);
    Ok(b.0)
}

fn encode_struct(d: &StructDef) -> io::Result<Vec<u8>> {
    let mut b = Buf::default();
    params(&mut b, &d.params)?;
    b.u8(0);
    Ok(b.0)
}

fn grid<T: Copy>(rows: &[T], what: &str, len: impl Fn(&T) -> usize) -> io::Result<()> {
    if rows.len() != 64 || rows.iter().any(|r| len(r) != 64) {
        return Err(invalid(format!("{what} must be 64 rows of 64")));
    }
    Ok(())
}

/// The terrain file: per level, x, y a list of u16 opcodes ending in 0 (auto height) or
/// 1 plus a height byte. 2 + shape * 4 + rotation then a u16 sets the overlay, 49 +
/// flags the render flags (1 to 32), 81 + id the underlay.
fn encode_terrain(m: &MapSquare) -> io::Result<Vec<u8>> {
    if m.levels.keys().any(|&l| !(1..=3).contains(&l)) {
        return Err(invalid(
            "levels are 1 to 3; level 0 is the top-level fields",
        ));
    }
    let mut b = Buf::default();
    for level in 0..4 {
        let Some(t) = m.terrain(level) else {
            b.0.extend(std::iter::repeat_n(0, 64 * 64 * 2));
            continue;
        };
        let what = |f: &str| format!("level {level} {f}");
        for (name, rows) in [("walk", &t.walk), ("tiles", &t.tiles)] {
            if let Some(rows) = rows {
                grid(&rows.iter().collect::<Vec<_>>(), &what(name), |r| {
                    r.chars().count()
                })?;
            }
        }
        if let Some(rows) = &t.heights {
            grid(&rows.iter().collect::<Vec<_>>(), &what("heights"), |r| {
                r.len()
            })?;
        }
        let at = |rows: &Option<Vec<String>>, x: usize, row: usize| {
            rows.as_ref().and_then(|r| r[row].chars().nth(x))
        };
        for x in 0..64usize {
            for y in 0..64usize {
                let row = 63 - y;
                let paint = match at(&t.tiles, x, row) {
                    None | Some('.' | ' ') => Tile::default(),
                    Some(c) => t.legend.get(&c).cloned().ok_or_else(|| {
                        invalid(what(&format!("tile {c:?} is not in the legend")))
                    })?,
                };
                if let Some(overlay) = paint.overlay {
                    if paint.shape > 11 || paint.rotation > 3 || overlay > 0x7fff {
                        return Err(invalid(what("overlay, shape or rotation out of range")));
                    }
                    b.u16(2 + u16::from(paint.shape) * 4 + u16::from(paint.rotation))
                        .u16(overlay);
                }
                let blocked = paint.blocked || at(&t.walk, x, row) == Some('#');
                let flags =
                    u16::from(blocked) | u16::from(paint.bridge) << 1 | u16::from(paint.roof) << 2;
                let flags = flags | u16::from(paint.flags);
                if flags > 32 {
                    return Err(invalid(what(&format!("render flags {flags} above 32"))));
                }
                if flags != 0 {
                    b.u16(49 + flags);
                }
                let underlay = paint.underlay.unwrap_or(t.underlay);
                if underlay > 0xffff - 81 {
                    return Err(invalid(what(&format!("underlay {underlay} out of range"))));
                }
                if underlay != 0 {
                    b.u16(81 + underlay);
                }
                match t.heights.as_ref().map(|rows| rows[row][x]).or(t.height) {
                    Some(h) => b.u16(1).u8(h),
                    None => b.u16(0),
                };
            }
        }
    }
    Ok(b.0)
}

/// The loc file: locs grouped by id (smart id deltas from -1), each a list of smart
/// position deltas (+1) and an attribute byte `shape << 2 | rotation`.
fn encode_locs(m: &MapSquare) -> io::Result<Vec<u8>> {
    let mut by_id: BTreeMap<u32, Vec<(u32, u8)>> = BTreeMap::new();
    for l in &m.locs {
        if l.x > 63 || l.y > 63 || l.level > 3 || l.rotation > 3 || l.shape > 22 {
            return Err(invalid(format!(
                "loc {} at {},{}: position, level, shape or rotation out of range",
                l.id, l.x, l.y
            )));
        }
        let pos = u32::from(l.level) << 12 | u32::from(l.x) << 6 | u32::from(l.y);
        by_id
            .entry(l.id)
            .or_default()
            .push((pos, l.shape << 2 | l.rotation));
    }
    let mut b = Buf::default();
    let mut last_id: i64 = -1;
    for (id, mut placements) in by_id {
        let mut delta = i64::from(id) - last_id;
        while delta >= 32767 {
            b.smart(32767)?;
            delta -= 32767;
        }
        b.smart(delta as u32)?;
        last_id = i64::from(id);
        placements.sort();
        let mut last_pos = 0;
        for (pos, attributes) in placements {
            b.smart(pos - last_pos + 1)?.u8(attributes);
            last_pos = pos;
        }
        b.smart(0)?;
    }
    b.smart(0)?;
    Ok(b.0)
}

enum Files {
    Built(BTreeMap<u32, Vec<u8>>),
    /// A base cache archive, still containerised (and encrypted, if it has a key).
    Copied {
        container: Vec<u8>,
        file_ids: Vec<u32>,
    },
}

struct Archive {
    name: Option<i32>,
    files: Files,
}

/// An index taken whole from a base cache: its reference table and archives, verbatim.
struct CopiedIndex {
    table: Vec<u8>,
    archives: BTreeMap<u32, Vec<u8>>,
}

/// Archives by index, written as a dat2 store with gzip containers. Over a base cache
/// ([`CacheWriter::over_base`]), authored configs and maps replace the base's entries and
/// every other index is copied unchanged.
#[derive(Default)]
pub struct CacheWriter {
    indices: BTreeMap<u8, BTreeMap<u32, Archive>>,
    copied: BTreeMap<u8, CopiedIndex>,
    /// XTEA keys by map archive, written to `keys.json`.
    keys: BTreeMap<u32, XteaKey>,
    /// The base keeps each square in archive `(x << 8) | y` (terrain file 0, locs file 1)
    /// instead of named `m`/`l` archives.
    unnamed_maps: bool,
}

const SECTOR_SIZE: usize = 520;

impl CacheWriter {
    /// Start from the dat2 cache folder `dir`: every index it has is carried over.
    pub fn over_base(dir: &Path) -> io::Result<Self> {
        let base = Dat2Cache::open(dir)?;
        let mut w = Self {
            keys: base.xteas().clone(),
            ..Self::default()
        };
        for index in 0..META_INDEX {
            if !dir.join(format!("main_file_cache.idx{index}")).exists() {
                continue;
            }
            let table_raw = base.raw(META_INDEX, u32::from(index))?;
            let table = ReferenceTable::decode(&container::decode(table_raw.clone(), None)?)?;
            // Archives the base lists but does not hold stay missing, as in the base.
            let raw = |id: u32| base.raw(index, id).ok();
            if index == MAPS_INDEX {
                w.unnamed_maps = table.names.is_empty();
            }
            if index == CONFIGS_INDEX || index == MAPS_INDEX {
                let names: BTreeMap<u32, i32> = table.names.iter().map(|(&h, &a)| (a, h)).collect();
                let archives = w.indices.entry(index).or_default();
                for (id, a) in table.archives {
                    if let Some(container) = raw(id) {
                        let files = Files::Copied {
                            container,
                            file_ids: a.file_ids,
                        };
                        archives.insert(
                            id,
                            Archive {
                                name: names.get(&id).copied(),
                                files,
                            },
                        );
                    }
                }
            } else {
                let archives = table.archives.keys().filter_map(|&id| Some((id, raw(id)?)));
                let archives = archives.collect();
                w.copied.insert(
                    index,
                    CopiedIndex {
                        table: table_raw,
                        archives,
                    },
                );
            }
        }
        Ok(w)
    }

    /// A base index copied whole becomes one of archives, so entries can replace its own.
    fn unpack(&mut self, index: u8) -> io::Result<()> {
        let Some(copied) = self.copied.remove(&index) else {
            return Ok(());
        };
        let table = ReferenceTable::decode(&container::decode(copied.table, None)?)?;
        let names: BTreeMap<u32, i32> = table.names.iter().map(|(&h, &a)| (a, h)).collect();
        let archives = self.indices.entry(index).or_default();
        for (id, container) in copied.archives {
            let file_ids = table.archives[&id].file_ids.clone();
            let files = Files::Copied {
                container,
                file_ids,
            };
            let name = names.get(&id).copied();
            archives.insert(id, Archive { name, files });
        }
        Ok(())
    }

    /// Replace a whole archive (a model, sprite, interface group or script).
    pub fn put_archive(
        &mut self,
        index: u8,
        archive: u32,
        files: BTreeMap<u32, Vec<u8>>,
    ) -> io::Result<()> {
        self.unpack(index)?;
        let archives = self.indices.entry(index).or_default();
        let name = archives.get(&archive).and_then(|a| a.name);
        let files = Files::Built(files);
        archives.insert(archive, Archive { name, files });
        Ok(())
    }

    /// Name an archive (the client finds it by `djb2(name)`); another archive of that name loses it.
    pub fn set_name(&mut self, index: u8, archive: u32, name: &str) -> io::Result<()> {
        self.unpack(index)?;
        let hash = djb2(name);
        let archives = self.indices.entry(index).or_default();
        for a in archives.values_mut().filter(|a| a.name == Some(hash)) {
            a.name = None;
        }
        let a = archives
            .get_mut(&archive)
            .ok_or_else(|| invalid(format!("index {index}: no archive {archive} to name")))?;
        a.name = Some(hash);
        Ok(())
    }

    /// Set one file, merging into the archive's other files (a base archive is unpacked).
    pub fn put(&mut self, index: u8, archive: u32, file: u32, bytes: Vec<u8>) -> io::Result<()> {
        self.unpack(index)?;
        let a = self
            .indices
            .entry(index)
            .or_default()
            .entry(archive)
            .or_insert(Archive {
                name: None,
                files: Files::Built(BTreeMap::new()),
            });
        if let Files::Copied {
            container,
            file_ids,
        } = &a.files
        {
            let key = (index == MAPS_INDEX)
                .then(|| self.keys.get(&archive))
                .flatten();
            let data = container::decode(container.clone(), key)?;
            let files = table::split_group(data, file_ids.len())?;
            a.files = Files::Built(file_ids.iter().copied().zip(files).collect());
        }
        if let Files::Built(files) = &mut a.files {
            files.insert(file, bytes);
        }
        Ok(())
    }

    /// One map square, in the base's layout; `key` encrypts its loc file.
    pub fn put_map(
        &mut self,
        x: u32,
        y: u32,
        terrain: Vec<u8>,
        locs: Vec<u8>,
        key: Option<XteaKey>,
    ) {
        if self.unnamed_maps {
            let files = Files::Built(BTreeMap::from([(0, terrain), (1, locs)]));
            let id = x << 8 | y;
            let archives = self.indices.entry(MAPS_INDEX).or_default();
            archives.insert(id, Archive { name: None, files });
            self.set_key(id, key);
        } else {
            self.put_named(&format!("m{x}_{y}"), terrain, None);
            self.put_named(&format!("l{x}_{y}"), locs, key);
        }
    }

    fn set_key(&mut self, archive: u32, key: Option<XteaKey>) {
        match key {
            Some(key) => self.keys.insert(archive, key),
            None => self.keys.remove(&archive),
        };
    }

    /// A one-file map archive found by name hash: replaces the base's archive of that
    /// name, else takes the next free archive id.
    fn put_named(&mut self, name: &str, bytes: Vec<u8>, key: Option<XteaKey>) {
        let hash = djb2(name);
        let archives = self.indices.entry(MAPS_INDEX).or_default();
        let id = archives
            .iter()
            .find(|(_, a)| a.name == Some(hash))
            .map(|(&id, _)| id)
            .unwrap_or_else(|| archives.keys().next_back().map_or(0, |&k| k + 1));
        let files = Files::Built(BTreeMap::from([(0, bytes)]));
        archives.insert(
            id,
            Archive {
                name: Some(hash),
                files,
            },
        );
        self.set_key(id, key);
    }

    /// Write `main_file_cache.dat2`, one `.idx` per index, `.idx255` and `keys.json` into
    /// `dir`. Returns the total size in bytes.
    pub fn write(&self, dir: &Path) -> io::Result<usize> {
        let mut data = vec![0u8; SECTOR_SIZE];
        let mut meta = Vec::new();
        let mut size = 0;
        // The readers need a configs and a maps table, even empty ones.
        let required = [CONFIGS_INDEX, MAPS_INDEX];
        let ids: std::collections::BTreeSet<u8> = self
            .indices
            .keys()
            .chain(self.copied.keys())
            .chain(&required)
            .copied()
            .collect();
        for index in ids {
            let mut idx = Vec::new();
            let table = if let Some(c) = self.copied.get(&index) {
                for (&id, container) in &c.archives {
                    write_archive(&mut data, &mut idx, index, id, container);
                }
                c.table.clone()
            } else {
                let mut table = Vec::new();
                for (&id, archive) in self.indices.get(&index).into_iter().flatten() {
                    let key = (index == MAPS_INDEX).then(|| self.keys.get(&id)).flatten();
                    let (container, file_ids) = match &archive.files {
                        Files::Built(files) => (
                            container::encode(&group(files), key),
                            files.keys().copied().collect(),
                        ),
                        Files::Copied {
                            container,
                            file_ids,
                        } => (container.clone(), file_ids.clone()),
                    };
                    let crc = crc32(&container[..container::len_without_version(&container)]);
                    write_archive(&mut data, &mut idx, index, id, &container);
                    table.push((id, archive.name, file_ids, crc));
                }
                container::encode(&reference_table(&table), None)
            };
            size += idx.len();
            std::fs::write(dir.join(format!("main_file_cache.idx{index}")), idx)?;
            write_archive(&mut data, &mut meta, META_INDEX, u32::from(index), &table);
        }
        std::fs::write(dir.join(format!("main_file_cache.idx{META_INDEX}")), &meta)?;
        std::fs::write(dir.join("main_file_cache.dat2"), &data)?;
        let keys: BTreeMap<String, XteaKey> = self
            .keys
            .iter()
            .map(|(id, k)| (id.to_string(), *k))
            .collect();
        std::fs::write(dir.join("keys.json"), serde_json::to_string(&keys)?)?;
        Ok(size + data.len() + meta.len())
    }
}

/// A group's files back to back, then one chunk of size deltas and the chunk count.
fn group(files: &BTreeMap<u32, Vec<u8>>) -> Vec<u8> {
    if files.len() == 1 {
        return files.values().next().cloned().unwrap_or_default();
    }
    let mut out: Vec<u8> = files.values().flatten().copied().collect();
    let mut prev = 0i32;
    for f in files.values() {
        let len = f.len() as i32;
        out.extend((len - prev).to_be_bytes());
        prev = len;
    }
    out.push(1);
    out
}

fn crc32(bytes: &[u8]) -> i32 {
    let mut crc = flate2::Crc::new();
    crc.update(bytes);
    crc.sum() as i32
}

/// Protocol 7 (big-smart ids); named when any archive has a name.
fn reference_table(archives: &[(u32, Option<i32>, Vec<u32>, i32)]) -> Vec<u8> {
    let named = archives.iter().any(|a| a.1.is_some());
    let mut b = Buf::default();
    b.u8(7).i32(0).u8(u8::from(named));
    let big_smart = |b: &mut Buf, v: u32| {
        if v < 0x8000 {
            b.u16(v as u16);
        } else {
            b.i32((v | 0x8000_0000) as i32);
        }
    };
    big_smart(&mut b, archives.len() as u32);
    let mut last = 0;
    for &(id, ..) in archives {
        big_smart(&mut b, id - last);
        last = id;
    }
    if named {
        for a in archives {
            b.i32(a.1.unwrap_or(0));
        }
    }
    for a in archives {
        b.i32(a.3);
    }
    for _ in archives {
        b.i32(0); // revision
    }
    for a in archives {
        big_smart(&mut b, a.2.len() as u32);
    }
    for a in archives {
        let mut last = 0;
        for &f in &a.2 {
            big_smart(&mut b, f - last);
            last = f;
        }
    }
    if named {
        for a in archives {
            for _ in &a.2 {
                b.i32(0);
            }
        }
    }
    b.0
}

/// Append `bytes` to `data` as a sector chain and point `idx` entry `archive` at it.
fn write_archive(data: &mut Vec<u8>, idx: &mut Vec<u8>, index: u8, archive: u32, bytes: &[u8]) {
    let extended = archive > 0xffff;
    let header = if extended { 10 } else { 8 };
    let first = data.len() / SECTOR_SIZE;
    let entry = archive as usize * 6;
    if idx.len() < entry + 6 {
        idx.resize(entry + 6, 0);
    }
    idx[entry..entry + 3].copy_from_slice(&(bytes.len() as u32).to_be_bytes()[1..]);
    idx[entry + 3..entry + 6].copy_from_slice(&(first as u32).to_be_bytes()[1..]);
    let chunks: Vec<&[u8]> = bytes.chunks(SECTOR_SIZE - header).collect();
    for (n, chunk) in chunks.iter().enumerate() {
        let sector = first + n;
        let next = if n + 1 < chunks.len() { sector + 1 } else { 0 };
        if extended {
            data.extend(archive.to_be_bytes());
        } else {
            data.extend((archive as u16).to_be_bytes());
        }
        data.extend((n as u16).to_be_bytes());
        data.extend(&(next as u32).to_be_bytes()[1..]);
        data.push(index);
        data.extend_from_slice(chunk);
        data.resize((sector + 1) * SECTOR_SIZE, 0);
    }
}
